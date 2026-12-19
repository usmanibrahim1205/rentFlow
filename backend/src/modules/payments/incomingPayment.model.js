import mongoose from 'mongoose';
import { paymentHistorySchema } from './audit.js';

/**
 * Money that actually arrived in the NayaPay account, as reported by an
 * authenticated notification email (Gmail → n8n → RentFlow, later phase).
 *
 * received → matched | needs_review | ignored | refund_due
 * needs_review → matched | ignored | refund_due
 * ignored | refund_due → needs_review (reopened, with a reason)
 * refund_due → refunded (the shop records the refund it actually made)
 * `matched` and `refunded` are final; nothing is ever deleted (the history is the audit).
 * Money that was matched is in the reservation ledger: it is refunded there (deposit_refund).
 */
export const INCOMING_STATUSES = Object.freeze([
  'received',
  'matched',
  'needs_review',
  'ignored',
  'refund_due',
  'refunded',
]);

export const INCOMING_TRANSITIONS = Object.freeze({
  received: ['matched', 'needs_review', 'ignored', 'refund_due'],
  needs_review: ['matched', 'ignored', 'refund_due'],
  ignored: ['needs_review'],
  refund_due: ['refunded', 'needs_review'],
  matched: [],
  refunded: [],
});

/** Why a payment was set aside without matching it (Phase 6 reconciliation). */
export const IGNORE_KINDS = Object.freeze(['duplicate', 'not_rental_payment', 'other']);

const refundSchema = new mongoose.Schema(
  {
    amount: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    dueAt: { type: Date, required: true },
    dueReason: { type: String, default: '', maxlength: 1000 },
    markedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Filled only when the shop records a refund it actually sent (never simulated).
    completedAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null }, // when the money was sent, as stated
    method: { type: String, default: null },
    reference: { type: String, default: null }, // the refund's own transaction id
    note: { type: String, default: '', maxlength: 1000 },
    completedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Optional proof (screenshot / PDF), private storage like receipts.
    evidence: {
      type: new mongoose.Schema(
        {
          storageKey: { type: String, required: true },
          contentType: { type: String, required: true },
          size: { type: Number, required: true },
          sha256: { type: String, required: true },
          at: { type: Date, required: true },
          by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        },
        { _id: false },
      ),
      default: null,
    },
  },
  { _id: false },
);

const { ObjectId } = mongoose.Schema.Types;

const incomingPaymentSchema = new mongoose.Schema(
  {
    provider: { type: String, enum: ['nayapay'], default: 'nayapay' },
    source: { type: String, enum: ['gmail'], default: 'gmail' },
    // Gmail's message id: one email is ingested once.
    gmailMessageId: { type: String, default: null },
    // NayaPay's own transaction id (differs from the sender-side id).
    providerTxnId: { type: String, default: null },
    // Sender-side id, when the email shows it, as `<institution>:<ID>`.
    sourceInstitution: { type: String, default: null },
    senderTxnId: { type: String, default: null },
    senderTxnKey: { type: String, default: null },
    amount: { type: Number, required: true, min: 1, validate: Number.isSafeInteger },
    currency: { type: String, default: 'PKR' },
    // When the notification email reached the mailbox (Gmail's internal date). NOT the
    // transaction time: that is `transactionAt`, and only when the email states it.
    receivedAt: { type: Date, required: true },
    transactionAt: { type: Date, default: null },
    channel: { type: String, default: null }, // e.g. Raast, IBFT, wallet transfer (as stated)
    senderAccountTitle: { type: String, default: '' },
    senderAccountMasked: { type: String, default: '' }, // Raast ID / IBAN / masked account
    destinationAccountTitle: { type: String, default: '' },
    destinationAccountMasked: { type: String, default: '' },
    // The parsed email fields, printed and normalised (sanitised evidence for reconciliation).
    evidence: { type: mongoose.Schema.Types.Mixed, default: null },
    email: { type: ObjectId, ref: 'PaymentEmail', default: null },
    // Email authenticity as verified upstream (DKIM/SPF/sender); unauthenticated mail
    // can never confirm a booking.
    authentication: {
      verified: { type: Boolean, required: true },
      from: { type: String, default: '' },
      dkim: { type: String, default: null },
      spf: { type: String, default: null },
      dmarc: { type: String, default: null },
    },
    // SHA-256 of the normalised email body (audit / forwarded-copy detection).
    contentDigest: { type: String, default: null },
    intent: { type: ObjectId, ref: 'PaymentIntent', default: null },
    reservation: { type: ObjectId, ref: 'Reservation', default: null },
    status: { type: String, enum: INCOMING_STATUSES, default: 'received' },
    // Phase 5 matching: the latest deterministic decision (audit + review reasons) and the
    // booking it was evaluated against. `intent` is set only once matched.
    candidateIntent: { type: ObjectId, ref: 'PaymentIntent', default: null },
    matchDecision: { type: mongoose.Schema.Types.Mixed, default: null },
    matchAttempts: { type: Number, default: 0 },
    matchErrors: { type: Number, default: 0 },
    lastMatchedAt: { type: Date, default: null },
    // Phase 6: how a person resolved it, and refund tracking for money never kept.
    resolution: {
      type: new mongoose.Schema(
        {
          kind: { type: String, required: true },
          reason: { type: String, required: true, maxlength: 1000 },
          at: { type: Date, required: true },
          actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
          reservation: { type: mongoose.Schema.Types.ObjectId, ref: 'Reservation', default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    refund: { type: refundSchema, default: null },
    statusReason: { type: String, default: '' },
    history: { type: [paymentHistorySchema], default: [] },
    revision: { type: Number, default: 0 },
  },
  { timestamps: true },
);

const unique = (field) => ({
  unique: true,
  partialFilterExpression: { [field]: { $type: 'string' } },
});
incomingPaymentSchema.index({ gmailMessageId: 1 }, unique('gmailMessageId'));
incomingPaymentSchema.index({ provider: 1, providerTxnId: 1 }, unique('providerTxnId'));
incomingPaymentSchema.index({ senderTxnKey: 1 }, unique('senderTxnKey'));
incomingPaymentSchema.index({ contentDigest: 1 }, { sparse: true });
incomingPaymentSchema.index({ status: 1, receivedAt: -1 }); // reconciliation queue
incomingPaymentSchema.index({ amount: 1, receivedAt: -1 }); // matching candidates
incomingPaymentSchema.index({ status: 1, lastMatchedAt: 1 }); // recovery sweep
incomingPaymentSchema.index({ candidateIntent: 1 }, { sparse: true });
incomingPaymentSchema.index(
  { 'refund.reference': 1 },
  { unique: true, partialFilterExpression: { 'refund.reference': { $type: 'string' } } },
);

export const IncomingPayment =
  mongoose.models.IncomingPayment ?? mongoose.model('IncomingPayment', incomingPaymentSchema);
