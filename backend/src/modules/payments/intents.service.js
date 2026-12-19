import { randomInt } from 'node:crypto';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import {
  bumpUnits,
  financialSummary,
  persist,
  postEntry,
  writeConflict,
} from '../operations/common.js';
import { LedgerEntry } from '../operations/ledger.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { IncomingPayment, INCOMING_TRANSITIONS } from './incomingPayment.model.js';
import { advanceTerms } from './payment.config.js';
import {
  INTENT_TRANSITIONS,
  PAYABLE_INTENT_STATUSES,
  PaymentIntent,
} from './paymentIntent.model.js';
import { isDuplicateKey, normalizeTxnId, senderTxnKey, transitionRecord } from './audit.js';

/**
 * Payment Foundations — building blocks only. Every function runs inside the
 * CALLER's transaction (`session`), so a later phase can combine them with the
 * reservation confirmation into one atomic unit of work. A concurrent change
 * surfaces as a write conflict, which makes runTransaction retry everything.
 */

const MINUTE = 60 * 1000;
const TERMINAL = new Set(['confirmed', 'closed', 'expired', 'cancelled']);

/** Effective end of the payment window (base, or the single grace extension). */
export const paymentDeadline = (intent) => intent.graceUntil ?? intent.expiresAt;

// ---- audited status changes ------------------------------------------------------

/**
 * Changes an intent's status. Leaving the open states starts the cooldown of its
 * payable amount (the lock stays until `amountLockReleaseAt`); expiry and
 * cancellation mark the booking closed so no later review can confirm it.
 */
export async function transitionIntent(session, id, options, settings) {
  const { to, now = new Date() } = options;
  const cooldownMs = (settings?.amountCooldownMinutes ?? 1440) * MINUTE;
  const updated = await transitionRecord(PaymentIntent, INTENT_TRANSITIONS, session, id, {
    ...options,
    now,
    guard(current) {
      if (to === 'confirmed' && current.bookingClosed) {
        throw new ApiError(
          409,
          'BOOKING_CLOSED',
          'This booking expired or was cancelled and cannot be confirmed from a late payment',
        );
      }
      options.guard?.(current, now);
    },
    set: (current) => ({
      ...(typeof options.set === 'function' ? options.set(current) : options.set),
      ...(TERMINAL.has(to) &&
        current.amountLockReleaseAt == null && {
          amountLockReleaseAt: new Date(now.getTime() + cooldownMs),
        }),
      ...(['expired', 'cancelled'].includes(to) && { bookingClosed: true }),
    }),
  });
  await mirrorIntentStatus(session, updated);
  return updated;
}

/**
 * Keeps `reservation.payment.status` equal to its intent's status, in the same
 * transaction, so vendor lists, counts and queues filter on payment stage without
 * a join. Writing the reservation also serialises against its confirmation/expiry.
 */
export async function mirrorIntentStatus(session, intent) {
  await Reservation.updateOne(
    { _id: intent.reservation, 'payment.intent': intent._id },
    { $set: { 'payment.status': intent.status } },
    { session },
  );
}

export function transitionIncoming(session, id, options) {
  return transitionRecord(IncomingPayment, INCOMING_TRANSITIONS, session, id, options);
}

// ---- unique payable amounts ------------------------------------------------------

/** Frees quarantined amounts whose cooldown ended (optionally only `amounts`). */
export async function releaseStaleAmountLocks(session, now = new Date(), amounts = null) {
  const filter = {
    amountLock: amounts ? op({ $in: amounts }) : op({ $type: 'number' }),
    amountLockReleaseAt: op({ $lte: now }),
  };
  const result = await PaymentIntent.updateMany(
    filter,
    { $unset: { amountLock: 1 }, $set: { amountLockReleaseAt: null } },
    { session },
  );
  return result.modifiedCount;
}

/**
 * Opens the advance-payment window of a pending prepaid booking: picks a payable
 * amount no other open (or cooling-down) intent uses, records the intent and
 * attaches it to the reservation, whose hold becomes the payment window.
 *
 * Exhaustion (every amount for this deposit in use) is a clean 409
 * PAYMENT_AMOUNTS_EXHAUSTED: nothing is written and the hold is unchanged.
 * Two bookings racing for the same amount cannot both win: the unique
 * `amountLock` index turns the loser into a write conflict and it retries with
 * a fresh snapshot, picking another amount.
 */
