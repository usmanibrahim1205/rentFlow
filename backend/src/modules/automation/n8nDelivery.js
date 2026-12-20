import { createHash } from 'node:crypto';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { NotificationJob, PROVIDER_STATUS_RANK } from './automation.models.js';
import {
  activeQuietHoursException,
  channelBlock,
  getDeliveryControl,
  providerHealthByChannel,
  quietHoursExceptionApplies,
  useQuietHoursException,
  CONTROL_ID,
} from './control.js';
import {
  ESSENTIAL_TEMPLATES,
  isHeld,
  notificationPriority,
  RECIPIENT_LIMIT_DEFAULTS,
} from './priority.js';
import { liveEmailRecipients, liveWhatsappRecipients } from '../../config/env.js';
import { audienceBlock } from './dispatch.js';
import {
  AutomationControl,
  AutomationHealth,
  DeliveryReceipt,
  DeliverySuppression,
  SUPPRESSING_STATUSES,
  WorkflowError,
} from './n8n.models.js';
import {
  CHECKPOINT_PROVIDERS,
  policyFor,
  PROVIDER_POLICIES,
  providerIdempotencyKey,
  safeOutcome,
  safetyWindowClosesAt,
} from './providerPolicy.js';
import { conversationCapBlock, earlierReplyInFlight } from '../whatsapp/conversationPolicy.js';
import {
  claimJob,
  finalizeJob,
  markProviderCalled,
  parkIfWindowClosed,
  prepareMessage,
  suppressionReason,
} from './worker.js';

/**
 * n8n-side delivery services (automation Phase 1): claiming messages under the
 * operational controls, the pre-send checkpoint, result safety, provider
 * receipts, provider health / workflow heartbeats and workflow errors.
 *
 * Legacy jobs (planned by RentFlow, Phase 10B workflows) keep their exact
 * behaviour: content rendered by RentFlow, checkpointed at claim. Jobs created
 * by /dispatch get the new rules: n8n renders, a checkpoint precedes every
 * provider call, and quiet hours / pacing / limits / audience apply.
 */

const HOUR = 3600_000;
const DAY = 24 * HOUR;
// After the checkpoint, the claim is extended to cover the provider call.
export const SEND_LEASE_MS = 120_000;

// ---- redaction -------------------------------------------------------------------------------

