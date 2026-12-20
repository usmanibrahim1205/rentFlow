import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { recordEvent } from '../automation/events.js';
import { Reservation } from '../reservations/reservation.model.js';
import { confirmBookingInSession } from '../reservations/reservations.service.js';
import { IncomingPayment } from './incomingPayment.model.js';
import {
  grantGrace,
  postVerifiedDeposit,
  transitionIncoming,
  transitionIntent,
} from './intents.service.js';
import { PAYABLE_INTENT_STATUSES, PaymentIntent } from './paymentIntent.model.js';
import { expireOnlineIntents, postOnlinePayment, settlementProblems } from './online.service.js';
import { applyPaidExtension, extensionPaymentProblems } from '../autopilot/extensions.js';
import { normalizeInstitution, normalizeName } from './receiptExtraction.js';

/**
 * Phase 5 — deterministic payment matching and automatic booking confirmation.
 *
 * Authoritative evidence is the authenticated NayaPay email (IncomingPayment, status
 * `received`). The customer's receipt (Gemini reading) only CORROBORATES it, and the
 * customer's own corrections are never used. A booking is confirmed only when every
 * rule below holds; any doubt sends the payment (and, where identified, the booking's
 * payment) to manual review with reason codes. Nothing here guesses or fuzzy-matches.
 *
 * Confirmation is one transaction: claim the incoming payment, confirm the payment
 * intent, confirm the reservation (live hold, units in service, no clash), post the
 * advance as a refundable deposit, and record the outbox event that issues the receipt
 * document and notifies the shop. Any failure rolls all of it back. Every write is
 * conditional (status + revision), so concurrent matchers, retries and duplicate
 * emails resolve to exactly one confirmation; the losers re-read and see it done.
 */

const MINUTE = 60_000;
// NayaPay prints the transaction time to the minute: the real instant may be up to 59 s later.
const TIME_PRECISION_MS = MINUTE;
const RECEIPT_TIME_TOLERANCE_MS = 10 * MINUTE;
const STALE_READING_MS = 3 * MINUTE;
// How long after a retryable failure the sweep waits before reading again, and how long
// such a failure may hold a payment back from review at most.
export const FAILED_READING_RETRY_MS = MINUTE;
export const FAILED_READING_HOLD_MS = 10 * MINUTE;
const CANDIDATE_LOOKBACK_MS = 6 * 60 * MINUTE;
const MAX_MATCH_ERRORS = 10;
const RECOVERY_WINDOW_MS = 7 * 24 * 60 * MINUTE;
export const GRACE_LOOKAHEAD_MS = 3 * MINUTE;

const floorMinute = (date) => new Date(Math.floor(new Date(date).getTime() / MINUTE) * MINUTE);
const same = (a, b) => a != null && b != null && String(a) === String(b);

// ---- receipt evidence ------------------------------------------------------------------

const READING = new Set(['pending', 'queued']);
/** A reading that may still produce evidence (in progress, or a retryable failure). */
function stillReading(receipt, now) {
  const x = receipt.extraction;
  if (!x) return true;
  if (READING.has(x.status)) return now - new Date(x.startedAt ?? 0) < STALE_READING_MS * 10;
  // A failed reading that can be retried (Gemini timeout, rate limit) is retried by the
  // sweep; it holds the decision only briefly, so verified money never waits unseen.
  return (
    x.status === 'failed' &&
    x.retryable === true &&
    now - new Date(x.completedAt ?? x.startedAt ?? 0) < FAILED_READING_HOLD_MS
  );
}

