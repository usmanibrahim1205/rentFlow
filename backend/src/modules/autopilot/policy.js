import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';

/**
 * Lifecycle automation policy (single document `_id: 'lifecycle'`).
 *
 * Every automatic lifecycle step reads this policy. Two kinds of switches exist:
 *
 * - Mechanical automation (start preparation, ready for pickup, unit substitution,
 *   deposit application to already-finalised charges, refund-task creation, completion,
 *   extension approval after verified payment). These only perform what staff would do
 *   with exactly the same data, so they default ON and can be switched off one by one.
 * - Business policy (no-show cancellation, handover payment requirements). These change
 *   customer obligations, so they default OFF and do nothing until the shop configures
 *   them explicitly. RentFlow never invents a fee, deadline or liability rule.
 *
 * `paused` is the emergency stop: while it is true no automatic lifecycle step runs
 * (payment verification itself keeps its own switch, PAYMENT_AUTO_CONFIRM_PAUSED).
 */
export const DEFAULT_LIFECYCLE_POLICY = Object.freeze({
  paused: false,
  preparation: {
    autoStart: true,
    leadHours: 24,
    autoReady: true,
    autoSubstitute: true,
  },
  handover: {
    // Business policy — off until configured.
    requireRentalPaid: false,
    requireDepositCollected: false,
    // The customer may review and acknowledge condition, accessories, terms and money
    // on their own device (versioned record). Staff can still record an in-person tick.
    digitalAcknowledgement: true,
  },
  extensions: {
    autoApprove: true,
    paymentHoldMinutes: 30,
  },
  monitoring: {
    overdueEscalationHours: 24,
    // Upper bound on repeated overdue / balance reminders per rental (0 = unlimited).
    maxRepeatReminders: 7,
  },
  noShow: {
    // Business policy — off until configured (no cancellation, no fee by default).
    autoCancel: false,
    cancelAfterMinutes: 240,
  },
  settlement: {
    applyDepositToCharges: true,
    autoChargeMissingAccessories: true,
    createRefundTasks: true,
    autoComplete: true,
    // Outstanding balances stay payable after operational completion.
    completeWithOutstanding: true,
  },
  inspection: {
    autoAnalyze: true,
    maxAutoAnalysesPerDay: 40,
  },
});

const bool = { type: Boolean };
const num = (min, max) => ({ type: Number, min, max });

const schema = new mongoose.Schema(
  {
    _id: { type: String, default: 'lifecycle' },
    paused: bool,
    pausedReason: { type: String, default: '', maxlength: 500 },
    preparation: {
      autoStart: bool,
      leadHours: num(0, 168),
      autoReady: bool,
      autoSubstitute: bool,
    },
    handover: {
      requireRentalPaid: bool,
      requireDepositCollected: bool,
      digitalAcknowledgement: bool,
    },
    extensions: { autoApprove: bool, paymentHoldMinutes: num(10, 240) },
    monitoring: { overdueEscalationHours: num(1, 720), maxRepeatReminders: num(0, 100) },
    noShow: { autoCancel: bool, cancelAfterMinutes: num(60, 4320) },
    settlement: {
      applyDepositToCharges: bool,
      autoChargeMissingAccessories: bool,
      createRefundTasks: bool,
      autoComplete: bool,
      completeWithOutstanding: bool,
    },
    inspection: { autoAnalyze: bool, maxAutoAnalysesPerDay: num(0, 500) },
    version: { type: Number, default: 1 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    history: [
      {
        _id: false,
        version: Number,
        changedBy: mongoose.Schema.Types.ObjectId,
        changedAt: Date,
        change: mongoose.Schema.Types.Mixed,
      },
    ],
  },
  { timestamps: true, minimize: false },
);

export const LifecyclePolicy =
  mongoose.models.LifecyclePolicy ?? mongoose.model('LifecyclePolicy', schema);

const SECTIONS = Object.keys(DEFAULT_LIFECYCLE_POLICY).filter((k) => k !== 'paused');

function merge(doc) {
  const out = {
    version: doc?.version ?? 1,
    updatedAt: doc?.updatedAt ?? null,
    paused: doc?.paused ?? DEFAULT_LIFECYCLE_POLICY.paused,
    pausedReason: doc?.pausedReason ?? '',
  };
  for (const section of SECTIONS) {
    out[section] = { ...DEFAULT_LIFECYCLE_POLICY[section], ...(doc?.[section] ?? {}) };
  }
  return out;
}

export async function getLifecyclePolicy(session = null) {
  const doc = await LifecyclePolicy.findById('lifecycle').session(session).lean();
  return merge(doc);
}

/** Optimistic update: a stale `version` gets 409 SETTINGS_CHANGED. History is kept. */
export async function updateLifecyclePolicy(vendor, input) {
  const current = await getLifecyclePolicy();
  if (input.version !== current.version) {
    throw new ApiError(
      409,
      'SETTINGS_CHANGED',
      'The automation settings were changed by someone else. Reload and try again.',
      { settings: current },
    );
  }
  const set = { updatedBy: vendor._id };
  const change = {};
  if (typeof input.paused === 'boolean') {
    set.paused = input.paused;
    set.pausedReason = input.paused ? (input.pausedReason ?? '').slice(0, 500) : '';
    change.paused = input.paused;
  }
  for (const section of SECTIONS) {
    if (!input[section]) continue;
    set[section] = { ...current[section], ...input[section] };
    change[section] = input[section];
  }
  try {
    await LifecyclePolicy.create([{ _id: 'lifecycle', ...DEFAULT_LIFECYCLE_POLICY, version: 1 }]);
  } catch (error) {
    if (error?.code !== 11000) throw error; // already exists
  }
  const updated = await LifecyclePolicy.findOneAndUpdate(
    { _id: 'lifecycle', version: current.version },
    {
      $set: set,
      $inc: { version: 1 },
      $push: {
        history: {
          $each: [
            { version: current.version + 1, changedBy: vendor._id, changedAt: new Date(), change },
          ],
          $slice: -50,
        },
      },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (!updated) {
    throw new ApiError(
      409,
      'SETTINGS_CHANGED',
      'The automation settings were changed by someone else. Reload and try again.',
      { settings: await getLifecyclePolicy() },
    );
  }
  return merge(updated);
}
