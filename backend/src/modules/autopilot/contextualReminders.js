import { op } from '../../utils/query.js';
import { recordEvent } from '../automation/events.js';
import { IncomingPayment } from '../payments/incomingPayment.model.js';
import { PaymentIntent } from '../payments/paymentIntent.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { getLifecyclePolicy } from './policy.js';

/**
 * Phase 8 — contextual customer reminders, on top of the scheduled pickup / return /
 * payment reminders. Each is sent AT MOST ONCE per subject (deterministic dedupe keys in
 * the event outbox), so nothing loops; delivery goes through the normal planner, which
 * applies consent, channel preferences and quiet hours.
 *
 *   payment.receipt_missing — the shop received the exact amount but no receipt was
 *                             uploaded yet (the payment cannot be verified without it);
 *   payment.deadline_near   — an online payment window closes within 10 minutes;
 *   review.requested        — a settled rental, once, a few hours after completion.
 *
 * Extension expiry and refund progress are announced by their own lifecycle events.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const emit = (type, reservation, { dedupeKey, data }) =>
  recordEvent(null, {
    type,
    reservation: reservation._id,
    customer: reservation.customer,
    entity: { kind: 'reservation', id: reservation._id },
    actorType: 'system',
    data: { reference: reservation.reference, ...data },
    dedupeKey,
  }).then((created) => (created ? 1 : 0));

async function reservationsById(ids) {
  const rows = await Reservation.find(
    { _id: op({ $in: ids }) },
    { reference: 1, customer: 1, status: 1 },
  ).lean();
  return new Map(rows.map((r) => [String(r._id), r]));
}

/** Where the customer pays: checkout for the booking advance, the rental page otherwise. */
const paymentPathFor = (reservation, intent) =>
  (intent.purpose ?? 'advance') === 'advance'
    ? `/checkout/${reservation.reference}`
    : `/account/reservations/${reservation.reference}`;

async function receiptMissing(now) {
  // Open intents without a receipt whose exact amount already arrived (authenticated).
  const intents = await PaymentIntent.find(
    {
      status: 'awaiting_payment',
      'receipts.0': op({ $exists: false }),
      windowOpenedAt: op({ $lte: new Date(now.getTime() - 5 * MINUTE) }),
      expiresAt: op({ $gt: now }),
    },
    { reservation: 1, expectedAmount: 1, windowOpenedAt: 1, expiresAt: 1, purpose: 1 },
  )
    .limit(200)
    .lean();
  if (!intents.length) return 0;
  const byRes = await reservationsById(intents.map((i) => i.reservation));
  let sent = 0;
  for (const intent of intents) {
    const arrived = await IncomingPayment.exists({
      amount: intent.expectedAmount,
      status: 'received',
      'authentication.verified': true,
      transactionAt: op({ $gte: intent.windowOpenedAt, $lt: intent.expiresAt }),
      createdAt: op({ $lte: new Date(now.getTime() - 5 * MINUTE) }),
    });
    const reservation = byRes.get(String(intent.reservation));
    if (!arrived || !reservation) continue;
    sent += await emit('payment.receipt_missing', reservation, {
      dedupeKey: `payment.receipt_missing:${intent._id}`,
      data: {
        amount: intent.expectedAmount,
        purpose: intent.purpose ?? 'advance',
        paymentPath: paymentPathFor(reservation, intent),
      },
    });
  }
  return sent;
}

async function deadlineNear(now) {
  const intents = await PaymentIntent.find(
    {
      status: 'awaiting_payment',
      graceUntil: null,
      expiresAt: op({ $gt: now, $lte: new Date(now.getTime() + 10 * MINUTE) }),
      // Long enough windows only: a 15-minute checkout needs no "10 minutes left" notice.
      windowOpenedAt: op({ $lte: new Date(now.getTime() - 15 * MINUTE) }),
    },
    { reservation: 1, expectedAmount: 1, expiresAt: 1, purpose: 1 },
  )
    .limit(200)
    .lean();
  if (!intents.length) return 0;
  const byRes = await reservationsById(intents.map((i) => i.reservation));
  let sent = 0;
  for (const intent of intents) {
    const reservation = byRes.get(String(intent.reservation));
    if (!reservation) continue;
    sent += await emit('payment.deadline_near', reservation, {
      dedupeKey: `payment.deadline_near:${intent._id}`,
      data: {
        amount: intent.expectedAmount,
        deadline: intent.expiresAt,
        purpose: intent.purpose ?? 'advance',
        paymentPath: paymentPathFor(reservation, intent),
      },
    });
  }
  return sent;
}

async function reviewRequests(now) {
  const docs = await Reservation.find(
    {
      status: 'completed',
      'completion.financialStatus': 'settled',
      'completion.at': op({
        $lte: new Date(now.getTime() - 3 * HOUR),
        $gt: new Date(now.getTime() - 7 * 24 * HOUR),
      }),
    },
    { reference: 1, customer: 1 },
  )
    .limit(200)
    .lean();
  let sent = 0;
  for (const doc of docs) {
    sent += await emit('review.requested', doc, {
      dedupeKey: `review.requested:${doc._id}`,
      data: {},
    });
  }
  return sent;
}

export async function runContextualReminders(now = new Date()) {
  const policy = await getLifecyclePolicy();
  if (policy.paused) return { paused: true };
  return {
    receiptMissing: await receiptMissing(now),
    deadlineNear: await deadlineNear(now),
    reviews: await reviewRequests(now),
  };
}
