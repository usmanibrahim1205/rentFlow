import { randomBytes, randomUUID } from 'node:crypto';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { effectiveStatus } from '../operations/lifecycle.js';
import { financialSummary } from '../operations/common.js';
import { Reservation } from '../reservations/reservation.model.js';
import { Conversation } from '../messaging/messaging.models.js';
import { User } from '../users/user.model.js';
import { BusinessEvent, NotificationJob, WaitlistEntry } from './automation.models.js';
import { AVAILABILITY_EVENTS, customerChannels, planEvent } from './planner.js';
import { createDocumentService } from '../billing/documents.service.js';
import { adoptWaitingJobs, channelBlock, getDeliveryControl } from './control.js';
import { needsHandoff, pushReadyEvents, readyHandoff } from './handoff.js';
import { DeliverySuppression } from './n8n.models.js';
import { addressHash, insideSafetyWindow, policyFor, PROVIDER_POLICIES } from './providerPolicy.js';
import { render } from './templates.js';
import { securityDeliveryBlock } from '../accountSecurity/challenges.js';
import { openPayload } from '../accountSecurity/secrets.js';
import { evaluateWaitlist, unpublishedReason } from './waitlist.js';
import { conversationBlock, prepareConversationMessage } from '../whatsapp/conversationPolicy.js';
import {
  dueAt,
  isHeld,
  notificationPriority,
  ROUTINE_MAX_AGE_MS,
  WHATSAPP_MAX_AGE_MS,
} from './priority.js';

/**
 * Background processing, safe to run in several processes at once:
 *
 *   events  → planEvent (in-app notifications + outbox jobs), waitlist triggers
 *   jobs    → eligibility re-check → consent re-check → provider → result
 *
 * Every unit of work is CLAIMED with one atomic findOneAndUpdate that sets an
 * expiring lease. A crashed worker's lease simply expires and the work is
 * recovered. Results are written conditionally on the claim token, so a worker
 * whose lease was taken over cannot overwrite the new owner's result.
 */

export const EVENT_LEASE_MS = 60_000;
export const JOB_LEASE_MS = 120_000;
export const MAX_EVENT_ATTEMPTS = 5;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_CAP_MS = 60 * 60_000;

/**
 * Provider deduplication windows come from providerPolicy.js (Brevo 30 min,
 * WAHA none, legacy Resend 24 h). A message whose earlier attempt may have
 * reached the provider is only resent AUTOMATICALLY while the provider still
 * deduplicates its key, with a safety margin; after that a person decides.
 * Jobs that never declared a provider keep the legacy (Resend) rule.
 */
export const RESEND_IDEMPOTENCY_WINDOW_MS = PROVIDER_POLICIES.resend.windowMs;
export const IDEMPOTENCY_SAFETY_MARGIN_MS = PROVIDER_POLICIES.resend.marginMs;

/** True when an automatic resend could no longer rely on provider deduplication. */
export function outsideIdempotencyWindow(job, now = new Date()) {
  if (!job.idempotencyWindowStartedAt || !policyFor(job).idempotent) return false;
  return !insideSafetyWindow(job, now);
}

/**
 * Records that the provider is about to be called (the pre-send checkpoint)
 * and opens the deduplication window — of `provider` when it is declared.
 * Returns whether it was recorded for the current claim.
 */
export async function markProviderCalled(job, now = new Date(), { provider, policy } = {}) {
  const index = job.attemptCount - 1;
  // `policy`: the deduplication policy when it differs from the provider's name
  // (Phase 4: a live Brevo send uses `brevo_live`, which is not idempotent).
  const rule = policy ?? provider;
  const recorded = await NotificationJob.updateOne(
    { _id: job._id, claimToken: job.claimToken },
    {
      $set: {
        [`attempts.${index}.providerCalledAt`]: now,
        ...(provider && {
          [`attempts.${index}.provider`]: provider,
          [`attempts.${index}.idempotentProvider`]: Boolean(PROVIDER_POLICIES[rule]?.idempotent),
        }),
      },
    },
  );
  await NotificationJob.updateOne(
    { _id: job._id, idempotencyWindowStartedAt: null },
    {
      $set: { idempotencyWindowStartedAt: now, ...(rule && { idempotencyProvider: rule }) },
    },
  );
  return recorded.modifiedCount === 1;
}

/**
 * Before an automatic re-attempt: if the dedupe window has closed, the job is
 * marked uncertain WITHOUT calling the provider. Returns true when it did so.
 */
