import mongoose from 'mongoose';
import { ExtensionRequest } from '../operations/extensionRequest.model.js';
import { op } from '../../utils/query.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { Reservation } from './reservation.model.js';

/**
 * Availability engine. The authoritative sources are the EquipmentUnit and
 * Reservation documents — never the cached `equipment.unitCounts`.
 *
 * Rental periods are half-open intervals [startAt, endAt): two periods overlap
 * when existing.startAt < requested.endAt AND existing.endAt > requested.startAt.
 *
 * Phase 5 adds an optional turnaround buffer (time for return, inspection and
 * preparation): with buffer B, bookings conflict when
 *   existing.startAt < requested.endAt + B AND existing.endAt + B > requested.startAt.
 * The buffer defaults to 0 so every Phase 4 caller (confirmation re-checks,
 * calendars) keeps its exact behaviour; new bookings, extensions and
 * reassignments pass the configured buffer.
 */

/** Statuses whose allocated units are held on the schedule. */
export const SCHEDULE_HOLDING_STATUSES = Object.freeze([
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
]);

/** Reservations that currently hold their units. Expired holds stop blocking at once. */
export function blockingFilter(now) {
  return {
    $or: [
      { status: op({ $in: SCHEDULE_HOLDING_STATUSES }) },
      { status: 'pending_confirmation', holdExpiresAt: op({ $gt: now }) },
    ],
  };
}

export function overlapFilter(startAt, endAt, bufferMs = 0) {
  return {
    startAt: op({ $lt: new Date(endAt.getTime() + bufferMs) }),
    endAt: op({ $gt: new Date(startAt.getTime() - bufferMs) }),
  };
}

const toId = (value) => new mongoose.Types.ObjectId(String(value));

/** Ids (as strings) of `unitIds` held by a blocking reservation overlapping the period. */
export async function busyUnitIds({
  unitIds,
  startAt,
  endAt,
  now,
  session,
  excludeReservationId,
  bufferMs = 0,
}) {
  if (unitIds.length === 0) return new Set();
  const filter = {
    allocatedUnits: op({ $in: unitIds.map(toId) }),
    ...overlapFilter(startAt, endAt, bufferMs),
    ...blockingFilter(now),
  };
  if (excludeReservationId) filter._id = op({ $ne: toId(excludeReservationId) });

  const rows = await Reservation.find(filter, { allocatedUnits: 1 })
    .session(session ?? null)
    .lean();
  const wanted = new Set(unitIds.map(String));
  const busy = new Set();
  for (const row of rows) {
    for (const unit of row.allocatedUnits) {
      if (wanted.has(String(unit))) busy.add(String(unit));
    }
  }
  // Phase 5: extra time held for a customer paying an extension online (bounded).
  const holdFilter = {
    'hold.units': op({ $in: unitIds.map(toId) }),
    'hold.until': op({ $gt: now }),
    'hold.fromAt': op({ $lt: new Date(endAt.getTime() + bufferMs) }),
    'hold.toAt': op({ $gt: new Date(startAt.getTime() - bufferMs) }),
    open: true,
  };
  if (excludeReservationId) holdFilter.reservation = op({ $ne: toId(excludeReservationId) });
  const holds = await ExtensionRequest.find(holdFilter, { 'hold.units': 1 })
    .session(session ?? null)
    .lean();
  for (const row of holds) {
    for (const unit of row.hold.units ?? []) {
      if (wanted.has(String(unit))) busy.add(String(unit));
    }
  }
  return busy;
}

/**
 * In-service units of an equipment item that are free for the whole period,
 * in deterministic order (asset code, then id). Maintenance and retired units
 * are never candidates.
 *
 * Physical rule: a unit that is not on the shelf (still with a customer —
 * possibly overdue — or awaiting inspection) cannot be booked to START before
 * now + buffer, since nobody knows yet when it will be ready. Later bookings
 * stay possible: a rented unit is expected back.
 */
