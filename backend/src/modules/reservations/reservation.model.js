import mongoose from 'mongoose';

/**
 * Full rental lifecycle (Phase 5). Phase 4 documents only ever used the first
 * five values, so they remain valid as-is.
 */
export const RESERVATION_STATUSES = Object.freeze([
  'pending_confirmation',
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
  'awaiting_inspection',
  'completed',
  'rejected',
  'cancelled',
  'expired',
]);

export const TERMINAL_STATUSES = Object.freeze(['completed', 'rejected', 'cancelled', 'expired']);

/** Before checkout: units are scheduled but not yet with the customer. */
export const PRE_CHECKOUT_STATUSES = Object.freeze([
  'pending_confirmation',
  'confirmed',
  'preparing',
  'ready_for_pickup',
]);

/** After checkout: at least one unit has left the shop. */
export const RENTAL_STATUSES = Object.freeze([
  'active',
  'overdue',
  'partially_returned',
  'awaiting_inspection',
]);

/**
 * Every allowed status change. Anything not listed is refused. The
 * post-checkout statuses are derived from the allocations (see lifecycle.js);
 * these edges are the only ways they can change.
 */
export const RESERVATION_TRANSITIONS = Object.freeze({
  pending_confirmation: ['confirmed', 'rejected', 'cancelled', 'expired'],
  confirmed: ['preparing', 'cancelled'],
  preparing: ['ready_for_pickup', 'cancelled'],
  ready_for_pickup: ['active', 'preparing', 'cancelled'],
  active: ['overdue', 'partially_returned', 'awaiting_inspection'],
  overdue: ['active', 'partially_returned', 'awaiting_inspection'],
  partially_returned: ['overdue', 'active', 'awaiting_inspection'],
  awaiting_inspection: ['completed'],
  completed: [],
  rejected: [],
  cancelled: [],
  expired: [],
});

/** Physical lifecycle of one allocated unit within a reservation. */
export const ALLOCATION_STATES = Object.freeze([
  'allocated',
  'prepared',
  'checked_out',
  'returned',
  'inspected',
  // Declared lost / stolen / permanently unreturned by staff with evidence (never a
  // fake return). Final for this rental; the unit leaves the bookable inventory.
  'lost',
]);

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

// ---- Phase 5: lifecycle records -------------------------------------------

const evidenceSchema = new mongoose.Schema(
  {
    key: { type: String, required: true }, // private evidence storage key
    stage: { type: String, enum: ['checkout', 'return', 'inspection', 'loss'], required: true },
    contentType: { type: String, required: true },
    size: { type: Number, required: true },
    uploadedBy: { type: ObjectId, ref: 'User', required: true },
    at: { type: Date, required: true },
  },
  { _id: false },
);

const conditionSchema = new mongoose.Schema(
  {
    grade: { type: String, default: null },
    notes: { type: String, default: '' },
    accessories: [{ type: String }],
  },
  { _id: false },
);

/** A staff-authorised loss / theft / non-return declaration with its evidence. */
const lossSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['lost', 'stolen', 'not_returned'], required: true },
    declaredAt: { type: Date, required: true },
    declaredBy: { type: ObjectId, ref: 'User', required: true },
    // Documented evidence: what happened, how the customer was contacted, any report.
    summary: { type: String, required: true, maxlength: 2000 },
    contactAttempts: { type: String, default: '', maxlength: 2000 },
    policeReportReference: { type: String, default: '', maxlength: 120 },
    customerStatement: { type: String, default: '', maxlength: 2000 },
    // Late fees accrued until the declaration (finalised with it), and the staff-decided
    // replacement charge, if any.
    lateFeeCharged: { type: Number, default: 0 },
    chargeAmount: { type: Number, default: 0 },
    chargeReason: { type: String, default: '', maxlength: 1000 },
    // Set if the unit is found and comes back later (the declaration itself is kept).
    recoveredAt: { type: Date, default: null },
    recoveredBy: { type: ObjectId, ref: 'User', default: null },
    recoveryNote: { type: String, default: '', maxlength: 1000 },
    idempotencyKey: { type: String, default: null },
  },
  { _id: false },
);

