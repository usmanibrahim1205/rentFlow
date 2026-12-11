import { z } from 'zod';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { NotificationJob } from './automation.models.js';
import { AUDIENCES, AutomationControl, AutomationHealth, DELIVERY_OWNERS } from './n8n.models.js';
import { quietHoursState } from './quietHours.js';

/**
 * Delivery control (automation Phase 1): the persistent, single source of truth
 * for which mechanism is the ONE active external sender, who routes events to
 * channels, and the operational switches n8n must respect.
 *
 * Single active owner: the Express worker delivers only while `deliveryOwner`
 * is `express`; every n8n delivery endpoint works only while it is `n8n`. Every
 * job also carries its own `owner`, and claims are atomic per job, so a message
 * can never be sent by both even while ownership changes.
 */

export const CONTROL_ID = 'delivery';
export const HEALTH_STALE_MS = 10 * 60_000;

/**
 * Recipient address verification (e-mail and phone ownership) exists since automation
 * Milestones A and C: the `verified` audience delivers only to proven addresses
 * (dispatch.audienceBlock). Activating it still requires healthy receipt processing
 * (liveAudienceBlockers), so in practice it stays blocked until provider webhooks are
 * verified.
 */
export const RECIPIENT_VERIFICATION_AVAILABLE = true;

/** Reads the control document, creating it from the environment the first time. */
export async function getDeliveryControl(env) {
  const existing = await AutomationControl.findById(CONTROL_ID).lean();
  if (existing) return existing;
  try {
    return await AutomationControl.findOneAndUpdate(
      { _id: CONTROL_ID },
      { $setOnInsert: { deliveryOwner: env?.DELIVERY_OWNER ?? 'express' } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true },
    ).lean();
  } catch (error) {
    if (error?.code !== 11000) throw error; // another process created it first
    return AutomationControl.findById(CONTROL_ID).lean();
  }
}

export async function activeDeliveryOwner(env) {
  return (await getDeliveryControl(env)).deliveryOwner;
}

const historyEntry = (version, change, by, at) => ({ version, change, by, at });

/**
 * Waiting jobs owned by a mechanism that is no longer the active owner:
 *  - never handed to a provider → adopted by the active owner (safe);
 *  - an earlier attempt may have reached a provider → `uncertain`, because the
 *    new owner's provider would not recognise the old one's idempotency key.
 * Runs on every automation cycle, so a job planned during a change of owner is
 * never stranded. Returns { adopted, parked }.
 */
export async function adoptWaitingJobs(owner, now = new Date()) {
  const waiting = {
    owner: op({ $ne: owner }),
    status: op({ $in: ['pending', 'retry', 'deferred'] }),
    // Batch E: Flo replies stay with n8n (they are never sent by the Express worker).
    origin: op({ $ne: 'conversation' }),
  };
  const reached = { $elemMatch: { providerCalledAt: op({ $ne: null }) } };
  const parked = await NotificationJob.updateMany(
    { ...waiting, attempts: op(reached) },
    {
      $set: {
        status: 'uncertain',
        leaseUntil: null,
        claimToken: null,
        lastError: {
          code: 'OWNER_CHANGED',
          message:
            'Delivery moved to another sender after an earlier attempt may have reached the previous provider; a person must decide whether to resend.',
          retryable: false,
        },
      },
    },
  );
  const adopted = await NotificationJob.updateMany(
    { ...waiting, attempts: op({ $not: reached }) },
    { $set: { owner, nextAttemptAt: now } },
  );
  return { adopted: adopted.modifiedCount, parked: parked.modifiedCount };
}

/**
 * Makes `to` the single active external sender. Jobs already claimed by the
 * previous owner finish under their claim (results stay bound to the claim
 * token); waiting jobs are adopted or parked (adoptWaitingJobs). Moving to
 * Express also returns event routing to RentFlow.
 */
export async function transferDeliveryOwner(to, { env, by = 'system', now = new Date() } = {}) {
  if (!DELIVERY_OWNERS.includes(to)) throw new Error(`Unknown delivery owner ${to}`);
  const current = await getDeliveryControl(env);
  if (current.deliveryOwner === to) {
    return {
      changed: false,
      owner: to,
      epoch: current.ownerEpoch,
      ...(await adoptWaitingJobs(to, now)),
    };
  }
  const updated = await AutomationControl.findOneAndUpdate(
    { _id: CONTROL_ID, deliveryOwner: current.deliveryOwner, version: current.version },
    {
      $set: { deliveryOwner: to, ...(to === 'express' && { eventRouting: 'rentflow' }) },
      $inc: { ownerEpoch: 1, version: 1 },
      $push: {
        history: {
          $each: [
            historyEntry(
              current.version + 1,
              `deliveryOwner ${current.deliveryOwner}→${to}`,
              by,
              now,
            ),
          ],
          $slice: -50,
        },
      },
    },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) return transferDeliveryOwner(to, { env, by, now }); // lost a race: re-evaluate
  return {
    changed: true,
    owner: to,
    epoch: updated.ownerEpoch,
    ...(await adoptWaitingJobs(to, now)),
  };
}

