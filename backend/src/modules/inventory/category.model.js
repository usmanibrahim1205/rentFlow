import mongoose from 'mongoose';

export const RECORD_STATUSES = Object.freeze(['active', 'archived']);

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 60 },
    // Stable public identifier used in catalogue URLs.
    slug: { type: String, required: true, trim: true, lowercase: true, maxlength: 60 },
    description: { type: String, trim: true, maxlength: 500, default: '' },
    status: { type: String, enum: RECORD_STATUSES, default: 'active', required: true },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, optimisticConcurrency: true },
);

categorySchema.index({ slug: 1 }, { unique: true });
categorySchema.index({ status: 1, name: 1 });

export const Category = mongoose.models.Category ?? mongoose.model('Category', categorySchema);