/**
 * Physical lifecycle of ONE allocated unit:
 * allocated → prepared → checked_out → returned → inspected.
 * The reservation status is derived from these records after checkout.
 */
const allocationSchema = new mongoose.Schema({
  unit: { type: ObjectId, ref: 'EquipmentUnit', required: true },
  equipment: { type: ObjectId, ref: 'Equipment', required: true },
  itemIndex: { type: Number, required: true },
  assetCode: { type: String, default: '' },
  state: {
    type: String,
    enum: ['allocated', 'prepared', 'checked_out', 'returned', 'inspected', 'lost'],
    default: 'allocated',
  },
  preparedAt: { type: Date, default: null },
  preparedBy: { type: ObjectId, ref: 'User', default: null },
  preparationNotes: { type: String, default: '' },
  accessoriesVerified: [{ type: String }],
  checkedOutAt: { type: Date, default: null },
  checkedOutBy: { type: ObjectId, ref: 'User', default: null },
  outgoingCondition: { type: conditionSchema, default: null },
  returnedAt: { type: Date, default: null },
  returnedBy: { type: ObjectId, ref: 'User', default: null },
  returnedAccessories: [{ type: String }],
  missingAccessories: [{ type: String }],
  customerReportedIssues: { type: String, default: '' },
  returnNotes: { type: String, default: '' },
  // Idempotency-Key of the return request that brought this unit back (replays).
  returnKey: { type: String, default: null },
  // Set by the overdue sweep the first time this unit is outstanding past the end.
  overdueSince: { type: Date, default: null },
  lateFee: {
    overdueMinutes: { type: Number, default: 0 },
    billableMinutes: { type: Number, default: 0 },
    billableHours: { type: Number, default: 0 },
    method: { type: String, default: null },
    amount: { type: Number, default: 0 },
    finalizedAt: { type: Date, default: null },
  },
  inspection: { type: ObjectId, ref: 'Inspection', default: null },
  inspectionResult: { type: String, enum: ['pass', 'fail', null], default: null },
  evidence: { type: [evidenceSchema], default: [] },
  // Phase 6: automatic AI analysis waiting to run after return photos (persisted so a
  // restart never loses it; the autopilot sweep runs it once the unit is returned).
  autoAnalysis: {
    type: new mongoose.Schema(
      {
        dueAt: { type: Date, required: true },
        requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        attempts: { type: Number, default: 0 },
        lastError: { type: String, default: '' },
      },
      { _id: false },
    ),
    default: null,
  },
  // Loss declaration (staff-authorised, documented). Null for every normal unit.
  loss: { type: lossSchema, default: null },
});

const extensionSchema = new mongoose.Schema({
  fromEndAt: { type: Date, required: true },
  toEndAt: { type: Date, required: true },
  units: [{ type: ObjectId, ref: 'EquipmentUnit' }],
  lines: [
    {
      _id: false,
      itemIndex: Number,
      quantity: Number,
      unitCharge: Number,
      charge: Number,
    },
  ],
  totalCharge: { type: Number, required: true, min: 0 },
  // Late fees accrued up to the extension (vendor extending an overdue rental).
  lateFeesPosted: { type: Number, default: 0 },
  // When extension rent starts: the old end, or — for an overdue extension —
  // the approval time (the elapsed overdue time is covered by late fees only).
  // Null on extensions recorded before Phase 10B (rent started at fromEndAt).
  rentFrom: { type: Date, default: null },
  actorType: { type: String, enum: ['customer', 'vendor', 'system'], required: true },
  // Null only when the lifecycle policy approved it (paid extension request).
  actor: {
    type: ObjectId,
    ref: 'User',
    default: null,
    required() {
      return this.actorType !== 'system';
    },
  },
  idempotencyKey: { type: String, default: null },
  // Batch B: the customer's extension request this extension approved (null = vendor-initiated).
  request: { type: ObjectId, ref: 'ExtensionRequest', default: null },
  at: { type: Date, required: true },
});