/** Problems of one completed receipt reading against the email. Empty = corroborates. */
export function receiptProblems(receipt, incoming, intent) {
  const x = receipt.extraction;
  const n = x?.normalized ?? {};
  const problems = [];
  if (x?.documentKind !== 'payment_receipt') return ['receipt_not_a_payment_receipt'];
  if (n.amount == null) problems.push('receipt_amount_missing');
  else if (n.amount !== intent.expectedAmount) problems.push('receipt_amount_mismatch');
  if (n.currency && n.currency !== 'PKR') problems.push('receipt_currency_mismatch');
  const senderEmail = normalizeName(incoming.senderAccountTitle);
  if (!senderEmail || !n.senderAccountTitle) problems.push('sender_title_missing');
  else if (senderEmail !== normalizeName(n.senderAccountTitle))
    problems.push('sender_title_mismatch');
  if (!incoming.sourceInstitution || !n.sourceInstitution) problems.push('institution_missing');
  else if (normalizeInstitution(incoming.sourceInstitution) !== n.sourceInstitution)
    problems.push('institution_mismatch');
  if (!n.transactionAt) problems.push('receipt_time_missing');
  else if (
    incoming.transactionAt &&
    Math.abs(new Date(n.transactionAt) - incoming.transactionAt) > RECEIPT_TIME_TOLERANCE_MS
  )
    problems.push('receipt_time_mismatch');
  if (['failed', 'pending'].includes(n.transactionStatus))
    problems.push('receipt_status_not_successful');
  if (x.comparison?.receiverTitle === 'mismatch') problems.push('receipt_payee_mismatch');
  if (x.comparison?.receiverAccount === 'mismatch') problems.push('receipt_account_mismatch');
  if (x.comparison?.discrepancies?.includes('sender_txn_id_reused'))
    problems.push('duplicate_receipt_evidence');
  return problems;
}

/**
 * The receipt verdict for a pair: `corroborated` (one completed reading agrees on
 * every point, and no other completed reading contradicts it), `wait` (nothing usable
 * yet, but a reading is in progress or no receipt was uploaded) or `review`.
 */
export function receiptVerdict(incoming, intent, now) {
  const receipts = intent.receipts ?? [];
  if (!receipts.length) return { verdict: 'wait', reasons: ['waiting_for_receipt'] };
  const completed = receipts.filter((r) => r.extraction?.status === 'completed');
  const checked = completed.map((r) => ({ r, problems: receiptProblems(r, incoming, intent) }));
  const good = checked.filter((c) => c.problems.length === 0);
  const contradicting = checked.filter((c) =>
    c.problems.some((p) => /mismatch|duplicate|not_successful|not_a_payment/.test(p)),
  );
  if (good.length && contradicting.length)
    return { verdict: 'review', reasons: ['conflicting_receipts'] };
  if (good.length) return { verdict: 'corroborated', receiptId: good[0].r._id, reasons: [] };
  if (receipts.some((r) => stillReading(r, now)))
    return { verdict: 'wait', reasons: ['receipt_reading_pending'] };
  if (!checked.length) return { verdict: 'review', reasons: ['receipt_unreadable'] };
  return { verdict: 'review', reasons: [...new Set(checked.flatMap((c) => c.problems))] };
}

// ---- the decision ------------------------------------------------------------------------

/**
 * Decides one (incoming payment, payment intent) pair. Pure: the caller supplies
 * fresh documents. Returns { action: confirm | wait | review | skip, reasons,
 * reviewIntent (whether the booking's payment goes to review too), receiptId }.
 */
export function evaluatePair({ incoming, intent, now, competing = 0 }) {
  const review = (reasons, reviewIntent = true) => ({ action: 'review', reasons, reviewIntent });
  if (incoming.status !== 'received') return { action: 'skip', reasons: [incoming.status] };
  if (!incoming.authentication?.verified) return review(['authentication_unverified'], false);
  const fee = incoming.evidence?.normalized?.serviceFee;
  if (fee) return review(['service_fee_charged'], false);
  if (incoming.currency && incoming.currency !== 'PKR') return review(['currency_mismatch'], false);
  if (!incoming.transactionAt) return review(['transaction_time_missing'], false);

  if (intent.status === 'confirmed') {
    return same(intent.incomingPayment, incoming._id)
      ? { action: 'skip', reasons: ['already_confirmed'] }
      : review(['booking_already_paid'], false);
  }
  if (intent.bookingClosed || ['expired', 'cancelled', 'closed'].includes(intent.status))
    return review(['booking_closed'], false);
  if (intent.status === 'needs_review') return review(['booking_under_review'], false);
  if (incoming.amount !== intent.expectedAmount) return review(['amount_mismatch'], false);

  const reasons = [];
  const at = incoming.transactionAt.getTime();
  if (at < floorMinute(intent.windowOpenedAt).getTime()) reasons.push('paid_before_window');
  else if (at < intent.windowOpenedAt.getTime()) reasons.push('payment_opening_minute_ambiguous');
  else if (at >= intent.expiresAt.getTime()) reasons.push('paid_after_window');
  else if (at + TIME_PRECISION_MS > intent.expiresAt.getTime())
    reasons.push('payment_time_ambiguous');
  if (competing > 0) reasons.push('multiple_payments');
  const payee = normalizeName(intent.payee?.title);
  const destination = normalizeName(incoming.destinationAccountTitle);
  if (!destination) reasons.push('payee_title_missing');
  else if (!payee || destination !== payee) reasons.push('payee_mismatch');
  if (reasons.length) return review(reasons);

  const receipts = receiptVerdict(incoming, intent, now);
  if (receipts.verdict === 'wait') return { action: 'wait', reasons: receipts.reasons };
  if (receipts.verdict === 'review') return review(receipts.reasons);
  return { action: 'confirm', reasons: [], receiptId: receipts.receiptId };
}

