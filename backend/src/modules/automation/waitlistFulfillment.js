import { op } from '../../utils/query.js';
import { ACTIVE_WAITLIST, WaitlistEntry } from './automation.models.js';

/**
 * Called inside the reservation-creation transaction: the customer's active
 * waitlist entries for the same period whose whole demand is covered by the
 * new reservation become `fulfilled` (with its reference). Kept free of
 * reservation-service imports to avoid an import cycle.
 */
export async function fulfillMatchingWaitlist(session, reservation, now = new Date()) {
  const entries = await WaitlistEntry.find({
    customer: reservation.customer,
    status: op({ $in: ACTIVE_WAITLIST }),
    startAt: reservation.startAt,
    endAt: reservation.endAt,
  }).session(session);
  const booked = new Map();
  for (const item of reservation.items) {
    const key = String(item.equipment);
    booked.set(key, (booked.get(key) ?? 0) + item.quantity);
  }
  let fulfilled = 0;
  for (const entry of entries) {
    const covered = entry.demand.every((d) => (booked.get(String(d.equipment)) ?? 0) >= d.quantity);
    if (!covered) continue;
    const result = await WaitlistEntry.updateOne(
      { _id: entry._id, status: entry.status },
      {
        $set: { status: 'fulfilled', fulfilledBy: reservation.reference },
        $push: {
          history: { status: 'fulfilled', at: now, note: `Reserved as ${reservation.reference}` },
        },
      },
      { session },
    );
    fulfilled += result.modifiedCount;
  }
  return fulfilled;
}