export async function parkIfWindowClosed(job, now = new Date()) {
  if (!outsideIdempotencyWindow(job, now)) return false;
  await finalizeJob(
    job,
    job.claimToken,
    {
      outcome: 'uncertain',
      errorCode: 'IDEMPOTENCY_WINDOW_EXPIRED',
      errorMessage:
        'An earlier attempt may have reached the provider and its deduplication window has passed; a person must decide whether to resend.',
    },
    now,
  );
  return true;
}

export const workerId = () => `${process.pid}-${randomUUID().slice(0, 8)}`;

/** Exponential backoff for attempt n (1-based): 30 s, 60 s, 2 min … capped at 1 h, ±10 %. */
export function backoffMs(attempt, random = Math.random) {
  const base = Math.min(BACKOFF_BASE_MS * 2 ** (attempt - 1), BACKOFF_CAP_MS);
  return Math.round(base * (0.9 + random() * 0.2));
}

// ---- events ---------------------------------------------------------------------------

export async function claimEvent(worker, now = new Date()) {
  return BusinessEvent.findOneAndUpdate(
    {
      $or: [
        { status: 'pending' },
        { status: 'processing', leaseUntil: op({ $lt: now }) }, // abandoned by a crashed worker
      ],
    },
    {
      $set: {
        status: 'processing',
        lockedBy: worker,
        leaseUntil: new Date(now.getTime() + EVENT_LEASE_MS),
      },
      $inc: { attempts: 1 },
    },
    { sort: { occurredAt: 1, _id: 1 }, returnDocument: 'after' },
  ).lean();
}

async function equipmentOf(event) {
  if (Array.isArray(event.data?.equipment)) return event.data.equipment;
  if (!event.reservation) return null;
  const doc = await Reservation.findById(event.reservation, { 'items.equipment': 1 }).lean();
  return doc ? [...new Set(doc.items.map((i) => String(i.equipment)))] : null;
}

/**
 * Processes pending events until none are left (or `limit`). Returns the count.
 *
 * With event routing `n8n` (delivery control), RentFlow writes the in-app
 * notifications only and marks events that have an external message as ready
 * for n8n — in the same update that marks them processed — then pushes
 * {eventId, type} to n8n's webhook (best effort, after the business change was
 * long committed). With routing `rentflow` the planner also creates the
 * email / WhatsApp jobs itself, owned by the single active delivery owner.
 */
/** Events after which a financial document may be due (the ledger changed). */
export const DOCUMENT_TRIGGERS = new Set([
  'rental.checked_out',
  'payment.recorded',
  'payment.verified',
  'rental.extended',
  'rental.unit_returned',
  'rental.returned',
  'charges.approved',
  'deposit.settled',
  'rental.completed',
]);

export async function processEvents({
  env,
  worker = workerId(),
  limit = 100,
  now,
  notifier = null,
} = {}) {
  let processed = 0;
  const ready = [];
  const control = await getDeliveryControl(env);
  const routeToN8n = control.eventRouting === 'n8n';
  while (processed < limit) {
    const at = now ?? new Date();
    const event = await claimEvent(worker, at);
    if (!event) break;
    try {
      await planEvent(event, { env, owner: control.deliveryOwner, external: !routeToN8n });
      if (AVAILABILITY_EVENTS.has(event.type)) {
        const equipment = await equipmentOf(event);
        await evaluateWaitlist({ equipmentIds: equipment, now: at });
      }
      // Batch B: issue the invoices / receipts the ledger now justifies (idempotent; a
      // failure leaves the event pending, so it is retried like any other step).
      if (DOCUMENT_TRIGGERS.has(event.type) && event.reservation) {
        await createDocumentService({ env }).issueDue(event.reservation);
      }
      const handoff = routeToN8n && needsHandoff(event) ? readyHandoff(new Date()) : null;
      const done = await BusinessEvent.updateOne(
        { _id: event._id, lockedBy: worker, status: 'processing' },
        {
          $set: {
            status: 'processed',
            processedAt: new Date(),
            leaseUntil: null,
            lastError: '',
            ...(handoff && { handoff }),
          },
        },
      );
      if (handoff && done.modifiedCount === 1) ready.push(event);
    } catch (error) {
      await BusinessEvent.updateOne(
        { _id: event._id, lockedBy: worker, status: 'processing' },
        {
          $set: {
            status: event.attempts >= MAX_EVENT_ATTEMPTS ? 'failed' : 'pending',
            leaseUntil: null,
            lastError: String(error?.message ?? error).slice(0, 300),
          },
        },
      );
    }
    processed += 1;
  }
  // Best effort, after processing: a failed push only records itself and is
  // retried later (repushReadyEvents); n8n's sweep finds the event regardless.
  if (ready.length) await pushReadyEvents(ready, { notifier }).catch(() => {});
  return processed;
}

