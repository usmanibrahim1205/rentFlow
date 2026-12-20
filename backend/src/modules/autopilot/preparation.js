import { runTransaction } from '../../config/transactions.js';
import { op } from '../../utils/query.js';
import { recordEvent } from '../automation/events.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { freeUnits } from '../reservations/availability.js';
import { Reservation } from '../reservations/reservation.model.js';
import { loadReservation, persist } from '../operations/common.js';
import { ensureAllocations } from '../operations/lifecycle.js';
import { createRentalService, reassignInTx } from '../operations/rental.service.js';
import { getOperationalSettings } from '../operations/settings.model.js';

/**
 * Phase 3 — preparation and inventory automation.
 *
 * 1. Start preparation automatically `leadHours` before pickup (confirmed → preparing).
 *    Staff still physically pull, check and mark every unit prepared; the system never
 *    marks a unit prepared. Ready-for-pickup follows automatically once they have
 *    (rental.service `autoReadyInTx`) and the existing "ready" message goes out.
 * 2. Substitute an allocated unit that cannot be handed over in time (maintenance,
 *    retired, lost, still out on an overdue rental, inside a turnaround conflict) with a
 *    GENUINELY equivalent unit: the same equipment, on the shelf now, free for the whole
 *    period including the turnaround buffer, and in at least the same condition grade.
 *    Revalidated in the transaction (`reassignInTx`), so double booking is impossible.
 *    The preparation checks of that allocation are reset.
 * 3. Anything that cannot be resolved that way is escalated once (`substitution_needed`).
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GRADE_RANK = { new: 5, excellent: 4, good: 3, fair: 2, poor: 1 };
const UPCOMING = ['confirmed', 'preparing', 'ready_for_pickup'];

export async function autoStartPreparation({ now, policy, rentals, limit = 100 }) {
  if (!policy.preparation.autoStart) return 0;
  const due = await Reservation.find(
    {
      status: 'confirmed',
      startAt: op({ $lte: new Date(now.getTime() + policy.preparation.leadHours * HOUR) }),
      endAt: op({ $gt: now }),
    },
    { _id: 1 },
  )
    .sort({ startAt: 1 })
    .limit(limit)
    .lean();
  let started = 0;
  for (const { _id } of due) {
    started += await runTransaction(async (session) => {
      const doc = await loadReservation({ _id }, session);
      if (doc.status !== 'confirmed' || doc.endAt <= now) return 0;
      await rentals.startPreparationInTx(doc, null, session, now);
      await persist(doc, session);
      return 1;
    }).catch(() => 0); // a concurrent change or ended rental: re-evaluated next tick
  }
  return started;
}

/** Why an allocated unit will not be available for the handover, or null. */
async function blockedReason(doc, allocation, unit, { now, bufferMs, leadMs }) {
  if (!unit) return 'missing';
  if (unit.status !== 'available') return unit.status;
  if (unit.physicalState === 'lost') return 'lost';
  const soon = doc.startAt.getTime() - now.getTime() <= leadMs;
  if (unit.physicalState === 'checked_out' && String(unit.custodyReservation) !== String(doc._id)) {
    // Out with another customer: a problem only once that rental is overdue (or the
    // turnaround cannot fit) and our pickup is within the preparation window.
    const other = await Reservation.findById(unit.custodyReservation, { endAt: 1 }).lean();
    const backBy = (other?.endAt?.getTime() ?? Infinity) + bufferMs;
    if (soon && (other?.endAt <= now || backBy > doc.startAt.getTime())) return 'late_return';
    return null;
  }
  if (unit.physicalState === 'awaiting_inspection') {
    // Usually inspected in time; only within the turnaround buffer is it a risk.
    return doc.startAt.getTime() - now.getTime() <= bufferMs ? 'awaiting_inspection' : null;
  }
  const turnaround = (doc.attention ?? []).some(
    (f) => !f.resolvedAt && f.type === 'turnaround_risk' && String(f.unit) === String(unit._id),
  );
  return turnaround && soon ? 'turnaround' : null;
}

/** The best equivalent unit: same equipment, on the shelf, free, grade not worse. */
export async function equivalentUnit(doc, allocation, original, { now, bufferMs, session }) {
  const free = await freeUnits({
    equipmentId: allocation.equipment,
    startAt: doc.startAt > now ? doc.startAt : now,
    endAt: doc.endAt,
    now,
    session,
    bufferMs,
    excludeReservationId: doc._id,
  });
  const own = new Set(doc.allocatedUnits.map(String));
  const ids = free.filter((u) => !own.has(String(u._id))).map((u) => u._id);
  if (ids.length === 0) return null;
  const units = await EquipmentUnit.find(
    { _id: op({ $in: ids }), physicalState: 'in_stock', status: 'available' },
    { assetCode: 1, conditionGrade: 1 },
  )
    .session(session ?? null)
    .lean();
  const floor = GRADE_RANK[original?.conditionGrade ?? 'poor'] ?? 1;
  const equivalent = units
    .filter((u) => (GRADE_RANK[u.conditionGrade] ?? 0) >= floor)
    // Closest grade first (keeps better units for others), then asset code.
    .sort(
      (a, b) =>
        GRADE_RANK[a.conditionGrade] - GRADE_RANK[b.conditionGrade] ||
        a.assetCode.localeCompare(b.assetCode),
    );
  return equivalent[0] ?? null;
}

