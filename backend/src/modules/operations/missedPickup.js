import { runTransaction } from '../../config/transactions.js';
import { op } from '../../utils/query.js';
import { recordEvent } from '../automation/events.js';
import { getAutomationSettings } from '../automation/settings.js';
import { Reservation } from '../reservations/reservation.model.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const PRE_CHECKOUT = ['confirmed', 'preparing', 'ready_for_pickup'];

/**
 * Missed pickup: still not checked out `missedPickupMinutes` after the start.
 * The reservation gets a "needs attention" flag and a `rental.missed_pickup`
 * event (vendors are alerted from it) — nothing is cancelled and no no-show
 * fee is charged.
 *
 * This is business state, so it runs in RentFlow's operations sweep (automation
 * Phase 1) and never depends on n8n or any automation scheduler being up. The
 * flag and the event are written in one transaction, conditional on no open
 * flag, so concurrent sweeps on several servers flag a reservation once.
 */
export async function flagMissedPickups({ now = new Date() } = {}) {
  const { reminders: r } = await getAutomationSettings();
  if (!r.missedPickupAlerts) return 0;
  const after = r.missedPickupMinutes * MINUTE;
  const docs = await Reservation.find(
    {
      status: op({ $in: PRE_CHECKOUT }),
      startAt: op({
        $lte: new Date(now.getTime() - after),
        $gt: new Date(now.getTime() - after - 24 * HOUR),
      }),
    },
    { reference: 1, customer: 1, startAt: 1, attention: 1 },
  ).lean();
  let count = 0;
  for (const doc of docs) {
    const dedupeKey = `missed_pickup:${doc._id}:${doc.startAt.toISOString()}`;
    count += await runTransaction(async (session) => {
      const flagged = await Reservation.updateOne(
        {
          _id: doc._id,
          status: op({ $in: PRE_CHECKOUT }),
          attention: op({ $not: { $elemMatch: { type: 'missed_pickup', resolvedAt: null } } }),
        },
        {
          $push: {
            attention: {
              type: 'missed_pickup',
              unit: null,
              message: `Not picked up ${r.missedPickupMinutes} min after the booked start`,
              detectedAt: now,
            },
          },
          $inc: { __v: 1 },
        },
        { session },
      );
      if (flagged.modifiedCount === 0) return 0;
      await recordEvent(session, {
        type: 'rental.missed_pickup',
        reservation: doc._id,
        customer: doc.customer,
        entity: { kind: 'reservation', id: doc._id },
        actorType: 'system',
        data: { reference: doc.reference },
        dedupeKey,
      });
      return 1;
    });
  }
  return count;
}