export async function createPaymentIntent(
  session,
  reservationId,
  { settings, actorType = 'customer', actor = null, now = new Date() },
) {
  if (!settings.payee?.title || !settings.payee?.account) {
    throw new ApiError(503, 'PAYEE_NOT_CONFIGURED', 'Online payment is not set up yet');
  }
  const reservation = await Reservation.findById(reservationId).session(session);
  if (!reservation) throw ApiError.notFound('Reservation not found');
  if (reservation.payment?.intent) {
    const existing = await PaymentIntent.findById(reservation.payment.intent).session(session);
    if (existing) return { intent: existing, replayed: true };
  }
  if (reservation.status !== 'pending_confirmation' || !(reservation.holdExpiresAt > now)) {
    throw new ApiError(409, 'BOOKING_NOT_PAYABLE', 'This booking can no longer be paid for');
  }
  const terms = advanceTerms(reservation.pricing.depositTotal, settings);
  if (!terms.advanceRequired) {
    throw new ApiError(409, 'NO_ADVANCE_REQUIRED', 'This booking needs no advance payment');
  }
  if (terms.capacity === 0) {
    throw new ApiError(
      409,
      'PAYMENT_AMOUNTS_EXHAUSTED',
      'A unique payable amount cannot be assigned to this deposit',
    );
  }

  const candidates = [];
  for (let topUp = terms.topUpMin; topUp <= terms.topUpMax; topUp += 1) {
    candidates.push(terms.baseAdvance + topUp);
  }
  await releaseStaleAmountLocks(session, now, candidates);
  const taken = new Set(
    (
      await PaymentIntent.find({ amountLock: op({ $in: candidates }) }, { amountLock: 1 })
        .session(session)
        .lean()
    ).map((d) => d.amountLock),
  );
  const free = candidates.filter((amount) => !taken.has(amount));
  if (free.length === 0) {
    throw new ApiError(
      409,
      'PAYMENT_AMOUNTS_EXHAUSTED',
      'Many bookings are being paid for right now. Please try again in a few minutes.',
    );
  }
  const expectedAmount = free[randomInt(free.length)];
  const expiresAt = new Date(now.getTime() + settings.holdMinutes * MINUTE);

  let intent;
  try {
    [intent] = await PaymentIntent.create(
      [
        {
          reservation: reservation._id,
          customer: reservation.customer,
          depositRequired: terms.depositRequired,
          baseAdvance: terms.baseAdvance,
          topUp: expectedAmount - terms.baseAdvance,
          expectedAmount,
          amountLock: expectedAmount,
          payee: { ...settings.payee },
          windowOpenedAt: now,
          expiresAt,
          status: 'awaiting_payment',
          history: [{ from: null, to: 'awaiting_payment', at: now, actorType, actor, reason: '' }],
          createdBy: { actorType, actor },
        },
      ],
      { session },
    );
  } catch (error) {
    // Amount taken (or intent created) by a concurrent transaction: retry fresh.
    if (isDuplicateKey(error)) throw writeConflict('Payable amount taken');
    throw error;
  }

  const updated = await Reservation.findOneAndUpdate(
    {
      _id: reservation._id,
      status: 'pending_confirmation',
      holdExpiresAt: op({ $gt: now }),
      payment: null,
    },
    {
      $set: {
        holdExpiresAt: expiresAt,
        payment: {
          mode: 'prepaid',
          intent: intent._id,
          status: 'awaiting_payment',
          depositRequired: terms.depositRequired,
          advanceRequired: expectedAmount,
        },
      },
    },
    { session, returnDocument: 'after' },
  );
  if (!updated) throw writeConflict('Reservation changed');
  // The hold moved: serialise against concurrent allocations of the same units.
  await bumpUnits(updated.allocatedUnits, session);
  return { intent, reservation: updated, replayed: false };
}

// ---- receipt evidence ------------------------------------------------------------

/**
 * Records a customer's receipt (already stored privately) on a payable intent.
 * Duplicates are refused across ALL intents by image hash, sender-side
 * transaction id (per institution) and NayaPay transaction id — a re-encoded
 * screenshot of a used receipt is still caught by its identifiers. The first
 * receipt moves the intent to `verifying`.
 */
