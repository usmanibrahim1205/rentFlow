import mongoose from 'mongoose';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { recountUnits } from '../inventory/units.service.js';
import { busyUnitIds, freeUnits } from '../reservations/availability.js';
import { Reservation } from '../reservations/reservation.model.js';
import { refreshAttention } from './attention.js';
import {
  allocationForUnit,
  bumpUnits,
  ensurePolicy,
  financialSummary,
  loadReservation,
  persist,
  postEntry,
  toId,
  unitProblem,
} from './common.js';
import { Inspection, needsChargeDecision } from './inspection.model.js';
import {
  computeLateFee,
  effectiveStatus,
  ensureAllocations,
  setStatus,
  SETTLED_ALLOCATION_STATES,
  syncRentalStatus,
} from './lifecycle.js';
import { consumeInTx as consumeHandover } from './handover.service.js';
import { checkoutDraft, liveMoney } from './handoverDraft.js';
import { streamlinedCandidates } from './inspectionAssist.js';
import { openMaintenanceInTx } from './maintenance.service.js';
import { getOperationalSettings } from './settings.model.js';
import { getLifecyclePolicy } from '../autopilot/policy.js';
import { financialStatusFor } from './settlementState.js';
import { reservationEvent } from '../automation/events.js';

/** Units may be handed over at most this long before the booked start. */
export const EARLY_PICKUP_MS = 2 * 60 * 60 * 1000;

/** Status-history context. `vendor` null = the lifecycle automation (system). */
const vendorCtx = (vendor, now, reason = '') => ({
  actorType: vendor ? 'vendor' : 'system',
  actor: vendor?._id ?? null,
  reason,
  now,
});
const eventActor = (vendor) => ({
  actorType: vendor ? 'vendor' : 'system',
  actor: vendor?._id ?? null,
});

const wrongStatus = (doc, action, now = new Date()) =>
  new ApiError(
    409,
    'INVALID_STATUS_TRANSITION',
    `Cannot ${action}: this reservation is ${effectiveStatus(doc, now).replaceAll('_', ' ')}`,
  );

async function bufferMs(session) {
  const { turnaroundMinutes } = await getOperationalSettings(session);
  return turnaroundMinutes * 60_000;
}

/** Every listed unit must belong to the reservation, once. Returns the allocations. */
function allocationsFor(doc, units) {
  const seen = new Set();
  return units.map((entry, index) => {
    const key = String(entry.unit);
    if (seen.has(key)) {
      throw ApiError.validation([
        { location: 'body', path: `units.${index}.unit`, message: 'Listed twice' },
      ]);
    }
    seen.add(key);
    return allocationForUnit(doc, entry.unit);
  });
}

/** Refreshes the open flags of reservations whose flags were caused by `doc`. */
async function refreshFlagsSourcedFrom(doc, { now, session }) {
  const dependants = await Reservation.find({
    attention: op({ $elemMatch: { sourceReservation: doc._id, resolvedAt: null } }),
  }).session(session);
  const buffer = await bufferMs(session);
  for (const other of dependants) {
    if (await refreshAttention(other, { now, session, bufferMs: buffer })) {
      await persist(other, session);
    }
  }
}

/**
 * Everything that still prevents operational completion, as `{ code, message }`
 * (the same checks staff and the automation use). `BALANCE_OUTSTANDING` is reported
 * separately: it never blocks completion, it decides `financialStatus`.
 */
export async function completionState(doc, session) {
  const blockers = [];
  const add = (code, message) => blockers.push({ code, message });
  const pending = (doc.allocations ?? []).filter((a) => !SETTLED_ALLOCATION_STATES.has(a.state));
  if (pending.length > 0) {
    add('INSPECTION_PENDING', `${pending.length} unit(s) still need inspection`);
  }
  if ((doc.allocations ?? []).some((a) => !a.lateFee?.finalizedAt)) {
    add('LATE_FEES_NOT_FINAL', 'Late fees are not finalised');
  }
  const inspections = await Inspection.find({ reservation: doc._id }).session(session);
  if (inspections.some((i) => needsChargeDecision(i) && !i.chargeDecision?.decision)) {
    add(
      'CHARGE_DECISION_PENDING',
      'Decide whether to charge for the damage or missing items found at inspection',
    );
  }
  const summary = await financialSummary(doc, session);
  if (summary.depositHeld > 0) {
    add(
      'DEPOSIT_UNSETTLED',
      `Rs ${summary.depositHeld} of deposit is still held. Deduct or refund it first.`,
    );
  }
  if (summary.balance < 0) {
    add(
      'REFUND_DUE',
      `The customer has overpaid by Rs ${-summary.balance}. Record the refund first.`,
    );
  }
  if (summary.balance > 0) {
    add('BALANCE_OUTSTANDING', `Rs ${summary.balance} is unpaid`);
  }
  return { blockers, summary, inspections };
}

/** awaiting_inspection → completed inside the caller's transaction (no save). */
export async function completeInTx(session, doc, summary, { actorType, actor = null, note, now }) {
  setStatus(doc, 'completed', { actorType, actor, reason: note || 'Rental completed', now });
  doc.completion = {
    at: now,
    by: actor,
    financialStatus: financialStatusFor(summary),
    note,
    settledAt: financialStatusFor(summary) === 'settled' ? now : null,
    actorType,
  };
  await reservationEvent(session, 'rental.completed', doc, {
    actorType,
    actor,
    data: { outstanding: Math.max(0, summary.balance) },
  });
}

const REPLACEABLE_STATUSES = ['confirmed', 'preparing', 'ready_for_pickup'];