/** Grace (one time, ≤ 15 min): verification is genuinely pending, nothing is known wrong. */
export function graceEligibility(intent, now, { lookaheadMs = GRACE_LOOKAHEAD_MS } = {}) {
  if (intent.status !== 'verifying' || intent.graceGrantedAt || intent.bookingClosed)
    return { eligible: false, reason: 'not_verifying' };
  // Reopened by the shop after a review: the problem is known, not pending.
  if (intent.reviewReasons?.length || intent.correctionRequests?.length)
    return { eligible: false, reason: 'under_review' };
  if (!intent.receiptSubmittedAt || intent.receiptSubmittedAt >= intent.expiresAt)
    return { eligible: false, reason: 'receipt_after_expiry' };
  const left = intent.expiresAt - now;
  if (left <= 0) return { eligible: false, reason: 'expired' };
  if (left > lookaheadMs) return { eligible: false, reason: 'not_due' };
  for (const r of intent.receipts ?? []) {
    const x = r.extraction;
    if (x?.documentKind && x.documentKind !== 'payment_receipt')
      return { eligible: false, reason: 'not_a_receipt' };
    const c = x?.comparison;
    if (!c) continue;
    if (['underpaid', 'overpaid'].includes(c.amount))
      return { eligible: false, reason: 'amount_mismatch' };
    if (c.receiverTitle === 'mismatch' || c.receiverAccount === 'mismatch')
      return { eligible: false, reason: 'payee_mismatch' };
    if (c.timing === 'after_window') return { eligible: false, reason: 'paid_after_window' };
    if (c.discrepancies?.includes('sender_txn_id_reused'))
      return { eligible: false, reason: 'duplicate_evidence' };
  }
  return { eligible: true, reason: 'verification_pending' };
}

// ---- persistence of decisions --------------------------------------------------------------

const decisionRecord = (decision, intent, now) => ({
  at: now,
  action: decision.action,
  reasons: decision.reasons,
  intent: intent?._id ?? null,
  reference: intent?.reference ?? null,
  receipt: decision.receiptId ?? null,
});

/** Review: the incoming payment (and, when identified, the booking's payment) waits for a person. */
async function applyReview(session, incoming, intent, decision, now) {
  const record = decisionRecord(decision, intent, now);
  const reason = decision.reasons.join(', ');
  await transitionIncoming(session, incoming._id, {
    to: 'needs_review',
    from: 'received',
    actorType: 'system',
    reason,
    now,
    set: { candidateIntent: intent?._id ?? null, matchDecision: record, lastMatchedAt: now },
  });
  if (intent && decision.reviewIntent && PAYABLE_INTENT_STATUSES.includes(intent.status)) {
    await transitionIntent(session, intent._id, {
      to: 'needs_review',
      actorType: 'system',
      reason,
      now,
      set: { matchDecision: record, reviewReasons: decision.reasons },
    });
  }
  return { result: 'review', reasons: decision.reasons };
}

/** Waiting (no state change): remembers what it waits for, for the audit trail. */
async function applyWait(incoming, intent, decision, now) {
  await IncomingPayment.updateOne(
    { _id: incoming._id, status: 'received' },
    {
      $set: {
        candidateIntent: intent?._id ?? null,
        matchDecision: decisionRecord(decision, intent, now),
        lastMatchedAt: now,
      },
      $inc: { matchAttempts: 1 },
    },
  );
  return { result: 'wait', reasons: decision.reasons };
}

/**
 * Phase 2: verified money for a later online payment (balance / extension). Same
 * evidence bar as the advance (authenticated email + corroborating receipt, unique
 * amount, payee, window); what is owed is re-checked so nothing is ever over-credited.
 */
