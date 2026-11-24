import mongoose from 'mongoose';
import { op } from '../../utils/query.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { Reservation } from './reservation.model.js';

/**
 * Availability engine. The authoritative sources are the EquipmentUnit and
 * Reservation documents — never the cached `equipment.unitCounts`.
 *
 * Rental periods are half-open intervals [startAt, endAt): two periods overlap
 * when existing.startAt < requested.endAt AND existing.endAt > requested.startAt,
 * so a booking ending at 12:00 does not conflict with one starting at 12:00.
 * (Turnaround/inspection buffers are a Phase 5 concern.)
 */

/** Reservations that currently hold their units. Expired holds stop blocking at once. */
export function blockingFilter(now) {
  return {
    $or: [
      { status: 'confirmed' },
      { status: 'pending_confirmation', holdExpiresAt: op({ $gt: now }) },
    ],
  };
}

export function overlapFilter(startAt, endAt) {
  return { startAt: op({ $lt: endAt }), endAt: op({ $gt: startAt }) };
}

const toId = (value) => new mongoose.Types.ObjectId(String(value));

/** Ids (as strings) of `unitIds` held by a blocking reservation overlapping the period. */
export async function busyUnitIds({ unitIds, startAt, endAt, now, session, excludeReservationId }) {
  if (unitIds.length === 0) return new Set();
  const filter = {
    allocatedUnits: op({ $in: unitIds.map(toId) }),
    ...overlapFilter(startAt, endAt),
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
 */
export async function freeUnits({ equipmentId, startAt, endAt, now = new Date(), session }) {
  const units = await EquipmentUnit.find(
    { equipment: toId(equipmentId), status: 'available' },
    { _id: 1, assetCode: 1 },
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
  });
  return units.filter((unit) => !busy.has(String(unit._id)));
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
export async function checkAvailability({ equipment, quantity, startAt, endAt, now = new Date() }) {
  if (!isBookable(equipment)) {
    return { bookable: false, requestedQuantity: quantity, availableQuantity: 0, available: false };
  }
  const free = await freeUnits({ equipmentId: equipment._id, startAt, endAt, now });
  return {
    bookable: true,
    requestedQuantity: quantity,
    availableQuantity: free.length,
    available: free.length >= quantity,
  };
}
