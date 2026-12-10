import mongoose from 'mongoose';

const { ObjectId } = mongoose.Schema.Types;

/** Listing kinds a customer can save or view (Batch A). */
export const LISTING_KINDS = Object.freeze(['equipment', 'package']);

/** Soft cap on saved listings per customer (bounded list, bounded page). */
export const MAX_WISHLIST = 100;
/** Most recent distinct listings kept per customer. */
export const MAX_RECENT = 20;
/** Views older than this are dropped by a TTL index. */
export const RECENT_RETENTION_DAYS = 90;

/**
 * One saved listing. `target` is the Equipment or RentalPackage id — never a copy of its
 * name or price: the wishlist always shows the catalogue as it is now. Saving reserves
 * nothing and guarantees neither price nor availability.
 */
const wishlistSchema = new mongoose.Schema(
  {
    customer: { type: ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: LISTING_KINDS, required: true },
    target: { type: ObjectId, required: true },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
wishlistSchema.index({ customer: 1, kind: 1, target: 1 }, { unique: true });
wishlistSchema.index({ customer: 1, createdAt: -1 });

export const WishlistEntry =
  mongoose.models.WishlistEntry ?? mongoose.model('WishlistEntry', wishlistSchema);

/**
 * The latest view of one listing by one customer (upserted, so a listing appears once
 * and moves to the front when viewed again). Only detail-page views of published
 * listings are recorded; nothing else about browsing is tracked.
 */
const recentSchema = new mongoose.Schema(
  {
    customer: { type: ObjectId, ref: 'User', required: true },
    kind: { type: String, enum: LISTING_KINDS, required: true },
    target: { type: ObjectId, required: true },
    viewedAt: { type: Date, required: true },
  },
  { versionKey: false },
);
recentSchema.index({ customer: 1, kind: 1, target: 1 }, { unique: true });
recentSchema.index({ customer: 1, viewedAt: -1 });
recentSchema.index({ viewedAt: 1 }, { expireAfterSeconds: RECENT_RETENTION_DAYS * 24 * 60 * 60 });

export const RecentView = mongoose.models.RecentView ?? mongoose.model('RecentView', recentSchema);
