import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { recordEvent } from '../automation/events.js';
import { Reservation } from '../reservations/reservation.model.js';
import { transitionInSession } from '../reservations/reservations.service.js';

/**
 * Phase 5 — monitoring beyond the existing overdue / missed-pickup flags.
 *
 * Overdue escalation: a rental still out `overdueEscalationHours` after its return time
 * gets ONE `overdue_escalation` flag and a `rental.overdue_escalated` event (shop alert +
 * one firmer customer notice). It resolves itself when everything is back or the rental
 * is extended. Nothing is charged here beyond the existing late-fee policy, and nothing is
 * ever declared lost automatically (staff-only, loss.service.js).
 *
 * No-show cancellation exists but is OFF unless the shop enables it in the lifecycle
 * policy: then a booking flagged as a missed pickup and still not collected
 * `cancelAfterMinutes` after its start is cancelled (system actor). No fee is invented;
 * any deposit held becomes a refund task through settlement.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const OUT = ['overdue', 'partially_returned', 'active'];
const PRE_CHECKOUT = ['confirmed', 'preparing', 'ready_for_pickup'];

export async function escalateOverdue({ now = new Date(), policy, limit = 200 }) {
  const hours = policy.monitoring.overdueEscalationHours;
  if (!(hours > 0)) return 0;
  const docs = await Reservation.find(
    {
      status: op({ $in: OUT }),
      endAt: op({ $lte: new Date(now.getTime() - hours * HOUR) }),
      allocations: op({ $elemMatch: { state: 'checked_out' } }),
      attention: op({ $not: { $elemMatch: { type: 'overdue_escalation', resolvedAt: null } } }),
    },
    { _id: 1, reference: 1, customer: 1, endAt: 1 },
  )
    .limit(limit)
    .lean();
  let count = 0;
  for (const doc of docs) {
    count += await runTransaction(async (session) => {
      const flagged = await Reservation.updateOne(
        {
          _id: doc._id,
          status: op({ $in: OUT }),
          endAt: doc.endAt,
          attention: op({ $not: { $elemMatch: { type: 'overdue_escalation', resolvedAt: null } } }),
        },
        {
          $push: {
            attention: {
              type: 'overdue_escalation',
              unit: null,
              message: `Still not returned ${hours} h after the return time — contact the customer`,
              detectedAt: now,
            },
          },
          $inc: { __v: 1 },
        },
        { session },
      );
      if (flagged.modifiedCount === 0) return 0;
      await recordEvent(session, {
        type: 'rental.overdue_escalated',
        reservation: doc._id,
        customer: doc.customer,
        entity: { kind: 'reservation', id: doc._id },
        actorType: 'system',
        data: { reference: doc.reference, endAt: doc.endAt, hours },
        dedupeKey: `rental.overdue_escalated:${doc._id}:${doc.endAt.toISOString()}`,
      });
      return 1;
    });
  }
  return count;
}

export async function cancelNoShows({ now = new Date(), policy, limit = 50 }) {
  const rule = policy.noShow;
  if (!rule.autoCancel || !(rule.cancelAfterMinutes > 0)) return 0;
  const docs = await Reservation.find(
    {
      status: op({ $in: PRE_CHECKOUT }),
      startAt: op({ $lte: new Date(now.getTime() - rule.cancelAfterMinutes * MINUTE) }),
      attention: op({ $elemMatch: { type: 'missed_pickup', resolvedAt: null } }),
    },
    { _id: 1 },
  )
    .limit(limit)
    .lean();
  let count = 0;
  for (const { _id } of docs) {
    try {
      await runTransaction(async (session) => {
        const reason = `Not collected within ${rule.cancelAfterMinutes} minutes of the booked start (shop no-show policy)`;
        // The customer is told through the usual cancellation notice (reason included).
        await transitionInSession(
          session,
          { _id, status: op({ $in: PRE_CHECKOUT }) },
          {
            to: 'cancelled',
            actorType: 'system',
            reason,
            now,
            set: { 'automation.noShowCancelledAt': now },
          },
        );
      });
      count += 1;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    }
  }
  return count;
}