async function confirmOnline(session, incoming, intent, decision, now) {
  const reservation = await Reservation.findById(intent.reservation).session(session);
  const problems = !reservation
    ? ['booking_closed']
    : !same(reservation.customer, intent.customer)
      ? ['customer_mismatch']
      : await settlementProblems(session, reservation, intent);
  if (intent.purpose === 'extension' && !problems.length) {
    problems.push(...(await extensionPaymentProblems(session, reservation, intent, now)));
  }
  if (problems.length) {
    return applyReview(session, incoming, intent, { action: 'review', reasons: problems }, now);
  }
  const record = decisionRecord(decision, intent, now);
  const matched = await transitionIncoming(session, incoming._id, {
    to: 'matched',
    from: 'received',
    actorType: 'system',
    reason: `Matched to ${reservation.reference} (${intent.purpose})`,
    now,
    set: {
      intent: intent._id,
      reservation: reservation._id,
      candidateIntent: intent._id,
      matchDecision: record,
      lastMatchedAt: now,
    },
  });
  const confirmedIntent = await transitionIntent(session, intent._id, {
    to: 'confirmed',
    from: 'verifying',
    actorType: 'system',
    reason: 'Payment verified',
    now,
    set: { incomingPayment: matched._id, confirmedAt: now, matchDecision: record, reviewReasons: [] },
  });
  // An accepted extension is applied first, so its charge exists before it is paid.
  if (intent.purpose === 'extension') {
    await applyPaidExtension(session, reservation, confirmedIntent, now);
  }
  const [entry] = await postOnlinePayment(session, reservation, {
    intent: confirmedIntent,
    incoming: matched,
    now,
  });
  await PaymentIntent.updateOne(
    { _id: intent._id, status: 'confirmed' },
    { $set: { ledgerEntry: entry?._id ?? null } },
    { session },
  );
  return { result: 'confirmed', reference: reservation.reference, ledgerEntry: entry?._id ?? null };
}

/** The single atomic confirmation. Runs only inside runTransaction. */
async function confirm(session, incoming, intent, decision, now) {
  if (intent.purpose && intent.purpose !== 'advance') {
    return confirmOnline(session, incoming, intent, decision, now);
  }
  const reservation = await Reservation.findById(intent.reservation).session(session);
  if (
    !reservation ||
    reservation.status !== 'pending_confirmation' ||
    !(reservation.holdExpiresAt > now) ||
    !same(reservation.customer, intent.customer) ||
    !same(reservation.payment?.intent, intent._id)
  ) {
    const reasons = [
      reservation?.status === 'pending_confirmation' ? 'hold_expired' : 'booking_closed',
    ];
    return applyReview(
      session,
      incoming,
      intent,
      { action: 'review', reasons, reviewIntent: false },
      now,
    );
  }
  const record = decisionRecord(decision, intent, now);
  const matched = await transitionIncoming(session, incoming._id, {
    to: 'matched',
    from: 'received',
    actorType: 'system',
    reason: `Matched to ${reservation.reference}`,
    now,
    set: {
      intent: intent._id,
      reservation: reservation._id,
      candidateIntent: intent._id,
      matchDecision: record,
      lastMatchedAt: now,
    },
  });
  const confirmedIntent = await transitionIntent(session, intent._id, {
    to: 'confirmed',
    from: 'verifying',
    actorType: 'system',
    reason: 'Payment verified',
    now,
    set: {
      incomingPayment: matched._id,
      confirmedAt: now,
      matchDecision: record,
      reviewReasons: [],
    },
  });
  // Confirmation re-checks the live hold, units in service and clashes; refusal rolls back.
  const confirmed = await confirmBookingInSession(session, reservation._id, {
    via: 'payment',
    intentId: intent._id,
    now,
  });
  const entry = await postVerifiedDeposit(session, confirmed, {
    intent: confirmedIntent,
    incoming: matched,
  });
  await PaymentIntent.updateOne(
    { _id: intent._id, status: 'confirmed' },
    { $set: { ledgerEntry: entry._id } },
    { session },
  );
  // Outbox: issues the deposit receipt document and tells the shop (exactly once per payment).
  await recordEvent(session, {
    type: 'payment.verified',
    reservation: confirmed._id,
    customer: confirmed.customer,
    entity: { kind: 'reservation', id: confirmed._id },
    actorType: 'system',
    data: { reference: confirmed.reference, amount: matched.amount, method: 'nayapay' },
    dedupeKey: `payment.verified:${matched._id}`,
  });
  return { result: 'confirmed', reference: confirmed.reference, ledgerEntry: entry._id };
}

