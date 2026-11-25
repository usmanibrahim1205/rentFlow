import mongoose from 'mongoose';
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
  // Waitlist evaluation: only units physically on the shelf count (a unit
  // that is out or awaiting inspection is not yet 'available again').
  requireInStock = false,
}) {
  const units = await EquipmentUnit.find(
    {
      equipment: toId(equipmentId),
      status: 'available',
      ...(requireInStock && { physicalState: op({ $in: ['in_stock', null] }) }),
    },
    { _id: 1, assetCode: 1, physicalState: 1 },
  )
    .sort({ assetCode: 1, _id: 1 })
    .session(session ?? null)
    .lean();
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
