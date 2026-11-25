import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';

/** Demonstration defaults — vendor-configurable, stored in MongoDB. */
export const DEFAULT_AUTOMATION_SETTINGS = Object.freeze({
  reminders: {
    pickupReminders: true,
    pickupHoursBefore: 24,
    returnReminders: true,
    returnHoursBefore: 24,
    overdueReminders: true,
    overdueRepeatHours: 24,
    missedPickupAlerts: true,
    missedPickupMinutes: 60,
    settlementReminders: true,
    settlementRepeatHours: 24,
    // A reminder whose time passed longer ago than this is skipped (no stale
    // backlog after downtime).
    maxDelayMinutes: 180,
  },
  waitlist: {
    cooldownHours: 12,
    maxNotificationsPerRun: 50,
  },
});

const remindersShape = {
  pickupReminders: Boolean,
  pickupHoursBefore: { type: Number, min: 1, max: 168 },
  returnReminders: Boolean,
  returnHoursBefore: { type: Number, min: 1, max: 168 },
  overdueReminders: Boolean,
  overdueRepeatHours: { type: Number, min: 1, max: 168 },
  missedPickupAlerts: Boolean,
  missedPickupMinutes: { type: Number, min: 5, max: 1440 },
  settlementReminders: Boolean,
  settlementRepeatHours: { type: Number, min: 1, max: 168 },
  maxDelayMinutes: { type: Number, min: 5, max: 1440 },
};

const schema = new mongoose.Schema(
  {
    _id: { type: String, default: 'automation' },
    reminders: remindersShape,
    waitlist: {
      cooldownHours: { type: Number, min: 1, max: 168 },
      maxNotificationsPerRun: { type: Number, min: 1, max: 500 },
    },
    version: { type: Number, default: 1 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    history: [
      { _id: false, version: Number, changedBy: mongoose.Schema.Types.ObjectId, changedAt: Date },
    ],
  },
  { timestamps: true },
);

export const AutomationSettings =
  mongoose.models.AutomationSettings ?? mongoose.model('AutomationSettings', schema);

const merge = (doc) => ({
  version: doc?.version ?? 1,
  updatedAt: doc?.updatedAt ?? null,
  reminders: { ...DEFAULT_AUTOMATION_SETTINGS.reminders, ...(doc?.reminders ?? {}) },
  waitlist: { ...DEFAULT_AUTOMATION_SETTINGS.waitlist, ...(doc?.waitlist ?? {}) },
});

async function ensureDocument(session = null) {
  try {
    await AutomationSettings.create(
      [{ _id: 'automation', ...DEFAULT_AUTOMATION_SETTINGS, version: 1 }],
      {
        session,
      },
    );
  } catch (error) {
    if (error?.code !== 11000) throw error; // already exists
  }
}

export async function getAutomationSettings(session = null) {
  const doc = await AutomationSettings.findById('automation').session(session).lean();
  return merge(doc);
}

const stale = (settings) =>
  new ApiError(
    409,
    'SETTINGS_CHANGED',
    'The settings were changed by someone else. Reload and try again.',
    settings ? { settings } : undefined,
  );

/** Optimistic update (stale version → 409), keeps a change history. */
export async function updateAutomationSettings(vendor, { version, reminders = {}, waitlist = {} }) {
  if (!(await AutomationSettings.exists({ _id: 'automation' }))) await ensureDocument();
  const current = await getAutomationSettings();
  if (current.version !== version) throw stale(current);
  const updated = await AutomationSettings.findOneAndUpdate(
    { _id: 'automation', version },
    {
      $set: {
        reminders: { ...current.reminders, ...reminders },
        waitlist: { ...current.waitlist, ...waitlist },
        updatedBy: vendor._id,
      },
      $inc: { version: 1 },
      $push: {
        history: {
          $each: [{ version: version + 1, changedBy: vendor._id, changedAt: new Date() }],
          $slice: -50,
        },
      },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (!updated) throw stale(await getAutomationSettings());
  return merge(updated);
}