// ---- candidate search ---------------------------------------------------------------------

async function candidateIntents(incoming, session) {
  const at = incoming.transactionAt ?? incoming.receivedAt;
  const intents = await PaymentIntent.find({
    expectedAmount: incoming.amount,
    windowOpenedAt: op({
      $gte: new Date(at - CANDIDATE_LOOKBACK_MS),
      $lte: new Date(at.getTime() + 5 * MINUTE),
    }),
  })
    .sort({ windowOpenedAt: -1 })
    .session(session);
  const containing = intents.filter(
    (i) => at >= floorMinute(i.windowOpenedAt) && at < (i.graceUntil ?? i.expiresAt),
  );
  if (containing.length) return containing;
  return intents.slice(0, 1); // a late payment is evaluated against the latest window (→ review)
}

async function competingPayments(incoming, intent, session) {
  return IncomingPayment.countDocuments({
    _id: op({ $ne: incoming._id }),
    amount: intent.expectedAmount,
    status: op({ $in: ['received', 'needs_review'] }),
    'authentication.verified': true,
    transactionAt: op({
      $gte: floorMinute(intent.windowOpenedAt),
      $lt: intent.graceUntil ?? intent.expiresAt,
    }),
  }).session(session);
}

// ---- public service --------------------------------------------------------------------------

/**
 * `matchIncoming` / `matchIntent` are safe to call any number of times, from any
 * process, in any order (email first or receipt first): each evaluates fresh state
 * inside a transaction and changes nothing when nothing is decided.
 */
