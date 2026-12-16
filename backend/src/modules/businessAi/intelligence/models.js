import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Batch AI-4 — cached business intelligence (daily briefing, inventory insights).
 *
 * One document per (kind, key): the deterministic facts computed from the records, the
 * validated AI interpretation (or null → deterministic fallback), when it was generated and a
 * short generation lease (`busyUntil`) so concurrent dashboard visits / refresh clicks never
 * start duplicate model calls. Shop-wide (RentFlow is single-shop), never customer data.
 */
const insightSchema = new mongoose.Schema(
  {
    kind: { type: String, enum: ['briefing', 'inventory'], required: true },
    key: { type: String, required: true, maxlength: 80 },
    facts: { type: Mixed, default: null },
    interpretation: { type: Mixed, default: null },
    source: { type: String, enum: ['gemini', 'mock', 'fallback'], default: 'fallback' },
    fallbackReason: { type: String, default: null },
    model: { type: String, default: null },
    generatedAt: { type: Date, default: null },
    generatedBy: { type: ObjectId, ref: 'User', default: null },
    trigger: { type: String, enum: ['visit', 'refresh', 'schedule', 'tool'], default: 'visit' },
    busyUntil: { type: Date, default: null },
    generation: { type: Number, default: 0 },
  },
  { timestamps: true },
);
insightSchema.index({ kind: 1, key: 1 }, { unique: true });
// Old cache entries are housekeeping only.
insightSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 60 });

export const BusinessInsight =
  mongoose.models.BusinessInsight ?? mongoose.model('BusinessInsight', insightSchema);

/** Daily WhatsApp briefing delivery settings (singleton, optimistic version). */
const settingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'briefing' },
    enabled: { type: Boolean, default: false },
    recipient: { type: ObjectId, ref: 'User', default: null },
    time: { type: String, default: '08:00', match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    version: { type: Number, default: 1 },
    updatedBy: { type: ObjectId, ref: 'User', default: null },
    history: [
      {
        _id: false,
        version: Number,
        changedBy: ObjectId,
        changedAt: Date,
        enabled: Boolean,
        recipient: ObjectId,
        time: String,
      },
    ],
  },
  { timestamps: true },
);

export const BriefingDeliverySettings =
  mongoose.models.BriefingDeliverySettings ??
  mongoose.model('BriefingDeliverySettings', settingsSchema);

/**
 * Audit and duplicate prevention for scheduled deliveries: one row per Karachi day.
 * The audit row and a queued message job commit in the same transaction.
 */
const deliverySchema = new mongoose.Schema(
  {
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    recipient: { type: ObjectId, ref: 'User', default: null },
    status: { type: String, enum: ['queued', 'skipped'], required: true },
    reason: { type: String, default: null },
    job: { type: ObjectId, ref: 'NotificationJob', default: null },
    insight: { type: ObjectId, ref: 'BusinessInsight', default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
deliverySchema.index({ day: 1 }, { unique: true });

export const BriefingDelivery =
  mongoose.models.BriefingDelivery ?? mongoose.model('BriefingDelivery', deliverySchema);