/** Removes addresses, phone numbers and token-like strings from free text. */
export function redact(text, max = 500) {
  return String(text ?? '')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{7,}\d/g, '[phone]')
    .replace(/(api[-_]?key|token|secret|password|authorization)(["'\s:=]+)\S+/gi, '$1$2[redacted]')
    .replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]')
    .slice(0, max);
}

// ---- owner guard ------------------------------------------------------------------------------

export async function requireN8nOwner(env) {
  const control = await getDeliveryControl(env);
  if (control.deliveryOwner !== 'n8n') {
    throw new ApiError(
      409,
      'DELIVERY_OWNER_INACTIVE',
      'n8n is not the active delivery owner; RentFlow is delivering external messages itself',
    );
  }
  return control;
}

// ---- pacing and limits -----------------------------------------------------------------------

async function sentSince(match, since) {
  const [row] = await NotificationJob.aggregate([
    { $match: { ...match, 'attempts.providerCalledAt': { $gte: since } } },
    { $unwind: '$attempts' },
    { $match: { 'attempts.providerCalledAt': { $gte: since } } },
    { $count: 'n' },
  ]);
  return row?.n ?? 0;
}

/**
 * Batch F closure: how many more PROACTIVE messages of a channel may be handed out now — the
 * smaller of the hourly and daily headroom, minus messages already claimed and still in flight
 * (counted conservatively: a checkpointed in-flight message is counted in both). Infinity
 * when the channel has no caps. A claim never hands out more than this, so a large sweep batch
 * cannot overshoot the provider caps between two claims.
 */
async function channelBudget(control, channel, now) {
  const pacing = control.pacing?.[channel] ?? {};
  if (!pacing.maxPerHour && !pacing.maxPerDay) return Infinity;
  const base = { channel, owner: 'n8n', origin: { $ne: 'conversation' } };
  const inFlight = await NotificationJob.countDocuments({
    channel,
    owner: 'n8n',
    origin: op({ $ne: 'conversation' }),
    status: 'processing',
    leaseUntil: op({ $gt: now }),
  });
  let budget = Infinity;
  if (pacing.maxPerHour) {
    budget = Math.min(budget, pacing.maxPerHour - (await sentSince(base, new Date(now - HOUR))));
  }
  if (pacing.maxPerDay) {
    budget = Math.min(budget, pacing.maxPerDay - (await sentSince(base, new Date(now - DAY))));
  }
  return Math.max(0, budget - inFlight);
}

/**
 * Channel caps for PROACTIVE messages: a reason when the hourly/daily cap is reached.
 * Batch F: Flo replies are neither limited by nor counted against these caps (they have
 * their own circuit breakers, whatsapp/conversationPolicy.js).
 */
async function channelCapReason(control, channel, now) {
  const pacing = control.pacing?.[channel] ?? {};
  const base = { channel, owner: 'n8n', origin: { $ne: 'conversation' } };
  if (pacing.maxPerHour && (await sentSince(base, new Date(now - HOUR))) >= pacing.maxPerHour) {
    return 'CHANNEL_HOURLY_LIMIT';
  }
  if (pacing.maxPerDay && (await sentSince(base, new Date(now - DAY))) >= pacing.maxPerDay) {
    return 'CHANNEL_DAILY_LIMIT';
  }
  return null;
}

/**
 * WhatsApp pacing (Phase 2B). The slot is taken at the pre-send checkpoint —
 * the last RentFlow call before n8n's HTTP request to WAHA — not at claim time,
 * so render, config and session-check latency can no longer shorten the gap
 * between two provider requests.
 *
 * - The checkpoint takes the slot with an atomic compare-and-set on the
 *   control document (`nextAllowedAt <= now`): overlapping n8n executions
 *   cannot both pass, whatever their timing.
 * - n8n must start the provider request within `sendWithinMs` of receiving
 *   the checkpoint answer (S5 checks this immediately before the HTTP node);
 *   otherwise it does not send at all (SEND_WINDOW_MISSED).
 * - Until the result arrives, the slot is reserved conservatively:
 *   `nextAllowedAt = checkpoint + SEND_WINDOW + interval`, i.e. measured from
 *   the latest moment the request may have started. A crashed execution can
 *   therefore never let the next message through early.
 * - The result reports when the request really started (`sendAttemptAt`, n8n's
 *   clock, clamped to [checkpoint, checkpoint + SEND_WINDOW]); the next slot then
 *   opens exactly `interval` after it. A result that proves no request was made
 *   hands the slot back.
 */
export const WHATSAPP_SEND_WINDOW_MS = 10_000;
// What n8n is told: half the reserved window, so the answer's transit time and
// any clock difference fit inside the reservation.
export const WHATSAPP_SEND_WITHIN_MS = 5_000;
const intervalMs = (control) => (control.pacing?.whatsapp?.minIntervalSeconds ?? 30) * 1000;
const slotHolder = (job) => `${job._id}:${job.attemptCount}`;

/**
 * Batch F — the SHARED transport gate. Every WhatsApp provider request takes it (proactive
 * messages together with their 30 s slot, in ONE compare-and-set; Flo replies alone), so
 * replies and notifications together can never burst. Reservation and settlement follow the
 * proactive rules: reserved until checkpoint + SEND_WINDOW + gap, settled to sendAt + gap.
 */
const transportGapMs = (env) => env?.WHATSAPP_TRANSPORT_MIN_GAP_MS ?? 2000;
const transportFree = (now) => ({
  $or: [
    { 'pacing.whatsapp.transportNextAllowedAt': null },
    { 'pacing.whatsapp.transportNextAllowedAt': op({ $lte: now }) },
  ],
});
const transportSet = (env, job, now) => ({
  'pacing.whatsapp.transportNextAllowedAt': new Date(
    now.getTime() + WHATSAPP_SEND_WINDOW_MS + transportGapMs(env),
  ),
  'pacing.whatsapp.transportHolder': slotHolder(job),
  'pacing.whatsapp.transportTakenAt': now,
});

async function acquireWhatsappSlot(control, job, now, env) {
  const updated = await AutomationControl.findOneAndUpdate(
    {
      _id: CONTROL_ID,
      $and: [
        {
          $or: [
            { 'pacing.whatsapp.nextAllowedAt': null },
            { 'pacing.whatsapp.nextAllowedAt': op({ $lte: now }) },
          ],
        },
        transportFree(now),
      ],
    },
    {
      $set: {
        'pacing.whatsapp.nextAllowedAt': new Date(
          now.getTime() + WHATSAPP_SEND_WINDOW_MS + intervalMs(control),
        ),
        'pacing.whatsapp.slotHolder': slotHolder(job),
        'pacing.whatsapp.slotTakenAt': now,
        ...transportSet(env, job, now),
      },
    },
    { projection: { _id: 1 } },
  ).lean();
  if (updated) return { ok: true };
  const current = await AutomationControl.findById(CONTROL_ID, {
    'pacing.whatsapp.nextAllowedAt': 1,
    'pacing.whatsapp.transportNextAllowedAt': 1,
  }).lean();
  const times = [
    current?.pacing?.whatsapp?.nextAllowedAt,
    current?.pacing?.whatsapp?.transportNextAllowedAt,
  ]
    .filter(Boolean)
    .map((d) => new Date(d).getTime());
  return {
    ok: false,
    until: times.length
      ? new Date(Math.max(...times))
      : new Date(now.getTime() + intervalMs(control)),
  };
}

/**
 * A Flo reply takes the transport gate only. If it is held, the checkpoint waits briefly
 * (at most FLO_WHATSAPP_REPLY_SLOT_WAIT_MS), because the gap is seconds, not minutes.
 */
async function acquireTransportSlot(env, job, now) {
  const maxWait = env?.FLO_WHATSAPP_REPLY_SLOT_WAIT_MS ?? 10_000;
  const started = Date.now();
  for (;;) {
    const at = new Date(now.getTime() + (Date.now() - started));
    const updated = await AutomationControl.findOneAndUpdate(
      { _id: CONTROL_ID, ...transportFree(at) },
      { $set: transportSet(env, job, at) },
      { projection: { _id: 1 } },
    ).lean();
    if (updated) return { ok: true, at, waitedMs: Date.now() - started };
    const current = await AutomationControl.findById(CONTROL_ID, {
      'pacing.whatsapp.transportNextAllowedAt': 1,
    }).lean();
    const next = current?.pacing?.whatsapp?.transportNextAllowedAt
      ? new Date(current.pacing.whatsapp.transportNextAllowedAt)
      : at;
    // The holder's reservation is conservative and is usually settled (shortened) by its result
    // within a second or two, so keep polling until the deadline instead of trusting `next`.
    const remaining = maxWait - (Date.now() - started);
    if (remaining <= 0) return { ok: false, until: next };
    const waitMs = Math.max(50, next.getTime() - at.getTime());
    await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 200, remaining)));
  }
}