async function escalate(doc, allocation, reason, now) {
  const message = `Unit ${allocation.assetCode} (${doc.items[allocation.itemIndex].equipmentName}) cannot be used (${reason.replaceAll('_', ' ')}) and no equivalent unit is free. Choose a replacement or contact the customer.`;
  const flagged = await Reservation.updateOne(
    {
      _id: doc._id,
      attention: op({
        $not: {
          $elemMatch: { type: 'substitution_needed', unit: allocation.unit, resolvedAt: null },
        },
      }),
    },
    {
      $push: {
        attention: {
          type: 'substitution_needed',
          unit: allocation.unit,
          allocation: allocation._id,
          message,
          detectedAt: now,
        },
      },
    },
  );
  if (flagged.modifiedCount === 0) return 0;
  await recordEvent(null, {
    type: 'attention.substitution_needed',
    reservation: doc._id,
    customer: doc.customer,
    entity: { kind: 'reservation', id: doc._id },
    actorType: 'system',
    data: { reference: doc.reference, message },
    dedupeKey: `substitution_needed:${doc._id}:${allocation._id}:${allocation.unit}`,
  });
  return 1;
}

/** Resolves open `substitution_needed` flags whose unit is no longer allocated. */
async function resolveStaleEscalations(doc, now) {
  const allocated = new Set(doc.allocatedUnits.map(String));
  const stale = (doc.attention ?? []).filter(
    (f) => f.type === 'substitution_needed' && !f.resolvedAt && !allocated.has(String(f.unit)),
  );
  for (const flag of stale) {
    await Reservation.updateOne(
      { _id: doc._id, 'attention._id': flag._id, 'attention.resolvedAt': null },
      {
        $set: {
          'attention.$.resolvedAt': now,
          'attention.$.resolution': 'Unit replaced',
        },
      },
    );
  }
}

export async function autoSubstituteUnits({ now, policy, limit = 100 }) {
  if (!policy.preparation.autoSubstitute) return { substituted: 0, escalated: 0 };
  const { turnaroundMinutes } = await getOperationalSettings();
  const bufferMs = turnaroundMinutes * MINUTE;
  const leadMs = Math.max(policy.preparation.leadHours * HOUR, bufferMs);
  const candidates = await Reservation.find({
    status: op({ $in: UPCOMING }),
    endAt: op({ $gt: now }),
    $or: [
      { startAt: op({ $lte: new Date(now.getTime() + leadMs) }) },
      { attention: op({ $elemMatch: { resolvedAt: null } }) },
    ],
  })
    .sort({ startAt: 1 })
    .limit(limit);
  const report = { substituted: 0, escalated: 0 };
  for (const doc of candidates) {
    ensureAllocations(doc);
    await resolveStaleEscalations(doc, now);
    const units = await EquipmentUnit.find({ _id: op({ $in: doc.allocatedUnits }) }).lean();
    for (const allocation of doc.allocations.filter((a) =>
      ['allocated', 'prepared'].includes(a.state),
    )) {
      const unit = units.find((u) => String(u._id) === String(allocation.unit));
      const reason = await blockedReason(doc, allocation, unit, { now, bufferMs, leadMs });
      if (!reason) continue;
      const done = await runTransaction(async (session) => {
        const fresh = await loadReservation({ _id: doc._id }, session);
        if (!UPCOMING.includes(fresh.status) || fresh.endAt <= now) return 'skip';
        ensureAllocations(fresh);
        const current = fresh.allocations.id(allocation._id);
        if (!current || String(current.unit) !== String(allocation.unit)) return 'skip';
        const target = await equivalentUnit(fresh, current, unit, { now, bufferMs, session });
        if (!target) return 'none';
        await reassignInTx(session, fresh, current, target._id, {
          vendor: null,
          reason: `Automatic substitution: ${allocation.assetCode} ${reason.replaceAll('_', ' ')}; ${target.assetCode} is the same equipment, free and in ${target.conditionGrade} condition`,
          now,
        });
        await persist(fresh, session);
        return 'done';
      }).catch(() => 'skip');
      if (done === 'done') report.substituted += 1;
      else if (done === 'none') report.escalated += await escalate(doc, allocation, reason, now);
    }
  }
  return report;
}

export function createPreparationAutomation() {
  const rentals = createRentalService();
  return {
    run: async ({ now, policy }) => ({
      started: await autoStartPreparation({ now, policy, rentals }),
      ...(await autoSubstituteUnits({ now, policy })),
    }),
  };
}
