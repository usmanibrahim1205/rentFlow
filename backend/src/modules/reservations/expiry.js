import { runTransaction } from '../../config/transactions.js';
import { op } from '../../utils/query.js';
import { reservationEvent } from '../automation/events.js';
import { closeIntentForBooking } from '../payments/intents.service.js';
import { Reservation } from './reservation.model.js';

/**
 * Marks pending reservations whose hold has passed as `expired`.
 *
 * Correctness never depends on this sweep: availability already ignores
 * pending reservations with `holdExpiresAt <= now`, and confirmation refuses
 * them. The sweep only records the final status and history entry.
 *
 * Idempotent and restart-safe: each update is conditional on the reservation
 * still being pending with an elapsed hold, so running it twice (or on two
 * servers) changes nothing the second time, and it can never overwrite a
 * reservation that was confirmed just before its hold ran out.
 */
export async function expireStaleHolds({ now = new Date(), batchSize = 200 } = {}) {
  const stale = await Reservation.find(
    { status: 'pending_confirmation', holdExpiresAt: op({ $lte: now }) },
    { _id: 1 },
  )
    .sort({ holdExpiresAt: 1 })
    .limit(batchSize)
    .lean();

  let expired = 0;
  for (const { _id } of stale) {
    // The status change and its automation event commit together.
    expired += await runTransaction(async (session) => {
      const updated = await Reservation.findOneAndUpdate(
        { _id, status: 'pending_confirmation', holdExpiresAt: op({ $lte: now }) },
        {
          $set: { status: 'expired', statusReason: 'Not confirmed before the hold expired' },
          $push: {
            statusHistory: {
              from: 'pending_confirmation',
              to: 'expired',
              at: now,
              actorType: 'system',
              actor: null,
              reason: 'Hold expired',
            },
          },
        },
        { session, returnDocument: 'after' },
      );
      if (!updated) return 0;
      // A prepaid booking's open payment intent expires with it (a late payment then
      // goes to reconciliation; the booking is never revived).
      await closeIntentForBooking(session, updated, 'expired', { actorType: 'system', now });
      await reservationEvent(session, 'reservation.expired', updated, { actorType: 'system' });
      return 1;
    });
  }
  return expired;
}

/**
 * Runs the sweep every `intervalMs` (and once at start). Overlapping runs are
 * skipped; errors are logged and the next tick tries again.
 */
export function startExpirySweeper({ intervalMs, logger = console }) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const count = await expireStaleHolds();
      if (count > 0) logger.log(`Expired ${count} reservation hold(s).`);
    } catch (error) {
      logger.error(`Reservation expiry sweep failed: ${error.message}`);
    } finally {
      running = false;
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