/** Settles the shared transport gate (Batch F): the same rules as the proactive slot. */
async function settleTransportSlot(wa, holder, result, now, env) {
  if (wa.transportHolder !== holder) return false;
  const gap = transportGapMs(env);
  const takenAt = new Date(wa.transportTakenAt ?? now).getTime();
  const set = {
    'pacing.whatsapp.transportHolder': null,
    'pacing.whatsapp.transportTakenAt': null,
  };
  if (result.sendAttemptAt) {
    const sendAt = new Date(
      Math.min(
        Math.max(new Date(result.sendAttemptAt).getTime(), takenAt),
        takenAt + WHATSAPP_SEND_WINDOW_MS,
        now.getTime(),
      ),
    );
    set['pacing.whatsapp.transportLastSendAt'] = sendAt;
    set['pacing.whatsapp.transportNextAllowedAt'] = new Date(sendAt.getTime() + gap);
  } else if (result.errorCode === 'SEND_WINDOW_MISSED') {
    const last = wa.transportLastSendAt ? new Date(wa.transportLastSendAt).getTime() : 0;
    set['pacing.whatsapp.transportNextAllowedAt'] = new Date(Math.max(last + gap, now.getTime()));
  }
  // Otherwise (no send time reported): keep the conservative reservation.
  const update = await AutomationControl.updateOne(
    { _id: CONTROL_ID, 'pacing.whatsapp.transportHolder': holder },
    { $set: set },
  );
  return update.modifiedCount === 1;
}

/**
 * Settles the pacing slot when the result of the message that holds it arrives
 * (see above). Only the holder can settle it; anything else changes nothing.
 */
export async function settleWhatsappSlot(job, result, { now = new Date(), env } = {}) {
  const control = await AutomationControl.findById(CONTROL_ID, { pacing: 1 }).lean();
  const wa = control?.pacing?.whatsapp ?? {};
  const holder = slotHolder(job);
  const transportSettled = await settleTransportSlot(wa, holder, result, now, env);
  if (wa.slotHolder !== holder) return { settled: transportSettled };
  const interval = intervalMs(control);
  const takenAt = new Date(wa.slotTakenAt ?? now).getTime();
  const set = { 'pacing.whatsapp.slotHolder': null, 'pacing.whatsapp.slotTakenAt': null };
  let sendAt = null;
  if (result.sendAttemptAt) {
    sendAt = new Date(
      Math.min(
        Math.max(new Date(result.sendAttemptAt).getTime(), takenAt),
        takenAt + WHATSAPP_SEND_WINDOW_MS,
        now.getTime(),
      ),
    );
    set['pacing.whatsapp.lastSendAttemptAt'] = sendAt;
    set['pacing.whatsapp.nextAllowedAt'] = new Date(sendAt.getTime() + interval);
  } else if (result.errorCode === 'SEND_WINDOW_MISSED') {
    // No provider request was made: the slot goes back (the previous send still counts).
    const last = wa.lastSendAttemptAt ? new Date(wa.lastSendAttemptAt).getTime() : 0;
    set['pacing.whatsapp.nextAllowedAt'] = new Date(Math.max(last + interval, now.getTime()));
    await NotificationJob.updateOne(
      { _id: job._id },
      { $set: { [`attempts.${job.attemptCount - 1}.providerCalledAt`]: null } },
    );
  }
  // Otherwise (no send time reported): keep the conservative reservation.
  const update = await AutomationControl.updateOne(
    { _id: CONTROL_ID, 'pacing.whatsapp.slotHolder': holder },
    { $set: set },
  );
  if (sendAt && update.modifiedCount === 1) {
    await NotificationJob.updateOne(
      { _id: job._id },
      { $set: { [`attempts.${job.attemptCount - 1}.sendAttemptAt`]: sendAt } },
    );
  }
  return { settled: update.modifiedCount === 1, sendAttemptAt: sendAt };
}

/**
 * Hands a claimed message back WITHOUT using a delivery attempt: the attempt
 * opened by the claim is removed again. Used when only pacing or a channel cap
 * stands in the way (the message is certainly not sent).
 */
async function releaseUnsent(job, claimToken, reason, until) {
  const update = await NotificationJob.updateOne(
    { _id: job._id, status: 'processing', claimToken },
    {
      $set: {
        status: 'deferred',
        nextAttemptAt: until,
        leaseUntil: null,
        claimToken: null,
        finalizedClaimToken: claimToken,
        'deferral.reason': reason,
        'deferral.until': until,
      },
      $pop: { attempts: 1 },
      $inc: { attemptCount: -1 },
    },
  );
  if (update.modifiedCount !== 1) {
    throw new ApiError(409, 'STALE_CLAIM', 'This claim is no longer current');
  }
  return { proceed: false, status: 'paced', reason, retryAt: until, attemptUsed: false };
}

/**
 * Per-recipient rolling 24-hour limits by priority (priority.js): when the recipient may next
 * be sent a message of this job's tier, or null. Routine messages count and are held by
 * `perDay`; essential transactional messages count and are held only by their own abuse cap
 * `essentialPerDay`. Account-security messages (own challenge caps) and Flo replies (own
 * circuit breakers) are neither held nor counted here.
 */
export async function recipientLimitUntil(control, job, now) {
  const tier = notificationPriority(job);
  if (tier === 'security' || tier === 'conversation') return null;
  const limits = {
    ...RECIPIENT_LIMIT_DEFAULTS[job.channel],
    ...Object.fromEntries(
      Object.entries(control.recipientLimits?.[job.channel] ?? {}).filter(([, v]) => v != null),
    ),
  };
  const perDay = tier === 'essential' ? limits.essentialPerDay : limits.perDay;
  if (!perDay) return null;
  const since = new Date(now - DAY);
  const rows = await NotificationJob.aggregate([
    {
      $match: {
        recipient: job.recipient,
        channel: job.channel,
        _id: { $ne: job._id },
        origin: { $nin: ['security', 'conversation'] },
        template:
          tier === 'essential' ? { $in: ESSENTIAL_TEMPLATES } : { $nin: ESSENTIAL_TEMPLATES },
        'attempts.providerCalledAt': { $gte: since },
      },
    },
    { $unwind: '$attempts' },
    { $match: { 'attempts.providerCalledAt': { $gte: since } } },
    { $sort: { 'attempts.providerCalledAt': 1 } },
    { $project: { at: '$attempts.providerCalledAt' } },
  ]);
  if (rows.length < perDay) return null;
  return new Date(new Date(rows[rows.length - perDay].at).getTime() + DAY);
}

