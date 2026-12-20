import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/**
 * Post-return inspection of one physical unit from one reservation. The
 * outgoing (checkout) and return conditions are copied in so the record
 * stands on its own even if the reservation is edited later.
 */
const inspectionSchema = new mongoose.Schema(
  {
    reservation: { type: ObjectId, ref: 'Reservation', required: true },
    allocation: { type: ObjectId, required: true },
    unit: { type: ObjectId, ref: 'EquipmentUnit', required: true },
    equipment: { type: ObjectId, ref: 'Equipment', required: true },
    customer: { type: ObjectId, ref: 'User', required: true },
    inspector: { type: ObjectId, ref: 'User', required: true },
    outgoing: {
      at: Date,
      grade: String,
      notes: String,
      accessories: [String],
    },
    returnRecord: {
      at: Date,
      returnedAccessories: [String],
      missingAccessories: [String],
      customerReportedIssues: String,
      notes: String,
    },
    conditionGrade: {
      type: String,
      enum: ['new', 'excellent', 'good', 'fair', 'poor'],
      required: true,
    },
    checklist: [
      { _id: false, item: { type: String, required: true }, passed: Boolean, note: String },
    ],
    missingAccessories: [{ type: String }],
    damageDescription: { type: String, default: '' },
    faultDescription: { type: String, default: '' },
    notes: { type: String, default: '' }, // internal — never shown to customers
    beforePhotos: [{ type: String }], // private evidence keys (checkout)
    afterPhotos: [{ type: String }], // private evidence keys (return + inspection)
    result: { type: String, enum: ['pass', 'fail'], required: true },
    recommendedAction: {
      type: String,
      enum: ['none', 'clean', 'repair', 'replace_part', 'retire'],
      default: 'none',
    },
    maintenance: { type: ObjectId, ref: 'MaintenanceRecord', default: null },
    // Vendor's explicit decision about charging for damage / missing items.
    chargeDecision: {
      decision: { type: String, enum: ['charged', 'waived', null], default: null },
      decidedBy: { type: ObjectId, ref: 'User', default: null },
      decidedAt: { type: Date, default: null },
      reason: { type: String, default: '' },
      // 'policy': missing accessories charged automatically at the shop's approved
      // replacement prices (no damage, no customer-reported issue); otherwise staff.
      decidedVia: { type: String, enum: ['vendor', 'policy', null], default: null },
      calculation: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    // Phase 6: the staff member's explicit confirmations (never inferred, never AI).
    confirmations: {
      condition: { type: Boolean, default: false },
      functional: { type: Boolean, default: false },
      safe: { type: Boolean, default: false },
    },
    // Streamlined path: unchanged equipment confirmed in a bulk action.
    streamlined: { type: Boolean, default: false },
    // The AI analysis whose reviewed findings populated this form, if any (advisory).
    aiAnalysis: { type: ObjectId, default: null },
    aiFindingsApplied: { type: Number, default: 0 },
  },
  { timestamps: true },
);

inspectionSchema.index({ reservation: 1, allocation: 1 }, { unique: true });
inspectionSchema.index({ unit: 1, createdAt: -1 });

/** Inspections that found something a vendor must decide whether to charge for. */
export function needsChargeDecision(inspection) {
  return (
    inspection.result === 'fail' ||
    inspection.missingAccessories.length > 0 ||
    Boolean(inspection.damageDescription)
  );
}

export const Inspection =
  mongoose.models.Inspection ?? mongoose.model('Inspection', inspectionSchema);
