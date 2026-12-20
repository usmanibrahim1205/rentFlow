import mongoose from 'mongoose';
import { op } from '../../utils/query.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { blockingFilter } from '../reservations/availability.js';
import { Reservation } from '../reservations/reservation.model.js';

/**
 * "Needs attention" flags on reservations. A flag never changes a booking by
 * itself — it tells the vendor that something threatens it (a unit went into
 * maintenance, a late return, a too-short turnaround) and stays open until the
 * underlying conflict is actually gone.
 *
 * Adding a flag is a single conditional update ("push unless an open flag of
 * the same kind for the same unit/source already exists"), so it is idempotent
 * across retries and multiple server processes.
 */

const toId = (value) => new mongoose.Types.ObjectId(String(value));
const UPCOMING = ['pending_confirmation', 'confirmed', 'preparing', 'ready_for_pickup'];

async function addFlag(reservationId, flag, session) {
  const result = await Reservation.updateOne(
    {
      _id: reservationId,
      attention: op({
        $not: {
          $elemMatch: {
            type: flag.type,
            unit: flag.unit,
            sourceReservation: flag.sourceReservation ?? null,
            resolvedAt: null,
          },
        },
      }),
    },
    { $push: { attention: flag } },
    { session },
  );
  return result.modifiedCount === 1;
}

/** Upcoming reservations (not yet checked out) holding `unitId` and not yet ended. */
export async function upcomingReservationsHoldingUnit(unitId, { now, session, startBefore } = {}) {
  const filter = {
    $and: [
      { allocatedUnits: toId(unitId) },
      { status: op({ $in: UPCOMING }) },
      blockingFilter(now),
      { endAt: op({ $gt: now }) },
      ...(startBefore ? [{ startAt: op({ $lte: startBefore }) }] : []),
    ],
  };
  return Reservation.find(filter, { reference: 1, status: 1, startAt: 1, endAt: 1 })
    .sort({ startAt: 1 })
    .session(session ?? null)
    .lean();
}

/** A unit went out of service: flag every upcoming reservation that depends on it. */
export async function flagUnitUnavailable(unit, { maintenanceId, now, session, message }) {
  const affected = await upcomingReservationsHoldingUnit(unit._id, { now, session });
  for (const reservation of affected) {
    await addFlag(
      reservation._id,
      {
        type: 'unit_unavailable',
        unit: unit._id,
        maintenance: maintenanceId ?? null,
        sourceReservation: null,
        message: message ?? `Unit ${unit.assetCode} is out of service (maintenance)`,
        detectedAt: now,
      },
      session,
    );
  }
  return affected;
}

/**
 * Overdue rental: flag upcoming reservations of the same units whose pickup is
 * within `lookaheadMs` (they may not get their equipment on time).
 */
export async function flagLateReturnRisk(rental, { now, lookaheadMs, session }) {
  const outstanding = (rental.allocations ?? []).filter((a) => a.state === 'checked_out');
  let flagged = 0;
  for (const allocation of outstanding) {
    const atRisk = await upcomingReservationsHoldingUnit(allocation.unit, {
      now,
      session,
      startBefore: new Date(now.getTime() + lookaheadMs),
    });
    for (const reservation of atRisk) {
      if (String(reservation._id) === String(rental._id)) continue;
      const added = await addFlag(
        reservation._id,
        {
          type: 'late_return_risk',
          unit: allocation.unit,
          sourceReservation: rental._id,
          message: `Unit ${allocation.assetCode} is overdue from ${rental.reference}`,
          detectedAt: now,
        },
        session,
      );
      if (added) flagged += 1;
    }
  }
  return flagged;
}

/**
 * Legacy (Phase 4) bookings could be back-to-back. Flag upcoming reservations
 * whose unit is booked by another reservation ending less than the turnaround
 * buffer before their start. Existing bookings are kept, never invalidated.
 */
export async function flagTurnaroundRisks({ now, bufferMs, horizonMs, session }) {
  if (bufferMs <= 0) return 0;
  const upcoming = await Reservation.find(
    {
      $and: [
        { status: op({ $in: UPCOMING }) },
        blockingFilter(now),
        { startAt: op({ $gt: now, $lte: new Date(now.getTime() + horizonMs) }) },
      ],
    },
    { reference: 1, startAt: 1, allocatedUnits: 1 },
  )
    .limit(500)
    .session(session ?? null)
    .lean();

  let flagged = 0;
  for (const reservation of upcoming) {
    const tight = await Reservation.find(
      {
        $and: [
          { _id: op({ $ne: reservation._id }) },
          { allocatedUnits: op({ $in: reservation.allocatedUnits }) },
          blockingFilter(now),
          {
            endAt: op({
              $gt: new Date(reservation.startAt.getTime() - bufferMs),
              $lte: reservation.startAt,
            }),
          },
        ],
      },
      { reference: 1, allocatedUnits: 1 },
    )
      .session(session ?? null)
      .lean();
    for (const previous of tight) {
      const shared = previous.allocatedUnits.filter((u) =>
        reservation.allocatedUnits.some((v) => String(v) === String(u)),
      );
      for (const unit of shared) {
        const added = await addFlag(
          reservation._id,
          {
            type: 'turnaround_risk',
            unit,
            sourceReservation: previous._id,
            message: `Less than ${Math.round(bufferMs / 60000)} min after ${previous.reference} returns`,
            detectedAt: now,
          },
          session,
        );
        if (added) flagged += 1;
      }
    }
  }
  return flagged;
}