// ---- claiming ---------------------------------------------------------------------------------

const PRIVATE_VAR = /email|phone|password|token|secret|address/i;
const safeVars = (vars) =>
  Object.fromEntries(Object.entries(vars ?? {}).filter(([key]) => !PRIVATE_VAR.test(key)));

/** The exception applies only during quiet hours, to proactive WhatsApp of its one account. */
const quietExceptionFor = (control, job, now) =>
  quietHoursExceptionApplies(control, job, now) &&
  channelBlock(control, 'whatsapp', { now })?.reason === 'QUIET_HOURS';

const deferJob = (job, code, until, message) =>
  finalizeJob(job, job.claimToken, {
    outcome: 'deferred',
    errorCode: code,
    errorMessage: message ?? null,
    deferUntil: until,
  });

/**
 * Claims due n8n-owned messages. RentFlow re-checks relevance and consent at
 * every claim and releases the address only for a message that may be sent
 * now; n8n can never ask for an address any other way.
 */
export async function claimMessages({
  env,
  limit,
  channels,
  templates,
  eventId,
  origin,
  jobId,
  now = new Date(),
}) {
  const control = await requireN8nOwner(env);
  // Batch F closure: bounded, configurable batch size.
  limit = Math.min(limit, env?.N8N_CLAIM_MAX_BATCH ?? 20);
  const health = await providerHealthByChannel(now);
  const wanted = channels ?? ['email', 'whatsapp'];
  const blocked = {};
  const legacyChannels = [];
  const dispatchChannels = [];
  // Milestone A: `origin: 'security'` (W13) claims ONLY account-security messages; every
  // other claim excludes them (they are rendered by n8n with their sealed payload and
  // must never go through the legacy path, which receives RentFlow-rendered content).
  const securityOnly = origin === 'security';
  // Batch E: `origin: 'conversation'` (F3) claims ONLY Flo WhatsApp replies; every other
  // claim excludes them.
  const conversationOnly = origin === 'conversation';
  // A one-off operator exception (control.js): during quiet hours, proactive WhatsApp messages
  // of exactly one account may still be claimed; everyone else's stay held.
  let quietException = null;
  for (const channel of wanted) {
    // Batch F: Flo replies are not held by quiet hours (pause, switch and health still apply).
    let block = channelBlock(control, channel, { health, now, quietHours: !conversationOnly });
    if (block?.reason === 'QUIET_HOURS' && !securityOnly && !conversationOnly) {
      const exception = activeQuietHoursException(control, now);
      if (exception) {
        quietException = exception;
        block = channelBlock(control, channel, { health, now, quietHours: false });
      }
    }
    // Legacy jobs: only the administrative pause holds them back (unchanged behaviour).
    // `origin: 'dispatch'` (Phase 2 workflows) excludes them entirely.
    if (block?.reason !== 'PAUSED' && !origin) legacyChannels.push(channel);
    // Dispatched jobs: a switched-off channel is still claimed (and then suppressed);
    // pause, provider outage and quiet hours leave them waiting.
    if (!block || block.disabled) dispatchChannels.push(channel);
    else blocked[channel] = { reason: block.reason, until: block.until ?? null };
  }
  for (const channel of [...dispatchChannels]) {
    // Proactive caps never hold replies back; replies have their own circuit breakers.
    const capBlock = conversationOnly
      ? channel === 'whatsapp'
        ? await conversationCapBlock(env, null, now)
        : null
      : null;
    const cap = conversationOnly ? capBlock?.reason : await channelCapReason(control, channel, now);
    if (cap) {
      blocked[channel] = { reason: cap, until: capBlock?.until ?? null };
      dispatchChannels.splice(dispatchChannels.indexOf(channel), 1);
    }
  }
  const scope = {
    ...(templates && { template: op({ $in: templates }) }),
    ...(eventId && { event: eventId }),
    // Batch F: the event-driven path claims exactly the reply it was told about.
    ...(jobId && { _id: jobId }),
  };
  // WhatsApp: one message per claim. The pacing slot itself is taken at the
  // checkpoint (acquireWhatsappSlot); here RentFlow only avoids handing out a
  // message that could not be sent yet anyway — a slot still reserved, or
  // another WhatsApp message already between claim and result. Both checks are
  // advisory; the checkpoint's compare-and-set is the authority.
  if (dispatchChannels.includes('whatsapp') && !conversationOnly) {
    const next = control.pacing?.whatsapp?.nextAllowedAt;
    const inFlight =
      !(next && new Date(next) > now) &&
      (await NotificationJob.exists({
        owner: 'n8n',
        origin: 'dispatch',
        channel: 'whatsapp',
        status: 'processing',
        leaseUntil: op({ $gt: now }),
      }));
    if ((next && new Date(next) > now) || inFlight) {
      blocked.whatsapp = {
        reason: 'PACING',
        until: next && new Date(next) > now ? new Date(next) : null,
      };
      dispatchChannels.splice(dispatchChannels.indexOf('whatsapp'), 1);
    }
  }

  // Proactive budget per channel (provider caps); replies use their own circuit breakers.
  const budget = {};
  if (!conversationOnly) {
    for (const channel of [...dispatchChannels]) {
      budget[channel] = await channelBudget(control, channel, now);
      // Already used up by messages in flight: hand out none of this channel now.
      if (budget[channel] <= 0) {
        dispatchChannels.splice(dispatchChannels.indexOf(channel), 1);
        blocked[channel] ??= { reason: 'CHANNEL_BUDGET_USED', until: null };
      }
    }
  }
  const spend = (channel) => {
    if (!(channel in budget)) return;
    budget[channel] -= 1;
    if (budget[channel] <= 0 && dispatchChannels.includes(channel)) {
      dispatchChannels.splice(dispatchChannels.indexOf(channel), 1);
      blocked[channel] ??= { reason: 'CHANNEL_BUDGET_USED', until: null };
    }
  };
  const items = [];
  const filterFor = () => ({
    ...scope,
    $or: securityOnly
      ? [{ origin: 'security', channel: op({ $in: dispatchChannels }) }]
      : conversationOnly
        ? [
            {
              origin: 'conversation',
              channel: op({ $in: dispatchChannels.filter((c) => c === 'whatsapp') }),
            },
          ]
        : [
            {
              origin: op({ $nin: ['dispatch', 'security', 'conversation'] }),
              channel: op({ $in: legacyChannels }),
            },
            quietException && dispatchChannels.includes('whatsapp')
              ? {
                  origin: 'dispatch',
                  $or: [
                    { channel: op({ $in: dispatchChannels.filter((c) => c !== 'whatsapp') }) },
                    { channel: 'whatsapp', recipient: quietException.recipient },
                  ],
                }
              : { origin: 'dispatch', channel: op({ $in: dispatchChannels }) },
          ],
  });
  // Backlog drip: at most one HELD (previously deferred or long-waiting) proactive message per
  // recipient and channel per claim, so a recovered backlog arrives spaced, not as a burst.
  const heldThisClaim = new Set();
  for (let i = 0; i < limit * 3 && items.length < limit; i += 1) {
    const job = await claimJob({ owner: 'n8n', worker: 'n8n', filter: filterFor(), now });
    if (!job) break;
    const isSecurity = job.origin === 'security';
    const isConversation = job.origin === 'conversation';
    const dispatched = job.origin === 'dispatch' || isSecurity || isConversation;
    // Proactive WhatsApp: one message per claim (30 s slot). Replies may be claimed several
    // at a time: the shared transport gate at the checkpoint spaces their provider requests.
    if (dispatched && !isConversation && job.channel === 'whatsapp') {
      dispatchChannels.splice(dispatchChannels.indexOf('whatsapp'), 1);
    }
    if (isConversation && (await earlierReplyInFlight(job, now))) {
      // Ordering: an earlier reply of this chat may be being sent right now.
      await releaseUnsent(job, job.claimToken, 'ORDERING', new Date(now.getTime() + 3000));
      blocked.whatsapp = { reason: 'ORDERING', until: new Date(now.getTime() + 3000) };
      continue;
    }
    const reason = await suppressionReason(job, now);
    const prepared = reason ? null : await prepareMessage(job, env, { control, now });
    if (reason || prepared.suppress) {
      await finalizeJob(job, job.claimToken, {
        outcome: 'suppressed',
        reason: reason ?? prepared.suppress,
      });
      continue;
    }
    // A provider dedup window that has closed: a person decides.
    if (await parkIfWindowClosed(job, now)) continue;
    await NotificationJob.updateOne(
      { _id: job._id, claimToken: job.claimToken },
      { $set: { [`attempts.${job.attemptCount - 1}.addressHash`]: prepared.addressHash } },
    );
    if (!dispatched) {
      // Legacy (Phase 10B) workflows: handing the job over = the provider may be
      // called from now on; content is rendered by RentFlow.
      await markProviderCalled(job, now);
      items.push({
        jobId: String(job._id),
        claimToken: job.claimToken,
        leaseUntil: job.leaseUntil,
        channel: job.channel,
        template: job.template,
        idempotencyKey: job.idempotencyKey,
        ...prepared.message,
      });
      continue;
    }
    // The dispatch audience governs who may receive ordinary notifications. A security
    // message goes to the address its own account holder asked to verify or recover.
    // A Flo reply answers the sender of the message (no account audience); the live-send gate
    // at the checkpoint still decides whether a real WhatsApp number may receive it.
    const audience =
      isSecurity || isConversation ? null : audienceBlock(control, job.channel, prepared.user);
    if (audience) {
      await finalizeJob(job, job.claimToken, { outcome: 'suppressed', reason: audience });
      continue;
    }
    if (isConversation) {
      // No per-recipient daily limit for replies; only the conversational circuit breakers.
      const cap = await conversationCapBlock(env, job, now);
      if (cap) {
        await deferJob(job, cap.reason, cap.until, 'Conversational reply safety limit reached');
        continue;
      }
    } else if (!isSecurity) {
      const until = await recipientLimitUntil(control, job, now);
      if (until) {
        const essential = notificationPriority(job) === 'essential';
        await deferJob(
          job,
          essential ? 'ESSENTIAL_RECIPIENT_LIMIT' : 'RECIPIENT_LIMIT',
          until,
          essential
            ? 'Per-recipient abuse cap for transactional messages reached'
            : 'Per-recipient daily limit reached',
        );
        continue;
      }
      if (isHeld(job)) {
        const key = `${job.recipient}:${job.channel}`;
        if (heldThisClaim.has(key)) {
          await releaseUnsent(
            job,
            job.claimToken,
            'BACKLOG_PACING',
            new Date(now.getTime() + 60_000),
          );
          continue;
        }
        heldThisClaim.add(key);
      }
    }
    items.push({
      jobId: String(job._id),
      claimToken: job.claimToken,
      leaseUntil: job.leaseUntil,
      origin: 'dispatch',
      eventId: job.event ? String(job.event) : null,
      channel: job.channel,
      template: job.template,
      templateVersion: job.templateVersion,
      // n8n renders the message; it receives only what it needs for that.
      recipient: {
        firstName: isConversation
          ? null
          : String(prepared.user.fullName ?? '').split(' ')[0] || null,
        address: prepared.message.to,
      },
      // Security messages: the link path or code from the sealed payload, handed out only
      // with this claim (n8n's security workflows keep no execution data). Flo replies: the
      // finished reply text, likewise (F3 uses the same no-execution-data copies).
      vars:
        isSecurity || isConversation
          ? { ...safeVars(job.vars), ...prepared.payload }
          : safeVars(job.vars),
      ...(isConversation && { conversation: true }),
      // n8n's channel precheck lets this one message past QUIET_HOURS; RentFlow's checkpoint
      // re-decides (and takes one message from the exception's budget).
      ...(quietExceptionFor(control, job, now) && { quietHoursException: true }),
      ...(isSecurity && {
        security: true,
        purpose: job.security?.purpose ?? null,
        expiresAt: job.security?.expiresAt ?? null,
      }),
      checkpointRequired: true,
    });
    if (!isConversation) spend(job.channel);
  }
  return { items, blocked };
}

