import mongoose from 'mongoose';

/** Demonstration defaults — configurable by vendors, not hard-coded business rules. */
export const DEFAULT_SETTINGS = Object.freeze({
  turnaroundMinutes: 60,
  lateFee: { graceMinutes: 30, hourlyFeePerUnit: 100 },
});

const policyFields = {
  turnaroundMinutes: { type: Number, required: true, min: 0, max: 1440 },
  lateFee: {
    graceMinutes: { type: Number, required: true, min: 0, max: 720 },
    hourlyFeePerUnit: { type: Number, required: true, min: 0, max: 1_000_000 },
  },
};

/**
 * Single document (`_id: 'operations'`) holding the business's operational
 * policy. Every change increments `version` and appends to `history`, so the
 * policy in force at any time can be reconstructed.
 */
const settingsSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'operations' },
    ...policyFields,
    version: { type: Number, required: true, default: 1 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    history: [
      {
        _id: false,
        version: Number,
        turnaroundMinutes: Number,
        lateFee: { graceMinutes: Number, hourlyFeePerUnit: Number },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        changedAt: Date,
      },
    ],
  },
  { timestamps: true, optimisticConcurrency: true },
);

export const BusinessSettings =
  mongoose.models.BusinessSettings ?? mongoose.model('BusinessSettings', settingsSchema);

/** Current settings, creating the defaults on first use. */
export async function getOperationalSettings(session = null) {
  const existing = await BusinessSettings.findById('operations').session(session).lean();
  if (existing) return existing;
  try {
    await BusinessSettings.create([{ _id: 'operations', ...DEFAULT_SETTINGS, version: 1 }]);
  } catch (error) {
    if (error?.code !== 11000) throw error; // created concurrently — fine
  }
  const created = await BusinessSettings.findById('operations').session(session).lean();
  if (!created && session?.inTransaction()) {
    // Phase 10A (BIZ-10A-01): the defaults were just created OUTSIDE this
    // transaction, after its snapshot was taken, so the snapshot cannot see
    // them. Ask runTransaction to retry on a fresh snapshot (a synthetic write
    // conflict, bounded like every other retry) instead of returning null.
    const error = new Error('Operational settings created after the transaction snapshot');
    error.code = 112;
    throw error;
  }
  return created;
}

/** The policy as snapshotted onto a reservation. */
export function policySnapshot(settings, now = new Date()) {
  return {
    version: settings.version,
    turnaroundMinutes: settings.turnaroundMinutes,
    lateFee: {
      graceMinutes: settings.lateFee.graceMinutes,
      hourlyFeePerUnit: settings.lateFee.hourlyFeePerUnit,
    },
    snapshotAt: now,
  };
}
