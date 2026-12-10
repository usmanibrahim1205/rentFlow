import mongoose from 'mongoose';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { NotificationJob } from '../automation/automation.models.js';
import { getDeliveryControl } from '../automation/control.js';
import { stableKey } from '../automation/planner.js';
import { User } from '../users/user.model.js';
import { AccountChallenge, SecurityAuditEvent } from './accountSecurity.models.js';
import {
  auditHash,
  hashesEqual,
  isCode,
  isLinkToken,
  newCode,
  newLinkToken,
  sealPayload,
  secretHash,
} from './secrets.js';

/**
 * Account-security challenges (automation Milestones A and C).
 *
 * RentFlow owns everything security-sensitive here: the secret, its hash, expiry,
 * single use, attempt limits, throttling, superseding and the audit trail. Delivery
 * is an ordinary outbox job (origin `security`) carried by the single active
 * delivery owner — the Express worker, or n8n (W13 → S3/S4/S5 security variants).
 * The raw secret exists only (a) in the HTTP response's e-mail/WhatsApp content and
 * (b) sealed on the job until it ends.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WAITING = ['pending', 'retry', 'deferred'];
const PURGE_AFTER_MS = 30 * DAY;
const AUDIT_RETENTION_MS = 400 * DAY;

/** Per-purpose policy. TTLs come from the environment; limits are per account. */
export function policyFor(purpose, env) {
  switch (purpose) {
    case 'email_verification':
      return {
        channel: 'email',
        template: 'account_email_verification',
        kind: 'link',
        ttlMs: env.EMAIL_VERIFICATION_TTL_HOURS * HOUR,
        cooldownMs: MINUTE,
        perHour: 5,
        perDay: 10,
        route: '/verify-email',
      };
    case 'password_reset':
      return {
        channel: 'email',
        template: 'account_password_reset',
        kind: 'link',
        ttlMs: env.PASSWORD_RESET_TTL_MINUTES * MINUTE,
        cooldownMs: MINUTE,
        perHour: 3,
        perDay: 6,
        route: '/reset-password',
      };
    case 'phone_verification':
      return {
        channel: 'whatsapp',
        template: 'account_phone_verification',
        kind: 'code',
        ttlMs: env.PHONE_CODE_TTL_MINUTES * MINUTE,
        cooldownMs: MINUTE,
        perHour: 3,
        perDay: 6,
        maxAttempts: 5,
      };
    default:
      throw new Error(`Unknown challenge purpose ${purpose}`);
  }
}

