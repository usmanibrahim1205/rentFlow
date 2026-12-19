import { randomBytes } from 'node:crypto';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { BusinessEvent } from './automation.models.js';
import { getDeliveryControl } from './control.js';
import { signEventPush } from './integrationAuth.js';
import { customerSilenced, hasExternalRoute, planEvent } from './planner.js';

/**
 * Event handoff to n8n (automation Phase 1).
 *
 *   business transaction ──► BusinessEvent (same transaction, status pending)
 *   RentFlow event processor ──► in-app notifications; handoff.state = ready
 *        └─► best-effort POST {eventId, type} to n8n (after the save, short timeout)
 *   n8n (webhook W1, or the sweep W2 when the push was lost)
 *        ──► claim (atomic, time-limited token) ──► /dispatch (repeat-safe)
 *
 * Business operations never wait for n8n: the event is committed with the
 * business change, the push happens later from the worker and can only record
 * its own failure, and an event whose push failed is re-pushed with backoff and
 * is in any case found by n8n's sweep. Expired claims are simply claimable again.
 */

export const MAX_NOTIFY_ATTEMPTS = 5;
const NOTIFY_LEASE_MS = 60_000;
const notifyBackoffMs = (attempt) => Math.min(30_000 * 2 ** (attempt - 1), 15 * 60_000);

/** Handoff fields for an event that has just become ready (the first push is leased). */
export function readyHandoff(now) {
  return {
    state: 'ready',
    readyAt: now,
    notify: {
      attempts: 1,
      lastAttemptAt: now,
      notifiedAt: null,
      nextAt: new Date(now.getTime() + NOTIFY_LEASE_MS),
      lastError: null,
    },
    claimToken: null,
    claimedUntil: null,
    claimedBy: null,
    claimCount: 0,
    finalizedClaimToken: null,
    finishedAt: null,
    result: null,
    lastError: null,
  };
}

/** Events n8n should route: those with an external (email / WhatsApp) message. */
export const needsHandoff = (event) => hasExternalRoute(event.type) && !customerSilenced(event);

// ---- RentFlow → n8n webhook push --------------------------------------------------------

/**
 * The event-intake push: POST {eventId, type} — never personal data — signed
 * with a short-lived, single-use JWT (Phase 2B; integrationAuth.signEventPush).
 * The signing secret itself is never sent. Returns { ok, error } and never
 * throws; error codes never contain the URL or the token. Null when no webhook
 * is configured (n8n then relies on its sweep).
 */
export function createEventNotifier(env, { fetchImpl = globalThis.fetch } = {}) {
  if (!env.N8N_EVENT_WEBHOOK_URL || !env.N8N_EVENT_WEBHOOK_TOKEN) return null;
  const url = env.N8N_EVENT_WEBHOOK_URL;
  const secret = env.N8N_EVENT_WEBHOOK_TOKEN;
  const timeout = env.N8N_EVENT_WEBHOOK_TIMEOUT_MS;
  return async ({ eventId, type }) => {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'RentFlow-automation/1.0',
          authorization: `Bearer ${signEventPush(secret, { eventId, type })}`,
        },
        body: JSON.stringify({ eventId: String(eventId), type }),
        redirect: 'error',
        signal: AbortSignal.timeout(timeout),
      });
      await response.body?.cancel?.().catch(() => {});
      return response.ok ? { ok: true } : { ok: false, error: `HTTP_${response.status}` };
    } catch (error) {
      return {
        ok: false,
        error:
          error?.name === 'TimeoutError' || error?.name === 'AbortError'
            ? 'TIMEOUT'
            : 'NETWORK_ERROR',
      };
    }
  };
}

async function recordNotify(event, attempt, result, now) {
  const set = result.ok
    ? {
        'handoff.notify.notifiedAt': now,
        'handoff.notify.nextAt': null,
        'handoff.notify.lastError': null,
      }
    : {
        'handoff.notify.lastError': result.error,
        'handoff.notify.nextAt':
          attempt >= MAX_NOTIFY_ATTEMPTS
            ? null
            : new Date(now.getTime() + notifyBackoffMs(attempt)),
      };
  // Bound to the attempt number: a slow, superseded push cannot overwrite a newer one.
  await BusinessEvent.updateOne(
    { _id: event._id, 'handoff.notify.attempts': attempt },
    { $set: set },
  );
}

