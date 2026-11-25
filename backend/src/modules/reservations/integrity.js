import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { blockingFilter } from './availability.js';
import { Reservation } from './reservation.model.js';
import { affectedReservation } from './serializers.js';

const toIds = (values) => values.map((v) => new mongoose.Types.ObjectId(String(v)));

/**
 * Reservations that still hold equipment or units now or in the future
 * (confirmed, or pending with a live hold, and not yet ended). Inventory
 * changes that would invalidate them are refused until they are resolved.
 * Always read from the database — never from cached counts.
 */
export async function activeReservationsFor(
  { equipmentIds = [], unitIds = [] },
  { session, now = new Date(), limit = 20 } = {},
) {
  const targets = [];
  if (equipmentIds.length) targets.push({ 'items.equipment': op({ $in: toIds(equipmentIds) }) });
  if (unitIds.length) targets.push({ allocatedUnits: op({ $in: toIds(unitIds) }) });
  if (targets.length === 0) return [];

  return Reservation.find(
    {
      $and: [
        { $or: targets },
        blockingFilter(now),
        // Not ended yet — or a rental whose units are still out (overdue).
        {
          $or: [
            { endAt: op({ $gt: now }) },
            { status: op({ $in: ['active', 'overdue', 'partially_returned'] }) },
          ],
        },
      ],
    },
    { reference: 1, status: 1, startAt: 1, endAt: 1, holdExpiresAt: 1 },
  )
    .sort({ startAt: 1 })
    .limit(limit)
    .session(session ?? null)
    .lean();
}

/** 409 listing the reservations that must be resolved first. */
export function blockedByReservations(code, message, reservations) {
  const now = new Date();
  return new ApiError(
    409,
    code,
    message,
    reservations.map((doc) => affectedReservation(doc, now)),
  );
}
