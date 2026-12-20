import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Batch B: a customer's request to extend a rental. A request never changes the
 * rental by itself; the shop approves it and the existing extension engine
 * (`applyExtensionInTx`) applies it in the same transaction that marks the
 * request approved.
 *
 *   pending ──approve (same terms)──▶ approved
 *      │    └─approve (terms changed)─▶ awaiting_customer ──accept──▶ approved
 *      ├─reject──▶ rejected               ├─reject──▶ rejected
 *      ├─withdraw──▶ withdrawn            ├─withdraw──▶ withdrawn
 *      └─(no longer possible)──▶ expired  └─(no longer possible)──▶ expired
 */
export const EXTENSION_REQUEST_STATUSES = Object.freeze([
  'pending',
  'awaiting_customer',
  'approved',
  'rejected',
  'withdrawn',
  'expired',
]);
export const OPEN_EXTENSION_REQUEST_STATUSES = Object.freeze(['pending', 'awaiting_customer']);

const quoteSchema = new mongoose.Schema(
  {
    fromEndAt: { type: Date, required: true },
    toEndAt: { type: Date, required: true },
    additionalHours: { type: Number, required: true },
    overdue: { type: Boolean, default: false },
    rentFrom: { type: Date, default: null },
    lines: [
      {
        _id: false,
        itemIndex: Number,
        equipmentName: String,
        quantity: Number,
        unitCharge: Number,
        charge: Number,
      },
    ],
    totalCharge: { type: Number, required: true, min: 0 },
    lateFees: { type: mongoose.Schema.Types.Mixed, default: null },
    totalDue: { type: Number, required: true, min: 0 },
    quoteVersion: { type: String, required: true },
    quotedAt: { type: Date, required: true },
  },
  { _id: false },
);

const historySchema = new mongoose.Schema(
  {
    status: { type: String, enum: EXTENSION_REQUEST_STATUSES, required: true },
    at: { type: Date, required: true },
    actorType: { type: String, enum: ['customer', 'vendor', 'system'], required: true },
    actor: { type: ObjectId, ref: 'User', default: null },
    note: { type: String, default: '' },
  },
  { _id: false },
);

const extensionRequestSchema = new mongoose.Schema(
  {
    reservation: { type: ObjectId, ref: 'Reservation', required: true },
    customer: { type: ObjectId, ref: 'User', required: true },
    reference: { type: String, required: true },
    status: { type: String, enum: EXTENSION_REQUEST_STATUSES, required: true },
    // True while pending / awaiting the customer: at most one open request per rental.
    open: { type: Boolean, required: true },
    requestedEndAt: { type: Date, required: true },
    // The terms the customer asked for (never changed afterwards).
    quote: { type: quoteSchema, required: true },
    // Set when the shop approved but the terms had changed; the customer must accept them.
    revisedQuote: { type: quoteSchema, default: null },
    customerNote: { type: String, default: '', maxlength: 500 },
    // Customer-visible reason for a rejection (required) or expiry.
    reason: { type: String, default: '', maxlength: 500 },
    decidedBy: { type: ObjectId, ref: 'User', default: null },
    decidedAt: { type: Date, default: null },
    acceptedAt: { type: Date, default: null },
    // The extension record the approval created on the reservation.
    extension: { type: ObjectId, default: null },
    appliedAt: { type: Date, default: null },
    idempotencyKey: { type: String, required: true },
    // Phase 5 automation: the online payment that approves the request automatically once
    // verified, and the bounded hold that keeps the extra time free while it is paid.
    automated: { type: Boolean, default: false },
    payment: {
      intent: { type: ObjectId, ref: 'PaymentIntent', default: null },
      amount: { type: Number, default: null },
      dueAt: { type: Date, default: null },
    },
    hold: {
      units: { type: [ObjectId], default: undefined },
      fromAt: { type: Date, default: null },
      toAt: { type: Date, default: null },
      until: { type: Date, default: null },
    },
    history: { type: [historySchema], default: [] },
  },
  { timestamps: true },
);

extensionRequestSchema.index(
  { reservation: 1 },
  { unique: true, partialFilterExpression: { open: true }, name: 'one_open_request_per_rental' },
);
extensionRequestSchema.index({ customer: 1, idempotencyKey: 1 }, { unique: true });
extensionRequestSchema.index({ reservation: 1, createdAt: 1 });
extensionRequestSchema.index({ open: 1, createdAt: 1 }); // vendor queue
extensionRequestSchema.index(
  { 'hold.units': 1, 'hold.until': 1 },
  { partialFilterExpression: { 'hold.until': { $type: 'date' } } },
);

export const ExtensionRequest =
  mongoose.models.ExtensionRequest ?? mongoose.model('ExtensionRequest', extensionRequestSchema);