/**
 * Pushes freshly-ready events (already leased by the caller). Stops pushing
 * after the first failure in a batch — n8n is probably down — and leaves the
 * rest to the re-push loop and n8n's sweep. Never throws.
 */
export async function pushReadyEvents(events, { notifier, now = () => new Date() }) {
  if (!notifier || events.length === 0) return { pushed: 0, failed: 0 };
  let pushed = 0;
  let failed = 0;
  for (const event of events) {
    if (failed > 0) {
      await recordNotify(event, 1, { ok: false, error: 'SKIPPED_AFTER_FAILURE' }, now());
      continue;
    }
    const result = await notifier({ eventId: event._id, type: event.type });
    await recordNotify(event, 1, result, now()).catch(() => {});
    if (result.ok) pushed += 1;
    else failed += 1;
  }
  return { pushed, failed };
}

/** Re-pushes ready events whose push failed or never completed (backoff, 5 attempts). */
export async function repushReadyEvents({ notifier, now = new Date(), limit = 20 }) {
  if (!notifier) return { pushed: 0, failed: 0 };
  let pushed = 0;
  let failed = 0;
  for (let i = 0; i < limit; i += 1) {
    const event = await BusinessEvent.findOneAndUpdate(
      {
        'handoff.state': 'ready',
        'handoff.notify.notifiedAt': null,
        'handoff.notify.nextAt': op({ $ne: null, $lte: now }),
        'handoff.notify.attempts': op({ $lt: MAX_NOTIFY_ATTEMPTS }),
      },
      {
        $inc: { 'handoff.notify.attempts': 1 },
        $set: {
          'handoff.notify.lastAttemptAt': now,
          'handoff.notify.nextAt': new Date(now.getTime() + NOTIFY_LEASE_MS),
        },
      },
      {
        sort: { occurredAt: 1, _id: 1 },
        returnDocument: 'after',
        projection: { type: 1, handoff: 1 },
      },
    ).lean();
    if (!event) break;
    const result = await notifier({ eventId: event._id, type: event.type });
    await recordNotify(event, event.handoff.notify.attempts, result, new Date());
    if (!result.ok) {
      failed += 1;
      break; // n8n unreachable: try again on a later cycle
    }
    pushed += 1;
  }
  return { pushed, failed };
}

// ---- claims --------------------------------------------------------------------------------

const claimable = (now, cutoff, maxClaims) => ({
  $or: [
    { 'handoff.state': 'ready' },
    { 'handoff.state': 'claimed', 'handoff.claimedUntil': op({ $lt: now }) }, // expired claim
  ],
  occurredAt: op({ $gte: cutoff }),
  'handoff.claimCount': op({ $lt: maxClaims }),
});

/**
 * Closes events n8n can no longer usefully handle: too old to message about
 * (expired), or claimed `maxClaims` times without a dispatch (failed).
 */
async function closeUnroutable(control, now) {
  const cutoff = new Date(now.getTime() - control.handoff.maxAgeMinutes * 60_000);
  const open = [
    { 'handoff.state': 'ready' },
    { 'handoff.state': 'claimed', 'handoff.claimedUntil': op({ $lt: now }) },
  ];
  await BusinessEvent.updateMany(
    { $or: open, occurredAt: op({ $lt: cutoff }) },
    {
      $set: {
        'handoff.state': 'expired',
        'handoff.finishedAt': now,
        'handoff.claimToken': null,
        'handoff.lastError': 'Not dispatched before the handoff age limit',
      },
    },
  );
  await BusinessEvent.updateMany(
    { $or: open, 'handoff.claimCount': op({ $gte: control.handoff.maxClaims }) },
    {
      $set: {
        'handoff.state': 'failed',
        'handoff.finishedAt': now,
        'handoff.claimToken': null,
        'handoff.lastError': `Claimed ${control.handoff.maxClaims} times without a dispatch`,
      },
    },
  );
  return cutoff;
}

const claimUpdate = (control, worker, now) => ({
  $set: {
    'handoff.state': 'claimed',
    'handoff.claimToken': randomBytes(24).toString('base64url'),
    'handoff.claimedUntil': new Date(now.getTime() + control.handoff.claimSeconds * 1000),
    'handoff.claimedBy': worker,
  },
  $inc: { 'handoff.claimCount': 1 },
});