export async function attachReceipt(session, intentId, { receipt, actor, now = new Date() }) {
  const intent = await PaymentIntent.findById(intentId).session(session);
  if (!intent) throw ApiError.notFound('Payment not found');
  if (String(intent.customer) !== String(actor)) throw ApiError.notFound('Payment not found');
  if (!PAYABLE_INTENT_STATUSES.includes(intent.status) || paymentDeadline(intent) <= now) {
    throw new ApiError(
      409,
      'PAYMENT_WINDOW_CLOSED',
      'The payment window for this booking has closed',
    );
  }
  const entry = {
    storageKey: receipt.storageKey,
    contentType: receipt.contentType,
    size: receipt.size,
    sha256: String(receipt.sha256 ?? '').toLowerCase(),
    sourceInstitution: receipt.sourceInstitution ?? null,
    senderTxnId: normalizeTxnId(receipt.senderTxnId),
    senderTxnKey: senderTxnKey(receipt.sourceInstitution, receipt.senderTxnId),
    providerTxnId: normalizeTxnId(receipt.providerTxnId),
    submittedAt: now,
    submittedBy: actor,
  };
  const same = intent.receipts.find((r) => r.sha256 === entry.sha256);
  if (same) return { intent, receipt: same, replayed: true };
  const reused = intent.receipts.some(
    (r) =>
      (entry.senderTxnKey && r.senderTxnKey === entry.senderTxnKey) ||
      (entry.providerTxnId && r.providerTxnId === entry.providerTxnId),
  );
  if (reused) throw duplicateReceipt();

  const firstReceipt = intent.status === 'awaiting_payment';
  const updated = await PaymentIntent.findOneAndUpdate(
    { _id: intent._id, status: intent.status, revision: intent.revision },
    {
      $push: {
        receipts: entry,
        history: {
          from: intent.status,
          to: firstReceipt ? 'verifying' : intent.status,
          event: 'receipt_added',
          at: now,
          actorType: 'customer',
          actor,
        },
      },
      $set: {
        ...(firstReceipt && { status: 'verifying' }),
        ...(!intent.receiptSubmittedAt && { receiptSubmittedAt: now }),
      },
      $inc: { revision: 1 },
    },
    { session, returnDocument: 'after' },
  ).catch((error) => {
    // Only the receipt indexes can collide here: the evidence is already used elsewhere.
    if (isDuplicateKey(error)) throw duplicateReceipt();
    throw error;
  });
  if (!updated) throw writeConflict('Payment changed');
  if (firstReceipt) await mirrorIntentStatus(session, updated);
  return { intent: updated, receipt: updated.receipts.at(-1), replayed: false };
}

const duplicateReceipt = () =>
  new ApiError(409, 'DUPLICATE_RECEIPT', 'This receipt has already been submitted for a payment');

// ---- the single grace extension --------------------------------------------------

/**
 * Extends the payment window ONCE by the configured grace (≤ 15 min), only while
 * verification is genuinely pending: the intent is `verifying`, its first
 * receipt arrived before the base expiry, the base window has not passed yet,
 * and no grace was granted before. The reservation hold moves with it in the
 * same transaction (and its units are touched), so availability and the
 * payment window never disagree. Repeats are refused by the conditional update.
 */
