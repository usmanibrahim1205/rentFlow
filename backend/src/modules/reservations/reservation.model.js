import mongoose from 'mongoose';

/**
 * Phase 4 statuses. Phase 5 adds lifecycle states (preparation, checked out,
 * returned, …) by extending this list and the transition table — existing
 * documents stay valid because nothing here depends on the list being final.
 */
export const RESERVATION_STATUSES = Object.freeze([
  'pending_confirmation',
  'confirmed',
  'rejected',
  'cancelled',
  'expired',
]);

export const TERMINAL_STATUSES = Object.freeze(['rejected', 'cancelled', 'expired']);

export const RESERVATION_TRANSITIONS = Object.freeze({
  pending_confirmation: ['confirmed', 'rejected', 'cancelled', 'expired'],
  confirmed: ['cancelled'],
  rejected: [],
  cancelled: [],
  expired: [],
});

const { ObjectId } = mongoose.Schema.Types;
const pkr = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };

// Prices and charges are copied at booking time, so later price edits never
// change what an existing reservation costs.
const linePricingSchema = new mongoose.Schema(
  {
    dailyRate: pkr,
    hourlyRate: { type: Number, default: null },
    securityDeposit: pkr,
    billableHours: pkr,
    days: pkr, // daily periods charged per unit
    hours: pkr, // extra hours charged per unit
    unitCharge: pkr, // rental charge for one unit
    rentalCharge: pkr, // unitCharge × quantity
    deposit: pkr, // securityDeposit × quantity
  },
  { _id: false },
);

const packageSnapshotSchema = new mongoose.Schema(
  {
    package: { type: ObjectId, ref: 'RentalPackage', required: true },
    name: { type: String, required: true },
    slug: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const itemSchema = new mongoose.Schema({
  equipment: { type: ObjectId, ref: 'Equipment', required: true },
  equipmentName: { type: String, required: true },
  equipmentSlug: { type: String, required: true },
  brand: { type: String, default: '' },
  model: { type: String, default: '' },
  quantity: { type: Number, required: true, min: 1 },
  units: [{ type: ObjectId, ref: 'EquipmentUnit' }],
  // Asset codes at booking time (staff-facing history; never shown to customers).
  unitAssetCodes: [{ type: String }],
  pricing: { type: linePricingSchema, required: true },
  // Set when this line came from a rental package.
  package: { type: packageSnapshotSchema, default: null },
});

const historySchema = new mongoose.Schema(
  {
    from: { type: String, default: null },
    to: { type: String, required: true },
    at: { type: Date, required: true },
    actorType: { type: String, enum: ['customer', 'vendor', 'system'], required: true },
    actor: { type: ObjectId, ref: 'User', default: null },
    reason: { type: String, default: '' },
  },
  { _id: false },
);

const reservationSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true },
    customer: { type: ObjectId, ref: 'User', required: true },
    customerSnapshot: {
      fullName: { type: String, required: true },
      email: { type: String, required: true },
    },
    // Half-open interval [startAt, endAt), stored in UTC.
    startAt: { type: Date, required: true },
    endAt: { type: Date, required: true },
    status: { type: String, enum: RESERVATION_STATUSES, required: true },
    items: { type: [itemSchema], validate: (list) => list.length > 0 },
    packages: { type: [packageSnapshotSchema], default: [] },
    // Flattened copy of every allocated unit, indexed for conflict queries.
    allocatedUnits: [{ type: ObjectId, ref: 'EquipmentUnit' }],
    pricing: {
      currency: { type: String, default: 'PKR' },
      billableHours: pkr,
      rentalSubtotal: pkr,
      depositTotal: pkr,
      totalPayable: pkr,
    },
    // Pending reservations block their units only until this moment.
    holdExpiresAt: { type: Date, default: null },
    customerNotes: { type: String, default: '', maxlength: 1000 },
    vendorNotes: { type: String, default: '', maxlength: 2000 },
    statusReason: { type: String, default: '' },
    statusHistory: { type: [historySchema], default: [] },
    // Customer-scoped idempotency for creation.
    idempotencyKey: { type: String, default: undefined },
    requestHash: { type: String, default: undefined },
  },
  { timestamps: true },
);

reservationSchema.index({ reference: 1 }, { unique: true });
reservationSchema.index({ customer: 1, createdAt: -1 }); // customer history
reservationSchema.index({ status: 1, startAt: 1 }); // vendor lists / upcoming
reservationSchema.index({ startAt: 1, endAt: 1 }); // date-range filters
reservationSchema.index({ allocatedUnits: 1, startAt: 1, endAt: 1 }); // unit conflict checks
reservationSchema.index({ 'items.equipment': 1, status: 1 }); // inventory integrity checks
reservationSchema.index(
  { holdExpiresAt: 1 },
  { partialFilterExpression: { status: 'pending_confirmation' } },
); // expiry sweep
reservationSchema.index(
  { customer: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);

export const Reservation =
  mongoose.models.Reservation ?? mongoose.model('Reservation', reservationSchema);