// ---- jobs: claiming ----------------------------------------------------------------------

export async function claimJob({
  owner,
  worker,
  now = new Date(),
  leaseMs = JOB_LEASE_MS,
  filter = {},
}) {
  return NotificationJob.findOneAndUpdate(
    {
      owner,
      status: op({ $in: ['pending', 'retry', 'deferred'] }),
      nextAttemptAt: op({ $lte: now }),
      ...filter,
    },
    {
      $set: {
        status: 'processing',
        lockedBy: worker,
        leaseUntil: new Date(now.getTime() + leaseMs),
        claimToken: randomBytes(24).toString('base64url'),
      },
      $inc: { attemptCount: 1 },
      $push: { attempts: { worker, owner, startedAt: now } },
    },
    { sort: { nextAttemptAt: 1, _id: 1 }, returnDocument: 'after' },
  ).lean();
}

/**
 * Recovers jobs whose processing lease expired (worker crashed or n8n never
 * reported back). If the provider was certainly not called (no pre-send
 * checkpoint), or the provider deduplicates our idempotency key and its safety
 * window is still open (Brevo 30 min − 10, legacy Resend 24 h − 1), the job is
 * retried. Otherwise (WAHA: no idempotency) it may already have been sent, so
 * it is marked `uncertain` for a person to review instead of risking a
 * duplicate. Legacy n8n jobs (planner origin) are checkpointed at claim, so
 * their behaviour is unchanged.
 */
export async function recoverExpiredJobs(now = new Date()) {
  const expired = await NotificationJob.find(
    { status: 'processing', leaseUntil: op({ $lt: now }) },
    {
      attempts: { $slice: -1 },
      attemptCount: 1,
      channel: 1,
      claimToken: 1,
      maxAttempts: 1,
      owner: 1,
      origin: 1,
      idempotencyProvider: 1,
      idempotencyWindowStartedAt: 1,
    },
  ).lean();
  let recovered = 0;
  for (const job of expired) {
    const last = job.attempts?.[0];
    const safe =
      (policyFor(job).idempotent && !outsideIdempotencyWindow(job, now)) ||
      ((job.owner === 'express' ||
        job.origin === 'dispatch' ||
        job.origin === 'security' ||
        job.origin === 'conversation') &&
        !last?.providerCalledAt);
    const exhausted = job.attemptCount >= job.maxAttempts;
    const status = !safe ? 'uncertain' : exhausted ? 'failed' : 'retry';
    const result = await NotificationJob.updateOne(
      { _id: job._id, status: 'processing', claimToken: job.claimToken },
      {
        $set: {
          status,
          leaseUntil: null,
          claimToken: null,
          nextAttemptAt: new Date(now.getTime() + backoffMs(job.attemptCount)),
          [`attempts.${job.attemptCount - 1}.finishedAt`]: now,
          [`attempts.${job.attemptCount - 1}.outcome`]: 'abandoned',
          lastError: {
            code: 'LEASE_EXPIRED',
            message: safe
              ? 'The worker stopped before finishing; retrying safely.'
              : 'The worker stopped after calling the provider; delivery is uncertain.',
            retryable: safe,
          },
        },
      },
    );
    recovered += result.modifiedCount;
  }
  return recovered;
}

// ---- jobs: eligibility and content -----------------------------------------------------

const sameTime = (a, b) => a && b && new Date(a).getTime() === new Date(b).getTime();

const PRE_CHECKOUT = ['confirmed', 'preparing', 'ready_for_pickup'];
const ENDED = ['completed', 'rejected', 'cancelled', 'expired'];

/**
 * Held messages (deferred, or waiting long past their due time) are re-validated before they
 * go out: a routine message held over a day is expired, and a proactive WhatsApp update held
 * over a day is expired when the same event's e-mail copy exists (the e-mail carries the
 * record — receipts and confirmations are never lost this way).
 */
