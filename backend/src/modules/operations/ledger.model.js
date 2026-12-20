import mongoose from 'mongoose';

/**
 * Append-only financial activity for a reservation. Entries are never edited
 * or deleted; corrections are new entries (e.g. an adjustment credit that
 * references the late fee it reduces). Totals are always computed from the
 * entries, never stored and overwritten.
 *
 * All amounts are positive whole PKR; the entry TYPE says which way money moves.
 */
export const LEDGER_TYPES = Object.freeze({
  // Charges (what the customer owes). RentFlow records charges and cash, not recognised
  // revenue; refundable deposits are never charges.
  rental_charge: 'charge',
  extension_charge: 'charge',
  late_fee: 'charge',
  damage_charge: 'charge',
  missing_accessory_charge: 'charge',
  // Replacement value of a unit declared lost / stolen / not returned (staff-decided).
  loss_charge: 'charge',
  adjustment_charge: 'charge',
  adjustment_credit: 'credit', // reduces charges
  // Money received against charges.
  rental_payment: 'payment',
  // Refundable security deposit movements (held separately from revenue).
  deposit_collected: 'deposit',
  deposit_deduction: 'deposit', // moves held deposit onto charges
  deposit_refund: 'deposit',
  // Money returned to the customer (overpayment).
  refund: 'refund',
});

export const PAYMENT_METHODS = Object.freeze([
  'cash',
  'bank_transfer',
  'card_terminal',
  'mobile_wallet',
  'nayapay',
  'other',
]);

const ledgerSchema = new mongoose.Schema(
  {
    reservation: { type: mongoose.Schema.Types.ObjectId, ref: 'Reservation', required: true },
    type: { type: String, enum: Object.keys(LEDGER_TYPES), required: true },
    amount: {
      type: Number,
      required: true,
      min: 1,
      validate: { validator: Number.isSafeInteger, message: 'Amounts must be whole rupees' },
    },
    method: { type: String, enum: [...PAYMENT_METHODS, null], default: null },
    reference: { type: String, default: '' }, // e.g. receipt number — never card data
    reason: { type: String, default: '' },
    // Optional links to what the entry is about.
    allocation: { type: mongoose.Schema.Types.ObjectId, default: null },
    inspection: { type: mongoose.Schema.Types.ObjectId, ref: 'Inspection', default: null },
    extension: { type: mongoose.Schema.Types.ObjectId, default: null },
    relatedEntry: { type: mongoose.Schema.Types.ObjectId, ref: 'LedgerEntry', default: null },
    // Verified-payment provenance (payment-based confirmation): the expected payment
    // and the provider-reported money it came from.
    paymentIntent: { type: mongoose.Schema.Types.ObjectId, ref: 'PaymentIntent', default: null },
    incomingPayment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'IncomingPayment',
      default: null,
    },
    // Late-fee calculation details, preserved for audit.
    calculation: { type: mongoose.Schema.Types.Mixed, default: null },
    actorType: { type: String, enum: ['vendor', 'customer', 'system'], required: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Deduplicates retries and system postings (unique per reservation).
    idempotencyKey: { type: String, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

ledgerSchema.index({ reservation: 1, idempotencyKey: 1 }, { unique: true });
ledgerSchema.index({ reservation: 1, createdAt: 1 });
ledgerSchema.index({ type: 1, createdAt: -1 });
// One posting of each type per provider payment, across ALL reservations: the same
// incoming money can never be credited twice.
ledgerSchema.index(
  { incomingPayment: 1, type: 1 },
  { unique: true, partialFilterExpression: { incomingPayment: { $type: 'objectId' } } },
);

// Append-only: refuse every update or delete issued through Mongoose.
for (const hook of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
]) {
  ledgerSchema.pre(hook, function refuse() {
    throw new Error('Ledger entries are append-only');
  });
}

export const LedgerEntry =
  mongoose.models.LedgerEntry ?? mongoose.model('LedgerEntry', ledgerSchema);
