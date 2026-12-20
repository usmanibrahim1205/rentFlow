import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { containsAny, op } from '../../utils/query.js';
import { recordEvent, reservationEvent } from '../automation/events.js';
import {
  assertNoCardData,
  financialSummary,
  persist,
  postEntry,
  toId,
} from '../operations/common.js';
import { refreshFinancialStatus } from '../operations/settlementState.js';
import { payableComponents } from './online.service.js';

const BALANCE_STATUSES = [
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
  'awaiting_inspection',
  'completed',
];
import { LedgerEntry } from '../operations/ledger.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { paymentStage } from '../reservations/paymentStage.js';
import {
  confirmBookingInSession,
  transitionInSession,
} from '../reservations/reservations.service.js';
import { isDuplicateKey, normalizeTxnId } from './audit.js';
import { IncomingPayment, IGNORE_KINDS } from './incomingPayment.model.js';
import {
  mirrorIntentStatus,
  paymentDeadline,
  postVerifiedDeposit,
  transitionIncoming,
  transitionIntent,
} from './intents.service.js';
import { receiptProblems } from './matching.service.js';
import { advanceTerms } from './payment.config.js';
import { PaymentEmail } from './paymentEmail.model.js';
import { PaymentIntent } from './paymentIntent.model.js';
import { normalizeInstitution, normalizeName } from './receiptExtraction.js';
import { sha256Of, validateReceipt } from './receiptFiles.js';

/**
 * Phase 6 — vendor payment reconciliation.
 *
 * A "case" is money that actually arrived (an IncomingPayment from an authenticated
 * NayaPay email). Customer receipts, Gemini readings and the customer's own corrections
 * are shown NEXT TO it as evidence, never as proof: every action that confirms a booking
 * or posts money requires that verified incoming payment. Each action:
 *  - needs an explicit reason from the vendor, recorded in the audit history;
 *  - runs in ONE transaction with conditional (status + revision) writes, reusing the
 *    confirmation primitive (live hold, units in service, no clash) and the append-only
 *    ledger (refundable deposit, never revenue) with its duplicate-payment indexes;
 *  - is idempotent: repeating it after success returns the same result (`replayed`).
 * Nothing is deleted: set-aside payments keep their record and history.
 */

const MINUTE = 60_000;
/** A payment under review whose booking hold ends within this window is flagged to the shop. */
export const HOLD_WARNING_MINUTES = 15;
const OPEN_CASE_STATUSES = ['received', 'needs_review'];

/**
 * Warning for a payment still waiting for a decision while its booking's hold runs out.
 * Holds are never extended automatically: once it ends, only a refund or a replacement
 * booking (fresh availability check) remains.
 */
export function holdWarning(incoming, reservation, now = new Date()) {
  if (!OPEN_CASE_STATUSES.includes(incoming.status)) return null;
  if (reservation?.status !== 'pending_confirmation' || !reservation.holdExpiresAt) return null;
  const left = new Date(reservation.holdExpiresAt) - now;
  if (left <= 0 || left > HOLD_WARNING_MINUTES * MINUTE) return null;
  return { endsAt: reservation.holdExpiresAt, minutesLeft: Math.max(1, Math.round(left / MINUTE)) };
}
const MAX_CORRECTION_REQUESTS = 3;

// ---- reason codes → plain words (matching, ingestion and reconciliation) ----------------

export const REASON_LABELS = Object.freeze({
  authentication_unverified: 'The NayaPay email could not be authenticated',
  authentication_fail: 'The NayaPay email failed authentication',
  authentication_uncertain: 'The NayaPay email could not be fully authenticated',
  service_fee_charged: 'NayaPay deducted a service fee',
  currency_mismatch: 'Not paid in PKR',
  currency_unsupported: 'Not paid in PKR',
  transaction_time_missing: 'The email does not show the transaction time',
  booking_already_paid: 'The booking was already paid (possible double payment)',
  booking_closed: 'The booking had expired or was cancelled',
  booking_under_review: "The booking's payment was already under review",
  amount_mismatch: 'The amount differs from the amount due',
  paid_before_window: "Paid before the booking's payment window opened",
  payment_opening_minute_ambiguous: 'The transfer time overlaps the opening of the payment window',
  paid_after_window: 'Paid after the payment window closed',
  payment_time_ambiguous: "Paid in the payment window's last minute",
  automatic_confirmation_paused: 'Automatic booking confirmation is paused',
  multiple_payments: 'More than one payment of this amount arrived',
  payee_title_missing: 'The email does not show who received the money',
  payee_mismatch: 'Paid to a different account name',
  waiting_for_receipt: 'Waiting for the customer to upload a receipt',
  receipt_reading_pending: 'The receipt is still being read',
  receipt_unreadable: 'The receipt could not be read',
  receipt_not_a_payment_receipt: 'The upload is not a payment receipt',
  receipt_amount_missing: 'The receipt does not show the amount',
  receipt_amount_mismatch: 'The receipt shows a different amount',
  receipt_currency_mismatch: 'The receipt is not in PKR',
  sender_title_missing: "The sender's name is missing",
  sender_title_mismatch: "The sender's name differs between the email and the receipt",
  institution_missing: 'The sending bank or wallet is missing',
  institution_mismatch: 'The sending bank or wallet differs',
  receipt_time_missing: 'The receipt does not show the time',
  receipt_time_mismatch: 'The receipt time is more than 10 minutes from the transfer',
  receipt_status_not_successful: 'The receipt does not show a successful transfer',
  receipt_payee_mismatch: 'The receipt shows a different recipient',
  receipt_account_mismatch: 'The receipt shows a different recipient account',
  duplicate_receipt_evidence: 'The receipt was already used for another payment',
  conflicting_receipts: "The customer's receipts contradict each other",
  no_matching_booking: 'No booking expects this amount',
  multiple_candidates: 'More than one booking expects this amount',
  hold_expired: "The booking's hold had ended",
  matching_failed: 'Automatic matching kept failing',
  amount_missing: 'The email does not show the amount',
  amount_not_whole: 'The amount is not in whole rupees',
  providerTxnId_missing: 'The email does not show the NayaPay transaction ID',
  body_truncated: 'The email was too long to read completely',
  total_differs_from_amount: 'The total differs from the amount received',
  subject_amount_mismatch: "The subject's amount differs from the body",
  unrecognised_format: 'The email layout was not recognised',
  transaction_id_conflict: 'Another email reported this transaction ID with other details',
  received_date_implausible: 'The email date is implausible',
});

const label = (code) =>
  REASON_LABELS[code] ??
  String(code)
    .replaceAll('_', ' ')
    .replace(/^\w/, (c) => c.toUpperCase());

/** The reason codes of a case: the matcher's decision, or why ingestion set it aside. */
export function reasonCodes(incoming) {
  const decided = incoming.matchDecision?.reasons;
  if (Array.isArray(decided) && decided.length) return decided;
  return String(incoming.statusReason ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => /^[a-z][a-z0-9_]*$/i.test(s));
}

// ---- views ---------------------------------------------------------------------------------

const OPEN = ['received', 'needs_review'];
const LATE = ['paid_after_window', 'payment_time_ambiguous', 'booking_closed', 'hold_expired'];
const DUPLICATE = ['booking_already_paid', 'multiple_payments', 'duplicate_receipt_evidence'];
const AMOUNT = ['amount_mismatch', 'receipt_amount_mismatch', 'service_fee_charged'];
const UNMATCHED = ['no_matching_booking', 'multiple_candidates', 'matching_failed'];
const reasonsIn = (codes) => ({ 'matchDecision.reasons': op({ $in: codes }) });