async function heldExpiry(job, now) {
  if (!isHeld(job)) return null;
  const age = now.getTime() - dueAt(job).getTime();
  if (notificationPriority(job) === 'routine' && age > ROUTINE_MAX_AGE_MS) {
    return 'Expired: routine notification held over 24 hours';
  }
  if (
    job.origin === 'dispatch' &&
    job.channel === 'whatsapp' &&
    job.event &&
    age > WHATSAPP_MAX_AGE_MS
  ) {
    const emailCopy = await NotificationJob.exists({
      event: job.event,
      recipient: job.recipient,
      channel: 'email',
      status: op({ $nin: ['suppressed', 'failed'] }),
    });
    if (emailCopy)
      return 'Expired: WhatsApp update held over 24 hours (the e-mail copy carries it)';
  }
  return null;
}

/** Re-checks, at delivery time, that the message still makes sense. Returns a reason to suppress, or null. */
export async function suppressionReason(job, now = new Date()) {
  // Account-security messages (Milestones A/C): only while their challenge is active and
  // has at least a minute left — an expired, used or superseded challenge is never sent.
  if (job.origin === 'security') {
    const block = await securityDeliveryBlock(job, now);
    return block.reason ?? null;
  }
  // Batch E: a Flo WhatsApp reply (stale, superseded, opted out, link revoked…).
  if (job.origin === 'conversation') return conversationBlock(job, now);
  const expired = await heldExpiry(job, now);
  if (expired) return expired;
  // Batch AI-4: a held daily briefing is only sent on its own day, to the configured recipient.
  if (job.template === 'vendor_daily_briefing') {
    const { briefingSuppression } = await import('../businessAi/intelligence/delivery.js');
    return briefingSuppression(job, now);
  }
  if (job.template === 'waitlist_available') {
    const entry = await WaitlistEntry.findById(job.waitlistEntry, {
      status: 1,
      startAt: 1,
      expiresAt: 1,
      channels: 1,
      demand: 1,
      packages: 1,
    }).lean();
    if (!entry || entry.status !== 'notified')
      return `Waitlist entry is ${entry?.status ?? 'gone'}`;
    if (entry.startAt <= now) return 'Requested period has started';
    if (entry.expiresAt && entry.expiresAt <= now) return 'Availability alert expired';
    // Batch A: only the channels chosen for this alert, only for listings still published.
    if (job.channel && entry.channels && entry.channels[job.channel] === false)
      return `Customer did not choose ${job.channel} for this alert`;
    return unpublishedReason(entry);
  }
  // Batch C: an unread-message e-mail is obsolete once the customer has read up to (or past)
  // the message that triggered it, or when the conversation is locked by moderation.
  if (job.template === 'message_unread') {
    const conversation = job.vars?.conversationId
      ? await Conversation.findById(job.vars.conversationId, {
          customerLastReadSeq: 1,
          status: 1,
        }).lean()
      : null;
    if (!conversation) return 'Conversation no longer exists';
    if (conversation.status !== 'open') return 'Conversation is locked';
    if ((conversation.customerLastReadSeq ?? 0) >= Number(job.vars.seq ?? 0))
      return 'Message already read';
    return null;
  }
  if (!job.reservation) return null;
  const doc = await Reservation.findById(job.reservation);
  if (!doc) return 'Reservation no longer exists';
  const status = effectiveStatus(doc, now);
  // A status update that has waited (quiet hours, limits, an outage) is re-validated on every
  // channel; a prompt e-mail keeps its existing behaviour. Financial records (receipts,
  // verified payments, settlements, documents) are never superseded by later progress.
  const held = job.channel === 'whatsapp' || isHeld(job);
  switch (job.template) {
    // A WhatsApp lifecycle update can be held for hours (quiet hours, pacing, channel
    // budget). Once the rental has moved on, the held message only repeats news the
    // customer already has (a later update follows on its own), so it is not sent.
    // E-mail is sent at once and keeps its existing behaviour.
    case 'reservation_received':
      if (held && status !== 'pending_confirmation') return `Superseded: reservation is ${status}`;
      return null;
    case 'reservation_confirmed':
      if (job.channel === 'whatsapp' && !['confirmed', 'preparing'].includes(status))
        return `Superseded: reservation is ${status}`;
      // A held e-mail confirmation still carries the booking details until pickup.
      if (held && !PRE_CHECKOUT.includes(status)) return `Superseded: reservation is ${status}`;
      return null;
    case 'checkout_confirmation':
      if (isHeld(job) && ENDED.includes(status)) return `Superseded: rental is ${status}`;
      return null;
    case 'payment_receipt_missing':
    case 'payment_deadline_near':
    case 'extension_payment_due': {
      if (!isHeld(job)) return null;
      if (ENDED.includes(status) && status !== 'completed') return `Reservation is ${status}`;
      const summary = await financialSummary(doc);
      return summary.balance > 0 ? null : 'Nothing is owed any more';
    }
    case 'pickup_reminder':
    case 'ready_for_pickup':
      if (!['confirmed', 'preparing', 'ready_for_pickup'].includes(status))
        return `Reservation is ${status}`;
      if (!sameTime(doc.startAt, job.vars.startAt)) return 'Pickup time changed';
      // A reminder about an upcoming pickup is stale once it has started. "Ready for
      // pickup" stays true until checkout, even when preparation finished late (Phase 10B).
      if (job.template === 'pickup_reminder' && doc.startAt <= now) return 'Pickup time has passed';
      return null;
    case 'return_reminder':
      if (!['active', 'partially_returned'].includes(status)) return `Rental is ${status}`;
      return sameTime(doc.endAt, job.vars.endAt) ? null : 'Return time changed (extension)';
    case 'overdue_reminder':
      return status === 'overdue' ? null : `Rental is ${status}`;
    case 'payment_reminder': {
      if (doc.status !== 'completed' && doc.status !== 'awaiting_inspection')
        return `Rental is ${status}`;
      const summary = await financialSummary(doc);
      return summary.balance > 0 ? null : 'Nothing is owed any more';
    }
    default:
      return null;
  }
}