/**
 * Moves one allocation to another unit of the same equipment inside the caller's
 * transaction: the new unit is re-checked (in service, on the shelf or due back in time,
 * free for the whole period including the turnaround buffer), both units are touched so
 * concurrent bookings conflict, the change is recorded in the allocation history, the
 * preparation checks of that allocation are reset, and a ready reservation goes back to
 * preparing. `vendor` null = the automation substituted a genuinely equivalent unit.
 */
export async function reassignInTx(session, doc, allocation, newUnitId, { vendor, reason, now }) {
  if (!REPLACEABLE_STATUSES.includes(doc.status)) {
    throw new ApiError(409, 'INVALID_STATUS_TRANSITION', 'This reservation cannot change units');
  }
  if (doc.allocatedUnits.some((u) => String(u) === String(newUnitId))) {
    throw new ApiError(409, 'UNIT_ALREADY_ALLOCATED', 'That unit is already in this reservation');
  }
  const target = await EquipmentUnit.findById(newUnitId).session(session);
  if (!target || String(target.equipment) !== String(allocation.equipment)) {
    throw ApiError.validation([
      { location: 'body', path: 'unit', message: 'Choose a unit of the same equipment' },
    ]);
  }
  const free = await freeUnits({
    equipmentId: allocation.equipment,
    startAt: doc.startAt > now ? doc.startAt : now,
    endAt: doc.endAt,
    now,
    session,
    bufferMs: await bufferMs(session),
    excludeReservationId: doc._id,
  });
  if (!free.some((u) => String(u._id) === String(target._id))) {
    throw new ApiError(
      409,
      'UNIT_UNAVAILABLE',
      `Unit ${target.assetCode} is not free for this rental period`,
    );
  }
  await bumpUnits([allocation.unit, target._id], session);

  const fromUnit = allocation.unit;
  const fromAssetCode = allocation.assetCode;
  allocation.unit = target._id;
  allocation.assetCode = target.assetCode;
  allocation.state = 'allocated';
  allocation.preparedAt = null;
  allocation.preparedBy = null;
  allocation.preparationNotes = '';
  allocation.accessoriesVerified = [];
  allocation.evidence = (allocation.evidence ?? []).filter((e) => e.stage !== 'checkout');
  const item = doc.items[allocation.itemIndex];
  const position = item.units.findIndex((u) => String(u) === String(fromUnit));
  if (position >= 0) {
    item.units.set(position, target._id);
    item.unitAssetCodes.set(position, target.assetCode);
  }
  doc.allocatedUnits = doc.allocatedUnits.map((u) =>
    String(u) === String(fromUnit) ? target._id : u,
  );
  doc.allocationHistory.push({
    allocation: allocation._id,
    fromUnit,
    fromAssetCode,
    toUnit: target._id,
    toAssetCode: target.assetCode,
    reason,
    by: vendor?._id ?? null,
    actorType: vendor ? 'vendor' : 'system',
    at: now,
  });
  if (doc.status === 'ready_for_pickup') {
    setStatus(doc, 'preparing', vendorCtx(vendor, now, 'Unit replaced — prepare the new unit'));
    doc.preparation.readyAt = null;
    doc.preparation.readyBy = null;
  }
  // A customer acknowledgement of the old unit no longer matches the handover snapshot.
  await refreshAttention(doc, { now, session, bufferMs: await bufferMs(session) });
  await reservationEvent(session, 'reservation.reassigned', doc, {
    ...eventActor(vendor),
    data: { equipment: [String(allocation.equipment)], automatic: !vendor },
  });
  return target;
}

/** Links a reviewed AI analysis of THIS allocation (advisory record only). */
async function aiLink(analysisId, allocation, session) {
  if (!analysisId) return {};
  const Analysis = mongoose.models.InspectionAnalysis;
  const analysis = Analysis
    ? await Analysis.findOne(
        { _id: toId(analysisId), allocation: allocation._id, status: 'completed' },
        { findings: 1 },
      )
        .session(session)
        .lean()
    : null;
  if (!analysis) {
    throw ApiError.validation([
      { location: 'body', path: 'aiAnalysis', message: 'Analysis not found for this unit' },
    ]);
  }
  const applied = (analysis.findings ?? []).filter((f) =>
    ['accepted', 'edited'].includes(f.review?.decision),
  ).length;
  return { aiAnalysis: analysis._id, aiFindingsApplied: applied };
}