// ---- pre-send checkpoint --------------------------------------------------------------------

const currentAttempt = (job) => job.attempts?.[job.attemptCount - 1] ?? {};

async function loadClaimed(id, claimToken, now) {
  const job = await NotificationJob.findById(id).lean();
  if (!job || job.owner !== 'n8n') throw ApiError.notFound('Job not found');
  if (job.status !== 'processing' || job.claimToken !== claimToken) {
    throw new ApiError(409, 'STALE_CLAIM', 'This claim is no longer current');
  }
  if (new Date(job.leaseUntil) < now) {
    throw new ApiError(409, 'CLAIM_EXPIRED', 'This claim has expired; do not send');
  }
  return job;
}

/**
 * POST /jobs/:id/sending — "about to call the provider". Re-checks everything
 * once more (the claim, relevance, consent, audience, suppression, pause,
 * provider availability, quiet hours, the dedup window), then records the
 * checkpoint. Only `proceed: true` allows a send. A second checkpoint for the
 * same claim is allowed only for an idempotent provider inside its window
 * (same key = harmless); for WAHA it is refused, so an n8n node retry cannot
 * send twice.
 */
/** Require the channel's live switch and, in test mode, an authorized trial recipient. */
export function liveSendBlock(env, channel, address) {
  if (channel !== 'email' && channel !== 'whatsapp') return 'LIVE_CHANNEL_NOT_ALLOWED';
  const email = channel === 'email';
  const enabled = email ? env.N8N_LIVE_EMAIL_ENABLED : env.N8N_LIVE_WHATSAPP_ENABLED;
  if (!enabled) return 'LIVE_DELIVERY_DISABLED';
  const recipient = String(address ?? '').trim();
  if (!recipient) return 'LIVE_RECIPIENT_NOT_AUTHORIZED';
  if (env.N8N_LIVE_RECIPIENT_MODE === 'public') return null;
  const trialRecipients = email ? liveEmailRecipients(env) : liveWhatsappRecipients(env);
  return trialRecipients.includes(email ? recipient.toLowerCase() : recipient)
    ? null
    : 'LIVE_RECIPIENT_NOT_AUTHORIZED';
}

