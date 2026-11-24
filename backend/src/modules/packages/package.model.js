import mongoose from 'mongoose';

export const MAX_PACKAGE_COMPONENTS = 20;
export const MAX_COMPONENT_QUANTITY = 20;

const componentSchema = new mongoose.Schema(
  {
    equipment: { type: mongoose.Schema.Types.ObjectId, ref: 'Equipment', required: true },
    quantity: { type: Number, required: true, min: 1, max: MAX_COMPONENT_QUANTITY },
  },
  { _id: false },
);

/**
 * A predefined bundle of existing equipment (not a physical asset). Booking a
 * package expands it into equipment line items that go through the normal
 * reservation engine; its price is the sum of the component charges.
 */
const packageSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 120 },
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 2000, default: '' },
    components: {
      type: [componentSchema],
      validate: (list) => list.length >= 1 && list.length <= MAX_PACKAGE_COMPONENTS,
    },
    status: { type: String, enum: ['active', 'archived'], default: 'active', required: true },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, optimisticConcurrency: true },
);

packageSchema.index({ slug: 1 }, { unique: true });
packageSchema.index({ status: 1, name: 1 });
packageSchema.index({ 'components.equipment': 1 });

export const RentalPackage =
  mongoose.models.RentalPackage ?? mongoose.model('RentalPackage', packageSchema);
