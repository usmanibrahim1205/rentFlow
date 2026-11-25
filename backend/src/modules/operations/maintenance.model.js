import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

export const MAINTENANCE_STATUSES = Object.freeze(['open', 'in_progress', 'completed']);
export const ACTIVE_MAINTENANCE = Object.freeze(['open', 'in_progress']);

const maintenanceSchema = new mongoose.Schema(
  {
    unit: { type: ObjectId, ref: 'EquipmentUnit', required: true },
    equipment: { type: ObjectId, ref: 'Equipment', required: true },
    source: {
      type: { type: String, enum: ['inspection', 'fault_report', 'manual'], required: true },
      reservation: { type: ObjectId, ref: 'Reservation', default: null },
      inspection: { type: ObjectId, ref: 'Inspection', default: null },
    },
    fault: { type: String, required: true, maxlength: 2000 },
    status: { type: String, enum: MAINTENANCE_STATUSES, default: 'open', required: true },
    notes: [
      {
        _id: false,
        text: { type: String, required: true },
        by: { type: ObjectId, ref: 'User', required: true },
        at: { type: Date, required: true },
      },
    ],
    estimatedCost: { type: Number, default: null, min: 0 },
    actualCost: { type: Number, default: null, min: 0 },
    openedAt: { type: Date, required: true },
    openedBy: { type: ObjectId, ref: 'User', required: true },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
    completedBy: { type: ObjectId, ref: 'User', default: null },
    // Explicit condition check required before completion.
    verification: {
      conditionGrade: { type: String, default: null },
      notes: { type: String, default: '' },
      verifiedAt: { type: Date, default: null },
    },
    outcome: { type: String, enum: ['restored', 'kept_out_of_service', null], default: null },
  },
  { timestamps: true, optimisticConcurrency: true },
);

// At most one active (open / in-progress) maintenance record per unit.
maintenanceSchema.index(
  { unit: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['open', 'in_progress'] } } },
);
maintenanceSchema.index({ status: 1, openedAt: -1 });
maintenanceSchema.index({ unit: 1, openedAt: -1 });

export const MaintenanceRecord =
  mongoose.models.MaintenanceRecord ?? mongoose.model('MaintenanceRecord', maintenanceSchema);
