import mongoose from 'mongoose';

/**
 * Batch C: verified reviews. A review always belongs to ONE completed rental of the
 * customer who wrote it and to ONE target:
 *   equipment  an equipment item rented in that rental
 *   package    a package booked in that rental
 *   shop       the shop's service ("vendor experience"), any completed rental
 * Product ratings (equipment / package) and the shop rating are never mixed: every
 * aggregate is computed per (targetType, target).
 */

export const REVIEW_TARGET_TYPES = Object.freeze(['equipment', 'package', 'shop']);
/**
 * published  counted and shown publicly
 * hidden     hidden by a moderator (audited); not counted, not shown publicly
 * deleted    deleted by its author; text removed, not counted
 */
export const REVIEW_STATUSES = Object.freeze(['published', 'hidden', 'deleted']);
export const REVIEW_BODY_MAX = 2000;
export const REVIEW_BODY_MIN = 10;
export const RESPONSE_BODY_MAX = 1500;
/** The single shop (see docs/BATCH-C-REPORT.md §1). Kept explicit for future tenancy. */
export const SHOP_KEY = 'main';

const { ObjectId } = mongoose.Schema.Types;

const responseSchema = new mongoose.Schema(
  {
    body: { type: String, required: true, maxlength: RESPONSE_BODY_MAX },
    by: { type: ObjectId, ref: 'User', required: true },
    at: { type: Date, required: true },
    editedAt: { type: Date, default: null },
  },
  { _id: false },
);

const reviewSchema = new mongoose.Schema(
  {
    targetType: { type: String, enum: REVIEW_TARGET_TYPES, required: true },
    // Equipment or RentalPackage id; null for the shop.
    target: { type: ObjectId, default: null },
    shop: { type: String, default: SHOP_KEY },
    // Snapshot of the listing at review time (names survive renames and archiving).
    targetName: { type: String, default: '' },
    targetSlug: { type: String, default: null },
    customer: { type: ObjectId, ref: 'User', required: true },
    // Privacy-safe public name ("Casey C."), fixed when the review is written.
    displayName: { type: String, required: true, maxlength: 60 },
    reservation: { type: ObjectId, ref: 'Reservation', required: true },
    reservationReference: { type: String, required: true },
    rentalCompletedAt: { type: Date, default: null },
    rating: { type: Number, required: true, min: 1, max: 5, validate: Number.isInteger },
    body: { type: String, default: '', maxlength: REVIEW_BODY_MAX },
    status: { type: String, enum: REVIEW_STATUSES, default: 'published', required: true },
    publishedAt: { type: Date, required: true },
    editedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
    response: { type: responseSchema, default: null },
    moderation: {
      hiddenAt: { type: Date, default: null },
      hiddenBy: { type: ObjectId, ref: 'User', default: null },
      reason: { type: String, default: null },
      restoredAt: { type: Date, default: null },
    },
    // Open reports (moderation queue); kept in step by the report service.
    openReports: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, optimisticConcurrency: true },
);

// One review per rental and target — ever (deleted records stay to hold the slot).
reviewSchema.index({ reservation: 1, targetType: 1, target: 1 }, { unique: true });
// Public lists and aggregates. The second index covers the rating aggregation.
reviewSchema.index({ targetType: 1, target: 1, status: 1, publishedAt: -1, _id: -1 });
reviewSchema.index({ targetType: 1, target: 1, status: 1, rating: 1, publishedAt: -1 });
reviewSchema.index({ customer: 1, createdAt: -1 });
reviewSchema.index({ status: 1, publishedAt: -1 }); // vendor list
reviewSchema.index(
  { openReports: 1, updatedAt: -1 },
  { partialFilterExpression: { openReports: { $gt: 0 } } },
);

export const Review = mongoose.models.Review ?? mongoose.model('Review', reviewSchema);

/**
 * Append-only audit of everything that changes a review after it is written:
 * author edits and deletions, shop responses, moderation. No review text is copied here
 * (only lengths / ratings), so deleting a review really removes its text.
 */
export const REVIEW_AUDIT_ACTIONS = Object.freeze([
  'created',
  'republished',
  'edited',
  'deleted',
  'response_created',
  'response_edited',
  'response_deleted',
  'reported',
  'hidden',
  'restored',
  'report_dismissed',
]);

const auditSchema = new mongoose.Schema(
  {
    review: { type: ObjectId, ref: 'Review', required: true },
    action: { type: String, enum: REVIEW_AUDIT_ACTIONS, required: true },
    actor: { type: ObjectId, ref: 'User', required: true },
    actorRole: { type: String, enum: ['customer', 'vendor', 'moderator'], required: true },
    reason: { type: String, default: null, maxlength: 60 },
    note: { type: String, default: '', maxlength: 500 },
    fromStatus: { type: String, default: null },
    toStatus: { type: String, default: null },
    detail: { type: mongoose.Schema.Types.Mixed, default: undefined },
    at: { type: Date, required: true },
  },
  { versionKey: false },
);
auditSchema.index({ review: 1, at: 1 });
const refuse = function refuse() {
  throw new Error('Review audit records are append-only');
};
for (const hook of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
  'replaceOne',
]) {
  auditSchema.pre(hook, refuse);
}

export const ReviewAudit =
  mongoose.models.ReviewAudit ?? mongoose.model('ReviewAudit', auditSchema);