/** Minimal claim view: identifiers only, no personal data. */
export const claimView = (event) => ({
  eventId: String(event._id),
  type: event.type,
  occurredAt: event.occurredAt,
  claimToken: event.handoff.claimToken,
  claimedUntil: event.handoff.claimedUntil,
  claimCount: event.handoff.claimCount,
});

function assertRouting(control) {
  if (control.deliveryOwner !== 'n8n' || control.eventRouting !== 'n8n') {
    throw new ApiError(
      409,
      'ROUTING_INACTIVE',
      'n8n is not the active event router (delivery owner and event routing must both be n8n)',
    );
  }
}

/** Claims up to `limit` ready (or abandoned) events, oldest first. */
export async function claimEvents({ env, limit = 10, types, worker = 'n8n', now = new Date() }) {
  const control = await getDeliveryControl(env);
  assertRouting(control);
  const cutoff = await closeUnroutable(control, now);
  const items = [];
  for (let i = 0; i < limit; i += 1) {
    const event = await BusinessEvent.findOneAndUpdate(
      {
        ...claimable(now, cutoff, control.handoff.maxClaims),
        ...(types && { type: op({ $in: types }) }),
      },
      claimUpdate(control, worker, now),
      {
        sort: { occurredAt: 1, _id: 1 },
        returnDocument: 'after',
        projection: { type: 1, occurredAt: 1, handoff: 1 },
      },
    ).lean();
    if (!event) break;
    items.push(claimView(event));
  }
  return items;
}

/** Claims one specific event (webhook path). Explains precisely why it cannot. */
export async function claimEvent(id, { env, worker = 'n8n', now = new Date() }) {
  const control = await getDeliveryControl(env);
  assertRouting(control);
  const cutoff = await closeUnroutable(control, now);
  const event = await BusinessEvent.findOneAndUpdate(
    { _id: id, ...claimable(now, cutoff, control.handoff.maxClaims) },
    claimUpdate(control, worker, now),
    { returnDocument: 'after', projection: { type: 1, occurredAt: 1, handoff: 1 } },
  ).lean();
  if (event) return claimView(event);
  const current = await BusinessEvent.findById(id, { handoff: 1 }).lean();
  if (!current?.handoff) throw ApiError.notFound('Event not found or not offered to n8n');
  const state = current.handoff.state;
  if (state === 'dispatched') {
    throw new ApiError(409, 'EVENT_ALREADY_DISPATCHED', 'This event was already dispatched');
  }
  if (state === 'claimed') {
    throw new ApiError(
      409,
      'EVENT_CLAIMED',
      'Another execution holds a current claim on this event',
      {
        claimedUntil: current.handoff.claimedUntil,
      },
    );
  }
  throw new ApiError(409, 'EVENT_CLOSED', `This event is ${state}`);
}

/**
 * Routing went back to RentFlow: events n8n has not dispatched (ready, or with
 * an expired claim) are planned by RentFlow's own planner instead. A live claim
 * is left to finish or expire. Unique job keys make the overlap harmless.
 */
export async function returnHandoffEvents({ env, now = new Date(), limit = 100 }) {
  const control = await getDeliveryControl(env);
  if (control.eventRouting !== 'rentflow') return 0;
  let returned = 0;
  for (let i = 0; i < limit; i += 1) {
    const event = await BusinessEvent.findOneAndUpdate(
      {
        $or: [
          { 'handoff.state': 'ready' },
          { 'handoff.state': 'claimed', 'handoff.claimedUntil': op({ $lt: now }) },
        ],
      },
      {
        $set: {
          'handoff.state': 'returned',
          'handoff.finishedAt': now,
          'handoff.claimToken': null,
        },
      },
      { sort: { occurredAt: 1, _id: 1 }, returnDocument: 'after' },
    ).lean();
    if (!event) break;
    await planEvent(event, { env, owner: control.deliveryOwner, external: true });
    returned += 1;
  }
  return returned;
}

/** Handoff counts for the vendor status view. */
export async function handoffCounts() {
  const rows = await BusinessEvent.aggregate([
    { $match: { 'handoff.state': { $exists: true } } },
    { $group: { _id: '$handoff.state', count: { $sum: 1 } } },
  ]);
  return Object.fromEntries(rows.map((row) => [row._id, row.count]));
}