export const CASE_VIEWS = Object.freeze({
  review: { status: 'needs_review' },
  pending: { status: 'received' },
  unmatched: {
    status: op({ $in: OPEN }),
    intent: null,
    $or: [{ candidateIntent: null }, reasonsIn(UNMATCHED)],
  },
  late: { status: op({ $ne: 'matched' }), ...reasonsIn(LATE) },
  duplicate: {
    $or: [reasonsIn(DUPLICATE), { 'resolution.kind': 'duplicate' }],
  },
  amount: reasonsIn(AMOUNT),
  refunds: { status: op({ $in: ['refund_due', 'refunded'] }) },
  verified: { status: 'matched' },
  ignored: { status: 'ignored' },
  all: {},
});

function categoryOf(incoming, codes) {
  if (incoming.status === 'matched') return 'verified';
  if (incoming.status === 'refund_due') return 'refund_due';
  if (incoming.status === 'refunded') return 'refunded';
  if (incoming.status === 'ignored')
    return incoming.resolution?.kind === 'duplicate' ? 'duplicate' : 'ignored';
  if (incoming.status === 'received') return 'pending';
  if (codes.some((c) => DUPLICATE.includes(c))) return 'duplicate';
  if (codes.some((c) => LATE.includes(c))) return 'late';
  if (codes.some((c) => AMOUNT.includes(c))) return 'incorrect_amount';
  if (!incoming.intent && (!incoming.candidateIntent || codes.some((c) => UNMATCHED.includes(c))))
    return 'unmatched';
  return 'review';
}

const id = (value) => (value ? String(value) : null);

function bookingView(reservation, intent) {
  if (!reservation) return null;
  return {
    id: id(reservation._id),
    reference: reservation.reference,
    status: reservation.status,
    customer: {
      name: reservation.customerSnapshot?.fullName ?? '',
      email: reservation.customerSnapshot?.email ?? '',
    },
    startAt: reservation.startAt,
    endAt: reservation.endAt,
    holdExpiresAt: reservation.status === 'pending_confirmation' ? reservation.holdExpiresAt : null,
    paymentMode: reservation.payment?.mode ?? null,
    paymentStatus: reservation.payment?.status ?? intent?.status ?? null,
    // The same stage the reservations list and detail show (one definition).
    paymentStage: paymentStage(reservation, reservation.status),
    confirmedVia: reservation.payment?.confirmedVia ?? null,
    replacementOf: id(reservation.payment?.replacementOf),
  };
}

function refundView(refund) {
  if (!refund) return null;
  return {
    amount: refund.amount,
    dueAt: refund.dueAt,
    dueReason: refund.dueReason,
    completedAt: refund.completedAt,
    refundedAt: refund.refundedAt,
    method: refund.method,
    reference: refund.reference,
    note: refund.note,
    hasEvidence: Boolean(refund.evidence),
  };
}

export function caseRow(incoming, { intent = null, reservation = null, now = new Date() } = {}) {
  const codes = reasonCodes(incoming);
  return {
    id: id(incoming._id),
    status: incoming.status,
    category: categoryOf(incoming, codes),
    amount: incoming.amount,
    currency: incoming.currency ?? 'PKR',
    sender: {
      name: incoming.senderAccountTitle || null,
      institution: incoming.sourceInstitution ?? null,
      account: incoming.senderAccountMasked || null,
    },
    channel: incoming.channel ?? null,
    providerTxnId: incoming.providerTxnId ?? null,
    transactionAt: incoming.transactionAt ?? null,
    receivedAt: incoming.receivedAt,
    authenticated: Boolean(incoming.authentication?.verified),
    reasons: codes.map((code) => ({ code, label: label(code) })),
    booking: bookingView(reservation, intent),
    holdWarning: holdWarning(incoming, reservation, now),
    refund: refundView(incoming.refund),
    resolution: incoming.resolution
      ? {
          kind: incoming.resolution.kind,
          reason: incoming.resolution.reason,
          at: incoming.resolution.at,
        }
      : null,
    updatedAt: incoming.updatedAt,
  };
}

/** Loads the booking (intent → reservation) each payment belongs to or was evaluated against. */
async function bookingsFor(incomings, session = null) {
  const intentIds = [
    ...new Set(incomings.map((p) => id(p.intent ?? p.candidateIntent)).filter(Boolean)),
  ];
  const intents = intentIds.length
    ? await PaymentIntent.find(
        { _id: op({ $in: intentIds.map(toId) }) },
        { receipts: 0, history: 0 },
      )
        .session(session)
        .lean()
    : [];
  const byIntent = new Map(intents.map((i) => [id(i._id), i]));
  const reservationIds = [
    ...new Set(
      [...intents.map((i) => id(i.reservation)), ...incomings.map((p) => id(p.reservation))].filter(
        Boolean,
      ),
    ),
  ];
  const reservations = reservationIds.length
    ? await Reservation.find(
        { _id: op({ $in: reservationIds.map(toId) }) },
        {
          reference: 1,
          status: 1,
          customerSnapshot: 1,
          startAt: 1,
          endAt: 1,
          holdExpiresAt: 1,
          payment: 1,
          customer: 1,
        },
      )
        .session(session)
        .lean()
    : [];
  const byReservation = new Map(reservations.map((r) => [id(r._id), r]));
  return (incoming) => {
    const intent = byIntent.get(id(incoming.intent ?? incoming.candidateIntent)) ?? null;
    const reservation =
      byReservation.get(id(incoming.reservation)) ??
      byReservation.get(id(intent?.reservation)) ??
      null;
    return { intent, reservation };
  };
}

// ---- evidence comparison ---------------------------------------------------------------------

const verdict = (a, b, equal = (x, y) => x === y) => {
  if (a == null || a === '' || b == null || b === '') return 'missing';
  return equal(a, b) ? 'match' : 'mismatch';
};
const sameName = (a, b) => normalizeName(a) === normalizeName(b);
const withinMinutes = (minutes) => (a, b) =>
  Math.abs(new Date(a) - new Date(b)) <= minutes * MINUTE;

/**
 * Side-by-side comparison of the AUTHORITATIVE email values with what the booking
 * required and what the receipt reading shows. Customer corrections are listed in their
 * own column and take no part in the verdicts.
 */
function comparisonFor(incoming, intent, receipt) {
  const n = receipt?.extraction?.normalized ?? {};
  const raw = receipt?.extraction?.raw ?? {};
  const fix = receipt?.corrections?.values ?? {};
  const row = (field, labelText, email, required, reading, printed, correction, compare) => ({
    field,
    label: labelText,
    email: email ?? null,
    required: required ?? null,
    receipt: reading ?? null,
    receiptPrinted: printed ?? null,
    correction: correction ?? null,
    verdict: compare,
  });
  return [
    row(
      'amount',
      'Amount',
      incoming.amount,
      intent?.expectedAmount,
      n.amount,
      raw.amount,
      fix.amount,
      intent ? verdict(incoming.amount, intent.expectedAmount) : 'missing',
    ),
    row(
      'receiptAmount',
      'Amount on receipt',
      incoming.amount,
      null,
      n.amount,
      raw.amount,
      fix.amount,
      receipt ? verdict(incoming.amount, n.amount) : 'missing',
    ),
    row(
      'sender',
      "Sender's name",
      incoming.senderAccountTitle,
      null,
      n.senderAccountTitle,
      raw.senderAccountTitle,
      fix.senderAccountTitle,
      verdict(incoming.senderAccountTitle, n.senderAccountTitle, sameName),
    ),
    row(
      'institution',
      'Sending bank or wallet',
      incoming.sourceInstitution,
      null,
      n.sourceInstitution,
      raw.sourceInstitution,
      fix.sourceInstitution,
      verdict(
        incoming.sourceInstitution && normalizeInstitution(incoming.sourceInstitution),
        n.sourceInstitution,
      ),
    ),
    row(
      'time',
      'Transaction time',
      incoming.transactionAt,
      intent ? { from: intent.windowOpenedAt, until: paymentDeadline(intent) } : null,
      n.transactionAt,
      raw.transactionAt,
      fix.transactionAt,
      verdict(incoming.transactionAt, n.transactionAt, withinMinutes(10)),
    ),
    row(
      'payee',
      'Paid to',
      incoming.destinationAccountTitle,
      intent?.payee?.title,
      n.receiverAccountTitle,
      raw.receiverAccountTitle,
      fix.receiverAccountTitle,
      intent ? verdict(incoming.destinationAccountTitle, intent.payee?.title, sameName) : 'missing',
    ),
  ];
}