/** Something a vendor must look at (e.g. an allocated unit went into maintenance). */
const attentionSchema = new mongoose.Schema({
  type: {
    type: String,
    enum: [
      'unit_unavailable',
      'late_return_risk',
      'turnaround_risk',
      'missed_pickup',
      // Exception-driven operations: raised only when automation could not resolve it.
      'overdue_escalation',
      'substitution_needed',
    ],
    required: true,
  },
  // Null for reservation-level flags (missed_pickup).
  unit: { type: ObjectId, ref: 'EquipmentUnit', default: null },
  allocation: { type: ObjectId, default: null },
  maintenance: { type: ObjectId, ref: 'MaintenanceRecord', default: null },
  sourceReservation: { type: ObjectId, ref: 'Reservation', default: null },
  message: { type: String, required: true },
  detectedAt: { type: Date, required: true },
  resolvedAt: { type: Date, default: null },
  resolution: { type: String, default: '' },
});

/**
 * The customer's own acknowledgement of a handover (pickup), captured on their device.
 * `snapshotHash` fingerprints exactly what they saw (units, condition, accessories,
 * money owed, terms version); checkout accepts it only while it still matches.
 */
const acknowledgementSchema = new mongoose.Schema({
  stage: { type: String, enum: ['pickup'], required: true },
  version: { type: Number, required: true },
  termsVersion: { type: String, required: true },
  snapshotHash: { type: String, required: true },
  snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
  at: { type: Date, required: true },
  by: { type: ObjectId, ref: 'User', required: true },
  channel: { type: String, enum: ['web', 'vendor_device'], default: 'web' },
  usedAt: { type: Date, default: null },
});

const reassignmentSchema = new mongoose.Schema(
  {
    allocation: { type: ObjectId, required: true },
    fromUnit: { type: ObjectId, ref: 'EquipmentUnit', required: true },
    fromAssetCode: { type: String, default: '' },
    toUnit: { type: ObjectId, ref: 'EquipmentUnit', required: true },
    toAssetCode: { type: String, default: '' },
    reason: { type: String, required: true },
    // Null when the automation substituted an equivalent unit.
    by: { type: ObjectId, ref: 'User', default: null },
    actorType: { type: String, enum: ['vendor', 'system'], default: 'vendor' },
    at: { type: Date, required: true },
  },
  { _id: false },
);

const policySchema = new mongoose.Schema(
  {
    version: { type: Number, required: true },
    turnaroundMinutes: { type: Number, required: true },
    lateFee: {
      graceMinutes: { type: Number, required: true },
      hourlyFeePerUnit: { type: Number, required: true },
    },
    snapshotAt: { type: Date, required: true },
  },
  { _id: false },
);

/**
 * How this booking gets confirmed (payment-based confirmation, Foundations).
 * Null on every booking made before it: those follow the manual vendor approval.
 */
