import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { AiRequestLog } from './ai.models.js';

/**
 * AI usage limits shared by every AI feature (Phase 8).
 *
 * Limits are enforced with ATOMIC counters (one document per user, feature
 * group and time bucket, incremented with $inc + upsert), so concurrent
 * requests cannot both slip under a limit — the increment that crosses the
 * limit is rolled back and rejected. Image analysis and text analysis have
 * separate allowances.
 */

export const AI_FEATURES = Object.freeze([
  'customer_assistant',
  'inspection_analysis',
  'maintenance_analysis',
  'business_insights',
  'analytics_question',
]);

/** Which allowance a feature draws from. */
export const FEATURE_GROUP = Object.freeze({
  customer_assistant: 'customer',
  inspection_analysis: 'vendor_image',
  maintenance_analysis: 'vendor_text',
  business_insights: 'vendor_text',
  analytics_question: 'vendor_text',
});

const counterSchema = new mongoose.Schema(
  {
    _id: { type: String }, // `${user}:${group}:${window}:${bucket}`
    count: { type: Number, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
);
counterSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const AiUsageCounter =
  mongoose.models.AiUsageCounter ?? mongoose.model('AiUsageCounter', counterSchema);

async function increment(key, expiresAt) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const doc = await AiUsageCounter.findOneAndUpdate(
        { _id: key },
        { $inc: { count: 1 }, $setOnInsert: { expiresAt } },
        { upsert: true, returnDocument: 'after' },
      ).lean();
      return doc.count;
    } catch (error) {
      if (error?.code !== 11000) throw error; // concurrent upsert: retry as an update
    }
  }
  throw new ApiError(503, 'AI_USAGE_UNAVAILABLE', 'Please try again');
}

const release = (key) => AiUsageCounter.updateOne({ _id: key }, { $inc: { count: -1 } });

/**
 * Reserves one request for `user` on `feature` against { perMinute, perDay }.
 * Returns the request-log row (finish it with finishUsage). Throws 429.
 */
export async function reserveUsage({ user, feature, limits, provider, model, now = new Date() }) {
  const group = FEATURE_GROUP[feature];
  const minute = Math.floor(now.getTime() / 60_000);
  const day = Math.floor(now.getTime() / 86_400_000);
  const minuteKey = `${user._id}:${group}:m:${minute}`;
  const dayKey = `${user._id}:${group}:d:${day}`;
  const perMinute = await increment(minuteKey, new Date((minute + 2) * 60_000));
  if (perMinute > limits.perMinute) {
    await release(minuteKey);
    throw new ApiError(429, 'AI_RATE_LIMITED', 'Too many AI requests. Please wait a minute.');
  }
  const perDay = await increment(dayKey, new Date((day + 2) * 86_400_000));
  if (perDay > limits.perDay) {
    await Promise.all([release(dayKey), release(minuteKey)]);
    throw new ApiError(
      429,
      'AI_DAILY_LIMIT',
      "Today's AI allowance for this feature has been used. Please try again tomorrow.",
    );
  }
  return AiRequestLog.create({ user: user._id, feature, provider, model, ok: false });
}

export function finishUsage(log, fields) {
  return AiRequestLog.updateOne({ _id: log._id }, { $set: { state: 'finished', ...fields } });
}
