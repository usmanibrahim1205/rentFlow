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
    // What the money is for. `advance` (missing on older records) confirms a prepaid
    // booking; `balance` / `extension` pay what is owed later (online.service.js).
    purpose: { type: String, enum: ['advance', 'balance', 'extension'], default: 'advance' },
    // Non-advance intents: the fixed accounting split posted when the money is verified
    // { depositPart, chargesPart, shortfall, shortfallFrom, postDeposit, postCharges,
    //   components }. Never changed after creation.
    settlement: { type: mongoose.Schema.Types.Mixed, default: null },
    extensionRequest: { type: ObjectId, ref: 'ExtensionRequest', default: null },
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

// One advance per booking (missing purpose = legacy advance); later online payments
// (balance, extension) are separate intents of the same booking.
paymentIntentSchema.index(
  { reservation: 1, purpose: 1 },
  {
    unique: true,
    name: 'reservation_advance_unique',
    partialFilterExpression: { purpose: 'advance' },
  },
);
paymentIntentSchema.index({ reservation: 1, createdAt: -1 });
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

/**
 * Startup migration: older databases have a unique `{reservation: 1}` index that allows
 * only one intent per booking. Legacy intents get `purpose: 'advance'` (so the partial
 * unique index covers them) and the old index is dropped. Idempotent.
 */
export async function ensurePaymentIntentIndexes() {
  const collection = PaymentIntent.collection;
  // 1. Legacy intents are booking advances.
  await collection.updateMany({ purpose: { $exists: false } }, { $set: { purpose: 'advance' } });
  // 2. Build the new one-advance-per-booking index BEFORE dropping the old one, so a crash
  //    or restart at any point never leaves advances without a uniqueness guarantee. The
  //    old index allowed one intent per booking, so this build cannot meet duplicates.
  await collection.createIndex(
    { reservation: 1, purpose: 1 },
    {
      unique: true,
      name: 'reservation_advance_unique',
      partialFilterExpression: { purpose: 'advance' },
    },
  );
  // 3. Only now allow several intents per booking (balance / extension payments).
  const indexes = await collection.indexes().catch(() => []);
  if (indexes.some((i) => i.name === 'reservation_1' && i.unique)) {
    await collection.dropIndex('reservation_1');
  }
}