/** The address a channel uses for a user (never stored on jobs). */
export const addressOf = (user, channel) => (channel === 'email' ? user.email : user.phone);

/** True when the address is on the suppression list (hard bounce, complaint…). */
export async function isSuppressedAddress(channel, address) {
  const hash = addressHash(channel, address);
  return Boolean(hash && (await DeliverySuppression.exists({ channel, addressHash: hash })));
}

/**
 * Address + rendered content for a job, or a suppression reason (no consent,
 * inactive account, channel switched off in the delivery control, address on
 * the suppression list…). Consent is re-read from the user at every call.
 */
/**
 * Account-security message: the address is the one the challenge was issued for (a
 * pending new e-mail, or a phone not yet verified) and the content carries the secret
 * from the sealed payload. Consent preferences do not apply (this is the account's own
 * security message); the channel switch, suppression list, pause, quiet hours, pacing
 * and live gates still do.
 */
async function prepareSecurityMessage(job, env, { control, now = new Date() }) {
  const user = await User.findById(job.recipient).lean();
  if (!user || user.status !== 'active') return { suppress: 'Recipient account is not active' };
  if (control?.channels?.[job.channel]?.enabled === false) {
    return { suppress: `The ${job.channel} channel is switched off` };
  }
  const block = await securityDeliveryBlock(job, now);
  if (block.reason) return { suppress: block.reason };
  const to = block.challenge.target;
  if (await isSuppressedAddress(job.channel, to)) {
    return { suppress: 'The address is on the suppression list (bounce or complaint)' };
  }
  const sealed = await NotificationJob.findById(job._id, { secret: 1 }).select('+secret').lean();
  const payload = openPayload(env, sealed?.secret);
  if (!payload) return { suppress: 'SECURITY_PAYLOAD_UNAVAILABLE' };
  const vars = { ...job.vars, ...payload };
  const content = render(job.template, vars, {
    recipientName: user.fullName,
    appBaseUrl: env.APP_BASE_URL,
  });
  return {
    user,
    security: true,
    payload,
    addressHash: addressHash(job.channel, to),
    message: {
      to,
      subject: content.subject,
      text: job.channel === 'email' ? content.text : content.whatsapp,
      html: job.channel === 'email' ? content.html : undefined,
      // What may be kept as a local record (capture): the secret is withheld.
      redacted: `${content.title} — the link or code in this account-security message is withheld from local records.`,
    },
  };
}

