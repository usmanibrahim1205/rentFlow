import { randomBytes, randomUUID } from 'node:crypto';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { effectiveStatus } from '../operations/lifecycle.js';
import { financialSummary } from '../operations/common.js';
import { Reservation } from '../reservations/reservation.model.js';
import { User } from '../users/user.model.js';
import { BusinessEvent, NotificationJob, WaitlistEntry } from './automation.models.js';
import { AVAILABILITY_EVENTS, customerChannels, planEvent } from './planner.js';
import { render } from './templates.js';
import { evaluateWaitlist } from './waitlist.js';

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
 * Resend keeps an idempotency key for 24 hours (resend.com/docs, "Idempotency
 * keys are kept in the system for 24 hours"). An email whose earlier attempt
 * may have reached Resend is only resent AUTOMATICALLY while the key is still
 * deduplicated, with a one-hour safety margin; after that a person decides.
 */
export const RESEND_IDEMPOTENCY_WINDOW_MS = 24 * 60 * 60_000;
export const IDEMPOTENCY_SAFETY_MARGIN_MS = 60 * 60_000;

/** True when an automatic resend could no longer rely on provider deduplication. */
export function outsideIdempotencyWindow(job, now = new Date()) {
  if (job.channel !== 'email' || !job.idempotencyWindowStartedAt) return false;
  const age = now.getTime() - new Date(job.idempotencyWindowStartedAt).getTime();
  return age >= RESEND_IDEMPOTENCY_WINDOW_MS - IDEMPOTENCY_SAFETY_MARGIN_MS;
}

/** Records that the provider is about to be called (and opens the dedupe window). */
export async function markProviderCalled(job, now = new Date()) {
  await NotificationJob.updateOne(
    { _id: job._id, claimToken: job.claimToken },
    { $set: { [`attempts.${job.attemptCount - 1}.providerCalledAt`]: now } },
  );
  await NotificationJob.updateOne(
    { _id: job._id, idempotencyWindowStartedAt: null },
    { $set: { idempotencyWindowStartedAt: now } },
  );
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
        'An earlier attempt may have reached the provider and its 24-hour deduplication window has passed; a person must decide whether to resend.',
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

/** Processes pending events until none are left (or `limit`). Returns the count. */
export async function processEvents({ env, worker = workerId(), limit = 100, now } = {}) {
  let processed = 0;
  while (processed < limit) {
    const at = now ?? new Date();
    const event = await claimEvent(worker, at);
    if (!event) break;
    try {
      await planEvent(event, { env });
      if (AVAILABILITY_EVENTS.has(event.type)) {
        const equipment = await equipmentOf(event);
        await evaluateWaitlist({ equipmentIds: equipment, now: at });
      }
      await BusinessEvent.updateOne(
        { _id: event._id, lockedBy: worker, status: 'processing' },
        { $set: { status: 'processed', processedAt: new Date(), leaseUntil: null, lastError: '' } },
      );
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
      status: op({ $in: ['pending', 'retry'] }),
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
 * reported back). If the provider was certainly not called, or the channel's
 * provider deduplicates with our idempotency key (email), the job is retried.
 * Otherwise (WhatsApp, no idempotency) it may already have been sent, so it is
 * marked `uncertain` for a person to review instead of risking a duplicate.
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
      idempotencyWindowStartedAt: 1,
    },
  ).lean();
  let recovered = 0;
  for (const job of expired) {
    const last = job.attempts?.[0];
    const safe =
      (job.channel === 'email' && !outsideIdempotencyWindow(job, now)) ||
      (job.owner === 'express' && !last?.providerCalledAt);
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

/** Re-checks, at delivery time, that the message still makes sense. Returns a reason to suppress, or null. */
export async function suppressionReason(job, now = new Date()) {
  if (job.template === 'waitlist_available') {
    const entry = await WaitlistEntry.findById(job.waitlistEntry, { status: 1, startAt: 1 }).lean();
    if (!entry || entry.status !== 'notified')
      return `Waitlist entry is ${entry?.status ?? 'gone'}`;
    if (entry.startAt <= now) return 'Requested period has started';
    return null;
  }
  if (!job.reservation) return null;
  const doc = await Reservation.findById(job.reservation);
  if (!doc) return 'Reservation no longer exists';
  const status = effectiveStatus(doc, now);
  switch (job.template) {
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

/** Address + rendered content for a job, or a suppression reason (no consent, inactive…). */
export async function prepareMessage(job, env) {
  const user = await User.findById(job.recipient).lean();
  if (!user || user.status !== 'active') return { suppress: 'Recipient account is not active' };
  const channels = customerChannels(user, job.template, {
    emailEnabled: env.EMAIL_PROVIDER !== 'disabled',
    whatsappEnabled: env.WHATSAPP_PROVIDER !== 'disabled',
  });
  if (!channels[job.channel]) {
    return {
      suppress:
        job.channel === 'whatsapp'
          ? 'No WhatsApp consent or phone number (or WhatsApp disabled)'
          : 'Email notifications are turned off for this customer',
    };
  }
  const content = render(job.template, job.vars, {
    recipientName: user.fullName,
    appBaseUrl: env.APP_BASE_URL,
  });
  return {
    message: {
      to: job.channel === 'email' ? user.email : user.phone,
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
  };
  const common = {
    leaseUntil: null,
    claimToken: null,
    finalizedClaimToken: claimToken,
    provider: result.provider ?? null,
    mechanism: job.owner,
    environment: deliveryEnvironment(job, result),
  };
  let set;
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
    default:
      set = {
        status: 'failed',
        lastError: { code: result.errorCode, message: result.errorMessage, retryable: false },
      };
  }
  const update = await NotificationJob.updateOne(
    { _id: job._id, status: 'processing', claimToken },
    { $set: { ...common, ...set, ...attempt } },
  );
  return { accepted: update.modifiedCount === 1, status: set.status };
}

/** Delivers one claimed job with the configured providers (Express ownership). */
export async function deliverJob(job, { env, providers, now = new Date() }) {
  const reason = await suppressionReason(job, now);
  if (reason) return finalizeJob(job, job.claimToken, { outcome: 'suppressed', reason });
  const prepared = await prepareMessage(job, env);
  if (prepared.suppress)
    return finalizeJob(job, job.claimToken, { outcome: 'suppressed', reason: prepared.suppress });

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

/** Claims and delivers due Express-owned jobs. Returns the number handled. */
export async function deliverJobs({ env, providers, worker = workerId(), limit = 50, now } = {}) {
  let handled = 0;
  while (handled < limit) {
    const job = await claimJob({ owner: 'express', worker, now: now ?? new Date() });
    if (!job) break;
    await deliverJob(job, { env, providers, now: now ?? new Date() });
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
export async function retryJob(id, { vendor, confirmPossibleDuplicate = false, now = new Date() }) {
  const current = await NotificationJob.findById(id, {
    status: 1,
    channel: 1,
    idempotencyWindowStartedAt: 1,
  }).lean();
  if (!current || !['failed', 'uncertain'].includes(current.status)) return null;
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
 * When delivery ownership changes (DELIVERY_OWNER), waiting jobs are adopted
 * by the new owner so nothing is stranded while n8n is stopped.
 */
export async function adoptWaitingJobs(owner) {
  const result = await NotificationJob.updateMany(
    { owner: op({ $ne: owner }), status: op({ $in: ['pending', 'retry'] }) },
    { $set: { owner } },
  );
  return result.modifiedCount;
}