const humanDuration = (ms) => {
  if (ms >= HOUR && ms % HOUR === 0) {
    const h = ms / HOUR;
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  const m = Math.round(ms / MINUTE);
  return `${m} minute${m === 1 ? '' : 's'}`;
};

// ---- audit ------------------------------------------------------------------------------------

export async function audit(
  {
    user = null,
    action,
    outcome = 'info',
    reason = null,
    channel = null,
    address = null,
    ip = null,
    challenge = null,
  },
  now = new Date(),
) {
  try {
    await SecurityAuditEvent.create({
      user: user?._id ?? user,
      action,
      outcome,
      reason: reason ? String(reason).slice(0, 120) : null,
      channel,
      addressHash: auditHash(address),
      ipHash: auditHash(ip),
      challenge: challenge?._id ?? challenge,
      at: now,
      purgeAt: new Date(now.getTime() + AUDIT_RETENTION_MS),
    });
  } catch (error) {
    // The audit trail must never break the security operation itself.
    console.error('[account-security] audit write failed:', error?.message);
  }
}

// ---- throttling -----------------------------------------------------------------------------

/**
 * Atomic per-account cooldown and hourly/daily caps. The cooldown slot is taken with a
 * single conditional update on the user document, so two simultaneous requests cannot
 * both pass it. Throws 429 with `retryAfterSeconds`.
 */
async function takeSlot(user, purpose, policy, now) {
  const field = `securityThrottle.${purpose}`;
  const since = (ms) => new Date(now.getTime() - ms);
  const [lastHour, lastDay] = await Promise.all([
    AccountChallenge.countDocuments({
      user: user._id,
      purpose,
      createdAt: op({ $gt: since(HOUR) }),
    }),
    AccountChallenge.countDocuments({
      user: user._id,
      purpose,
      createdAt: op({ $gt: since(DAY) }),
    }),
  ]);
  if (lastHour >= policy.perHour || lastDay >= policy.perDay) {
    const window = lastDay >= policy.perDay ? DAY : HOUR;
    const oldest = await AccountChallenge.findOne(
      { user: user._id, purpose, createdAt: op({ $gt: since(window) }) },
      { createdAt: 1 },
    )
      .sort({ createdAt: 1 })
      .lean();
    const retryAt = oldest ? oldest.createdAt.getTime() + window : now.getTime() + window;
    throw new ApiError(429, 'CHALLENGE_LIMIT', 'Too many requests. Please try again later.', {
      retryAfterSeconds: Math.max(1, Math.ceil((retryAt - now.getTime()) / 1000)),
    });
  }
  const taken = await User.updateOne(
    { _id: user._id, $or: [{ [field]: null }, { [field]: op({ $lte: now }) }] },
    { $set: { [field]: new Date(now.getTime() + policy.cooldownMs) } },
    // Throttle bookkeeping is not a change to the account.
    { timestamps: false },
  );
  if (taken.modifiedCount !== 1) {
    const doc = await User.findById(user._id, { [field]: 1 }).lean();
    const until = doc?.securityThrottle?.[purpose] ?? new Date(now.getTime() + policy.cooldownMs);
    throw new ApiError(429, 'CHALLENGE_COOLDOWN', 'Please wait a moment before asking again.', {
      retryAfterSeconds: Math.max(1, Math.ceil((new Date(until).getTime() - now.getTime()) / 1000)),
    });
  }
}

// ---- ending challenges and their deliveries ---------------------------------------------------

/**
 * Stops a challenge's message (if it has not gone out yet) and destroys its sealed
 * payload whatever the job's state. Safe to call repeatedly.
 */
export async function retireDelivery(jobId, reason, now = new Date()) {
  if (!jobId) return;
  await NotificationJob.updateOne(
    { _id: jobId, status: op({ $in: WAITING }) },
    {
      $set: {
        status: 'suppressed',
        suppressedReason: reason,
        leaseUntil: null,
        claimToken: null,
        updatedAt: now,
      },
    },
  );
  await NotificationJob.updateOne({ _id: jobId }, { $unset: { secret: 1 } });
}

/** Ends every active challenge matching `filter` (superseded / cancelled) and its delivery. */
export async function endChallenges(filter, status, reason, now = new Date()) {
  const ended = await AccountChallenge.find({ ...filter, status: 'active' }, { job: 1 }).lean();
  if (ended.length === 0) return 0;
  await AccountChallenge.updateMany(
    { _id: op({ $in: ended.map((c) => c._id) }), status: 'active' },
    { $set: { status, endedAt: now, endedReason: reason } },
  );
  for (const challenge of ended) {
    await retireDelivery(challenge.job, `CHALLENGE_${status.toUpperCase()}`, now);
  }
  return ended.length;
}

// ---- issuing ------------------------------------------------------------------------------------

/**
 * Creates a challenge for `user` and queues its message to `target` (an e-mail address
 * or E.164 phone). Earlier active challenges for the same purpose are superseded.
 * Returns { challengeId, expiresAt, retryAfterSeconds }.
 */
export async function issueChallenge(
  { env, user, purpose, target, notify = null },
  now = new Date(),
) {
  const policy = policyFor(purpose, env);
  await takeSlot(user, purpose, policy, now);

  const secret = policy.kind === 'link' ? newLinkToken() : newCode();
  const expiresAt = new Date(now.getTime() + policy.ttlMs);
  const _id = new mongoose.Types.ObjectId();
  const jobId = new mongoose.Types.ObjectId();
  const control = await getDeliveryControl(env);
  const owner = control.deliveryOwner;
  const jobKey = `security:${_id}`;
  const path = policy.kind === 'link' ? `${policy.route}#token=${secret}` : null;

  await AccountChallenge.create({
    _id,
    user: user._id,
    purpose,
    channel: policy.channel,
    target,
    secretHash: secretHash(env, purpose, secret),
    expiresAt,
    maxAttempts: policy.maxAttempts ?? 5,
    job: jobId,
    purgeAt: new Date(expiresAt.getTime() + PURGE_AFTER_MS),
  });
  // Only now are older challenges ended, and only those created before this one: two
  // concurrent requests can therefore never end each other.
  await endChallenges(
    { user: user._id, purpose, _id: op({ $lt: _id }) },
    'superseded',
    'A newer challenge was issued',
    now,
  );
  await NotificationJob.create({
    _id: jobId,
    jobKey,
    template: policy.template,
    channel: policy.channel,
    recipient: user._id,
    vars: { expiresIn: humanDuration(policy.ttlMs), purpose },
    owner,
    origin: 'security',
    status: 'pending',
    notBefore: now,
    nextAttemptAt: now,
    maxAttempts: 3,
    idempotencyKey: `rentflow-${stableKey(jobKey)}`,
    security: { challenge: _id, purpose, expiresAt },
    secret: sealPayload(env, policy.kind === 'link' ? { path } : { code: secret }),
  });
  if (owner === 'n8n' && notify) notify.wake().catch(() => {});
  return {
    challengeId: String(_id),
    expiresAt,
    retryAfterSeconds: Math.ceil(policy.cooldownMs / 1000),
    // Returned to the caller ONLY for tests and controlled verification scripts; the HTTP
    // routes never include it in a response.
    secretForTests: env.NODE_ENV === 'test' ? secret : undefined,
  };
}

// ---- using a challenge --------------------------------------------------------------------------

const LINK_ERRORS = {
  INVALID: [400, 'TOKEN_INVALID', 'This link is not valid. Request a new one.'],
  EXPIRED: [400, 'TOKEN_EXPIRED', 'This link has expired. Request a new one.'],
  USED: [400, 'TOKEN_USED', 'This link has already been used.'],
  SUPERSEDED: [400, 'TOKEN_SUPERSEDED', 'A newer link was sent. Use the most recent one.'],
  CANCELLED: [400, 'TOKEN_CANCELLED', 'This link no longer applies to your account.'],
};
const linkError = (kind) => new ApiError(...LINK_ERRORS[kind]);

/** Looks a link token up WITHOUT using it (status checks before consumption). */
export async function peekLinkToken(env, purpose, token) {
  if (!isLinkToken(token)) return null;
  return AccountChallenge.findOne({ secretHash: secretHash(env, purpose, token), purpose })
    .select('+target')
    .lean();
}

/**
 * Uses a link token exactly once (atomic). Throws TOKEN_* errors for unknown, expired,
 * used, superseded or cancelled tokens. Returns the consumed challenge (with target).
 */
export async function consumeLinkToken({ env, purpose, token }, now = new Date()) {
  if (!isLinkToken(token)) throw linkError('INVALID');
  const hash = secretHash(env, purpose, token);
  const consumed = await AccountChallenge.findOneAndUpdate(
    { secretHash: hash, purpose, status: 'active', expiresAt: op({ $gt: now }) },
    { $set: { status: 'consumed', consumedAt: now, endedAt: now, endedReason: 'used' } },
    { returnDocument: 'after' },
  )
    .select('+target')
    .lean();
  if (consumed) {
    await retireDelivery(consumed.job, 'CHALLENGE_CONSUMED', now);
    return consumed;
  }
  const found = await AccountChallenge.findOne({ secretHash: hash, purpose }).lean();
  if (!found) throw linkError('INVALID');
  if (found.status === 'consumed') throw linkError('USED');
  if (found.status === 'superseded') throw linkError('SUPERSEDED');
  if (found.status === 'cancelled' || found.status === 'locked') throw linkError('CANCELLED');
  throw linkError('EXPIRED');
}

/**
 * Checks a one-time code for the user's newest active challenge of `purpose`. Wrong
 * codes count towards the attempt limit (atomic); the challenge locks at the limit.
 * A correct code is consumed exactly once even under concurrent submissions.
 */
export async function verifyCode({ env, user, purpose, code }, now = new Date()) {
  const challenge = await AccountChallenge.findOne({ user: user._id, purpose, status: 'active' })
    .sort({ _id: -1 })
    .select('+secretHash +target')
    .lean();
  if (!challenge) {
    throw new ApiError(400, 'CODE_NOT_FOUND', 'There is no active code. Request a new one.');
  }
  if (challenge.expiresAt <= now) {
    throw new ApiError(400, 'CODE_EXPIRED', 'This code has expired. Request a new one.');
  }
  const correct = isCode(code) && hashesEqual(secretHash(env, purpose, code), challenge.secretHash);
  if (!correct) {
    const after = await AccountChallenge.findOneAndUpdate(
      { _id: challenge._id, status: 'active', failedAttempts: op({ $lt: challenge.maxAttempts }) },
      { $inc: { failedAttempts: 1 } },
      { returnDocument: 'after' },
    ).lean();
    if (!after || after.failedAttempts >= after.maxAttempts) {
      await endChallenges({ _id: challenge._id }, 'locked', 'Too many incorrect codes', now);
      throw new ApiError(429, 'CODE_LOCKED', 'Too many incorrect codes. Request a new code.');
    }
    throw new ApiError(400, 'CODE_INCORRECT', 'That code is not correct.', {
      attemptsLeft: after.maxAttempts - after.failedAttempts,
    });
  }
  const consumed = await AccountChallenge.findOneAndUpdate(
    {
      _id: challenge._id,
      status: 'active',
      expiresAt: op({ $gt: now }),
      failedAttempts: op({ $lt: challenge.maxAttempts }),
    },
    { $set: { status: 'consumed', consumedAt: now, endedAt: now, endedReason: 'used' } },
    { returnDocument: 'after' },
  )
    .select('+target')
    .lean();
  if (!consumed) {
    throw new ApiError(400, 'CODE_USED', 'This code has already been used. Request a new one.');
  }
  await retireDelivery(consumed.job, 'CHALLENGE_CONSUMED', now);
  return consumed;
}

// ---- delivery-side checks (used by the outbox, Express and n8n paths alike) --------------------

/** Margin: a challenge whose message could only arrive after it expires is not sent. */
export const MIN_REMAINING_MS = 60_000;

/**
 * Why a security message must not be sent now (null = it may): the challenge ended,
 * expired (or would expire within a minute), or its account changed underneath it.
 */
export async function securityDeliveryBlock(job, now = new Date()) {
  const challenge = await AccountChallenge.findById(job.security?.challenge)
    .select('+target')
    .lean();
  if (!challenge) return { reason: 'CHALLENGE_GONE' };
  if (challenge.status !== 'active')
    return { reason: `CHALLENGE_${challenge.status.toUpperCase()}` };
  if (challenge.expiresAt.getTime() - now.getTime() < MIN_REMAINING_MS) {
    return { reason: 'CHALLENGE_EXPIRED' };
  }
  return { challenge };
}

/**
 * Data hygiene sweep (RentFlow-owned, not orchestration): waiting security messages
 * whose challenge expired are suppressed, and sealed payloads are destroyed on every
 * job that has ended or whose challenge has expired.
 */
export async function sweepSecurityPayloads(now = new Date()) {
  const expiring = new Date(now.getTime() + MIN_REMAINING_MS);
  const expired = await NotificationJob.updateMany(
    {
      origin: 'security',
      status: op({ $in: WAITING }),
      'security.expiresAt': op({ $lte: expiring }),
    },
    {
      $set: { status: 'suppressed', suppressedReason: 'CHALLENGE_EXPIRED' },
      $unset: { secret: 1 },
    },
  );
  const wiped = await NotificationJob.updateMany(
    {
      origin: 'security',
      secret: op({ $exists: true }),
      $or: [
        { status: op({ $nin: [...WAITING, 'processing'] }) },
        { 'security.expiresAt': op({ $lte: now }) },
      ],
    },
    { $unset: { secret: 1 } },
  );
  return { expired: expired.modifiedCount, wiped: wiped.modifiedCount };
}