export async function checkpoint(
  id,
  { claimToken, provider, executionId, mode = 'simulated' },
  { env, now = new Date() },
) {
  const job = await loadClaimed(id, claimToken, now);
  const live = mode === 'live';
  if (job.origin !== 'dispatch' && job.origin !== 'security' && job.origin !== 'conversation') {
    throw new ApiError(
      409,
      'CHECKPOINT_NOT_APPLICABLE',
      'Legacy jobs are checkpointed when claimed',
    );
  }
  if (!CHECKPOINT_PROVIDERS[job.channel].includes(provider)) {
    throw new ApiError(
      422,
      'PROVIDER_NOT_ALLOWED',
      `${provider} cannot send ${job.channel} messages`,
    );
  }
  const control = await requireN8nOwner(env);
  // A live Brevo send follows the non-idempotent `brevo_live` policy (providerPolicy.js).
  const policyName = live && provider === 'brevo' ? 'brevo_live' : provider;
  const policy = PROVIDER_POLICIES[policyName];
  const attempt = currentAttempt(job);
  const sendInfo = (refreshed) => ({
    proceed: true,
    provider,
    mode,
    idempotent: policy.idempotent,
    idempotencyKey: providerIdempotencyKey(refreshed, provider),
    safetyWindowClosesAt: safetyWindowClosesAt(refreshed),
    leaseUntil: refreshed.leaseUntil,
    // WhatsApp: the provider request must start within this time, or not at all.
    sendWithinMs: job.channel === 'whatsapp' ? WHATSAPP_SEND_WITHIN_MS : null,
  });

  if (attempt.providerCalledAt) {
    if (live || attempt.provider !== provider || !policy.idempotent || !policyFor(job).idempotent) {
      throw new ApiError(
        409,
        'CHECKPOINT_REPEATED',
        'The send already started for this claim; repeating it could deliver the message twice',
      );
    }
    if (await parkIfWindowClosed(job, now))
      return { proceed: false, status: 'uncertain', reason: 'WINDOW_CLOSED' };
    return { ...sendInfo(job), repeat: true };
  }

  const stop = async (outcome, reason, extra = {}) => {
    await finalizeJob(job, claimToken, { outcome, reason, errorCode: reason, ...extra }, now);
    return { proceed: false, status: outcome === 'deferred' ? 'deferred' : outcome, reason };
  };
  const stale = await suppressionReason(job, now);
  if (stale) return stop('suppressed', stale);
  const prepared = await prepareMessage(job, env, { control, now });
  if (prepared.suppress) return stop('suppressed', prepared.suppress);
  const audience =
    job.origin === 'security' || job.origin === 'conversation'
      ? null
      : audienceBlock(control, job.channel, prepared.user);
  if (audience) return stop('suppressed', audience);
  if (prepared.addressHash !== attempt.addressHash) {
    // The address changed since the claim: n8n holds an outdated one.
    return stop('deferred', 'ADDRESS_CHANGED', { deferUntil: now });
  }
  const isConversation = job.origin === 'conversation';
  const health = await providerHealthByChannel(now);
  // Batch F: quiet hours hold proactive WhatsApp messages only, never Flo replies. The one-off
  // operator exception lifts them for one account only, within its time and message budget.
  const excepted = quietExceptionFor(control, job, now);
  const block = channelBlock(control, job.channel, {
    health,
    now,
    quietHours: !isConversation && !excepted,
  });
  if (block?.disabled) return stop('suppressed', block.reason);
  if (block) return stop('deferred', block.reason, { deferUntil: block.until });
  if (await parkIfWindowClosed(job, now))
    return { proceed: false, status: 'uncertain', reason: 'WINDOW_CLOSED' };
  if (live) {
    const refusal = liveSendBlock(env, job.channel, prepared.message.to);
    // Live sending switched off: certainly not sent; waits (an operator may switch it on).
    if (refusal === 'LIVE_DELIVERY_DISABLED') {
      return stop('deferred', refusal, { deferUntil: new Date(now.getTime() + 15 * 60_000) });
    }
    // Not an authorised test recipient: never sent to the real provider.
    if (refusal) return stop('suppressed', refusal);
  }

  let sendAt = now;
  if (job.channel === 'whatsapp' && isConversation) {
    // Flo reply: ordering, the conversational circuit breakers, then the shared transport
    // gate (a short bounded wait). None uses up a delivery attempt when it says "not yet".
    if (await earlierReplyInFlight(job, now)) {
      return releaseUnsent(job, claimToken, 'ORDERING', new Date(now.getTime() + 3000));
    }
    const cap = await conversationCapBlock(env, job, now);
    if (cap) return releaseUnsent(job, claimToken, cap.reason, cap.until);
    const slot = await acquireTransportSlot(env, job, now);
    if (!slot.ok) return releaseUnsent(job, claimToken, 'TRANSPORT_PACING', new Date(slot.until));
    sendAt = slot.at;
  } else if (job.channel === 'whatsapp') {
    // Last checks before the provider request: channel caps, then the pacing
    // slot. Neither uses up a delivery attempt when it says "not yet".
    const cap = await channelCapReason(control, 'whatsapp', now);
    if (cap) return releaseUnsent(job, claimToken, cap, new Date(now.getTime() + 15 * 60_000));
    const slot = await acquireWhatsappSlot(control, job, now, env);
    if (!slot.ok) return releaseUnsent(job, claimToken, 'PACING', new Date(slot.until));
    if (excepted && channelBlock(control, 'whatsapp', { health, now })?.reason === 'QUIET_HOURS') {
      // Inside quiet hours only by the exception: take one message from its budget.
      if (!(await useQuietHoursException(job, now))) {
        const quiet = channelBlock(control, 'whatsapp', { health, now });
        return stop('deferred', 'QUIET_HOURS', { deferUntil: quiet.until });
      }
    }
  }

  const recorded = await markProviderCalled(job, sendAt, { provider, policy: policyName });
  if (!recorded) throw new ApiError(409, 'STALE_CLAIM', 'This claim is no longer current');
  const refreshed = await NotificationJob.findOneAndUpdate(
    { _id: job._id, claimToken, status: 'processing' },
    {
      $set: {
        leaseUntil: new Date(now.getTime() + SEND_LEASE_MS),
        ...(executionId && { [`attempts.${job.attemptCount - 1}.executionId`]: executionId }),
      },
    },
    { returnDocument: 'after' },
  ).lean();
  if (!refreshed) throw new ApiError(409, 'STALE_CLAIM', 'This claim is no longer current');
  return sendInfo(refreshed);
}