export async function freeUnits({
  equipmentId,
  startAt,
  endAt,
  now = new Date(),
  session,
  bufferMs = 0,
  excludeReservationId,
  // Waitlist evaluation (see waitlistRiskyUnitIds): stricter than booking.
  waitlistEligibility = false,
}) {
  let units = await EquipmentUnit.find(
    { equipment: toId(equipmentId), status: 'available', physicalState: op({ $ne: 'lost' }) },
    { _id: 1, assetCode: 1, physicalState: 1, custodyReservation: 1 },
  )
    .sort({ assetCode: 1, _id: 1 })
    .session(session ?? null)
    .lean();
  if (waitlistEligibility) {
    const risky = await waitlistRiskyUnitIds(units, now, session);
    units = units.filter((unit) => !risky.has(String(unit._id)));
  }
  const busy = await busyUnitIds({
    unitIds: units.map((u) => u._id),
    startAt,
    endAt,
    now,
    session,
    bufferMs,
    excludeReservationId,
  });
  const physicallyBlockedUntil = now.getTime() + bufferMs;
  return units.filter(
    (unit) =>
      !busy.has(String(unit._id)) &&
      !(
        (unit.physicalState ?? 'in_stock') !== 'in_stock' &&
        startAt.getTime() < physicallyBlockedUntil
      ),
  );
}

/**
 * Units that must NOT trigger a waitlist notice even when the date-specific
 * schedule says they are free for the requested period:
 *
 * - awaiting inspection: returned but not yet known to be fit to rent;
 * - with a customer whose rental is overdue (its return time has passed):
 *   nobody knows when it will be back;
 * - involved in an unresolved "needs attention" flag (damage, maintenance
 *   conflict, missed pickup …) on a reservation that still holds units.
 *
 * Maintenance and retired units are never candidates at all (status filter).
 * A unit that is out on an on-time rental IS eligible for a later period, as
 * it would be for a normal booking (turnaround buffer included).
 */
export async function waitlistRiskyUnitIds(units, now = new Date(), session = null) {
  const risky = new Set();
  const custodyIds = [];
  for (const unit of units) {
    if (unit.physicalState === 'awaiting_inspection') risky.add(String(unit._id));
    else if (unit.physicalState === 'checked_out' && unit.custodyReservation) {
      custodyIds.push(unit.custodyReservation);
    }
  }
  if (custodyIds.length) {
    const custody = await Reservation.find(
      { _id: op({ $in: custodyIds }) },
      { endAt: 1, status: 1 },
    )
      .session(session ?? null)
      .lean();
    const overdue = new Set(
      custody
        .filter((r) => r.status === 'overdue' || r.endAt.getTime() <= now.getTime())
        .map((r) => String(r._id)),
    );
    for (const unit of units) {
      if (unit.custodyReservation && overdue.has(String(unit.custodyReservation))) {
        risky.add(String(unit._id));
      }
    }
  }
  const ids = units.map((u) => u._id);
  if (ids.length) {
    const flagged = await Reservation.find(
      {
        status: op({ $in: [...SCHEDULE_HOLDING_STATUSES, 'awaiting_inspection'] }),
        attention: op({ $elemMatch: { unit: { $in: ids }, resolvedAt: null } }),
      },
      { attention: 1 },
    )
      .session(session ?? null)
      .lean();
    for (const doc of flagged) {
      for (const flag of doc.attention ?? []) {
        if (!flag.resolvedAt && flag.unit) risky.add(String(flag.unit));
      }
    }
  }
  return risky;
}

/**
 * Equipment is bookable only while it and its category are active.
 * `equipment` must have `category` populated.
 */
export function isBookable(equipment) {
  return equipment?.status === 'active' && equipment.category?.status === 'active';
}

/**
 * Aggregate availability for one equipment item — safe to show customers
 * (no unit ids, no other customers' bookings).
 */
export async function checkAvailability({
  equipment,
  quantity,
  startAt,
  endAt,
  now = new Date(),
  bufferMs = 0,
}) {
  if (!isBookable(equipment)) {
    return { bookable: false, requestedQuantity: quantity, availableQuantity: 0, available: false };
  }
  const free = await freeUnits({ equipmentId: equipment._id, startAt, endAt, now, bufferMs });
  return {
    bookable: true,
    requestedQuantity: quantity,
    availableQuantity: free.length,
    available: free.length >= quantity,
  };
}