const paymentMetaSchema = new mongoose.Schema(
  {
    mode: { type: String, enum: ['manual', 'prepaid'], required: true },
    intent: { type: ObjectId, ref: 'PaymentIntent', default: null },
    // Mirror of the intent's status (Phase 6) so vendor lists and counts can filter on it.
    status: { type: String, default: null },
    // A replacement booking created from a late payment for this (closed) booking.
    replacementOf: { type: ObjectId, ref: 'Reservation', default: null },
    confirmedBy: { type: ObjectId, ref: 'User', default: null },
    depositRequired: { type: Number, default: 0 },
    // Amount the customer must send now (base advance + unique top-up).
    advanceRequired: { type: Number, default: 0 },
    graceGrantedAt: { type: Date, default: null },
    confirmedVia: {
      type: String,
      enum: ['vendor', 'payment', 'zero_deposit', null],
      default: null,
    },
    confirmedAt: { type: Date, default: null },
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

    // ---- Phase 5 (all optional, so Phase 4 documents stay valid) ----------
    // The period as first agreed; `endAt` moves with extensions.
    originalEndAt: { type: Date, default: null },
    // Turnaround buffer applied when this reservation was booked (0 = Phase 4).
    bufferMinutes: { type: Number, default: 0 },
    allocations: { type: [allocationSchema], default: undefined },
    allocationHistory: { type: [reassignmentSchema], default: [] },
    extensions: { type: [extensionSchema], default: [] },
    preparation: {
      startedAt: { type: Date, default: null },
      startedBy: { type: ObjectId, ref: 'User', default: null },
      readyAt: { type: Date, default: null },
      readyBy: { type: ObjectId, ref: 'User', default: null },
    },
    checkout: {
      at: { type: Date, default: null },
      by: { type: ObjectId, ref: 'User', default: null },
      customerAcknowledged: { type: Boolean, default: false },
      // Phase 4: how the customer acknowledged (their own device, or in person to staff).
      acknowledgement: {
        method: { type: String, enum: ['digital', 'in_person', null], default: null },
        version: { type: Number, default: null },
        snapshotHash: { type: String, default: null },
      },
      // Units recorded differently from the prepared record.
      discrepancies: { type: Number, default: 0 },
      notes: { type: String, default: '' },
      idempotencyKey: { type: String, default: null },
      // Authorised, audited exception to a configured handover payment requirement.
      exception: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    // Operational policy (late fees, turnaround) snapshotted at confirmation.
    policy: { type: policySchema, default: null },
    attention: { type: [attentionSchema], default: [] },
    completion: {
      at: { type: Date, default: null },
      by: { type: ObjectId, ref: 'User', default: null },
      financialStatus: {
        type: String,
        enum: ['settled', 'outstanding', 'refund_due', null],
        default: null,
      },
      note: { type: String, default: '' },
      // Operational completion and financial settlement are separate: an outstanding
      // completed rental stays payable and becomes `settled` when the balance is paid.
      settledAt: { type: Date, default: null },
      // 'system' when the automation completed it (all conditions verified).
      actorType: { type: String, enum: ['vendor', 'system', null], default: null },
    },
    // Versioned digital acknowledgements of the handover by the customer.
    acknowledgements: { type: [acknowledgementSchema], default: [] },
    // Automation bookkeeping (idempotent markers; never business state on their own).
    automation: {
      preparationStartedBy: { type: String, enum: ['vendor', 'system', null], default: null },
      readyBy: { type: String, enum: ['vendor', 'system', null], default: null },
      escalatedAt: { type: Date, default: null },
      noShowCancelledAt: { type: Date, default: null },
      settlementCheckedAt: { type: Date, default: null },
    },
    // Concurrency token for money movements on this reservation.
    financeRevision: { type: Number, default: 0 },
    // Payment-based confirmation metadata; null = legacy / manual approval.
    payment: { type: paymentMetaSchema, default: null },
  },
  { timestamps: true },
);

reservationSchema.index({ reference: 1 }, { unique: true });
reservationSchema.index(
  { 'allocations.autoAnalysis.dueAt': 1 },
  { partialFilterExpression: { 'allocations.autoAnalysis.dueAt': { $type: 'date' } } },
); // pending automatic inspection analyses
reservationSchema.index({ customer: 1, createdAt: -1 }); // customer history
reservationSchema.index({ status: 1, startAt: 1 }); // vendor lists / upcoming
reservationSchema.index({ startAt: 1, endAt: 1 }); // date-range filters
// Phase 10A: the vendor list's default order ({ startAt, _id }) — avoids a
// collection scan plus in-memory sort of every reservation.
reservationSchema.index({ startAt: 1, _id: 1 });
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
reservationSchema.index({ 'allocations.unit': 1, status: 1 }); // unit custody / history
reservationSchema.index({ status: 1, endAt: 1 }); // overdue sweep, expected returns
reservationSchema.index({ 'attention.resolvedAt': 1 }, { sparse: true }); // vendor attention queue
reservationSchema.index({ 'payment.intent': 1 }, { sparse: true });
reservationSchema.index({ 'payment.mode': 1, 'payment.status': 1, status: 1 }, { sparse: true });

export const Reservation =
  mongoose.models.Reservation ?? mongoose.model('Reservation', reservationSchema);