export async function grantGrace(session, intentId, { settings, now = new Date() }) {
  if (!(settings.graceMinutes > 0)) {
    throw new ApiError(409, 'GRACE_NOT_ALLOWED', 'No grace period is configured');
  }
  const intent = await PaymentIntent.findById(intentId).session(session);
  if (!intent) throw ApiError.notFound('Payment not found');
  const eligible =
    intent.status === 'verifying' &&
    !intent.graceGrantedAt &&
    intent.receiptSubmittedAt &&
    intent.receiptSubmittedAt < intent.expiresAt &&
    now < intent.expiresAt;
  if (!eligible) {
    throw new ApiError(409, 'GRACE_NOT_ALLOWED', 'This payment is not eligible for more time');
  }
  const graceUntil = new Date(intent.expiresAt.getTime() + settings.graceMinutes * MINUTE);

  const updated = await PaymentIntent.findOneAndUpdate(
    { _id: intent._id, status: 'verifying', revision: intent.revision, graceGrantedAt: null },
    {
      $set: { graceUntil, graceGrantedAt: now },
      $inc: { revision: 1 },
      $push: {
        history: {
          from: 'verifying',
          to: 'verifying',
          event: 'grace_granted',
          at: now,
          actorType: 'system',
          reason: `Verification pending: hold extended by ${settings.graceMinutes} min`,
        },
      },
    },
    { session, returnDocument: 'after' },
  );
  if (!updated) throw writeConflict('Payment changed');

  const reservation = await Reservation.findOneAndUpdate(
    {
      _id: intent.reservation,
      status: 'pending_confirmation',
      holdExpiresAt: intent.expiresAt, // exactly the base window: never extended before
      'payment.intent': intent._id,
    },
    { $set: { holdExpiresAt: graceUntil, 'payment.graceGrantedAt': now } },
    { session, returnDocument: 'after' },
  );
  if (!reservation) {
    throw new ApiError(409, 'GRACE_NOT_ALLOWED', 'This booking is no longer waiting for payment');
  }
  await bumpUnits(reservation.allocatedUnits, session);
  return { intent: updated, reservation };
}

// ---- booking closed without confirmation ------------------------------------------

/**
 * Called when a prepaid booking is rejected, cancelled or expires: its payable
 * intent closes (cancelled / expired). An intent already under review keeps its
 * status but is marked `bookingClosed`, so reconciliation can never confirm it.
 */
export async function closeIntentForBooking(
  session,
  reservation,
  to,
  { actorType, actor = null, now },
) {
  const intentId = reservation.payment?.intent;
  if (!intentId) return null;
  const intent = await PaymentIntent.findById(intentId).session(session);
  if (!intent) return null;
  const actorKind = ['customer', 'vendor', 'system'].includes(actorType) ? actorType : 'system';
  if (PAYABLE_INTENT_STATUSES.includes(intent.status)) {
    return transitionIntent(session, intent._id, {
      to: to === 'expired' ? 'expired' : 'cancelled',
      actorType: actorKind,
      actor,
      reason: `Booking ${to}`,
      now,
    });
  }
  if (intent.status === 'needs_review' && !intent.bookingClosed) {
    const updated = await PaymentIntent.findOneAndUpdate(
      { _id: intent._id, revision: intent.revision },
      {
        $set: { bookingClosed: true },
        $inc: { revision: 1 },
        $push: {
          history: {
            from: 'needs_review',
            to: 'needs_review',
            event: 'booking_closed',
            at: now,
            actorType: actorKind,
            actor,
            reason: `Booking ${to}`,
          },
        },
      },
      { session, returnDocument: 'after' },
    );
    if (!updated) throw writeConflict('Payment changed');
    return updated;
  }
  return intent;
}

// ---- provider-reported money ------------------------------------------------------

/**
 * Records one incoming payment reported by an authenticated provider email.
 * Idempotent: the same Gmail message, NayaPay transaction or sender-side
 * transaction is stored once; a replay returns the stored record.
 */