/**
 * Daily customer calendar (Batch A) for one equipment item or one package, for a
 * requested quantity — the same rules as a booking: blocking reservations (expired holds
 * ignored), the turnaround buffer on both sides of every booking, only in-service units,
 * and the physical rule above (a unit that is not on the shelf cannot start before
 * now + buffer). Times before `now` are never bookable, so today only counts its future.
 *
 * `demand` lists what ONE set needs: `[{ equipment: id, perSet }]` — `[{ id, 1 }]` for an
 * equipment item, the components for a package. For each business day (Asia/Karachi):
 *   available    every component has ≥ perSet × quantity units free for the whole day
 *   limited      not available all day, but enough units are free for part of the day
 *   unavailable  not enough units free at any time that day
 *   past         the day is over
 * plus `availableSets`: complete sets free for the whole day. Aggregates only — no unit
 * ids, bookings or customers. Informational: a booking re-checks everything when it is
 * submitted and again when it is confirmed.
 *
 * Two queries regardless of the number of components (bounded to one month).
 */
export async function dailyAvailability({
  demand,
  days,
  dayBounds,
  quantity,
  now = new Date(),
  bufferMs = 0,
}) {
  const rangeStart = new Date(dayBounds(days[0])[0]);
  const rangeEnd = new Date(dayBounds(days.at(-1))[1]);
  const equipmentIds = [...new Set(demand.map((d) => String(d.equipment)))];
  const units = equipmentIds.length
    ? await EquipmentUnit.find(
        {
          equipment: op({ $in: equipmentIds.map(toId) }),
          status: 'available',
          physicalState: op({ $ne: 'lost' }),
        },
        { _id: 1, equipment: 1, physicalState: 1 },
      ).lean()
    : [];
  const bookings = units.length
    ? await Reservation.find(
        {
          allocatedUnits: op({ $in: units.map((u) => u._id) }),
          ...overlapFilter(rangeStart, rangeEnd, bufferMs),
          ...blockingFilter(now),
        },
        { allocatedUnits: 1, startAt: 1, endAt: 1 },
      ).lean()
    : [];

  // Busy intervals per unit, widened by the turnaround buffer.
  const busy = new Map(units.map((u) => [String(u._id), []]));
  for (const unit of units) {
    if ((unit.physicalState ?? 'in_stock') !== 'in_stock') {
      busy.get(String(unit._id)).push([-Infinity, now.getTime() + bufferMs]);
    }
  }
  for (const booking of bookings) {
    for (const unit of booking.allocatedUnits) {
      busy
        .get(String(unit))
        ?.push([booking.startAt.getTime() - bufferMs, booking.endAt.getTime() + bufferMs]);
    }
  }
  const unitsByEquipment = new Map(equipmentIds.map((id) => [id, []]));
  for (const unit of units) unitsByEquipment.get(String(unit.equipment)).push(String(unit._id));

  /** [free all window, free some of window] unit counts for one equipment item. */
  function counts(equipmentId, from, to) {
    let whole = 0;
    let some = 0;
    for (const unitId of unitsByEquipment.get(String(equipmentId)) ?? []) {
      const overlapping = busy
        .get(unitId)
        .filter(([s, e]) => s < to && e > from)
        .map(([s, e]) => [Math.max(s, from), Math.min(e, to)])
        .sort((a, b) => a[0] - b[0]);
      if (overlapping.length === 0) {
        whole += 1;
        some += 1;
        continue;
      }
      let cursor = from;
      let gap = false;
      for (const [s, e] of overlapping) {
        if (s > cursor) gap = true;
        cursor = Math.max(cursor, e);
      }
      if (gap || cursor < to) some += 1;
    }
    return [whole, some];
  }

  return days.map((date) => {
    const [dayStart, dayEnd] = dayBounds(date);
    const from = Math.max(dayStart, now.getTime());
    if (dayEnd <= from) return { date, status: 'past', availableSets: 0 };
    let allDay = true;
    let partDay = true;
    let sets = Infinity;
    for (const { equipment, perSet } of demand) {
      const [whole, some] = counts(equipment, from, dayEnd);
      const needed = perSet * quantity;
      if (whole < needed) allDay = false;
      if (some < needed) partDay = false;
      sets = Math.min(sets, Math.floor(whole / perSet));
    }
    return {
      date,
      status: allDay ? 'available' : partDay ? 'limited' : 'unavailable',
      availableSets: Number.isFinite(sets) ? sets : 0,
    };
  });
}