/** RentFlow routes external messages itself, or hands events to n8n (requires owner n8n). */
export async function setEventRouting(routing, { env, by = 'system', now = new Date() } = {}) {
  const current = await getDeliveryControl(env);
  if (routing === 'n8n' && current.deliveryOwner !== 'n8n') {
    throw new ApiError(
      409,
      'OWNER_NOT_N8N',
      'Event routing can move to n8n only while n8n is the delivery owner',
    );
  }
  if (current.eventRouting === routing) return current;
  return AutomationControl.findOneAndUpdate(
    { _id: CONTROL_ID },
    {
      $set: { eventRouting: routing },
      $inc: { version: 1 },
      $push: {
        history: {
          $each: [
            historyEntry(
              current.version + 1,
              `eventRouting ${current.eventRouting}→${routing}`,
              by,
              now,
            ),
          ],
          $slice: -50,
        },
      },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean();
}

/** Reasons the `verified` audience (unrestricted customer delivery) cannot be activated. */
export async function liveAudienceBlockers(channel, now = new Date()) {
  const blockers = [];
  if (!RECIPIENT_VERIFICATION_AVAILABLE) {
    blockers.push(
      `Recipient ${channel === 'email' ? 'email' : 'phone'} ownership verification is not implemented`,
    );
  }
  const receipts = await AutomationHealth.findById(
    `workflow:${channel === 'email' ? 'brevo-webhook' : 'waha-webhook'}`,
  ).lean();
  if (!receipts || now - receipts.receivedAt > 24 * 3600_000 || receipts.state !== 'healthy') {
    blockers.push(
      'Provider delivery-receipt processing has not reported healthy in the last 24 hours',
    );
  }
  return blockers;
}

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const channelPatch = z
  .strictObject({
    enabled: z.boolean(),
    paused: z.boolean(),
    pausedReason: z.string().trim().max(200).nullable(),
    audience: z.enum(AUDIENCES),
    allowlist: z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(50),
  })
  .partial();
export const controlPatchSchema = z.strictObject({
  pause: z
    .strictObject({ all: z.boolean(), reason: z.string().trim().max(200).nullable() })
    .partial()
    .optional(),
  channels: z.strictObject({ email: channelPatch, whatsapp: channelPatch }).partial().optional(),
  quietHours: z.strictObject({ enabled: z.boolean(), start: hhmm, end: hhmm }).partial().optional(),
  pacing: z
    .strictObject({
      whatsapp: z
        .strictObject({
          minIntervalSeconds: z.number().int().min(10).max(3600),
          maxPerHour: z.number().int().min(1).max(200),
          maxPerDay: z.number().int().min(1).max(1000),
        })
        .partial(),
      email: z
        .strictObject({
          maxPerHour: z.number().int().min(1).max(1000),
          maxPerDay: z.number().int().min(1).max(10_000),
        })
        .partial(),
    })
    .partial()
    .optional(),
  recipientLimits: z
    .strictObject({
      email: z.strictObject({ perDay: z.number().int().min(1).max(100) }),
      whatsapp: z.strictObject({ perDay: z.number().int().min(1).max(50) }),
    })
    .partial()
    .optional(),
  handoff: z
    .strictObject({
      claimSeconds: z.number().int().min(30).max(900),
      maxAgeMinutes: z.number().int().min(10).max(10_080),
      maxClaims: z.number().int().min(1).max(20),
    })
    .partial()
    .optional(),
});

const flatten = (value, prefix = '', out = {}) => {
  for (const [key, inner] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) flatten(inner, path, out);
    else out[path] = inner;
  }
  return out;
};

/**
 * Changes operational switches. Administrative: the CLI (`npm run automation:control`) can
 * change everything; the vendor portal (Milestone E) exposes only pausing and resuming
 * delivery — never the owner, routing, audience, pacing, limits or the live gates.
 */
export async function updateDeliveryControl(patch, { env, by = 'system', now = new Date() } = {}) {
  const parsed = controlPatchSchema.parse(patch);
  const current = await getDeliveryControl(env);
  for (const channel of ['email', 'whatsapp']) {
    if (parsed.channels?.[channel]?.audience === 'verified') {
      const blockers = await liveAudienceBlockers(channel, now);
      if (blockers.length) {
        throw new ApiError(409, 'LIVE_DELIVERY_NOT_READY', blockers.join('; '));
      }
    }
  }
  const set = flatten(parsed);
  if (parsed.pause?.all !== undefined) set['pause.at'] = parsed.pause.all ? now : null;
  if (Object.keys(set).length === 0) return current;
  const updated = await AutomationControl.findOneAndUpdate(
    { _id: CONTROL_ID, version: current.version },
    {
      $set: set,
      $inc: { version: 1 },
      $push: {
        history: {
          $each: [
            historyEntry(current.version + 1, Object.keys(set).join(', ').slice(0, 300), by, now),
          ],
          $slice: -50,
        },
      },
    },
    { returnDocument: 'after', runValidators: true },
  ).lean();
  if (!updated) throw new ApiError(409, 'CONTROL_CHANGED', 'The delivery control changed; retry');
  return updated;
}

/** Latest provider snapshot per channel, or null when missing or stale. */
export async function providerHealthByChannel(now = new Date()) {
  const docs = await AutomationHealth.find({ kind: 'provider' }).lean();
  const result = { email: null, whatsapp: null };
  for (const doc of docs) {
    if (!doc.channel) continue;
    const fresh = now - doc.receivedAt <= HEALTH_STALE_MS;
    const current = result[doc.channel];
    if (!current || doc.receivedAt > current.receivedAt) {
      result[doc.channel] = { ...doc, stale: !fresh };
    }
  }
  return result;
}

/**
 * Why a channel cannot deliver right now (null = it can): administrative pause,
 * channel switched off, provider reported unavailable (fresh snapshot only), or
 * WhatsApp quiet hours. `until` is when to look again, when known.
 */
export function channelBlock(
  control,
  channel,
  { health, now = new Date(), quietHours = true } = {},
) {
  const settings = control.channels?.[channel] ?? {};
  if (control.pause?.all)
    return { reason: 'PAUSED', detail: control.pause.reason ?? 'All delivery is paused' };
  if (settings.enabled === false) return { reason: 'CHANNEL_DISABLED', disabled: true };
  if (settings.paused)
    return { reason: 'PAUSED', detail: settings.pausedReason ?? `${channel} is paused` };
  const snapshot = health?.[channel];
  if (snapshot && !snapshot.stale && snapshot.state === 'unavailable') {
    return { reason: 'PROVIDER_UNAVAILABLE', until: new Date(now.getTime() + 5 * 60_000) };
  }
  if (channel === 'whatsapp' && quietHours) {
    const quiet = quietHoursState(control.quietHours, now);
    if (quiet.active) return { reason: 'QUIET_HOURS', until: quiet.endsAt };
  }
  return null;
}

/** What n8n may read (GET /integrations/n8n/config). No secrets, no personal data. */
export async function controlView(control, now = new Date()) {
  const health = await providerHealthByChannel(now);
  const quiet = quietHoursState(control.quietHours, now);
  const channel = (name) => {
    const c = control.channels?.[name] ?? {};
    const block = channelBlock(control, name, { health, now });
    // Batch F: Flo replies follow the conversational policy (no quiet hours).
    const replyBlock =
      name === 'whatsapp' ? channelBlock(control, name, { health, now, quietHours: false }) : null;
    return {
      ...(name === 'whatsapp' && {
        conversation: { deliverable: !replyBlock, blockedReason: replyBlock?.reason ?? null },
      }),
      enabled: c.enabled !== false,
      paused: Boolean(c.paused) || Boolean(control.pause?.all),
      audience: c.audience ?? 'allowlist',
      deliverable: !block,
      blockedReason: block?.reason ?? null,
      provider: health[name]
        ? { name: health[name].name, state: health[name].stale ? 'unknown' : health[name].state }
        : null,
    };
  };
  return {
    version: control.version,
    deliveryOwner: control.deliveryOwner,
    ownerEpoch: control.ownerEpoch,
    eventRouting: control.eventRouting,
    timezone: control.quietHours?.timezone ?? 'Asia/Karachi',
    channels: { email: channel('email'), whatsapp: channel('whatsapp') },
    quietHours: {
      enabled: control.quietHours?.enabled !== false,
      start: control.quietHours?.start,
      end: control.quietHours?.end,
      active: quiet.active,
      endsAt: quiet.endsAt,
      appliesTo: ['whatsapp'],
      // Batch F: never to Flo's conversational replies.
      exempt: ['whatsapp_conversation'],
    },
    pacing: {
      whatsapp: {
        minIntervalSeconds: control.pacing?.whatsapp?.minIntervalSeconds,
        maxPerHour: control.pacing?.whatsapp?.maxPerHour,
        maxPerDay: control.pacing?.whatsapp?.maxPerDay,
        maxPerClaim: 1,
      },
      email: {
        maxPerHour: control.pacing?.email?.maxPerHour,
        maxPerDay: control.pacing?.email?.maxPerDay,
      },
    },
    recipientLimits: {
      email: { perDay: control.recipientLimits?.email?.perDay },
      whatsapp: { perDay: control.recipientLimits?.whatsapp?.perDay },
    },
    handoff: {
      claimSeconds: control.handoff?.claimSeconds,
      maxAgeMinutes: control.handoff?.maxAgeMinutes,
    },
  };
}