function receiptEvidence(receipt, incoming, intent, caseId) {
  const x = receipt.extraction;
  return {
    id: id(receipt._id),
    submittedAt: receipt.submittedAt,
    contentType: receipt.contentType,
    size: receipt.size,
    fileUrl: `/api/v1/vendor/payments/${caseId}/receipts/${receipt._id}/file`,
    duplicateKeys: {
      senderTxnId: receipt.senderTxnId ?? null,
      providerTxnId: receipt.providerTxnId ?? null,
    },
    // What Gemini read: printed text and normalised values (supporting evidence only).
    extraction: x
      ? {
          status: x.status,
          documentKind: x.documentKind ?? null,
          printed: x.raw ?? null,
          normalized: x.normalized ?? null,
          comparison: x.comparison ?? null,
          error: x.error?.message ?? null,
          completedAt: x.completedAt ?? null,
        }
      : null,
    // The customer's own statement: never verified, never used for matching.
    corrections: receipt.corrections
      ? { values: receipt.corrections.values, at: receipt.corrections.at, verified: false }
      : null,
    problems:
      incoming && intent && x?.status === 'completed'
        ? receiptProblems(receipt, incoming, intent).map((code) => ({ code, label: label(code) }))
        : [],
    comparison: incoming ? comparisonFor(incoming, intent, receipt) : [],
  };
}

const historyView = (history = []) =>
  history.map((h) => ({
    from: h.from,
    to: h.to,
    event: h.event ?? null,
    at: h.at,
    actorType: h.actorType,
    reason: h.reason ?? '',
  }));

// ---- eligibility -------------------------------------------------------------------------------

const PAYABLE_FOR_RECONCILIATION = ['awaiting_payment', 'verifying', 'needs_review'];

/** Why a booking cannot take this verified payment (empty = it can). */
export function bookingProblems(incoming, reservation, intent, depositCollected, now) {
  const problems = [];
  if (!reservation) return ['Booking not found'];
  if (reservation.status !== 'pending_confirmation') {
    problems.push(
      ['expired', 'cancelled'].includes(reservation.status)
        ? `The booking is ${reservation.status}: it cannot be revived (refund the payment or create a replacement booking)`
        : `The booking is ${reservation.status.replaceAll('_', ' ')}`,
    );
    return problems;
  }
  if (!(new Date(reservation.holdExpiresAt) > now)) problems.push("The booking's hold has ended");
  const payment = reservation.payment;
  if (!payment) {
    problems.push('This booking has no advance to pay: confirm it from the reservation page');
    return problems;
  }
  const minimum =
    payment.mode === 'prepaid'
      ? (intent?.baseAdvance ?? payment.advanceRequired)
      : payment.advanceRequired;
  if (payment.mode === 'prepaid') {
    if (!intent) problems.push('The booking has no payment record');
    else if (intent.bookingClosed) problems.push('The booking was closed');
    else if (!PAYABLE_FOR_RECONCILIATION.includes(intent.status))
      problems.push(`Its payment is ${intent.status.replaceAll('_', ' ')}`);
    else if (intent.incomingPayment) problems.push('Another payment was already matched to it');
  }
  if (incoming.amount < minimum)
    problems.push(`Rs ${incoming.amount} is below the required advance of Rs ${minimum}`);
  const room = (payment.depositRequired ?? 0) - depositCollected;
  if (incoming.amount > room)
    problems.push(
      `Rs ${incoming.amount} is more than the deposit still due (Rs ${Math.max(room, 0)})`,
    );
  return problems;
}

const depositCollectedOn = async (reservationId, session) => {
  const [row] = await LedgerEntry.aggregate([
    { $match: { reservation: toId(reservationId), type: 'deposit_collected' } },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]).session(session);
  return row?.total ?? 0;
};

function actionsFor(incoming, { intent, reservation }, now) {
  const open = OPEN.includes(incoming.status);
  const verified = Boolean(incoming.authentication?.verified);
  const liveBooking =
    reservation?.status === 'pending_confirmation' && new Date(reservation.holdExpiresAt) > now;
  const closedBooking = ['expired', 'cancelled'].includes(reservation?.status);
  return {
    confirm: open && verified,
    replace: open && verified && closedBooking && !incoming.intent,
    requestCorrection:
      Boolean(intent) &&
      liveBooking &&
      !intent.bookingClosed &&
      ['verifying', 'needs_review'].includes(intent.status) &&
      (intent.correctionRequests?.length ?? 0) < MAX_CORRECTION_REQUESTS,
    markRefundDue: open,
    recordRefund: incoming.status === 'refund_due',
    attachRefundEvidence:
      ['refund_due', 'refunded'].includes(incoming.status) && !incoming.refund?.evidence,
    setAside: open,
    reopen: ['ignored', 'refund_due'].includes(incoming.status),
    // Phase 2: pay what a confirmed / ongoing / completed rental owes with this money.
    applyToBalance: open && verified,
  };
}

// ---- the service --------------------------------------------------------------------------------

const refuse = (status, code, message, details) => new ApiError(status, code, message, details);
const needReason = (reason) => {
  if (String(reason ?? '').trim().length < 5)
    throw ApiError.validation([
      {
        location: 'body',
        path: 'reason',
        message: 'Explain this decision (at least 5 characters)',
      },
    ]);
  assertNoCardData(reason, 'reason');
  return String(reason).trim();
};