export function createPaymentMatcher({ settings, receipts = null, logger = console } = {}) {
  async function matchIncoming(incomingId, { now = new Date() } = {}) {
    let waiting = null;
    const outcome = await runTransaction(async (session) => {
      waiting = null;
      const incoming = await IncomingPayment.findById(incomingId).session(session);
      if (!incoming || incoming.status !== 'received') return { result: 'skip' };
      const candidates = await candidateIntents(incoming, session);
      if (candidates.length === 0) {
        const decision = {
          action: 'review',
          reasons: ['no_matching_booking'],
          reviewIntent: false,
        };
        return applyReview(session, incoming, null, decision, now);
      }
      if (candidates.length > 1) {
        const decision = {
          action: 'review',
          reasons: ['multiple_candidates'],
          reviewIntent: false,
        };
        return applyReview(session, incoming, null, decision, now);
      }
      const intent = candidates[0];
      const competing = await competingPayments(incoming, intent, session);
      const decision = evaluatePair({ incoming, intent, now, competing });
      if (decision.action === 'skip') return { result: 'skip', reasons: decision.reasons };
      if (decision.action === 'wait') {
        waiting = { incoming, intent, decision };
        return { result: 'wait', reasons: decision.reasons };
      }
      if (decision.action === 'review')
        return applyReview(session, incoming, intent, decision, now);
      if (settings?.autoConfirmPaused) {
        waiting = {
          incoming,
          intent,
          decision: { action: 'wait', reasons: ['automatic_confirmation_paused'] },
        };
        return { result: 'wait', reasons: waiting.decision.reasons };
      }
      return confirm(session, incoming, intent, decision, now);
    });
    // Recorded outside the transaction: a wait changes no state, only the audit note.
    if (waiting) await applyWait(waiting.incoming, waiting.intent, waiting.decision, now);
    return outcome;
  }

  /** Receipt side (receipt-first, or a reading just completed): tries the payments it could match. */
  async function matchIntent(intentId, { now = new Date() } = {}) {
    const intent = await PaymentIntent.findById(intentId).lean();
    if (!intent) return [];
    const ids = await IncomingPayment.find(
      {
        status: 'received',
        amount: intent.expectedAmount,
        $or: [
          { transactionAt: op({ $gte: new Date(intent.windowOpenedAt - CANDIDATE_LOOKBACK_MS) }) },
          { transactionAt: null },
        ],
      },
      { _id: 1 },
    )
      .sort({ transactionAt: 1 })
      .limit(5)
      .lean();
    const results = [];
    for (const { _id } of ids) results.push(await matchIncoming(_id, { now }));
    return results;
  }

  /** Fire-and-forget trigger used after ingestion / extraction commits (errors only logged). */
  function trigger(kind, id) {
    const run = kind === 'incoming' ? matchIncoming(id) : matchIntent(id);
    return run.catch((error) =>
      logger.error(`[payments] matching ${kind} ${id} failed: ${error?.message}`),
    );
  }

  /** Grants the one-time grace to receipts whose verification is genuinely pending. */
  async function grantDueGrace({ now = new Date() } = {}) {
    if (!(settings?.graceMinutes > 0)) return 0;
    const due = await PaymentIntent.find({
      status: 'verifying',
      graceGrantedAt: null,
      bookingClosed: op({ $ne: true }),
      expiresAt: op({ $gt: now, $lte: new Date(now.getTime() + GRACE_LOOKAHEAD_MS) }),
    }).limit(100);
    let granted = 0;
    for (const intent of due) {
      if (!graceEligibility(intent, now).eligible) continue;
      try {
        await runTransaction((session) => grantGrace(session, intent._id, { settings, now }));
        granted += 1;
      } catch (error) {
        if (!(error instanceof ApiError)) throw error; // refused: state changed meanwhile
      }
    }
    return granted;
  }

  /**
   * Recovery (bounded, idempotent): re-reads interrupted receipt readings, re-evaluates
   * every payment still `received`, and grants due grace. A restart therefore never
   * strands a payment: a decision is reached once its booking is matched or closed.
   */
  async function sweep({ now = new Date(), limit = 100 } = {}) {
    const report = {
      grace: await grantDueGrace({ now }),
      expiredOnline: await expireOnlineIntents({ settings, now }),
      matched: 0,
      reviewed: 0,
      waiting: 0,
      readings: 0,
    };
    const reader = typeof receipts === 'function' ? receipts() : receipts;
    if (reader) {
      const open = await PaymentIntent.find(
        { status: 'verifying', 'receipts.0': op({ $exists: true }) },
        { receipts: 1, customer: 1 },
      ).limit(limit);
      for (const intent of open) {
        for (const r of intent.receipts) {
          const x = r.extraction;
          const stale =
            !x ||
            (READING.has(x.status) && now - new Date(x.startedAt ?? 0) > STALE_READING_MS) ||
            (x.status === 'failed' &&
              x.retryable === true &&
              now - new Date(x.completedAt ?? 0) > FAILED_READING_RETRY_MS);
          if (!stale) continue;
          report.readings += 1;
          await reader.extract({ _id: intent.customer }, intent._id, r._id).catch(() => {});
        }
      }
    }
    const pending = await IncomingPayment.find(
      { status: 'received', createdAt: op({ $gte: new Date(now - RECOVERY_WINDOW_MS) }) },
      { _id: 1, matchErrors: 1 },
    )
      .sort({ lastMatchedAt: 1 })
      .limit(limit)
      .lean();
    for (const { _id, matchErrors } of pending) {
      try {
        const { result } = await matchIncoming(_id, { now });
        if (result === 'confirmed') report.matched += 1;
        else if (result === 'review') report.reviewed += 1;
        else if (result === 'wait') report.waiting += 1;
      } catch (error) {
        logger.error(`[payments] recovery of ${_id} failed: ${error?.message}`);
        // Bounded: a payment that keeps failing goes to a person instead of retrying forever.
        if (matchErrors + 1 >= MAX_MATCH_ERRORS) {
          await runTransaction(async (session) => {
            const incoming = await IncomingPayment.findById(_id).session(session);
            if (incoming?.status !== 'received') return;
            await applyReview(
              session,
              incoming,
              null,
              { action: 'review', reasons: ['matching_failed'] },
              now,
            );
          }).catch(() => {});
        } else {
          await IncomingPayment.updateOne({ _id }, { $inc: { matchErrors: 1 } });
        }
      }
    }
    return report;
  }

  return { matchIncoming, matchIntent, trigger, grantDueGrace, sweep };
}

/** Runs the matcher's recovery sweep every `intervalMs` (and once at start); overlaps skipped. */
export function startPaymentSweeper(matcher, { intervalMs, logger = console }) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const r = await matcher.sweep();
      if (r.matched || r.reviewed || r.grace) logger.log(`[payments] sweep ${JSON.stringify(r)}`);
    } catch (error) {
      logger.error(`[payments] sweep failed: ${error.message}`);
    } finally {
      running = false;
    }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