// ---- results -----------------------------------------------------------------------------------

/**
 * Makes an n8n result for a dispatched job safe: the provider is the one
 * declared at the checkpoint, and the outcome is converted where the
 * provider's idempotency demands it (providerPolicy.safeOutcome).
 */
export function normaliseDispatchResult(job, result, now = new Date()) {
  const attempt = currentAttempt(job);
  if (
    attempt.provider &&
    result.provider &&
    result.provider !== 'n8n' &&
    result.provider !== attempt.provider
  ) {
    throw new ApiError(422, 'PROVIDER_MISMATCH', `The checkpoint declared ${attempt.provider}`);
  }
  const provider = attempt.provider ?? (result.provider === 'n8n' ? null : result.provider);
  const reached = Boolean(attempt.providerCalledAt);
  if (!reached && (result.outcome === 'delivered' || result.outcome === 'uncertain')) {
    // The provider was evidently called without a checkpoint: record it as such.
    return { ...result, provider: provider ?? 'n8n', checkpointMissing: true };
  }
  const safe = safeOutcome(
    { ...job, idempotencyProvider: job.idempotencyProvider ?? provider },
    result,
    { checkpointed: reached, now },
  );
  return {
    ...result,
    provider: provider ?? result.provider,
    outcome: safe.outcome,
    ...(safe.converted && {
      errorMessage: redact(`${result.errorMessage ?? ''} [${safe.reason}]`.trim(), 300),
    }),
  };
}

// ---- receipts -----------------------------------------------------------------------------------