export function createRentalService() {
  const byId = (id) => ({ _id: toId(id) });

  // ---- preparation ------------------------------------------------------------

  /** confirmed → preparing, inside the caller's transaction (no save). */
  async function startPreparationInTx(doc, vendor, session, now) {
    if (doc.status !== 'confirmed') throw wrongStatus(doc, 'start preparation', now);
    if (doc.endAt <= now) {
      throw new ApiError(409, 'RESERVATION_ENDED', 'This rental period has already ended');
    }
    ensureAllocations(doc);
    await ensurePolicy(doc, session, now);
    setStatus(
      doc,
      'preparing',
      vendorCtx(vendor, now, vendor ? 'Preparation started' : 'Preparation started automatically'),
    );
    doc.preparation.startedAt = now;
    doc.preparation.startedBy = vendor?._id ?? null;
    if (!doc.automation) doc.automation = {};
    doc.automation.preparationStartedBy = vendor ? 'vendor' : 'system';
    await bumpUnits(doc.allocatedUnits, session);
    await reservationEvent(session, 'rental.preparing', doc, { ...eventActor(vendor), data: {} });
  }

  /**
   * preparing → ready_for_pickup inside the caller's transaction. Every unit must be
   * physically prepared (recorded by staff) and still in service and on the shelf.
   * `vendor` null = the automation (Phase 3) once those facts hold; it never prepares.
   */
  async function markReadyInTx(doc, vendor, session, now) {
    if (doc.status !== 'preparing') throw wrongStatus(doc, 'mark ready', now);
    ensureAllocations(doc);
    const unprepared = doc.allocations.filter((a) => a.state !== 'prepared');
    if (unprepared.length > 0) {
      throw new ApiError(
        409,
        'PREPARATION_INCOMPLETE',
        `${unprepared.length} unit(s) are not prepared yet`,
        unprepared.map((a) => ({ unit: String(a.unit), assetCode: a.assetCode })),
      );
    }
    const units = await EquipmentUnit.find({
      _id: op({ $in: doc.allocations.map((a) => a.unit) }),
    }).session(session);
    for (const allocation of doc.allocations) {
      const problem = unitProblem(units.find((u) => String(u._id) === String(allocation.unit)));
      if (problem) {
        throw new ApiError(409, 'UNIT_NOT_READY', `Unit ${allocation.assetCode} ${problem}`);
      }
    }
    setStatus(
      doc,
      'ready_for_pickup',
      vendorCtx(
        vendor,
        now,
        vendor ? 'All units prepared' : 'All units prepared — ready automatically',
      ),
    );
    doc.preparation.readyAt = now;
    doc.preparation.readyBy = vendor?._id ?? null;
    if (!doc.automation) doc.automation = {};
    doc.automation.readyBy = vendor ? 'vendor' : 'system';
    await bumpUnits(doc.allocatedUnits, session);
    await reservationEvent(session, 'rental.ready', doc, { ...eventActor(vendor), data: {} });
  }

  /** Phase 3: after staff prepared the last unit, ready follows at once (policy permitting). */
  async function autoReadyInTx(doc, session, now) {
    if (doc.status !== 'preparing') return false;
    if (doc.allocations.some((a) => a.state !== 'prepared')) return false;
    const policy = await getLifecyclePolicy(session);
    if (policy.paused || !policy.preparation.autoReady) return false;
    try {
      await markReadyInTx(doc, null, session, now);
      return true;
    } catch (error) {
      if (error instanceof ApiError) return false; // a unit is not genuinely ready: stays
      throw error;
    }
  }

  function startPreparation(id, vendor) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      await startPreparationInTx(doc, vendor, session, now);
      return persist(doc, session);
    });
  }

  /**
   * Batch AI-3 — marks several allocated units as prepared in ONE transaction (the manual
   * "Mark all as prepared" button and Flo for Business share it).
   *
   * - `units`: unit ids to prepare, or null for every allocated unit of the reservation.
   * - Units already prepared stay unchanged (their notes, time and staff are kept).
   * - Units that are not ready on the shelf (maintenance, retired, still out, awaiting
   *   inspection, gone) are NOT prepared; they are reported in `skipped` with the reason.
   * - Units past preparation are never touched; a listed unit that is not part of the
   *   reservation is refused (404), as for the single-unit operation.
   * - `startPreparation: true` first moves a confirmed rental to `preparing` in the same
   *   transaction. Nothing ever moves the rental to ready, checked out, active or completed.
   *
   * The reservation write is versioned (`persist`), so a concurrent change retries on fresh
   * data and a repeated submission finds nothing left to prepare (it changes nothing).
   */
  function prepareUnits(
    id,
    vendor,
    { units = null, notes = '', accessoriesVerified = [], startPreparation: start = false } = {},
  ) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      let started = false;
      if (start && doc.status === 'confirmed') {
        await startPreparationInTx(doc, vendor, session, now);
        started = true;
      }
      // A repeat after the last unit auto-marked the rental ready is a no-op, not an error.
      const replayAfterReady = doc.status === 'ready_for_pickup';
      if (doc.status !== 'preparing' && !replayAfterReady) {
        throw wrongStatus(doc, 'prepare units', now);
      }
      ensureAllocations(doc);
      const targets = units
        ? allocationsFor(
            doc,
            units.map((unit) => ({ unit })),
          )
        : doc.allocations;
      const alreadyPrepared = [];
      const skipped = [];
      const candidates = [];
      for (const allocation of targets) {
        if (allocation.state === 'prepared') alreadyPrepared.push(allocation);
        else if (allocation.state !== 'allocated')
          skipped.push({ allocation, reason: 'is past preparation' });
        else candidates.push(allocation);
      }
      if (replayAfterReady && candidates.length > 0) throw wrongStatus(doc, 'prepare units', now);
      const unitDocs = candidates.length
        ? await EquipmentUnit.find({ _id: op({ $in: candidates.map((a) => a.unit) }) }).session(
            session,
          )
        : [];
      const prepared = [];
      for (const allocation of candidates) {
        const problem = unitProblem(
          unitDocs.find((u) => String(u._id) === String(allocation.unit)),
        );
        if (problem) {
          skipped.push({ allocation, reason: problem });
          continue;
        }
        allocation.state = 'prepared';
        allocation.preparedAt = now;
        allocation.preparedBy = vendor._id;
        allocation.preparationNotes = notes;
        allocation.accessoriesVerified = accessoriesVerified;
        prepared.push(allocation);
      }
      if (prepared.length > 0)
        await bumpUnits(
          prepared.map((a) => a.unit),
          session,
        );
      const ready = prepared.length > 0 ? await autoReadyInTx(doc, session, now) : false;
      if (prepared.length > 0 || started) await persist(doc, session);
      const code = (a) => ({ unit: String(a.unit), assetCode: a.assetCode });
      const all = doc.allocations;
      return {
        reservation: doc,
        started,
        ready,
        prepared: prepared.map(code),
        alreadyPrepared: alreadyPrepared.map(code),
        skipped: skipped.map(({ allocation, reason }) => ({ ...code(allocation), reason })),
        progress: {
          prepared: all.filter((a) => a.state === 'prepared').length,
          total: all.length,
        },
      };
    });
  }

  /** Marks one allocated unit as prepared after checking it is really on the shelf. */
  function prepareUnit(id, unitId, vendor, { notes, accessoriesVerified }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      ensureAllocations(doc);
      if (
        doc.status === 'ready_for_pickup' &&
        allocationForUnit(doc, unitId).state === 'prepared'
      ) {
        return doc; // repeat after auto-ready: nothing to do
      }
      if (doc.status !== 'preparing') throw wrongStatus(doc, 'prepare units', now);
      const allocation = allocationForUnit(doc, unitId);
      if (!['allocated', 'prepared'].includes(allocation.state)) {
        throw new ApiError(409, 'INVALID_ALLOCATION_STATE', 'This unit is past preparation');
      }
      const unit = await EquipmentUnit.findById(allocation.unit).session(session);
      const problem = unitProblem(unit);
      if (problem) {
        throw new ApiError(
          409,
          'UNIT_NOT_READY',
          `Unit ${allocation.assetCode} ${problem}. Choose a replacement unit.`,
        );
      }
      allocation.state = 'prepared';
      allocation.preparedAt = now;
      allocation.preparedBy = vendor._id;
      allocation.preparationNotes = notes;
      allocation.accessoriesVerified = accessoriesVerified;
      await bumpUnits([allocation.unit], session);
      await autoReadyInTx(doc, session, now);
      return persist(doc, session);
    });
  }

  /** Every unit prepared and still in service → ready for pickup. */
  function markReady(id, vendor) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      // Already ready (automatically, when the last unit was prepared): nothing to do.
      if (doc.status === 'ready_for_pickup') return doc;
      await markReadyInTx(doc, vendor, session, now);
      return persist(doc, session);
    });
  }

  // ---- checkout -----------------------------------------------------------------

  /**
   * Hands every unit to the customer in ONE transaction: all units move to
   * `checked_out` (conditional on being available, on the shelf and in no one
   * else's custody), or nothing changes. The agreed rental charge is posted
   * to the ledger; an optional payment and deposit are recorded with it.
   */
  function checkout(id, vendor, input, { idempotencyKey }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (doc.checkout?.at && doc.checkout.idempotencyKey === idempotencyKey) {
        return { reservation: doc, replayed: true };
      }
      if (doc.status !== 'ready_for_pickup') throw wrongStatus(doc, 'check out', now);
      if (doc.endAt <= now) {
        throw new ApiError(409, 'RESERVATION_ENDED', 'This rental period has already ended');
      }
      if (doc.startAt.getTime() - now.getTime() > EARLY_PICKUP_MS) {
        throw new ApiError(
          409,
          'TOO_EARLY_FOR_PICKUP',
          'Pickup is possible from two hours before the booked start time',
        );
      }
      ensureAllocations(doc);
      const policy = await ensurePolicy(doc, session, now);

      // Phase 4: only discrepancies are listed; every other unit goes out as prepared.
      const listedUnits = allocationsFor(doc, input.units);
      if (doc.allocations.some((a) => a.state !== 'prepared')) {
        throw new ApiError(409, 'PREPARATION_INCOMPLETE', 'Every unit must be prepared first');
      }
      const draft = await checkoutDraft(doc, { session, now });
      const lines = doc.allocations.map((allocation) => {
        const explicit = input.units[listedUnits.indexOf(allocation)];
        const prepared = draft.units.find((u) => u.allocation === String(allocation._id));
        return {
          allocation,
          conditionGrade: explicit?.conditionGrade ?? prepared.conditionGrade,
          conditionNotes: explicit ? explicit.conditionNotes : prepared.conditionNotes,
          accessories: explicit ? explicit.accessories : prepared.accessories,
          discrepancy: Boolean(explicit),
        };
      });
      // The customer's acknowledgement: their own digital confirmation of exactly this
      // handover (no discrepancy recorded since), or staff's in-person record.
      const digital =
        !input.customerAcknowledged && input.units.length === 0
          ? [...(doc.acknowledgements ?? [])]
              .reverse()
              .find(
                (ack) =>
                  ack.stage === 'pickup' && !ack.usedAt && ack.snapshotHash === draft.snapshotHash,
              )
          : null;
      if (!input.customerAcknowledged && !digital) {
        throw new ApiError(
          409,
          'ACKNOWLEDGEMENT_REQUIRED',
          'The customer must acknowledge the equipment, its condition and the amounts due — on their device or in person',
        );
      }
      // Batch B: a scanned / entered pickup credential is consumed with this checkout.
      if (input.handover) {
        await consumeHandover(session, doc, 'pickup', input.handover, { actor: vendor._id, now });
      }

      // Early pickup must not take units another booking needs before our start.
      if (doc.startAt > now) {
        const busy = await busyUnitIds({
          unitIds: doc.allocatedUnits,
          startAt: now,
          endAt: doc.startAt,
          now,
          session,
          excludeReservationId: doc._id,
          bufferMs: policy.turnaroundMinutes * 60_000,
        });
        if (busy.size > 0) {
          throw new ApiError(
            409,
            'TOO_EARLY_FOR_PICKUP',
            'Some units are booked by someone else until the start time',
          );
        }
      }

      const unitIds = lines.map((l) => l.allocation.unit);
      const moved = await EquipmentUnit.updateMany(
        {
          _id: op({ $in: unitIds }),
          status: 'available',
          physicalState: 'in_stock',
          custodyReservation: null,
        },
        {
          $set: { physicalState: 'checked_out', custodyReservation: doc._id },
          $inc: { allocationRevision: 1 },
        },
        { session },
      );
      if (moved.matchedCount !== unitIds.length) {
        throw new ApiError(
          409,
          'UNIT_NOT_READY',
          'A unit is no longer available or on the shelf. Reload the reservation.',
        );
      }

      for (const line of lines) {
        const { allocation } = line;
        allocation.state = 'checked_out';
        allocation.checkedOutAt = now;
        allocation.checkedOutBy = vendor._id;
        allocation.outgoingCondition = {
          grade: line.conditionGrade,
          notes: line.conditionNotes,
          accessories: line.accessories,
        };
      }
      if (digital) digital.usedAt = now;
      doc.checkout = {
        at: now,
        by: vendor._id,
        customerAcknowledged: true,
        acknowledgement: digital
          ? { method: 'digital', version: digital.version, snapshotHash: digital.snapshotHash }
          : { method: 'in_person', version: null, snapshotHash: draft.snapshotHash },
        discrepancies: lines.filter((l) => l.discrepancy).length,
        notes: input.notes,
        idempotencyKey,
        exception: null,
      };
      setStatus(doc, 'active', vendorCtx(vendor, now, 'Checked out to customer'));

      if (doc.pricing.rentalSubtotal > 0) {
        await postEntry(session, doc, {
          type: 'rental_charge',
          amount: doc.pricing.rentalSubtotal,
          reason: 'Agreed rental charge',
          actorType: 'system',
          actor: vendor._id,
          idempotencyKey: 'rental_charge',
        });
      }
      const summary = await financialSummary(doc, session);
      if (input.payment) {
        if (input.payment.amount > Math.max(0, summary.balance)) {
          throw ApiError.validation([
            {
              location: 'body',
              path: 'payment.amount',
              message: `At most Rs ${Math.max(0, summary.balance)} is owed`,
            },
          ]);
        }
        await postEntry(session, doc, {
          type: 'rental_payment',
          amount: input.payment.amount,
          method: input.payment.method,
          reference: input.payment.reference,
          reason: 'Payment at checkout',
          actorType: 'vendor',
          actor: vendor._id,
          idempotencyKey: `checkout:${idempotencyKey}:payment`,
        });
      }
      if (input.deposit) {
        const remaining = summary.depositRequired - summary.totals.deposit_collected;
        if (input.deposit.amount > remaining) {
          throw ApiError.validation([
            {
              location: 'body',
              path: 'deposit.amount',
              message: `At most Rs ${Math.max(0, remaining)} deposit remains to collect`,
            },
          ]);
        }
        await postEntry(session, doc, {
          type: 'deposit_collected',
          amount: input.deposit.amount,
          method: input.deposit.method,
          reference: input.deposit.reference,
          reason: 'Security deposit at checkout',
          actorType: 'vendor',
          actor: vendor._id,
          idempotencyKey: `checkout:${idempotencyKey}:deposit`,
        });
      }
      // Configured handover requirements (business policy; off unless the shop set them).
      const money = await liveMoney(doc, session);
      const unmet = [
        draft.requirements.rentalPaid.required && money.rentalDue > 0 && 'rental_paid',
        draft.requirements.depositCollected.required && money.depositDue > 0 && 'deposit_collected',
      ].filter(Boolean);
      if (unmet.length > 0) {
        if (!input.exception) {
          throw new ApiError(
            409,
            'HANDOVER_REQUIREMENTS_UNMET',
            `Before handover: ${unmet
              .map((u) =>
                u === 'rental_paid'
                  ? `Rs ${money.rentalDue} rental charge`
                  : `Rs ${money.depositDue} deposit`,
              )
              .join(' and ')} must be paid, or record an authorised exception.`,
            { unmet, money },
          );
        }
        doc.checkout.exception = {
          reason: input.exception.reason,
          unmet,
          rentalDue: money.rentalDue,
          depositDue: money.depositDue,
          by: vendor._id,
          at: now,
        };
      }
      await refreshAttention(doc, { now, session, bufferMs: policy.turnaroundMinutes * 60_000 });
      await reservationEvent(session, 'rental.checked_out', doc, {
        actorType: 'vendor',
        actor: vendor._id,
        data: {},
      });
      if (input.payment) {
        await reservationEvent(session, 'payment.recorded', doc, {
          actorType: 'vendor',
          actor: vendor._id,
          data: { amount: input.payment.amount },
        });
      }
      await persist(doc, session);
      return { reservation: doc, replayed: false };
    });
  }

  // ---- returns ------------------------------------------------------------------

  /**
   * Records the return of some or all outstanding units. The return time is
   * the server's clock. Late fees are calculated per unit from the policy
   * snapshot and finalised now. Returned units go to `awaiting_inspection`.
   */
  function recordReturn(id, vendor, input, { idempotencyKey }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      ensureAllocations(doc);
      // Phase 6: "everything still out came back" in one confirmation.
      const units =
        input.allOutstanding && input.units.length === 0
          ? doc.allocations
              .filter((a) => a.state === 'checked_out' || a.returnKey === idempotencyKey)
              .map((a) => ({ unit: a.unit, customerReportedIssues: '', notes: '' }))
          : input.units;
      if (units.length === 0) {
        throw new ApiError(409, 'NOTHING_TO_RETURN', 'No unit is still out with the customer');
      }
      input = { ...input, units };
      const listed = allocationsFor(doc, input.units);

      if (listed.every((a) => a.returnKey === idempotencyKey && a.state !== 'checked_out')) {
        return { reservation: doc, replayed: true };
      }
      if (!['active', 'overdue', 'partially_returned'].includes(doc.status)) {
        throw wrongStatus(doc, 'record a return', now);
      }
      const notOut = listed.filter((a) => a.state !== 'checked_out');
      if (notOut.length > 0) {
        throw new ApiError(
          409,
          'ALREADY_RETURNED',
          `Already returned: ${notOut.map((a) => a.assetCode).join(', ')}`,
        );
      }
      const policy = await ensurePolicy(doc, session, now);
      // Batch B: a scanned / entered return credential is consumed with this return.
      if (input.handover) {
        await consumeHandover(session, doc, 'return', input.handover, { actor: vendor._id, now });
      }

      const unitIds = listed.map((a) => a.unit);
      const moved = await EquipmentUnit.updateMany(
        { _id: op({ $in: unitIds }), physicalState: 'checked_out', custodyReservation: doc._id },
        { $set: { physicalState: 'awaiting_inspection' }, $inc: { allocationRevision: 1 } },
        { session },
      );
      if (moved.matchedCount !== unitIds.length) {
        throw new ApiError(409, 'CUSTODY_MISMATCH', 'Unit custody does not match this rental');
      }

      for (const [index, entry] of input.units.entries()) {
        const allocation = listed[index];
        const outgoing = allocation.outgoingCondition?.accessories ?? [];
        // Omitted = everything handed over came back (no re-typing of the list).
        const returned = entry.returnedAccessories ?? [...outgoing];
        allocation.state = 'returned';
        allocation.returnedAt = now;
        allocation.returnedBy = vendor._id;
        allocation.returnedAccessories = returned;
        // Derived by the server: anything handed out and not handed back.
        allocation.missingAccessories = outgoing.filter((item) => !returned.includes(item));
        allocation.customerReportedIssues = entry.customerReportedIssues ?? '';
        allocation.returnNotes = entry.notes ?? '';
        allocation.returnKey = idempotencyKey;

        const fee = computeLateFee(doc.endAt, now, policy.lateFee);
        if (fee.overdueMinutes > 0 && !allocation.overdueSince) allocation.overdueSince = doc.endAt;
        allocation.lateFee = {
          overdueMinutes: fee.overdueMinutes,
          billableMinutes: fee.billableMinutes,
          billableHours: fee.billableHours,
          method: fee.method,
          amount: fee.amount,
          finalizedAt: now,
        };
        if (fee.amount > 0) {
          await postEntry(session, doc, {
            type: 'late_fee',
            amount: fee.amount,
            // Customer-visible: equipment name only (asset codes are staff-only; the
            // allocation link identifies the unit for vendors).
            reason: `Late return: ${doc.items[allocation.itemIndex].equipmentName}`,
            allocation: allocation._id,
            calculation: {
              expectedReturnAt: doc.endAt,
              returnedAt: now,
              overdueMinutes: fee.overdueMinutes,
              graceMinutes: policy.lateFee.graceMinutes,
              billableMinutes: fee.billableMinutes,
              billableHours: fee.billableHours,
              method: fee.method,
              hourlyFeePerUnit: policy.lateFee.hourlyFeePerUnit,
              policyVersion: policy.version,
            },
            actorType: 'system',
            actor: vendor._id,
            idempotencyKey: `late_fee:${allocation._id}:return`,
          });
        }
      }

      // Returned units stop holding the schedule; the physical state keeps
      // them unbookable until inspected.
      const returnedIds = new Set(unitIds.map(String));
      doc.allocatedUnits = doc.allocatedUnits.filter((u) => !returnedIds.has(String(u)));
      syncRentalStatus(doc, vendorCtx(vendor, now, 'Units returned'));
      await refreshFlagsSourcedFrom(doc, { now, session });
      {
        const out = doc.allocations.filter((a) => a.state === 'checked_out').length;
        const lateFees = listed.reduce((sum, a) => sum + (a.lateFee?.amount ?? 0), 0);
        await reservationEvent(
          session,
          out === 0 ? 'rental.returned' : 'rental.unit_returned',
          doc,
          {
            actorType: 'vendor',
            actor: vendor._id,
            data: { unitsReturned: listed.length, unitsOut: out, allReturned: out === 0, lateFees },
          },
        );
      }
      await persist(doc, session);
      return { reservation: doc, replayed: false };
    });
  }

  // ---- inspection ---------------------------------------------------------------

  /**
   * Inspects one returned unit. Pass → back on the shelf. Fail → unit goes on
   * maintenance hold with a maintenance record, and upcoming reservations that
   * hold it are flagged for the vendor.
   */
  async function inspect(id, unitId, vendor, input) {
    const result = await runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      ensureAllocations(doc);
      const allocation = allocationForUnit(doc, unitId);
      if (allocation.state === 'inspected') {
        throw new ApiError(409, 'ALREADY_INSPECTED', 'This unit has already been inspected');
      }
      if (allocation.state !== 'returned') {
        throw new ApiError(409, 'NOT_RETURNED', 'Only returned units can be inspected');
      }
      const unit = await EquipmentUnit.findById(allocation.unit).session(session);
      if (
        !unit ||
        unit.physicalState !== 'awaiting_inspection' ||
        String(unit.custodyReservation) !== String(doc._id)
      ) {
        throw new ApiError(409, 'CUSTODY_MISMATCH', 'Unit custody does not match this rental');
      }

      const photos = (stage) =>
        allocation.evidence.filter((e) => e.stage === stage).map((e) => e.key);
      let inspection;
      try {
        [inspection] = await Inspection.create(
          [
            {
              reservation: doc._id,
              allocation: allocation._id,
              unit: unit._id,
              equipment: allocation.equipment,
              customer: doc.customer,
              inspector: vendor._id,
              outgoing: {
                at: allocation.checkedOutAt,
                grade: allocation.outgoingCondition?.grade ?? null,
                notes: allocation.outgoingCondition?.notes ?? '',
                accessories: allocation.outgoingCondition?.accessories ?? [],
              },
              returnRecord: {
                at: allocation.returnedAt,
                returnedAccessories: allocation.returnedAccessories,
                missingAccessories: allocation.missingAccessories,
                customerReportedIssues: allocation.customerReportedIssues,
                notes: allocation.returnNotes,
              },
              conditionGrade: input.conditionGrade,
              checklist: input.checklist,
              missingAccessories: allocation.missingAccessories,
              damageDescription: input.damageDescription,
              faultDescription: input.faultDescription,
              notes: input.notes,
              beforePhotos: photos('checkout'),
              afterPhotos: [...photos('return'), ...photos('inspection')],
              result: input.result,
              recommendedAction: input.recommendedAction,
              confirmations: input.confirmations ?? {},
              streamlined: input.streamlined === true,
              ...(await aiLink(input.aiAnalysis, allocation, session)),
            },
          ],
          { session },
        );
      } catch (error) {
        if (error?.code === 11000) {
          throw new ApiError(409, 'ALREADY_INSPECTED', 'This unit has already been inspected');
        }
        throw error;
      }

      // The unit is back in the shop either way; custody ends.
      await EquipmentUnit.updateOne(
        { _id: unit._id, physicalState: 'awaiting_inspection', custodyReservation: doc._id },
        {
          $set: {
            physicalState: 'in_stock',
            custodyReservation: null,
            conditionGrade: input.conditionGrade,
          },
          $inc: { allocationRevision: 1, __v: 1 },
        },
        { session },
      );

      let affected = [];
      if (input.result === 'fail') {
        unit.status = (
          await EquipmentUnit.findById(unit._id, { status: 1 }).session(session)
        ).status;
        if (unit.status !== 'retired') {
          const opened = await openMaintenanceInTx(session, unit, {
            fault: input.faultDescription,
            source: { type: 'inspection', reservation: doc._id, inspection: inspection._id },
            actor: vendor._id,
            now,
          }).catch((error) => {
            // A record may already be open for this unit; link the inspection to it instead.
            if (error?.code === 'MAINTENANCE_ALREADY_OPEN') return null;
            throw error;
          });
          if (opened) {
            inspection.maintenance = opened.record._id;
            await inspection.save({ session });
            affected = opened.affected;
          }
        }
      }

      allocation.state = 'inspected';
      allocation.inspection = inspection._id;
      allocation.inspectionResult = input.result;
      await reservationEvent(
        session,
        input.result === 'pass' ? 'inspection.passed' : 'inspection.failed',
        doc,
        {
          actorType: 'vendor',
          actor: vendor._id,
          data: {
            equipment: [String(allocation.equipment)],
            equipmentName: doc.items[allocation.itemIndex].equipmentName,
            affected: affected.length,
          },
        },
      );
      await persist(doc, session);
      return { reservation: doc, inspection, affected, equipment: unit.equipment };
    });
    if (input.result === 'fail') await recountUnits(result.equipment);
    return result;
  }

  /**
   * Phase 6 streamlined inspection: staff confirm that several returned units came back
   * complete, work and are safe (explicit confirmations — never inferred, never AI).
   * Each unit is inspected with the normal, atomic `inspect` (pass at its outgoing grade).
   * Units with missing accessories, reported issues or open AI findings are skipped: they
   * need the full form.
   */
  async function inspectUnchanged(id, vendor, input) {
    const doc = await Reservation.findById(toId(id));
    if (!doc) throw ApiError.notFound('Reservation not found');
    ensureAllocations(doc);
    const eligible = await streamlinedCandidates(doc);
    const wanted = input.units ? new Set(input.units.map(String)) : null;
    const targets = eligible.filter((a) => !wanted || wanted.has(String(a.unit)));
    const skipped = (doc.allocations ?? [])
      .filter(
        (a) =>
          a.state === 'returned' && (!wanted || wanted.has(String(a.unit))) && !targets.includes(a),
      )
      .map((a) => ({
        unit: String(a.unit),
        assetCode: a.assetCode,
        reason: 'needs_full_inspection',
      }));
    const inspected = [];
    let last = doc;
    for (const allocation of targets) {
      const result = await inspect(id, allocation.unit, vendor, {
        result: 'pass',
        conditionGrade: allocation.outgoingCondition?.grade ?? 'good',
        checklist: [
          { item: 'Physical condition unchanged since checkout', passed: true, note: '' },
          { item: 'Tested and working', passed: true, note: '' },
          { item: 'Safe to rent again', passed: true, note: '' },
        ],
        damageDescription: '',
        faultDescription: '',
        notes: input.notes ?? '',
        recommendedAction: 'none',
        confirmations: { condition: true, functional: true, safe: true },
        streamlined: true,
      });
      inspected.push({ unit: String(allocation.unit), assetCode: allocation.assetCode });
      last = result.reservation;
    }
    return { reservation: last, inspected, skipped };
  }

  /**
   * Records the vendor's decision on damage / missing-accessory charges for one
   * inspection. Charges need an inspection finding that justifies them and a
   * reason; they are posted to the ledger once (deterministic keys).
   */
  function decideCharges(id, inspectionId, vendor, input) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (['completed', 'cancelled', 'rejected', 'expired'].includes(doc.status)) {
        throw wrongStatus(doc, 'change charges', now);
      }
      const inspection = await Inspection.findOne({
        _id: toId(inspectionId),
        reservation: doc._id,
      }).session(session);
      if (!inspection) throw ApiError.notFound('Inspection not found');
      if (inspection.chargeDecision?.decision) {
        throw new ApiError(409, 'ALREADY_DECIDED', 'A charge decision was already recorded');
      }
      if (!needsChargeDecision(inspection)) {
        throw new ApiError(
          409,
          'NO_CHARGEABLE_FINDINGS',
          'This inspection found nothing to charge',
        );
      }

      const problems = [];
      if (input.decision === 'charged') {
        const damage = input.damageAmount ?? 0;
        const missing = input.missingAccessoryAmount ?? 0;
        if (damage > 0 && inspection.result !== 'fail' && !inspection.damageDescription) {
          problems.push({ path: 'damageAmount', message: 'The inspection recorded no damage' });
        }
        if (missing > 0 && inspection.missingAccessories.length === 0) {
          problems.push({
            path: 'missingAccessoryAmount',
            message: 'The inspection recorded no missing accessories',
          });
        }
        if (damage + missing === 0) {
          problems.push({ path: 'damageAmount', message: 'Enter the amount to charge' });
        }
        if (problems.length) {
          throw ApiError.validation(problems.map((p) => ({ location: 'body', ...p })));
        }
        const base = {
          inspection: inspection._id,
          allocation: inspection.allocation,
          reason: input.reason,
          actorType: 'vendor',
          actor: vendor._id,
        };
        if (damage > 0) {
          await postEntry(session, doc, {
            ...base,
            type: 'damage_charge',
            amount: damage,
            idempotencyKey: `damage:${inspection._id}`,
          });
        }
        if (missing > 0) {
          await postEntry(session, doc, {
            ...base,
            type: 'missing_accessory_charge',
            amount: missing,
            idempotencyKey: `missing:${inspection._id}`,
          });
        }
      }
      inspection.chargeDecision = {
        decision: input.decision,
        decidedBy: vendor._id,
        decidedAt: now,
        reason: input.reason,
        decidedVia: 'vendor',
      };
      await inspection.save({ session });
      if (input.decision === 'charged') {
        const amount = (input.damageAmount ?? 0) + (input.missingAccessoryAmount ?? 0);
        await reservationEvent(session, 'charges.approved', doc, {
          actorType: 'vendor',
          actor: vendor._id,
          data: { amount, reason: input.reason },
        });
      }
      await persist(doc, session);
      return { reservation: doc, inspection };
    });
  }

  // ---- completion -----------------------------------------------------------------

  /**
   * Closes the rental. Requires every unit returned and inspected, late fees
   * finalised, damage decisions recorded and the deposit fully accounted for
   * (deducted or refunded). An overpayment must be refunded first; an unpaid
   * balance can only be closed as "outstanding" with an explicit note.
   */
  function complete(id, vendor, { note, acknowledgeOutstanding }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (doc.status === 'completed') {
        throw new ApiError(409, 'ALREADY_COMPLETED', 'This rental is already completed');
      }
      if (doc.status !== 'awaiting_inspection') throw wrongStatus(doc, 'complete', now);
      const { blockers, summary } = await completionState(doc, session);
      const first = blockers.find((b) => b.code !== 'BALANCE_OUTSTANDING');
      if (first) throw new ApiError(409, first.code, first.message);
      if (summary.balance > 0 && !(acknowledgeOutstanding && note.length >= 3)) {
        throw new ApiError(
          409,
          'BALANCE_OUTSTANDING',
          `Rs ${summary.balance} is unpaid. Collect it, or acknowledge the outstanding balance with a note.`,
        );
      }
      await completeInTx(session, doc, summary, {
        actorType: 'vendor',
        actor: vendor._id,
        note,
        now,
      });
      return persist(doc, session);
    });
  }

  // ---- replacement ------------------------------------------------------------------

  const REPLACEABLE = REPLACEABLE_STATUSES;

  async function replacementCandidates(id, unitId) {
    const now = new Date();
    const doc = await Reservation.findById(id);
    if (!doc) throw ApiError.notFound('Reservation not found');
    if (!REPLACEABLE.includes(doc.status)) throw wrongStatus(doc, 'replace units', now);
    ensureAllocations(doc);
    const allocation = allocationForUnit(doc, unitId);
    const free = await freeUnits({
      equipmentId: allocation.equipment,
      startAt: doc.startAt > now ? doc.startAt : now,
      endAt: doc.endAt,
      now,
      bufferMs: await bufferMs(),
      excludeReservationId: doc._id,
    });
    const own = new Set(doc.allocatedUnits.map(String));
    const candidates = free.filter((u) => !own.has(String(u._id)));
    const details = await EquipmentUnit.find(
      { _id: op({ $in: candidates.map((u) => u._id) }) },
      { assetCode: 1, conditionGrade: 1 },
    )
      .sort({ assetCode: 1 })
      .lean();
    return { reservation: doc, allocation, candidates: details };
  }

  /**
   * Moves one allocation to another unit of the same equipment, atomically:
   * the new unit is re-checked inside the transaction (in service, free for
   * the whole period including the turnaround buffer), both units are
   * touched so concurrent bookings conflict, and the change is recorded in
   * the allocation history. A ready reservation goes back to preparing.
   */
  function reassign(id, unitId, vendor, { unit: newUnitId, reason }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const doc = await loadReservation(byId(id), session);
      if (!REPLACEABLE.includes(doc.status)) throw wrongStatus(doc, 'replace units', now);
      if (doc.endAt <= now) {
        throw new ApiError(409, 'RESERVATION_ENDED', 'This rental period has already ended');
      }
      ensureAllocations(doc);
      const allocation = allocationForUnit(doc, unitId);
      await reassignInTx(session, doc, allocation, newUnitId, { vendor, reason, now });
      return persist(doc, session);
    });
  }

  return {
    startPreparationInTx,
    markReadyInTx,
    startPreparation,
    prepareUnit,
    prepareUnits,
    markReady,
    checkout,
    recordReturn,
    inspect,
    inspectUnchanged,
    decideCharges,
    complete,
    replacementCandidates,
    reassign,
  };
}
