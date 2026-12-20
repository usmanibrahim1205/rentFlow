import mongoose from 'mongoose';

export const UNIT_STATUSES = Object.freeze(['available', 'maintenance', 'retired']);
export const CONDITION_GRADES = Object.freeze(['new', 'excellent', 'good', 'fair', 'poor']);

/**
 * Allowed operational status changes. `retired` is final: a retired unit is
 * kept for history (future reservations, inspections and maintenance records
 * reference units by _id) but can never return to service.
 *
 * Operational status is NOT booking availability; reservations (Phase 4)
 * decide whether an available unit is free on given dates.
 */
export const UNIT_STATUS_TRANSITIONS = Object.freeze({
  available: ['maintenance', 'retired'],
  maintenance: ['available', 'retired'],
  retired: [],
});

const unitSchema = new mongoose.Schema(
  {
    equipment: { type: mongoose.Schema.Types.ObjectId, ref: 'Equipment', required: true },
    // Physical label on the asset, e.g. "CAM-A7IV-001". Stored uppercase.
    assetCode: { type: String, required: true, trim: true, uppercase: true, maxlength: 40 },
    serialNumber: { type: String, trim: true, maxlength: 80, default: '' },
    status: { type: String, enum: UNIT_STATUSES, default: 'available', required: true },
    conditionGrade: { type: String, enum: CONDITION_GRADES, default: 'good', required: true },
    conditionNotes: { type: String, trim: true, maxlength: 1000, default: '' },
    acquiredOn: { type: Date, default: null },
    internalNotes: { type: String, trim: true, maxlength: 2000, default: '' },
    statusChangedAt: { type: Date, default: null },
    retiredAt: { type: Date, default: null },
    // Concurrency token for reservation allocation. Every transaction that
    // allocates this unit, confirms a booking of it, or changes its status
    // increments it, so concurrent transactions touching the same unit hit a
    // write conflict and one of them retries with fresh data.
    allocationRevision: { type: Number, default: 0 },
    // Physical custody, independent of the operational status above:
    // in_stock → checked_out (with a customer) → awaiting_inspection → in_stock.
    // Only an in_stock, available unit can be handed to a customer.
    physicalState: {
      type: String,
      // `lost`: declared lost / stolen / not returned on a rental; never bookable until it
      // is recovered (then inspected like any return).
      enum: ['in_stock', 'checked_out', 'awaiting_inspection', 'lost'],
      default: 'in_stock',
    },
    custodyReservation: { type: mongoose.Schema.Types.ObjectId, ref: 'Reservation', default: null },
    lostOn: {
      reservation: { type: mongoose.Schema.Types.ObjectId, ref: 'Reservation', default: null },
      at: { type: Date, default: null },
    },
  },
  { timestamps: true, optimisticConcurrency: true },
);

unitSchema.index({ assetCode: 1 }, { unique: true });
unitSchema.index({ equipment: 1, status: 1 });

export const EquipmentUnit =
  mongoose.models.EquipmentUnit ?? mongoose.model('EquipmentUnit', unitSchema);
