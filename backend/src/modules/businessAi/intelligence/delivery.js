import mongoose from 'mongoose';
import { runTransaction } from '../../../config/transactions.js';
import { ApiError } from '../../../utils/ApiError.js';
import { NotificationJob } from '../../automation/automation.models.js';
import { getDeliveryControl } from '../../automation/control.js';
import { audienceBlock } from '../../automation/dispatch.js';
import { stableKey } from '../../automation/planner.js';
import { User } from '../../users/user.model.js';
import { karachiToday } from '../periods.js';
import { BriefingDelivery, BriefingDeliverySettings } from './models.js';

/**
 * Batch AI-4 — daily WhatsApp briefing delivery.
 *
 * The recipient is ONE explicitly configured vendor staff account with a WhatsApp-verified
 * phone. When enabled, the scheduled run (n8n W3 → /reminders/run, or the in-process runner)
 * queues at most one briefing per Karachi day: a unique `BriefingDelivery` row and its
 * `NotificationJob` commit together. Delivery itself is n8n's (W4 claims, checkpoints and sends): channel switch,
 * audience, suppression list, quiet hours, pacing, budgets and the live-send gates all apply
 * unchanged; the checkpoint re-checks the settings and the day (see worker.suppressionReason).
 */

export const BRIEFING_TEMPLATE = 'vendor_daily_briefing';
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const view = (doc) => ({
  enabled: Boolean(doc?.enabled),
  recipientId: doc?.recipient ? String(doc.recipient) : null,
  time: doc?.time ?? '08:00',
  version: doc?.version ?? 1,
  updatedAt: doc?.updatedAt ?? null,
});

export async function getBriefingSettings() {
  return view(await BriefingDeliverySettings.findById('briefing').lean());
}

const maskPhone = (p) => (p ? `•••• ${String(p).slice(-4)}` : null);

/** Vendor staff who may receive the briefing (no full phone numbers leave the server). */
export async function recipientOptions() {
  const staff = await User.find(
    { role: 'vendor', status: 'active' },
    { fullName: 1, phone: 1, phoneVerifiedAt: 1 },
  )
    .sort({ fullName: 1 })
    .limit(50)
    .lean();
  return staff.map((u) => ({
    id: String(u._id),
    name: u.fullName,
    phone: maskPhone(u.phone),
    whatsappVerified: Boolean(u.phone && u.phoneVerifiedAt),
  }));
}

export async function updateBriefingSettings(vendor, { version, enabled, recipientId, time }) {
  const current = await BriefingDeliverySettings.findById('briefing').lean();
  const currentVersion = current?.version ?? 1;
  if (version !== currentVersion)
    throw new ApiError(
      409,
      'SETTINGS_CHANGED',
      'The settings were changed by someone else. Reload and try again.',
      {
        settings: view(current),
      },
    );
  if (time !== undefined && !TIME.test(time))
    throw ApiError.validation([{ path: 'time', message: 'Use a 24-hour time such as 08:00' }]);
  const recipient = recipientId === undefined ? (current?.recipient ?? null) : recipientId;
  const nextEnabled = enabled ?? current?.enabled ?? false;
  if (recipient) {
    if (!mongoose.isValidObjectId(recipient))
      throw ApiError.validation([{ path: 'recipientId', message: 'Choose a staff member' }]);
    const user = await User.findById(recipient, {
      role: 1,
      status: 1,
      phone: 1,
      phoneVerifiedAt: 1,
    }).lean();
    if (!user || user.role !== 'vendor' || user.status !== 'active')
      throw ApiError.validation([
        { path: 'recipientId', message: 'The recipient must be an active staff account' },
      ]);
    if (nextEnabled && !(user.phone && user.phoneVerifiedAt))
      throw ApiError.validation([
        {
          path: 'recipientId',
          message: 'The recipient needs a WhatsApp-verified phone number (Account → Security)',
        },
      ]);
  } else if (nextEnabled) {
    throw ApiError.validation([
      { path: 'recipientId', message: 'Choose who receives the briefing' },
    ]);
  }
  const next = {
    enabled: nextEnabled,
    recipient: recipient ?? null,
    time: time ?? current?.time ?? '08:00',
  };
  const entry = {
    version: currentVersion + 1,
    changedBy: vendor._id,
    changedAt: new Date(),
    ...next,
  };
  let updated;
  if (!current) {
    // First save: version 1 (the implicit defaults) becomes 2.
    updated = await BriefingDeliverySettings.create({
      _id: 'briefing',
      ...next,
      updatedBy: vendor._id,
      version: 2,
      history: [entry],
    })
      .then((d) => d.toObject())
      .catch((error) => (error?.code === 11000 ? null : Promise.reject(error)));
  } else {
    updated = await BriefingDeliverySettings.findOneAndUpdate(
      { _id: 'briefing', version: currentVersion },
      {
        $set: { ...next, updatedBy: vendor._id },
        $inc: { version: 1 },
        $push: { history: { $each: [entry], $slice: -50 } },
      },
      { returnDocument: 'after', runValidators: true },
    ).lean();
  }
  if (!updated)
    throw new ApiError(
      409,
      'SETTINGS_CHANGED',
      'The settings were changed by someone else. Reload and try again.',
    );
  return view(updated);
}