export async function prepareMessage(job, env, { control, now } = {}) {
  if (job.origin === 'security') return prepareSecurityMessage(job, env, { control, now });
  if (job.origin === 'conversation') return prepareConversationMessage(job, env, { control });
  const user = await User.findById(job.recipient).lean();
  if (!user || user.status !== 'active') return { suppress: 'Recipient account is not active' };
  if (control?.channels?.[job.channel]?.enabled === false) {
    return { suppress: `The ${job.channel} channel is switched off` };
  }
  // Batch AI-4: the daily briefing goes to the configured STAFF recipient (its own consent rule:
  // explicitly configured + WhatsApp-verified phone), never to customers.
  if (job.template === 'vendor_daily_briefing') {
    if (user.role !== 'vendor' || job.channel !== 'whatsapp')
      return { suppress: 'Briefings go only to staff over WhatsApp' };
    if (!user.phone || !user.phoneVerifiedAt)
      return { suppress: 'The recipient has no verified WhatsApp number' };
    if (await isSuppressedAddress('whatsapp', user.phone))
      return { suppress: 'The address is on the suppression list (bounce or complaint)' };
    const content = render(job.template, job.vars, {
      recipientName: user.fullName,
      appBaseUrl: env.APP_BASE_URL,
    });
    return {
      user,
      addressHash: addressHash('whatsapp', user.phone),
      message: { to: user.phone, subject: content.subject, text: content.whatsapp },
    };
  }
  // n8n-dispatched messages: the n8n side's channel availability is governed by
  // the delivery control, not by the Express provider configuration.
  const viaControl = job.origin === 'dispatch';
  const channels = customerChannels(user, job.template, {
    emailEnabled: viaControl || env.EMAIL_PROVIDER !== 'disabled',
    whatsappEnabled: viaControl || env.WHATSAPP_PROVIDER !== 'disabled',
  });
  if (!channels[job.channel]) {
    return {
      suppress:
        job.channel === 'whatsapp'
          ? 'No WhatsApp consent or phone number (or WhatsApp disabled)'
          : 'Email notifications are turned off for this customer',
    };
  }
  const to = addressOf(user, job.channel);
  if (await isSuppressedAddress(job.channel, to)) {
    return { suppress: 'The address is on the suppression list (bounce or complaint)' };
  }
  const content = render(job.template, job.vars, {
    recipientName: user.fullName,
    appBaseUrl: env.APP_BASE_URL,
  });
  return {
    user,
    addressHash: addressHash(job.channel, to),
    message: {
      to,
      subject: content.subject,
      text: job.channel === 'email' ? content.text : content.whatsapp,
      html: job.channel === 'email' ? content.html : undefined,
    },
  };
}

// ---- jobs: results ---------------------------------------------------------------------

/**
 * Records the outcome of the current claim. Conditional on the claim token:
 * stale or replayed results change nothing (`accepted: false`).
 */
/**
 * The environment recorded for a result. Express adapters know what they
 * called; an n8n report without a declared environment is "unverified" —
 * never "live" just because n8n executed the workflow.
 */
function deliveryEnvironment(job, result) {
  if (!result.provider || result.provider === 'disabled') return null;
  if (result.environment) return result.environment;
  return job.owner === 'n8n' ? 'unverified' : null;
}