export function createReconciliationService({ settings, reservations, storage = null } = {}) {
  // ---- reading ------------------------------------------------------------------------------

  async function overview(now = new Date()) {
    const [verified, byStatus, refundsDue, refunded, emails, stages, heldOnCancelled, ending] =
      await Promise.all([
        LedgerEntry.aggregate([
          { $match: { type: 'deposit_collected', incomingPayment: op({ $type: 'objectId' }) } },
          { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$amount' } } },
        ]),
        IncomingPayment.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
        IncomingPayment.aggregate([
          { $match: { status: 'refund_due' } },
          { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$refund.amount' } } },
        ]),
        IncomingPayment.aggregate([
          { $match: { status: 'refunded' } },
          { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$refund.amount' } } },
        ]),
        PaymentEmail.countDocuments({ outcome: 'needs_review', incomingPayment: null }),
        Reservation.aggregate([
          {
            $match: {
              status: 'pending_confirmation',
              holdExpiresAt: op({ $gt: now }),
              'payment.mode': 'prepaid',
            },
          },
          { $group: { _id: '$payment.status', count: { $sum: 1 } } },
        ]),
        depositsToReturn(now, 50),
        holdsEndingSoon(now),
      ]);
    const statusCount = Object.fromEntries(byStatus.map((s) => [s._id, s.count]));
    const stage = Object.fromEntries(stages.map((s) => [s._id ?? 'awaiting_payment', s.count]));
    const unmatched = await IncomingPayment.countDocuments(CASE_VIEWS.unmatched);
    return {
      now,
      verified: { count: verified[0]?.count ?? 0, amount: verified[0]?.amount ?? 0 },
      review: statusCount.needs_review ?? 0,
      pending: statusCount.received ?? 0,
      unmatched,
      refundsDue: { count: refundsDue[0]?.count ?? 0, amount: refundsDue[0]?.amount ?? 0 },
      refunded: { count: refunded[0]?.count ?? 0, amount: refunded[0]?.amount ?? 0 },
      unverifiedEmails: emails,
      bookings: {
        awaitingPayment: stage.awaiting_payment ?? 0,
        verifying: stage.verifying ?? 0,
        needsReview: stage.needs_review ?? 0,
      },
      depositsToReturn: heldOnCancelled,
      holdsEndingSoon: ending,
    };
  }

  /** Bookings whose payment is under review and whose hold ends within the warning window. */
  async function holdsEndingSoon(now) {
    const bookings = await Reservation.find(
      {
        status: 'pending_confirmation',
        'payment.status': 'needs_review',
        holdExpiresAt: op({
          $gt: now,
          $lte: new Date(now.getTime() + HOLD_WARNING_MINUTES * MINUTE),
        }),
      },
      { reference: 1, holdExpiresAt: 1, 'payment.intent': 1 },
    )
      .sort({ holdExpiresAt: 1 })
      .limit(20)
      .lean();
    const intents = bookings.map((b) => b.payment?.intent).filter(Boolean);
    const cases = intents.length
      ? await IncomingPayment.find(
          {
            status: op({ $in: OPEN_CASE_STATUSES }),
            $or: [{ intent: op({ $in: intents }) }, { candidateIntent: op({ $in: intents }) }],
          },
          { intent: 1, candidateIntent: 1 },
        ).lean()
      : [];
    const caseFor = (intentId) =>
      cases.find((c) => id(c.intent ?? c.candidateIntent) === id(intentId)) ?? null;
    return bookings.map((b) => ({
      reservationId: id(b._id),
      reference: b.reference,
      holdExpiresAt: b.holdExpiresAt,
      minutesLeft: Math.max(1, Math.round((new Date(b.holdExpiresAt) - now) / MINUTE)),
      caseId: id(caseFor(b.payment?.intent)?._id),
    }));
  }

  /** Verified advances still held on prepaid bookings that were cancelled (refund in Finance). */
  async function depositsToReturn(now, limit) {
    const cancelled = await Reservation.find(
      { status: 'cancelled', 'payment.mode': 'prepaid', 'payment.confirmedVia': 'payment' },
      { _id: 1, reference: 1, customerSnapshot: 1 },
    )
      .sort({ updatedAt: -1 })
      .limit(200)
      .lean();
    if (!cancelled.length) return { count: 0, amount: 0, items: [] };
    const rows = await LedgerEntry.aggregate([
      {
        $match: {
          reservation: op({ $in: cancelled.map((r) => r._id) }),
          type: op({ $in: ['deposit_collected', 'deposit_refund', 'deposit_deduction'] }),
        },
      },
      {
        $group: {
          _id: '$reservation',
          held: {
            $sum: {
              $cond: [
                { $eq: ['$type', 'deposit_collected'] },
                '$amount',
                { $multiply: ['$amount', -1] },
              ],
            },
          },
        },
      },
      { $match: { held: op({ $gt: 0 }) } },
    ]);
    const byId = new Map(cancelled.map((r) => [id(r._id), r]));
    const items = rows.map((row) => ({
      reservationId: id(row._id),
      reference: byId.get(id(row._id))?.reference,
      customer: byId.get(id(row._id))?.customerSnapshot?.fullName ?? '',
      held: row.held,
    }));
    return {
      count: items.length,
      amount: items.reduce((s, i) => s + i.held, 0),
      items: items.slice(0, limit),
    };
  }

  async function searchClause(search) {
    const term = String(search ?? '').trim();
    if (!term) return null;
    const digits = term.replace(/[,\s]|^rs\.?/gi, '');
    const or = [
      ...containsAny(['senderAccountTitle', 'providerTxnId', 'matchDecision.reference'], term),
    ];
    if (/^\d{1,9}$/.test(digits)) or.push({ amount: Number(digits) });
    const bookings = await Reservation.find(
      {
        $or: containsAny(
          ['reference', 'customerSnapshot.fullName', 'customerSnapshot.email'],
          term,
        ),
      },
      { _id: 1, 'payment.intent': 1 },
    )
      .limit(100)
      .lean();
    const intentIds = bookings.map((b) => b.payment?.intent).filter(Boolean);
    if (bookings.length) or.push({ reservation: op({ $in: bookings.map((b) => b._id) }) });
    if (intentIds.length) {
      or.push({ intent: op({ $in: intentIds }) }, { candidateIntent: op({ $in: intentIds }) });
    }
    return { $or: or };
  }

  async function list({ view = 'review', search, page = 1, limit = 20 } = {}) {
    if (view === 'emails') return listEmails({ page, limit });
    const base = CASE_VIEWS[view];
    if (!base)
      throw ApiError.validation([{ location: 'query', path: 'view', message: 'Unknown view' }]);
    const clauses = [base, await searchClause(search)].filter((c) => c && Object.keys(c).length);
    const filter = clauses.length ? { $and: clauses } : {};
    const [total, items] = await Promise.all([
      IncomingPayment.countDocuments(filter),
      IncomingPayment.find(filter, { history: 0, evidence: 0 })
        .sort({ receivedAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);
    const lookup = await bookingsFor(items);
    return {
      items: items.map((p) => caseRow(p, { ...lookup(p), now: new Date() })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  /** Emails set aside without a verified payment (authentication or format problems). */
  async function listEmails({ page, limit }) {
    const filter = { outcome: 'needs_review', incomingPayment: null };
    const [total, items] = await Promise.all([
      PaymentEmail.countDocuments(filter),
      PaymentEmail.find(filter, { gmailMessageId: 0, contentDigest: 0 })
        .sort({ receivedAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);
    return {
      items: items.map((e) => ({
        id: id(e._id),
        kind: 'email',
        subject: e.subject,
        from: e.from,
        receivedAt: e.receivedAt,
        authenticated: e.authentication?.verdict === 'pass',
        reasons: [{ code: e.reason, label: label(e.reason) }],
        amount: e.fields?.amount ?? null,
      })),
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  async function loadCase(caseId, session = null) {
    const incoming = await IncomingPayment.findById(toId(caseId)).session(session);
    if (!incoming) throw ApiError.notFound('Payment not found');
    return incoming;
  }

  async function detail(caseId, now = new Date()) {
    const incoming = await loadCase(caseId);
    const intentId = incoming.intent ?? incoming.candidateIntent;
    const intent = intentId ? await PaymentIntent.findById(intentId).lean() : null;
    const reservationId = incoming.reservation ?? intent?.reservation;
    const reservation = reservationId ? await Reservation.findById(reservationId).lean() : null;
    const [email, ledger, collected] = await Promise.all([
      incoming.email ? PaymentEmail.findById(incoming.email).lean() : null,
      LedgerEntry.find({ incomingPayment: incoming._id }).lean(),
      reservation ? depositCollectedOn(reservation._id) : 0,
    ]);
    // The replacement booking this payment went to (or the one made for its booking).
    const replacement = reservation?.payment?.replacementOf
      ? reservation
      : reservation
        ? await Reservation.findOne(
            { 'payment.replacementOf': reservation._id },
            { reference: 1 },
          ).lean()
        : null;
    const codes = reasonCodes(incoming);
    return {
      case: caseRow(incoming, { intent, reservation, now }),
      // Authoritative: what NayaPay reported, and how the email was authenticated.
      payment: {
        amount: incoming.amount,
        currency: incoming.currency ?? 'PKR',
        providerTxnId: incoming.providerTxnId,
        senderTxnId: incoming.senderTxnId,
        transactionAt: incoming.transactionAt,
        receivedAt: incoming.receivedAt,
        channel: incoming.channel,
        sender: {
          name: incoming.senderAccountTitle || null,
          institution: incoming.sourceInstitution,
          account: incoming.senderAccountMasked || null,
        },
        destination: {
          name: incoming.destinationAccountTitle || null,
          account: incoming.destinationAccountMasked || null,
        },
        printed: incoming.evidence?.printed ?? null,
        serviceFee: incoming.evidence?.normalized?.serviceFee ?? null,
        authentication: {
          verified: Boolean(incoming.authentication?.verified),
          from: incoming.authentication?.from ?? '',
          dkim: incoming.authentication?.dkim ?? null,
          spf: incoming.authentication?.spf ?? null,
          dmarc: incoming.authentication?.dmarc ?? null,
        },
        email: email
          ? {
              subject: email.subject,
              from: email.from,
              receivedAt: email.receivedAt,
              outcome: email.outcome,
              parserVersion: email.parserVersion,
              missingFields: email.missingFields ?? [],
              problems: email.problems ?? [],
            }
          : null,
      },
      booking: bookingView(reservation, intent),
      expected: intent
        ? {
            amount: intent.expectedAmount,
            minimumAdvance: intent.baseAdvance,
            depositRequired: intent.depositRequired,
            depositCollected: collected,
            windowOpenedAt: intent.windowOpenedAt,
            expiresAt: intent.expiresAt,
            graceUntil: intent.graceUntil,
            payee: { name: intent.payee?.title, account: intent.payee?.account },
            status: intent.status,
            bookingClosed: intent.bookingClosed,
            reviewReasons: (intent.reviewReasons ?? []).map((code) => ({
              code,
              label: label(code),
            })),
            correctionRequests: (intent.correctionRequests ?? []).map((c) => ({
              at: c.at,
              message: c.message,
            })),
          }
        : null,
      receipts: (intent?.receipts ?? []).map((r) =>
        receiptEvidence(r, incoming, intent, id(incoming._id)),
      ),
      decision: incoming.matchDecision
        ? {
            action: incoming.matchDecision.action,
            at: incoming.matchDecision.at,
            reasons: codes.map((code) => ({ code, label: label(code) })),
          }
        : null,
      eligibility: reservation
        ? bookingProblems(incoming, reservation, intent, collected, now)
        : ['No booking is linked: search for the booking this payment is for'],
      replacement: replacement
        ? { id: id(replacement._id), reference: replacement.reference }
        : null,
      ledger: ledger.map((e) => ({
        id: id(e._id),
        type: e.type,
        amount: e.amount,
        reservation: id(e.reservation),
        at: e.createdAt,
      })),
      history: historyView(incoming.history),
      bookingHistory: historyView(intent?.history),
      actions: actionsFor(incoming, { intent, reservation }, now),
    };
  }

  /** Bookings that could take this payment: the evaluated one, or a search by reference/name. */
  /** Phase 2: rentals that still owe money, for applying a verified payment to a balance. */
  async function balanceCandidates(incoming, term) {
    const rows = await Reservation.find({
      status: op({ $in: BALANCE_STATUSES }),
      ...(term && {
        $or: containsAny(
          ['reference', 'customerSnapshot.fullName', 'customerSnapshot.email'],
          term,
        ),
      }),
    })
      .sort({ updatedAt: -1 })
      .limit(term ? 10 : 25)
      .lean();
    const out = [];
    for (const reservation of rows) {
      const payable = payableComponents(reservation, await financialSummary(reservation));
      if (payable.total === 0) continue;
      const amount = incoming.amount;
      const fits =
        amount === payable.total || amount === payable.deposit || amount <= payable.charges;
      out.push({
        ...bookingView(reservation, null),
        payable,
        exactAmount: amount === payable.total,
        eligible: fits && amount <= payable.total,
        problems: fits ? [] : [amount > payable.total ? 'more_than_owed' : 'allocation_ambiguous'],
      });
    }
    return out.sort((a, b) => Number(b.exactAmount) - Number(a.exactAmount)).slice(0, 10);
  }

  async function candidates(caseId, { search, purpose } = {}, now = new Date()) {
    const incoming = await loadCase(caseId);
    const term = String(search ?? '').trim();
    if (purpose === 'balance') return balanceCandidates(incoming, term);
    const filter = {
      status: 'pending_confirmation',
      holdExpiresAt: op({ $gt: now }),
      'payment.mode': op({ $in: ['prepaid', 'manual'] }),
      ...(term
        ? {
            $or: containsAny(
              ['reference', 'customerSnapshot.fullName', 'customerSnapshot.email'],
              term,
            ),
          }
        : { 'payment.depositRequired': op({ $gte: incoming.amount }) }),
    };
    const rows = await Reservation.find(filter).sort({ createdAt: -1 }).limit(10).lean();
    const intents = await PaymentIntent.find(
      { _id: op({ $in: rows.map((r) => r.payment?.intent).filter(Boolean) }) },
      { receipts: 0, history: 0 },
    ).lean();
    const byId = new Map(intents.map((i) => [id(i._id), i]));
    const out = [];
    for (const reservation of rows) {
      const intent = byId.get(id(reservation.payment?.intent)) ?? null;
      const collected = await depositCollectedOn(reservation._id);
      const problems = bookingProblems(incoming, reservation, intent, collected, now);
      out.push({
        ...bookingView(reservation, intent),
        expectedAmount: intent?.expectedAmount ?? reservation.payment?.advanceRequired ?? null,
        minimumAdvance: intent?.baseAdvance ?? reservation.payment?.advanceRequired ?? null,
        depositRequired: reservation.payment?.depositRequired ?? 0,
        exactAmount: intent?.expectedAmount === incoming.amount,
        eligible: problems.length === 0,
        problems,
      });
    }
    // Exact-amount matches first.
    return out.sort((a, b) => Number(b.exactAmount) - Number(a.exactAmount));
  }

  async function receiptFile(caseId, receiptId) {
    const incoming = await loadCase(caseId);
    const intentId = incoming.intent ?? incoming.candidateIntent;
    const intent = intentId ? await PaymentIntent.findById(intentId) : null;
    const receipt = intent?.receipts.id(receiptId);
    if (!receipt || !storage) throw ApiError.notFound('Receipt not found');
    return { path: storage.pathFor(receipt.storageKey), contentType: receipt.contentType };
  }

  async function refundEvidenceFile(caseId) {
    const incoming = await loadCase(caseId);
    const evidence = incoming.refund?.evidence;
    if (!evidence || !storage) throw ApiError.notFound('Refund proof not found');
    return { path: storage.pathFor(evidence.storageKey), contentType: evidence.contentType };
  }

  // ---- actions (each one transaction, conditional writes, idempotent) -------------------------

  const changed = (incoming) =>
    refuse(
      409,
      'PAYMENT_STATE_CHANGED',
      `This payment is now ${incoming.status.replaceAll('_', ' ')}`,
    );

  function assertVerifiedMoney(incoming) {
    if (!incoming.authentication?.verified) {
      throw refuse(
        409,
        'PAYMENT_UNVERIFIED',
        'Only money confirmed by an authenticated NayaPay email can confirm a booking',
      );
    }
    if ((incoming.currency ?? 'PKR') !== 'PKR') {
      throw refuse(409, 'CURRENCY_MISMATCH', 'Only PKR payments can confirm a booking');
    }
  }

  /** Posts the verified money on `reservation` and confirms it (prepaid or small-deposit manual). */
  async function applyToBooking(session, incoming, reservation, { vendor, reason, now, kind }) {
    const resolution = { kind, reason, at: now, actor: vendor._id, reservation: reservation._id };
    const collected = await depositCollectedOn(reservation._id, session);
    const intent = reservation.payment?.intent
      ? await PaymentIntent.findById(reservation.payment.intent).session(session)
      : null;
    const problems = bookingProblems(incoming, reservation, intent, collected, now);
    if (problems.length) throw refuse(409, 'BOOKING_NOT_ELIGIBLE', problems[0], { problems });

    const matched = await transitionIncoming(session, incoming._id, {
      to: 'matched',
      from: incoming.status,
      actorType: 'vendor',
      actor: vendor._id,
      reason,
      now,
      set: {
        intent: intent?._id ?? null,
        reservation: reservation._id,
        candidateIntent: intent?._id ?? incoming.candidateIntent ?? null,
        resolution,
        lastMatchedAt: now,
      },
    });

    if (reservation.payment.mode === 'prepaid') {
      let current = intent;
      if (current.status === 'awaiting_payment') {
        current = await transitionIntent(session, current._id, {
          to: 'needs_review',
          actorType: 'vendor',
          actor: vendor._id,
          reason: 'Reconciled by the shop',
          now,
        });
      }
      const confirmedIntent = await transitionIntent(session, current._id, {
        to: 'confirmed',
        actorType: 'vendor',
        actor: vendor._id,
        reason,
        now,
        set: { incomingPayment: matched._id, confirmedAt: now, reviewReasons: [] },
      });
      const confirmed = await confirmBookingInSession(session, reservation._id, {
        via: 'payment',
        intentId: confirmedIntent._id,
        now,
        reason: `Payment verified by the shop: ${reason}`,
        actorType: 'vendor',
        actor: vendor._id,
        eventData: { amountReceived: matched.amount },
      });
      const entry = await postVerifiedDeposit(session, confirmed, {
        intent: confirmedIntent,
        incoming: matched,
        actorType: 'vendor',
        actor: vendor._id,
        minimumAmount: confirmedIntent.baseAdvance,
      });
      await PaymentIntent.updateOne(
        { _id: confirmedIntent._id, status: 'confirmed' },
        { $set: { ledgerEntry: entry._id } },
        { session },
      );
      await paymentVerifiedEvent(session, confirmed, matched, vendor);
      return { reservation: confirmed, entry };
    }

    // Small-deposit manual booking: the shop confirms it with this verified NayaPay money.
    const confirmed = await transitionInSession(
      session,
      { _id: reservation._id },
      {
        to: 'confirmed',
        actorType: 'vendor',
        actor: vendor._id,
        reason: `Advance verified by the shop: ${reason}`,
        now,
        eventData: { amountReceived: matched.amount },
      },
    );
    let entry;
    try {
      entry = await postEntry(session, confirmed, {
        type: 'deposit_collected',
        amount: matched.amount,
        method: 'nayapay',
        reference: matched.providerTxnId ?? '',
        reason: 'Advance security deposit (refundable), verified by the shop',
        incomingPayment: matched._id,
        actorType: 'vendor',
        actor: vendor._id,
        idempotencyKey: `payment:${matched._id}`,
      });
    } catch (error) {
      if (isDuplicateKey(error))
        throw refuse(409, 'PAYMENT_ALREADY_POSTED', 'This payment has already been credited');
      throw error;
    }
    confirmed.payment.confirmedVia = 'vendor';
    confirmed.payment.confirmedAt = now;
    confirmed.payment.confirmedBy = vendor._id;
    await persist(confirmed, session);
    await paymentVerifiedEvent(session, confirmed, matched, vendor);
    return { reservation: confirmed, entry };
  }

  function paymentVerifiedEvent(session, reservation, incoming, vendor) {
    return recordEvent(session, {
      type: 'payment.verified',
      reservation: reservation._id,
      customer: reservation.customer,
      entity: { kind: 'reservation', id: reservation._id },
      actorType: 'vendor',
      actor: vendor._id,
      data: {
        reference: reservation.reference,
        amount: incoming.amount,
        method: 'nayapay',
        manual: true,
      },
      dedupeKey: `payment.verified:${incoming._id}`,
    });
  }

  /** Manually associate a verified payment with a live booking and confirm it. */
  function confirm(caseId, vendor, { reservationId, reason }) {
    const why = needReason(reason);
    return runTransaction(async (session) => {
      const now = new Date();
      const incoming = await loadCase(caseId, session);
      if (incoming.status === 'matched') {
        if (id(incoming.reservation) === String(reservationId)) return { replayed: true };
        throw changed(incoming);
      }
      if (!OPEN.includes(incoming.status)) throw changed(incoming);
      assertVerifiedMoney(incoming);
      const reservation = await Reservation.findById(toId(reservationId)).session(session);
      if (!reservation) throw ApiError.notFound('Reservation not found');
      const result = await applyToBooking(session, incoming, reservation, {
        vendor,
        reason: why,
        now,
        kind: 'matched_manual',
      });
      await closeEvaluatedIntent(session, incoming, reservation._id, vendor, why, now);
      return { replayed: false, reference: result.reservation.reference };
    });
  }

  /**
   * A late payment for a booking that expired or was cancelled: the original stays
   * closed; a NEW booking for the same equipment (original or new period) is created with
   * a fresh availability check, takes over the payment and is confirmed, all at once.
   */
  function replace(caseId, vendor, { startAt, endAt, reason }) {
    const why = needReason(reason);
    return runTransaction(async (session) => {
      const now = new Date();
      const incoming = await loadCase(caseId, session);
      if (incoming.status === 'matched') {
        if (incoming.resolution?.kind === 'replacement') return { replayed: true };
        throw changed(incoming);
      }
      if (!OPEN.includes(incoming.status)) throw changed(incoming);
      assertVerifiedMoney(incoming);
      const oldIntent = await PaymentIntent.findById(
        incoming.intent ?? incoming.candidateIntent,
      ).session(session);
      const original = oldIntent
        ? await Reservation.findById(oldIntent.reservation).session(session)
        : null;
      if (!original)
        throw refuse(409, 'NO_ORIGINAL_BOOKING', 'This payment is not linked to a booking');
      if (!['expired', 'cancelled'].includes(original.status)) {
        throw refuse(
          409,
          'BOOKING_NOT_CLOSED',
          'The booking is still open: confirm it with this payment instead',
        );
      }
      const created = await reservations.createReplacementInSession(session, original, {
        startAt,
        endAt,
        actor: vendor._id,
        now,
      });
      const terms = advanceTerms(created.pricing.depositTotal, settings);
      if (!terms.advanceRequired) {
        throw refuse(
          409,
          'NO_ADVANCE_REQUIRED',
          'The replacement needs no advance: refund this payment instead',
        );
      }
      if (incoming.amount < terms.baseAdvance || incoming.amount > terms.depositRequired) {
        throw refuse(
          409,
          'AMOUNT_DOES_NOT_FIT',
          `The replacement needs an advance between Rs ${terms.baseAdvance} and Rs ${terms.depositRequired}`,
        );
      }
      const [intent] = await PaymentIntent.create(
        [
          {
            reservation: created._id,
            customer: created.customer,
            source: 'replacement',
            depositRequired: terms.depositRequired,
            baseAdvance: terms.baseAdvance,
            topUp: Math.min(99, incoming.amount - terms.baseAdvance),
            expectedAmount: incoming.amount,
            payee: oldIntent.payee,
            windowOpenedAt: now,
            expiresAt: created.holdExpiresAt,
            status: 'needs_review',
            statusReason: `Takes over the late payment for ${original.reference}`,
            history: [
              {
                from: null,
                to: 'needs_review',
                at: now,
                actorType: 'vendor',
                actor: vendor._id,
                reason: `Replacement for ${original.reference}: ${why}`,
              },
            ],
            createdBy: { actorType: 'vendor', actor: vendor._id },
          },
        ],
        { session },
      );
      const withPayment = await Reservation.findOneAndUpdate(
        { _id: created._id, status: 'pending_confirmation' },
        {
          $set: {
            payment: {
              mode: 'prepaid',
              intent: intent._id,
              status: 'needs_review',
              depositRequired: terms.depositRequired,
              advanceRequired: incoming.amount,
              replacementOf: original._id,
            },
          },
        },
        { session, returnDocument: 'after' },
      );
      const result = await applyToBooking(session, incoming, withPayment, {
        vendor,
        reason: why,
        now,
        kind: 'replacement',
      });
      await closeEvaluatedIntent(
        session,
        incoming,
        created._id,
        vendor,
        `Replaced by ${created.reference}`,
        now,
      );
      return {
        replayed: false,
        reference: result.reservation.reference,
        replacementOf: original.reference,
      };
    });
  }

  /** The booking a payment was evaluated against closes once the money is resolved elsewhere. */
  async function closeEvaluatedIntent(session, incoming, keptReservationId, vendor, reason, now) {
    const intentId = incoming.candidateIntent;
    if (!intentId) return;
    const intent = await PaymentIntent.findById(intentId).session(session);
    if (!intent || id(intent.reservation) === id(keptReservationId)) return;
    if (intent.status === 'needs_review' && intent.bookingClosed) {
      await transitionIntent(session, intent._id, {
        to: 'closed',
        actorType: 'vendor',
        actor: vendor._id,
        reason,
        now,
      });
    }
  }

  /** Asks the customer for a clearer / corrected receipt (evidence only) while the hold is live. */
  function requestCorrection(caseId, vendor, { message, reason }) {
    const why = needReason(reason);
    const text = String(message ?? '').trim();
    if (text.length < 10) {
      throw ApiError.validation([
        {
          location: 'body',
          path: 'message',
          message: 'Tell the customer what to correct (at least 10 characters)',
        },
      ]);
    }
    assertNoCardData(text, 'message');
    return runTransaction(async (session) => {
      const now = new Date();
      const incoming = await loadCase(caseId, session);
      const intent = await PaymentIntent.findById(
        incoming.intent ?? incoming.candidateIntent,
      ).session(session);
      if (!intent) throw refuse(409, 'NO_BOOKING', 'This payment is not linked to a booking');
      const reservation = await Reservation.findById(intent.reservation).session(session);
      const live =
        reservation?.status === 'pending_confirmation' &&
        reservation.holdExpiresAt > now &&
        !intent.bookingClosed;
      if (!live)
        throw refuse(
          409,
          'HOLD_EXPIRED',
          "The booking's hold has ended: it can no longer be corrected",
        );
      if (!['verifying', 'needs_review'].includes(intent.status)) {
        throw refuse(
          409,
          'PAYMENT_STATE_CHANGED',
          `This booking's payment is ${intent.status.replaceAll('_', ' ')}`,
        );
      }
      const count = intent.correctionRequests?.length ?? 0;
      if (count >= MAX_CORRECTION_REQUESTS) {
        throw refuse(
          409,
          'CORRECTION_LIMIT',
          'The customer was already asked for corrections several times',
        );
      }
      const request = { at: now, actor: vendor._id, message: text, reason: why };
      // Reopen receipt upload (needs_review → verifying). Confirmation still needs the money.
      const updated =
        intent.status === 'needs_review'
          ? await transitionIntent(session, intent._id, {
              to: 'verifying',
              actorType: 'vendor',
              actor: vendor._id,
              reason: `Corrected receipt requested: ${why}`,
              now,
            })
          : intent;
      const pushed = await PaymentIntent.findOneAndUpdate(
        { _id: updated._id, revision: updated.revision },
        {
          $push: {
            correctionRequests: request,
            history: {
              from: updated.status,
              to: updated.status,
              event: 'correction_requested',
              at: now,
              actorType: 'vendor',
              actor: vendor._id,
              reason: why,
            },
          },
          $inc: { revision: 1 },
        },
        { session, returnDocument: 'after' },
      );
      if (!pushed) throw refuse(409, 'PAYMENT_STATE_CHANGED', 'This payment changed; try again');
      await mirrorIntentStatus(session, pushed);
      await reservationEvent(session, 'payment.correction_requested', reservation, {
        actorType: 'vendor',
        actor: vendor._id,
        data: { message: text },
        dedupeKey: `payment.correction_requested:${intent._id}:${count + 1}`,
      });
      return { replayed: false };
    });
  }

  /** The money will be returned (late, unmatched, duplicate or wrong amount). */
  function markRefundDue(caseId, vendor, { reason }) {
    const why = needReason(reason);
    return runTransaction(async (session) => {
      const now = new Date();
      const incoming = await loadCase(caseId, session);
      if (incoming.status === 'refund_due') return { replayed: true };
      if (!OPEN.includes(incoming.status)) throw changed(incoming);
      await transitionIncoming(session, incoming._id, {
        to: 'refund_due',
        from: incoming.status,
        actorType: 'vendor',
        actor: vendor._id,
        reason: why,
        now,
        set: {
          refund: { amount: incoming.amount, dueAt: now, dueReason: why, markedBy: vendor._id },
          resolution: { kind: 'refund_due', reason: why, at: now, actor: vendor._id },
        },
      });
      await closeEvaluatedIntent(
        session,
        incoming,
        null,
        vendor,
        `Payment to be refunded: ${why}`,
        now,
      );
      const reservation = await linkedReservation(incoming, session);
      if (reservation) {
        await reservationEvent(session, 'payment.refund_due', reservation, {
          actorType: 'vendor',
          actor: vendor._id,
          data: { amount: incoming.amount },
          dedupeKey: `payment.refund_due:${incoming._id}:${incoming.revision}`,
        });
      }
      return { replayed: false };
    });
  }

  async function linkedReservation(incoming, session) {
    if (incoming.reservation) return Reservation.findById(incoming.reservation).session(session);
    const intent = incoming.candidateIntent
      ? await PaymentIntent.findById(incoming.candidateIntent, { reservation: 1 }).session(session)
      : null;
    return intent ? Reservation.findById(intent.reservation).session(session) : null;
  }

  /**
   * Records a refund the shop ACTUALLY made (its own transaction reference is required
   * and can be used once). RentFlow never sends money and never marks a refund done by itself.
   */
  function recordRefund(
    caseId,
    vendor,
    { amount, method, reference, refundedAt, note = '', reason },
  ) {
    const why = needReason(reason);
    const ref = normalizeTxnId(reference);
    if (!ref) {
      throw ApiError.validation([
        {
          location: 'body',
          path: 'reference',
          message: "Enter the refund's transaction reference",
        },
      ]);
    }
    assertNoCardData(reference, 'reference');
    assertNoCardData(note, 'note');
    return runTransaction(async (session) => {
      const now = new Date();
      const incoming = await loadCase(caseId, session);
      if (incoming.status === 'refunded') {
        if (incoming.refund?.reference === ref) return { replayed: true };
        throw changed(incoming);
      }
      if (incoming.status !== 'refund_due') {
        throw refuse(409, 'REFUND_NOT_DUE', 'Mark this payment as refund due first');
      }
      if (amount !== incoming.refund.amount) {
        throw ApiError.validation([
          {
            location: 'body',
            path: 'amount',
            message: `The full Rs ${incoming.refund.amount} must be refunded`,
          },
        ]);
      }
      const sentAt = new Date(refundedAt);
      if (
        !(sentAt <= new Date(now.getTime() + 5 * MINUTE)) ||
        sentAt < incoming.receivedAt - 24 * 60 * MINUTE
      ) {
        throw ApiError.validation([
          {
            location: 'body',
            path: 'refundedAt',
            message: 'Enter when the refund was actually sent',
          },
        ]);
      }
      try {
        await transitionIncoming(session, incoming._id, {
          to: 'refunded',
          from: 'refund_due',
          actorType: 'vendor',
          actor: vendor._id,
          reason: why,
          now,
          set: {
            'refund.completedAt': now,
            'refund.refundedAt': sentAt,
            'refund.method': method,
            'refund.reference': ref,
            'refund.note': String(note ?? '').trim(),
            'refund.completedBy': vendor._id,
            resolution: { kind: 'refunded', reason: why, at: now, actor: vendor._id },
          },
        });
      } catch (error) {
        if (isDuplicateKey(error, 'refund.reference')) {
          throw refuse(
            409,
            'DUPLICATE_REFUND_REFERENCE',
            'This refund reference was already recorded for another payment',
          );
        }
        throw error;
      }
      const reservation = await linkedReservation(incoming, session);
      if (reservation) {
        await reservationEvent(session, 'payment.refunded', reservation, {
          actorType: 'vendor',
          actor: vendor._id,
          data: { amount, refundReference: ref },
          dedupeKey: `payment.refunded:${incoming._id}`,
        });
      }
      return { replayed: false };
    });
  }

  /** Stores proof of a refund (screenshot / PDF) privately, once. */
  async function attachRefundEvidence(caseId, vendor, file) {
    if (!storage) throw refuse(503, 'STORAGE_UNAVAILABLE', 'File storage is unavailable');
    const type = await validateReceipt(file.buffer);
    const key = await storage.save(file.buffer, type.extension);
    const updated = await IncomingPayment.findOneAndUpdate(
      {
        _id: toId(caseId),
        status: op({ $in: ['refund_due', 'refunded'] }),
        'refund.evidence': null,
      },
      {
        $set: {
          'refund.evidence': {
            storageKey: key,
            contentType: type.contentType,
            size: file.buffer.length,
            sha256: sha256Of(file.buffer),
            at: new Date(),
            by: vendor._id,
          },
        },
        $push: {
          history: {
            from: null,
            to: 'refund_evidence',
            event: 'refund_evidence_added',
            at: new Date(),
            actorType: 'vendor',
            actor: vendor._id,
          },
        },
        $inc: { revision: 1 },
      },
      { returnDocument: 'after' },
    );
    if (!updated) {
      await storage.remove(key).catch(() => {});
      throw refuse(
        409,
        'EVIDENCE_NOT_ACCEPTED',
        'Refund proof can be added once, to a refund being tracked',
      );
    }
    return { replayed: false };
  }

  /** Sets a payment aside (duplicate report, not a rental payment…) without deleting it. */
  function setAside(caseId, vendor, { kind, reason }) {
    const why = needReason(reason);
    if (!IGNORE_KINDS.includes(kind)) {
      throw ApiError.validation([
        { location: 'body', path: 'kind', message: 'Choose why it is set aside' },
      ]);
    }
    return runTransaction(async (session) => {
      const now = new Date();
      const incoming = await loadCase(caseId, session);
      if (incoming.status === 'ignored' && incoming.resolution?.kind === kind)
        return { replayed: true };
      if (!OPEN.includes(incoming.status)) throw changed(incoming);
      await transitionIncoming(session, incoming._id, {
        to: 'ignored',
        from: incoming.status,
        actorType: 'vendor',
        actor: vendor._id,
        reason: why,
        now,
        set: { resolution: { kind, reason: why, at: now, actor: vendor._id } },
      });
      await closeEvaluatedIntent(session, incoming, null, vendor, `Payment set aside: ${why}`, now);
      return { replayed: false };
    });
  }

  /**
   * Phase 2: verified NayaPay money that pays what a confirmed / active / completed rental
   * owes (remaining deposit, charges, a balance after completion) — posted directly on
   * that rental, so nobody re-enters it in Finance. The split must be unambiguous: the
   * whole amount owed, exactly the deposit, exactly the charges, or part of the charges.
   * More than owed is refused (refund the difference instead). Deterministic ledger keys
   * shared with the automatic matcher: one payment is never credited twice.
   */
  function applyToBalance(caseId, vendor, { reservationId, reason }) {
    const why = needReason(reason);
    return runTransaction(async (session) => {
      const now = new Date();
      const incoming = await loadCase(caseId, session);
      if (incoming.status === 'matched') {
        if (id(incoming.reservation) === String(reservationId)) return { replayed: true };
        throw changed(incoming);
      }
      if (!OPEN.includes(incoming.status)) throw changed(incoming);
      assertVerifiedMoney(incoming);
      const reservation = await Reservation.findById(toId(reservationId)).session(session);
      if (!reservation) throw ApiError.notFound('Reservation not found');
      if (!BALANCE_STATUSES.includes(reservation.status)) {
        throw refuse(
          409,
          'BOOKING_NOT_ELIGIBLE',
          'Only a confirmed, ongoing or completed rental can take a balance payment',
        );
      }
      const payable = payableComponents(reservation, await financialSummary(reservation, session));
      const amount = incoming.amount;
      let deposit = 0;
      let charges = 0;
      if (amount === payable.total) [deposit, charges] = [payable.deposit, payable.charges];
      else if (amount === payable.deposit) deposit = amount;
      else if (amount <= payable.charges) charges = amount;
      else {
        throw refuse(
          409,
          amount > payable.total ? 'MORE_THAN_OWED' : 'ALLOCATION_AMBIGUOUS',
          amount > payable.total
            ? `Rs ${amount} is more than the Rs ${payable.total} owed. Refund the difference instead.`
            : `Rs ${amount} does not match the deposit (Rs ${payable.deposit}), the charges (Rs ${payable.charges}) or their total`,
          { payable },
        );
      }
      const matched = await transitionIncoming(session, incoming._id, {
        to: 'matched',
        from: incoming.status,
        actorType: 'vendor',
        actor: vendor._id,
        reason: why,
        now,
        set: {
          reservation: reservation._id,
          resolution: {
            kind: 'applied_to_balance',
            reason: why,
            at: now,
            actor: vendor._id,
            reservation: reservation._id,
          },
          lastMatchedAt: now,
        },
      });
      const base = {
        method: 'nayapay',
        reference: matched.providerTxnId ?? '',
        incomingPayment: matched._id,
        actorType: 'vendor',
        actor: vendor._id,
      };
      try {
        if (deposit > 0) {
          await postEntry(session, reservation, {
            ...base,
            type: 'deposit_collected',
            amount: deposit,
            reason: 'Security deposit (refundable), NayaPay payment applied by the shop',
            idempotencyKey: `payment:${matched._id}:deposit`,
          });
        }
        if (charges > 0) {
          await postEntry(session, reservation, {
            ...base,
            type: 'rental_payment',
            amount: charges,
            reason: 'NayaPay payment applied to the balance by the shop',
            idempotencyKey: `payment:${matched._id}:charges`,
          });
        }
      } catch (error) {
        if (isDuplicateKey(error))
          throw refuse(409, 'PAYMENT_ALREADY_POSTED', 'This payment has already been credited');
        throw error;
      }
      // An online balance/extension intent this payment was evaluated against is closed.
      const intent = incoming.candidateIntent
        ? await PaymentIntent.findById(incoming.candidateIntent).session(session)
        : null;
      if (
        intent &&
        intent.purpose !== 'advance' &&
        id(intent.reservation) === id(reservation._id) &&
        ['needs_review', 'awaiting_payment', 'verifying', 'expired'].includes(intent.status) &&
        !intent.incomingPayment
      ) {
        await PaymentIntent.updateOne(
          { _id: intent._id },
          { $set: { incomingPayment: matched._id, statusReason: `Applied by the shop: ${why}` } },
          { session },
        );
      }
      await refreshFinancialStatus(session, reservation, {
        actorType: 'vendor',
        actor: vendor._id,
        now,
      });
      await persist(reservation, session);
      await recordEvent(session, {
        type: 'payment.balance_verified',
        reservation: reservation._id,
        customer: reservation.customer,
        entity: { kind: 'reservation', id: reservation._id },
        actorType: 'vendor',
        actor: vendor._id,
        data: {
          reference: reservation.reference,
          amount,
          purpose: 'balance',
          remaining: payable.total - amount,
        },
        dedupeKey: `payment.balance_verified:${matched._id}`,
      });
      return { replayed: false, reference: reservation.reference, deposit, charges };
    });
  }

  /** Back to review (a set-aside payment, or a refund not yet sent). */
  function reopen(caseId, vendor, { reason }) {
    const why = needReason(reason);
    return runTransaction(async (session) => {
      const now = new Date();
      const incoming = await loadCase(caseId, session);
      if (incoming.status === 'needs_review') return { replayed: true };
      if (!['ignored', 'refund_due'].includes(incoming.status)) throw changed(incoming);
      await transitionIncoming(session, incoming._id, {
        to: 'needs_review',
        from: incoming.status,
        actorType: 'vendor',
        actor: vendor._id,
        reason: `Reopened: ${why}`,
        now,
        set: { resolution: null, ...(incoming.status === 'refund_due' && { refund: null }) },
      });
      return { replayed: false };
    });
  }

  return {
    overview,
    list,
    detail,
    candidates,
    receiptFile,
    refundEvidenceFile,
    confirm,
    replace,
    requestCorrection,
    markRefundDue,
    recordRefund,
    attachRefundEvidence,
    setAside,
    reopen,
    applyToBalance,
  };
}