/**
 * Resolves the open flags of one reservation whose conflict is gone. Mutates
 * `doc` (a Mongoose document) — the caller saves it.
 *
 * - reservation closed (cancelled/rejected/expired, or already checked out
 *   for unit flags) → resolved
 * - the flagged unit is no longer allocated (reassigned) → resolved
 * - unit_unavailable: the unit is back in service → resolved
 * - late_return_risk: the late unit has been returned → resolved
 * - turnaround_risk: the earlier booking now ends at least `buffer` before → resolved
 */
export async function refreshAttention(doc, { now, session, bufferMs = 0 }) {
  const open = (doc.attention ?? []).filter((flag) => !flag.resolvedAt);
  if (open.length === 0) return 0;
  const closed = ['cancelled', 'rejected', 'expired', 'completed'].includes(doc.status);
  let resolved = 0;

  for (const flag of open) {
    let resolution = null;
    const stillAllocated = (doc.allocatedUnits ?? []).some((u) => String(u) === String(flag.unit));
    if (closed) resolution = `Reservation ${doc.status}`;
    else if (flag.type === 'missed_pickup') {
      if (!['confirmed', 'preparing', 'ready_for_pickup'].includes(doc.status)) {
        resolution = 'Picked up';
      }
    } else if (flag.type === 'overdue_escalation') {
      // Reservation-level: open while any unit is still out past the end.
      const out = (doc.allocations ?? []).some((a) => a.state === 'checked_out');
      if (!out || doc.endAt > now) resolution = out ? 'Rental extended' : 'Units back or declared lost';
    } else if (!stillAllocated) resolution = 'Unit no longer allocated (reassigned)';
    else if (flag.type === 'substitution_needed') {
      const unit = await EquipmentUnit.findById(flag.unit, { status: 1, physicalState: 1 })
        .session(session ?? null)
        .lean();
      if (unit?.status === 'available' && unit.physicalState === 'in_stock') {
        resolution = 'Unit available again';
      }
    }
    else if (flag.type === 'unit_unavailable') {
      const unit = await EquipmentUnit.findById(flag.unit, { status: 1 })
        .session(session ?? null)
        .lean();
      if (unit?.status === 'available') resolution = 'Unit back in service';
    } else if (flag.type === 'late_return_risk') {
      const unit = await EquipmentUnit.findById(flag.unit, {
        physicalState: 1,
        custodyReservation: 1,
      })
        .session(session ?? null)
        .lean();
      // Back in the shop (custody ends only after inspection) or with someone else.
      if (
        unit &&
        (unit.physicalState !== 'checked_out' ||
          String(unit.custodyReservation ?? '') !== String(flag.sourceReservation))
      ) {
        resolution = 'Late unit returned';
      }
    } else if (flag.type === 'turnaround_risk') {
      const previous = await Reservation.findById(flag.sourceReservation, {
        endAt: 1,
        status: 1,
        allocatedUnits: 1,
      })
        .session(session ?? null)
        .lean();
      const stillTight =
        previous &&
        !['cancelled', 'rejected', 'expired', 'completed'].includes(previous.status) &&
        previous.allocatedUnits.some((u) => String(u) === String(flag.unit)) &&
        previous.endAt.getTime() > doc.startAt.getTime() - bufferMs;
      if (!stillTight) resolution = 'Turnaround gap is sufficient';
    }
    if (resolution) {
      flag.resolvedAt = now;
      flag.resolution = resolution;
      resolved += 1;
    }
  }
  return resolved;
}

/** Refreshes every reservation with an open flag about `unitId` (e.g. after it returns to service). */
export async function refreshAttentionForUnit(unitId, { now, session, bufferMs = 0 }) {
  const docs = await Reservation.find({
    attention: op({ $elemMatch: { unit: toId(unitId), resolvedAt: null } }),
  }).session(session ?? null);
  for (const doc of docs) {
    if (await refreshAttention(doc, { now, session, bufferMs })) await doc.save({ session });
  }
  return docs.length;
}

export const openAttentionFilter = () => ({
  attention: op({ $elemMatch: { resolvedAt: null } }),
});