const localMinutes = (now) => {
  const [h, m] = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })
    .format(now)
    .split(':')
    .map(Number);
  return h * 60 + m;
};

/** Why a briefing may not be queued for this recipient now (null = eligible). */
export async function deliveryBlock(settings, control) {
  if (!settings.enabled) return 'DISABLED';
  if (!settings.recipientId) return 'NO_RECIPIENT';
  const user = await User.findById(settings.recipientId).lean();
  if (!user || user.role !== 'vendor' || user.status !== 'active') return 'RECIPIENT_INACTIVE';
  if (!user.phone || !user.phoneVerifiedAt) return 'PHONE_NOT_VERIFIED';
  if (control.deliveryOwner !== 'n8n') return 'N8N_NOT_DELIVERY_OWNER';
  if (control.channels?.whatsapp?.enabled === false) return 'CHANNEL_DISABLED';
  return audienceBlock(control, 'whatsapp', user);
}

/** WhatsApp text: counts, references and RentFlow's recommendations — no customer names. */
export function briefingMessage(b) {
  const c = b.facts.counts;
  const lines = [
    b.headline,
    `Pickups ${c.pickupsToday} · Returns ${c.returnsDueToday} · Pending requests ${c.pendingRequests} · Extensions ${c.pendingExtensionRequests} · Overdue ${c.overdueRentals}`,
    ...b.recommendations.slice(0, 5).map((r, i) => `${i + 1}. ${r.title}`),
  ];
  return lines.join('\n').slice(0, 1200);
}

/**
 * Called by the scheduled reminder run. Returns 1 when a briefing was queued, else 0.
 * Safe to call any number of times per day (unique day row + unique job key).
 */
export async function scheduleDailyBriefing({ env, briefing, now = new Date() }) {
  const settings = await getBriefingSettings();
  if (!settings.enabled) return 0;
  const [h, m] = settings.time.split(':').map(Number);
  if (localMinutes(now) < h * 60 + m) return 0;
  const day = karachiToday(now);
  if (await BriefingDelivery.exists({ day })) return 0;
  const control = await getDeliveryControl(env);
  const block = await deliveryBlock(settings, control);
  try {
    if (block) {
      await BriefingDelivery.create({
        day,
        recipient: settings.recipientId,
        status: 'skipped',
        reason: block,
      });
      return 0;
    }
    const recipient = await User.findById(settings.recipientId).lean();
    const { briefing: b } = await briefing.get(recipient, { trigger: 'schedule', now });
    const jobKey = `briefing:${day}:${settings.recipientId}`;
    await runTransaction(async (session) => {
      const job = await new NotificationJob({
        jobKey,
        template: BRIEFING_TEMPLATE,
        templateVersion: '1',
        channel: 'whatsapp',
        recipient: settings.recipientId,
        owner: 'n8n',
        origin: 'dispatch',
        status: 'pending',
        notBefore: now,
        nextAttemptAt: now,
        idempotencyKey: `rentflow-${stableKey(jobKey)}`,
        vars: { day, message: briefingMessage(b), headline: b.headline },
      }).save({ session });
      await new BriefingDelivery({
        day,
        recipient: settings.recipientId,
        status: 'queued',
        job: job._id,
      }).save({ session });
    });
    return 1;
  } catch (error) {
    if (error?.code === 11000 || error?.code === 'BRIEFING_IN_PROGRESS') return 0;
    throw error;
  }
}

/** Checkpoint re-check: a held briefing is only sent on its own day, to the current recipient. */
export async function briefingSuppression(job, now = new Date()) {
  if (job.vars?.day !== karachiToday(now)) return 'Briefing is for an earlier day';
  const settings = await getBriefingSettings();
  if (!settings.enabled) return 'Daily briefing delivery is turned off';
  if (settings.recipientId !== String(job.recipient)) return 'Briefing recipient changed';
  return null;
}

export async function recentDeliveries(limit = 7) {
  const rows = await BriefingDelivery.find({})
    .sort({ day: -1 })
    .limit(limit)
    .populate('job', 'status suppressedReason deliveredAt providerStatus confirmedDeliveredAt')
    .lean();
  return rows.map((r) => {
    const accepted = r.job?.status === 'delivered';
    const receipt = r.job?.providerStatus;
    return {
      day: r.day,
      status: accepted ? (receipt?.state ?? 'accepted') : (r.job?.status ?? r.status),
      reason: r.reason ?? r.job?.suppressedReason ?? null,
      acceptedAt: accepted ? r.job.deliveredAt : null,
      deliveredAt: r.job?.confirmedDeliveredAt ?? null,
      createdAt: r.createdAt,
    };
  });
}