export async function recordIncomingPayment(session, input, { now = new Date() } = {}) {
  const doc = {
    gmailMessageId: input.gmailMessageId ? String(input.gmailMessageId).trim() : null,
    providerTxnId: normalizeTxnId(input.providerTxnId),
    sourceInstitution: input.sourceInstitution ?? null,
    senderTxnId: normalizeTxnId(input.senderTxnId),
    senderTxnKey: senderTxnKey(input.sourceInstitution, input.senderTxnId),
    amount: input.amount,
    receivedAt: input.receivedAt,
    senderAccountTitle: input.senderAccountTitle ?? '',
    senderAccountMasked: input.senderAccountMasked ?? '',
    transactionAt: input.transactionAt ?? null,
    channel: input.channel ?? null,
    destinationAccountTitle: input.destinationAccountTitle ?? '',
    destinationAccountMasked: input.destinationAccountMasked ?? '',
    evidence: input.evidence ?? null,
    email: input.email ?? null,
    authentication: input.authentication,
    contentDigest: input.contentDigest ?? null,
  };
  // Incomplete or uncertain payments are kept for the vendor, never auto-matched.
  const status = input.status === 'needs_review' ? 'needs_review' : 'received';
  if (!doc.gmailMessageId && !doc.providerTxnId) {
    throw ApiError.validation([
      {
        location: 'body',
        path: 'providerTxnId',
        message: 'A message or transaction id is required',
      },
    ]);
  }
  const keys = [
    doc.gmailMessageId && { gmailMessageId: doc.gmailMessageId },
    doc.providerTxnId && { provider: 'nayapay', providerTxnId: doc.providerTxnId },
    doc.senderTxnKey && { senderTxnKey: doc.senderTxnKey },
  ].filter(Boolean);
  const existing = await IncomingPayment.findOne({ $or: keys }).session(session);
  if (existing) return { incoming: existing, replayed: true };
  try {
    const [incoming] = await IncomingPayment.create(
      [
        {
          ...doc,
          status,
          statusReason: status === 'needs_review' ? (input.statusReason ?? '') : '',
          history: [
            {
              from: null,
              to: status,
              at: now,
              actorType: 'integration',
              reason: input.statusReason,
            },
          ],
        },
      ],
      { session },
    );
    return { incoming, replayed: false };
  } catch (error) {
    // A concurrent ingest of the same email/transaction: retry and replay it.
    if (isDuplicateKey(error)) throw writeConflict('Incoming payment recorded concurrently');
    throw error;
  }
}

// ---- refundable deposit accounting -------------------------------------------------

/**
 * Posts verified advance money as a refundable deposit (`deposit_collected`,
 * never a charge or revenue), linked to its intent and provider payment.
 * Never exceeds the deposit still required. Deterministic idempotency key and
 * the global (incomingPayment, type) unique index mean one provider payment is
 * credited at most once, on any reservation.
 */
export async function postVerifiedDeposit(
  session,
  reservation,
  { intent, incoming, actorType = 'system', actor = null, minimumAmount = null },
) {
  if (String(intent.reservation) !== String(reservation._id)) {
    throw new ApiError(409, 'PAYMENT_MISMATCH', 'This payment belongs to another booking');
  }
  if (String(incoming.intent) !== String(intent._id) || incoming.status !== 'matched') {
    throw new ApiError(
      409,
      'PAYMENT_NOT_MATCHED',
      'The incoming payment is not matched to this booking',
    );
  }
  // Automatic matching: exactly the unique amount. Manual reconciliation (a person checked
  // the money): at least the required advance, never more than the deposit (below).
  if (
    minimumAmount == null
      ? incoming.amount !== intent.expectedAmount
      : incoming.amount < minimumAmount
  ) {
    throw new ApiError(
      409,
      'AMOUNT_MISMATCH',
      minimumAmount == null
        ? 'The amount received differs from the amount due'
        : `The amount received is below the required advance of Rs ${minimumAmount}`,
    );
  }
  if (!incoming.authentication?.verified) {
    throw new ApiError(409, 'PAYMENT_UNVERIFIED', 'This payment was not verified by NayaPay');
  }
  const posted = await LedgerEntry.exists({
    incomingPayment: incoming._id,
    type: 'deposit_collected',
  }).session(session);
  if (posted) throw alreadyPosted();
  const summary = await financialSummary(reservation, session);
  const remaining = summary.depositRequired - summary.totals.deposit_collected;
  if (incoming.amount > remaining) {
    throw new ApiError(409, 'DEPOSIT_LIMIT', 'The payment exceeds the deposit still required');
  }
  let entry;
  try {
    entry = await postEntry(session, reservation, {
      type: 'deposit_collected',
      amount: incoming.amount,
      method: 'nayapay',
      reference: incoming.providerTxnId ?? '',
      reason: 'Advance security deposit (refundable)',
      paymentIntent: intent._id,
      incomingPayment: incoming._id,
      actorType,
      actor,
      idempotencyKey: `payment:${incoming._id}`,
    });
  } catch (error) {
    if (isDuplicateKey(error)) {
      throw alreadyPosted();
    }
    throw error;
  }
  await persist(reservation, session);
  return entry;
}

const alreadyPosted = () =>
  new ApiError(409, 'PAYMENT_ALREADY_POSTED', 'This payment has already been credited');