export async function finalizeJob(job, claimToken, result, now = new Date()) {
  const index = job.attemptCount - 1;
  const attempt = {
    [`attempts.${index}.finishedAt`]: now,
    [`attempts.${index}.outcome`]: result.outcome,
    [`attempts.${index}.provider`]: result.provider ?? null,
    [`attempts.${index}.mechanism`]: job.owner,
    [`attempts.${index}.environment`]: deliveryEnvironment(job, result),
    [`attempts.${index}.providerMessageId`]: result.providerMessageId ?? null,
    [`attempts.${index}.errorCode`]: result.errorCode ?? null,
    [`attempts.${index}.errorMessage`]: result.errorMessage ?? null,
    ...(result.templateId && { [`attempts.${index}.templateId`]: result.templateId }),
    ...(result.templateVersion && {
      [`attempts.${index}.templateVersion`]: result.templateVersion,
    }),
    ...(result.executionId && { [`attempts.${index}.executionId`]: result.executionId }),
  };
  const common = {
    leaseUntil: null,
    claimToken: null,
    finalizedClaimToken: claimToken,
    provider: result.provider ?? null,
    mechanism: job.owner,
    environment: deliveryEnvironment(job, result),
    ...(result.templateId && { templateId: result.templateId }),
  };
  let set;
  let inc;
  switch (result.outcome) {
    case 'delivered':
      set = {
        status: 'delivered',
        deliveredAt: now,
        providerMessageId: result.providerMessageId ?? null,
        lastError: { code: null, message: null, retryable: null },
      };
      break;
    case 'suppressed':
      set = { status: 'suppressed', suppressedReason: result.reason ?? '' };
      break;
    case 'retryable':
      set =
        job.attemptCount >= job.maxAttempts
          ? { status: 'failed' }
          : {
              status: 'retry',
              // Exponential backoff, but never sooner than the provider's
              // Retry-After (Phase 10B), and never later than the 1 h cap.
              nextAttemptAt: new Date(
                now.getTime() +
                  Math.min(
                    BACKOFF_CAP_MS,
                    Math.max(backoffMs(job.attemptCount), Number(result.retryAfterMs) || 0),
                  ),
              ),
            };
      set.lastError = { code: result.errorCode, message: result.errorMessage, retryable: true };
      break;
    case 'uncertain':
      set = {
        status: 'uncertain',
        lastError: { code: result.errorCode, message: result.errorMessage, retryable: false },
      };
      break;
    case 'deferred': {
      // Certainly not sent (quiet hours, pacing, limits, provider offline): wait
      // without using up a delivery attempt. Bounded so it cannot wait forever.
      const until = new Date(
        Math.max(
          now.getTime() + DEFER_MIN_MS,
          result.deferUntil ? new Date(result.deferUntil).getTime() : 0,
          now.getTime() + (Number(result.retryAfterMs) || 0),
        ),
      );
      const exhausted = (job.deferral?.count ?? 0) + 1 >= MAX_DEFERRALS;
      set = exhausted
        ? { status: 'failed' }
        : {
            status: 'deferred',
            nextAttemptAt: until,
            maxAttempts: job.maxAttempts + 1,
            'deferral.reason': result.errorCode ?? 'DEFERRED',
            'deferral.until': until,
          };
      set.lastError = {
        code: result.errorCode ?? 'DEFERRED',
        message: result.errorMessage ?? null,
        retryable: !exhausted,
      };
      inc = { 'deferral.count': 1 };
      break;
    }
    default:
      set = {
        status: 'failed',
        lastError: { code: result.errorCode, message: result.errorMessage, retryable: false },
      };
  }
  // Account-security payloads are destroyed the moment their job ends (they stay sealed
  // only while a later attempt may still need them).
  // Batch E: the same for Flo replies (their sealed payload holds the number and the text).
  const wipe =
    (job.origin === 'security' || job.origin === 'conversation') &&
    !['retry', 'deferred'].includes(set.status)
      ? { $unset: { secret: 1 } }
      : {};
  const update = await NotificationJob.updateOne(
    { _id: job._id, status: 'processing', claimToken },
    { $set: { ...common, ...set, ...attempt }, ...(inc && { $inc: inc }), ...wipe },
  );
  return { accepted: update.modifiedCount === 1, status: set.status };
}

const DEFER_MIN_MS = 60_000;
const MAX_DEFERRALS = 200;

/** Delivers one claimed job with the configured providers (Express ownership). */
export async function deliverJob(job, { env, providers, now = new Date(), control }) {
  // Batch E: Flo replies are delivered only through n8n's checkpoint (pacing, quiet hours);
  // the Express worker never sends them.
  if (job.origin === 'conversation') {
    return finalizeJob(job, job.claimToken, {
      outcome: 'suppressed',
      reason: 'CONVERSATION_REQUIRES_N8N',
    });
  }
  const reason = await suppressionReason(job, now);
  if (reason) return finalizeJob(job, job.claimToken, { outcome: 'suppressed', reason });
  const prepared = await prepareMessage(job, env, { control });
  if (prepared.suppress)
    return finalizeJob(job, job.claimToken, { outcome: 'suppressed', reason: prepared.suppress });

  // A WhatsApp verification code never bypasses quiet hours, whoever delivers it: it
  // waits (and is suppressed by the payload sweep if its challenge expires meanwhile).
  if (job.origin === 'security' && job.channel === 'whatsapp') {
    const quiet = channelBlock(control ?? (await getDeliveryControl(env)), 'whatsapp', { now });
    if (quiet?.reason === 'QUIET_HOURS') {
      return finalizeJob(job, job.claimToken, {
        outcome: 'deferred',
        errorCode: 'QUIET_HOURS',
        deferUntil: quiet.until,
      });
    }
  }
  const provider = providers[job.channel];
  if (await parkIfWindowClosed(job, now)) return { accepted: true, status: 'uncertain' };
  await markProviderCalled(job, new Date());
  let result;
  try {
    result = await provider.send(prepared.message, job);
  } catch (error) {
    // An unexpected adapter error after the call started: do not guess.
    result = {
      outcome: 'uncertain',
      provider: provider.name,
      errorCode: 'ADAPTER_ERROR',
      errorMessage: String(error?.message).slice(0, 300),
    };
  }
  return finalizeJob(job, job.claimToken, result);
}