async function applyReceipt(job, receipt) {
  const rank = PROVIDER_STATUS_RANK[receipt.status] ?? 0;
  await NotificationJob.updateOne(
    { _id: job._id, 'providerStatus.rank': op({ $lt: rank }) },
    { $set: { providerStatus: { state: receipt.status, rank, at: receipt.occurredAt } } },
  );
  if (receipt.status === 'delivered' || receipt.status === 'read') {
    await NotificationJob.updateOne(
      { _id: job._id, confirmedDeliveredAt: null },
      { $set: { confirmedDeliveredAt: receipt.occurredAt } },
    );
  }
  if (SUPPRESSING_STATUSES.includes(receipt.status)) {
    const attempt = job.attempts?.find((a) => a.providerMessageId === receipt.providerMessageId);
    const hash = attempt?.addressHash;
    if (hash) {
      await DeliverySuppression.updateOne(
        { channel: job.channel, addressHash: hash },
        {
          $setOnInsert: {
            channel: job.channel,
            addressHash: hash,
            user: job.recipient,
            reason: receipt.status,
            provider: receipt.provider,
            job: job._id,
          },
        },
        { upsert: true },
      ).catch((error) => {
        if (error?.code !== 11000) throw error;
      });
    }
  }
  await DeliveryReceipt.updateOne({ _id: receipt._id }, { $set: { applied: true, job: job._id } });
  // The verified audience gate needs evidence that a callback reached its original job.
  if (receipt.provider === 'brevo' || receipt.provider === 'waha') {
    await recordHealth(
      {
        kind: 'workflow',
        name: receipt.provider === 'brevo' ? 'brevo-webhook' : 'waha-webhook',
        channel: job.channel,
        state: 'healthy',
        detail: 'Provider receipt matched to a delivery job',
        checkedAt: receipt.receivedAt,
      },
      { now: receipt.receivedAt },
    );
  }
}

/**
 * Records one provider delivery update. Repeats (same provider message id,
 * status, time and provider event id) are recognised and ignored; updates only
 * move the job's provider status forward; a receipt that arrives before the
 * send result is kept and applied when the result names the message id.
 */
export async function recordReceipt(body, { now = new Date() } = {}) {
  const occurredAt = new Date(body.occurredAt);
  const receiptKey = createHash('sha256')
    .update(
      [
        body.provider,
        body.providerMessageId,
        body.status,
        occurredAt.getTime(),
        body.providerEventId ?? '',
      ].join('|'),
    )
    .digest('hex');
  let receipt;
  try {
    receipt = (
      await DeliveryReceipt.create({
        receiptKey,
        provider: body.provider,
        providerMessageId: body.providerMessageId,
        status: body.status,
        providerEvent: body.providerEvent ?? null,
        occurredAt,
        receivedAt: now,
      })
    ).toObject();
  } catch (error) {
    if (error?.code === 11000) return { accepted: false, duplicate: true };
    throw error;
  }
  const job = await NotificationJob.findOne({
    providerMessageId: body.providerMessageId,
    provider: body.provider,
  }).lean();
  if (!job) return { accepted: true, duplicate: false, matched: false };
  await applyReceipt(job, receipt);
  const after = await NotificationJob.findById(job._id, { providerStatus: 1 }).lean();
  return {
    accepted: true,
    duplicate: false,
    matched: true,
    providerStatus: after.providerStatus.state,
  };
}

/** The provider accepted the message (it has a message id): `accepted`, if nothing later is known. */
export async function markAccepted(jobId, now = new Date()) {
  const rank = PROVIDER_STATUS_RANK.accepted;
  await NotificationJob.updateOne(
    { _id: jobId, 'providerStatus.rank': op({ $lt: rank }) },
    { $set: { providerStatus: { state: 'accepted', rank, at: now } } },
  );
}

/** Applies receipts that arrived before the job's send result named the message id. */
export async function applyPendingReceipts(jobId) {
  const job = await NotificationJob.findById(jobId).lean();
  if (!job?.providerMessageId || !job.provider) return 0;
  const pending = await DeliveryReceipt.find({
    provider: job.provider,
    providerMessageId: job.providerMessageId,
    applied: false,
  })
    .sort({ occurredAt: 1 })
    .lean();
  for (const receipt of pending) await applyReceipt(job, receipt);
  return pending.length;
}

// ---- provider health, heartbeats, workflow errors -----------------------------------------------

/** Stores a provider-health snapshot or a workflow heartbeat (out-of-order reports are ignored). */
export async function recordHealth(body, { now = new Date() } = {}) {
  const id = `${body.kind}:${body.name}`;
  const checkedAt = new Date(body.checkedAt ?? now);
  const previous = await AutomationHealth.findById(id, { state: 1, lastHealthyAt: 1 }).lean();
  const set = {
    kind: body.kind,
    name: body.name,
    channel: body.channel ?? null,
    state: body.state,
    detail: body.detail ? redact(body.detail, 300) : null,
    checkedAt,
    receivedAt: now,
    executionId: body.executionId ?? null,
    ...(body.quota && { quota: body.quota }),
    ...(body.state === 'healthy' && { lastHealthyAt: checkedAt }),
  };
  const update = { $set: set };
  if (previous && previous.state !== body.state) {
    update.$push = {
      transitions: {
        $each: [{ from: previous.state, to: body.state, at: checkedAt }],
        $slice: -20,
      },
    };
  }
  try {
    await AutomationHealth.updateOne(
      { _id: id, $or: [{ checkedAt: op({ $lte: checkedAt }) }, { checkedAt: null }] },
      update,
      { upsert: true },
    );
    return { recorded: true, stale: false };
  } catch (error) {
    if (error?.code === 11000) return { recorded: false, stale: true }; // an older report
    throw error;
  }
}

/** Stores a redacted workflow error once per workflow + execution + node. */
export async function recordWorkflowError(body, { now = new Date() } = {}) {
  const occurredAt = new Date(body.occurredAt ?? now);
  const errorKey = createHash('sha256')
    .update(
      [body.workflow, body.executionId ?? occurredAt.toISOString(), body.node ?? ''].join('|'),
    )
    .digest('hex');
  try {
    await WorkflowError.create({
      errorKey,
      workflow: body.workflow,
      executionId: body.executionId ?? null,
      node: body.node ?? null,
      severity: body.severity ?? 'error',
      message: redact(body.message, 500),
      occurredAt,
      receivedAt: now,
    });
    return { recorded: true, duplicate: false };
  } catch (error) {
    if (error?.code === 11000) return { recorded: false, duplicate: true };
    throw error;
  }
}
