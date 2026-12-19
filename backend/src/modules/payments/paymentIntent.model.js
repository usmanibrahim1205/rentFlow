import mongoose from 'mongoose';
import { paymentHistorySchema, PAYMENT_ACTOR_TYPES } from './audit.js';

/**
 * One advance payment expected for one prepaid reservation.
 *
 * awaiting_payment → verifying (receipt submitted) → confirmed
 *                  ↘ needs_review (ambiguous / wrong amount) → confirmed | closed
 * expired / cancelled → needs_review only (a late payment enters reconciliation;
 * the booking itself is never revived: `bookingClosed` blocks confirmation).
 * needs_review → verifying: the shop asked the customer for corrected receipt details
 * while the hold is still live (evidence only; confirmation still needs the money).
 */
export const INTENT_STATUSES = Object.freeze([
  'awaiting_payment',
  'verifying',
  'needs_review',
  'confirmed',
  'expired',
  'cancelled',
  'closed',
]);

export const INTENT_TRANSITIONS = Object.freeze({
  awaiting_payment: ['verifying', 'needs_review', 'expired', 'cancelled'],
  verifying: ['confirmed', 'needs_review', 'expired', 'cancelled'],
  needs_review: ['confirmed', 'closed', 'cancelled', 'verifying'],
  expired: ['needs_review'],
  cancelled: ['needs_review'],
  confirmed: [],
  closed: [],
});

/** Statuses in which the customer may still pay or upload a receipt. */
export const PAYABLE_INTENT_STATUSES = Object.freeze(['awaiting_payment', 'verifying']);

const { ObjectId } = mongoose.Schema.Types;
const pkr = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };

const receiptSchema = new mongoose.Schema({
  // Private evidence storage key; the image never leaves private storage.
  storageKey: { type: String, required: true },
  contentType: { type: String, required: true },
  size: { type: Number, required: true, min: 1 },
  // SHA-256 of the uploaded bytes. One signal only: a re-encoded screenshot has a new
  // hash, so transaction identifiers below are checked as well.
  sha256: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  // Sender-side identifiers (e.g. the JazzCash TID) as `<institution>:<ID>`.
  sourceInstitution: { type: String, default: null },
  senderTxnId: { type: String, default: null },
  senderTxnKey: { type: String, default: null },
  // NayaPay's own transaction id, when the receipt shows it (never required to equal
  // the sender-side id).
  providerTxnId: { type: String, default: null },
  // Structured data read from the receipt (Gemini). Supporting evidence only, never
  // approval: { status, fields: {raw, normalized}, comparison, error, … }.
  extraction: { type: mongoose.Schema.Types.Mixed, default: null },
  // The customer's own corrections, kept apart from the extraction and never verified.
  corrections: { type: mongoose.Schema.Types.Mixed, default: null },
  status: { type: String, enum: ['submitted', 'accepted', 'rejected'], default: 'submitted' },
  submittedAt: { type: Date, required: true },
  submittedBy: { type: ObjectId, ref: 'User', required: true },
});

const paymentIntentSchema = new mongoose.Schema(
  {
    reservation: { type: ObjectId, ref: 'Reservation', required: true },
    customer: { type: ObjectId, ref: 'User', required: true },
    provider: { type: String, enum: ['nayapay'], default: 'nayapay' },
    currency: { type: String, default: 'PKR' },
    depositRequired: pkr,
    baseAdvance: pkr,
    // 0 only for a replacement booking that takes over a late payment (no unique amount).
    topUp: { ...pkr, min: 0, max: 99 },
    expectedAmount: pkr,
    // Present ONLY while the amount is reserved (unique among such intents). Kept after
    // the intent closes until `amountLockReleaseAt`, so a late payment of this amount
    // can never be matched to a newer booking.
    amountLock: { type: Number, default: undefined },
    amountLockReleaseAt: { type: Date, default: null },
    // Payee shown to the customer, copied when the intent was created.
    payee: {
      title: { type: String, required: true },
      account: { type: String, required: true },
      iban: { type: String, default: null },
    },
    windowOpenedAt: { type: Date, required: true },
    expiresAt: { type: Date, required: true }, // base window end
    // Single grace extension (receipt submitted before expiry, verification pending).
    graceUntil: { type: Date, default: null },
    graceGrantedAt: { type: Date, default: null },
    receiptSubmittedAt: { type: Date, default: null },
    receipts: { type: [receiptSchema], default: [] },
    // Set while a receipt upload is being stored: one upload per payment at a time.
    receiptUploadLock: { type: Date, default: null },
    // Phase 5: latest matching decision and the reasons a person must review.
    matchDecision: { type: mongoose.Schema.Types.Mixed, default: null },
    reviewReasons: { type: [String], default: [] },
    // Phase 6: the late payment this intent took over (replacement booking), if any.
    source: { type: String, enum: ['checkout', 'replacement'], default: 'checkout' },
    correctionRequests: {
      type: [
        new mongoose.Schema(
          {
            at: { type: Date, required: true },
            actor: { type: ObjectId, ref: 'User', default: null },
            message: { type: String, required: true, maxlength: 1000 },
            reason: { type: String, default: '', maxlength: 1000 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    incomingPayment: { type: ObjectId, ref: 'IncomingPayment', default: null },
    ledgerEntry: { type: ObjectId, ref: 'LedgerEntry', default: null },
    confirmedAt: { type: Date, default: null },
    // Set once the booking expired or was cancelled: confirmation is refused for good.
    bookingClosed: { type: Boolean, default: false },
    status: { type: String, enum: INTENT_STATUSES, required: true },
    statusReason: { type: String, default: '' },
    history: { type: [paymentHistorySchema], default: [] },
    createdBy: {
      actorType: { type: String, enum: PAYMENT_ACTOR_TYPES, required: true },
      actor: { type: ObjectId, ref: 'User', default: null },
    },
    // Concurrency token: every status change is conditional on it.
    revision: { type: Number, default: 0 },
  },
  { timestamps: true },
);

paymentIntentSchema.index({ reservation: 1 }, { unique: true });
paymentIntentSchema.index(
  { amountLock: 1 },
  { unique: true, partialFilterExpression: { amountLock: { $type: 'number' } } },
);
paymentIntentSchema.index(
  { amountLockReleaseAt: 1 },
  { partialFilterExpression: { amountLockReleaseAt: { $type: 'date' } } },
);
paymentIntentSchema.index({ status: 1, expiresAt: 1 });
paymentIntentSchema.index({ expectedAmount: 1, windowOpenedAt: -1 }); // matching candidates
paymentIntentSchema.index({ customer: 1, createdAt: -1 });
// Duplicate-evidence protection across all intents.
paymentIntentSchema.index(
  { 'receipts.sha256': 1 },
  { unique: true, partialFilterExpression: { 'receipts.sha256': { $type: 'string' } } },
);
paymentIntentSchema.index(
  { 'receipts.senderTxnKey': 1 },
  { unique: true, partialFilterExpression: { 'receipts.senderTxnKey': { $type: 'string' } } },
);
paymentIntentSchema.index(
  { 'receipts.providerTxnId': 1 },
  { unique: true, partialFilterExpression: { 'receipts.providerTxnId': { $type: 'string' } } },
);

export const PaymentIntent =
  mongoose.models.PaymentIntent ?? mongoose.model('PaymentIntent', paymentIntentSchema);