/**
 * Claims and delivers due Express-owned jobs. Returns the number handled.
 * Does nothing unless Express is the single active delivery owner in the
 * persistent delivery control (whatever this process's DELIVERY_OWNER says),
 * and leaves paused channels waiting.
 */
export async function deliverJobs({ env, providers, worker = workerId(), limit = 50, now } = {}) {
  const control = await getDeliveryControl(env);
  if (control.deliveryOwner !== 'express') return 0;
  const paused = ['email', 'whatsapp'].filter(
    (channel) => channelBlock(control, channel, { quietHours: false })?.reason === 'PAUSED',
  );
  const filter = paused.length ? { channel: op({ $nin: paused }) } : {};
  let handled = 0;
  while (handled < limit) {
    const job = await claimJob({ owner: 'express', worker, now: now ?? new Date(), filter });
    if (!job) break;
    await deliverJob(job, { env, providers, now: now ?? new Date(), control });
    handled += 1;
  }
  return handled;
}

/**
 * Vendor action: send a failed or uncertain job again (a person decided to).
 *
 * An UNCERTAIN job may already have reached the recipient, so it is only
 * resent when the vendor explicitly confirms that a duplicate is acceptable.
 * Every decision records who made it, when, and what they acknowledged.
 * If the provider's deduplication window has closed, a new window starts.
 */
export async function retryJob(
  id,
  { vendor, confirmPossibleDuplicate = false, now = new Date(), owner = null },
) {
  const current = await NotificationJob.findById(id, {
    status: 1,
    channel: 1,
    origin: 1,
    idempotencyProvider: 1,
    idempotencyWindowStartedAt: 1,
  }).lean();
  if (!current || !['failed', 'uncertain'].includes(current.status)) return null;
  if (current.origin === 'conversation') {
    // Batch E: a Flo reply is an answer to one moment of a conversation; its text is wiped
    // when the job ends. Resending it later could answer an outdated question.
    throw new ApiError(
      409,
      'CONVERSATION_REPLY_NOT_RESENDABLE',
      'Flo WhatsApp replies cannot be resent. The sender can ask again.',
    );
  }
  if (current.origin === 'security') {
    // Its secret is destroyed when the job ends; the account holder requests a new one.
    throw new ApiError(
      409,
      'SECURITY_MESSAGE_NOT_RESENDABLE',
      'Verification and recovery messages cannot be resent by staff. The account holder can request a new one.',
    );
  }
  if (current.status === 'uncertain' && confirmPossibleDuplicate !== true) {
    throw new ApiError(
      409,
      'CONFIRMATION_REQUIRED',
      'The original message may already have reached the recipient. Confirm that sending it again is acceptable.',
    );
  }
  const decision = {
    by: vendor._id,
    at: now,
    previousStatus: current.status,
    decision: current.status === 'uncertain' ? 'resend_uncertain_confirmed' : 'resend_failed',
    acknowledgedPossibleDuplicate: current.status === 'uncertain',
  };
  const reopenWindow = outsideIdempotencyWindow(current, now);
  return NotificationJob.findOneAndUpdate(
    { _id: id, status: current.status },
    [
      {
        $set: {
          status: 'retry',
          nextAttemptAt: now,
          // The person's decision is executed by the current single active sender.
          ...(owner && { owner }),
          maxAttempts: { $add: ['$attemptCount', 3] },
          manualRetries: { $concatArrays: [{ $ifNull: ['$manualRetries', []] }, [decision]] },
          ...(reopenWindow && { idempotencyWindowStartedAt: null }),
        },
      },
    ],
    { returnDocument: 'after', updatePipeline: true },
  ).lean();
}

/**
 * When delivery ownership changes, waiting jobs are adopted by the new owner —
 * or parked as uncertain when an earlier attempt may have reached the previous
 * owner's provider. Implemented in control.js; re-exported for compatibility.
 */
export { adoptWaitingJobs };
