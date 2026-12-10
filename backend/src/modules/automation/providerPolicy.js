import { createHash } from 'node:crypto';

/**
 * Per-provider delivery safety rules (automation Phase 1). Verified against the
 * providers' current documentation (8 December 2026) — see
 * docs/AUTOMATION-N8N-PHASE1.md, "Provider behaviour":
 *
 * - Brevo (POST /v3/smtp/email): an `idempotencyKey` (a UUID, sent in the
 *   request body's `headers` object) is deduplicated for 30 minutes; a repeat
 *   inside that window is refused with `duplicate_parameter` and not processed.
 *   RentFlow only lets a possibly-sent email be retried automatically while at
 *   least 10 minutes of that window remain.
 * - WAHA (POST /api/sendText): no idempotency key or deduplication. Once the
 *   pre-send checkpoint is passed, anything but a definite "not sent" answer is
 *   uncertain and is NEVER retried automatically.
 * - Resend (legacy Express/n8n path): 24-hour key retention, 1-hour margin —
 *   unchanged from Phase 6.
 */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const PROVIDER_POLICIES = Object.freeze({
  brevo: Object.freeze({
    channel: 'email',
    idempotent: true,
    windowMs: 30 * MINUTE,
    marginMs: 10 * MINUTE,
    keyFormat: 'uuid',
  }),
  // Phase 4: REAL Brevo. Brevo documents `IdempotencyKey` only as an example custom header,
  // without a retention window or a duplicate answer (checked 8 Dec 2026). Until that is
  // verified against the real API, a live Brevo send is treated like WAHA: once it may have
  // started, an ambiguous outcome is never resent automatically (a person decides).
  // The key is still sent, as a harmless extra.
  brevo_live: Object.freeze({
    channel: 'email',
    idempotent: false,
    windowMs: 0,
    marginMs: 0,
    keyFormat: null,
  }),
  resend: Object.freeze({
    channel: 'email',
    idempotent: true,
    windowMs: 24 * HOUR,
    marginMs: HOUR,
    keyFormat: 'string',
  }),
  waha: Object.freeze({
    channel: 'whatsapp',
    idempotent: false,
    windowMs: 0,
    marginMs: 0,
    keyFormat: null,
  }),
});

/** Providers n8n may declare at the pre-send checkpoint, per channel. */
export const CHECKPOINT_PROVIDERS = Object.freeze({
  email: ['brevo'],
  whatsapp: ['waha'],
});

/**
 * The policy that governs a job's deduplication window. Jobs that never
 * declared a provider keep the legacy behaviour: email → Resend, WhatsApp → WAHA.
 */
export function policyFor(job) {
  const name =
    job.idempotencyProvider && PROVIDER_POLICIES[job.idempotencyProvider]
      ? job.idempotencyProvider
      : job.channel === 'email'
        ? 'resend'
        : 'waha';
  return { name, ...PROVIDER_POLICIES[name] };
}

/**
 * True while an automatic resend of a possibly-sent message is still covered by
 * the provider's deduplication (with the safety margin). Never true for
 * providers without idempotency.
 */
export function insideSafetyWindow(job, now = new Date()) {
  const policy = policyFor(job);
  if (!policy.idempotent) return false;
  if (!job.idempotencyWindowStartedAt) return true;
  const age = now.getTime() - new Date(job.idempotencyWindowStartedAt).getTime();
  return age < policy.windowMs - policy.marginMs;
}

/** When the safety window closes (null when there is none or it has not opened). */
export function safetyWindowClosesAt(job) {
  const policy = policyFor(job);
  if (!policy.idempotent || !job.idempotencyWindowStartedAt) return null;
  return new Date(
    new Date(job.idempotencyWindowStartedAt).getTime() + policy.windowMs - policy.marginMs,
  );
}

const UUID_NAMESPACE = 'rentflow-provider-idempotency-v1';

/** Deterministic RFC 4122 name-based (v5-style, SHA-1) UUID. */
export function nameUuid(name) {
  const bytes = createHash('sha1').update(`${UUID_NAMESPACE}:${name}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * The idempotency key to send to `provider` for this job: stable for the job's
 * lifetime (every attempt and every n8n retry uses the same key), in the
 * provider's required format. Null for providers without idempotency.
 */
export function providerIdempotencyKey(job, provider) {
  // The key format is the provider's (live Brevo still receives Brevo's UUID key).
  const policy = PROVIDER_POLICIES[provider === 'brevo_live' ? 'brevo' : provider];
  if (!policy?.idempotent) return null;
  return policy.keyFormat === 'uuid'
    ? nameUuid(`${job.idempotencyKey}:${provider}`)
    : job.idempotencyKey;
}

/**
 * Error codes that prove a non-idempotent provider did NOT send the message
 * (rate limited, session not connected, request refused before sending).
 * Anything else after the checkpoint — timeouts, 5xx, network errors — may
 * have been sent.
 */
const DEFINITELY_NOT_SENT =
  /^(HTTP_4(0[0-7]|09|[1-9]\d)|RATE_LIMITED|NOT_CONNECTED|SESSION_[A-Z_]+|PROVIDER_UNAVAILABLE|QUIET_HOURS|PAUSED|SEND_WINDOW_MISSED)$/;

export const definitelyNotSent = (code) => DEFINITELY_NOT_SENT.test(String(code ?? ''));

/**
 * Makes an n8n-reported outcome safe for the provider that was (possibly)
 * called. Applies only after the pre-send checkpoint (`checkpointed`):
 *
 * - non-idempotent provider (WAHA): "retryable"/"deferred" without proof that
 *   nothing was sent → "uncertain" (never retried automatically);
 * - idempotent provider (Brevo): "uncertain" while the safety window is open →
 *   "retryable" (the same key makes the resend harmless); outside it stays
 *   "uncertain".
 *
 * Returns { outcome, converted, reason }.
 */
export function safeOutcome(job, { outcome, errorCode }, { checkpointed, now = new Date() }) {
  if (!checkpointed) return { outcome, converted: false };
  const policy = policyFor(job);
  if (!policy.idempotent && (outcome === 'retryable' || outcome === 'deferred')) {
    if (!definitelyNotSent(errorCode)) {
      return {
        outcome: 'uncertain',
        converted: true,
        reason: `${policy.name} has no idempotency: "${outcome}" after the send started may already have been delivered`,
      };
    }
  }
  if (policy.idempotent && outcome === 'uncertain' && insideSafetyWindow(job, now)) {
    return {
      outcome: 'retryable',
      converted: true,
      reason: `Retried with the same ${policy.name} idempotency key inside its deduplication window`,
    };
  }
  return { outcome, converted: false };
}

/** SHA-256 of a normalised address (suppression list; never the address itself). */
export function addressHash(channel, address) {
  if (!address) return null;
  const normalised = channel === 'email' ? String(address).trim().toLowerCase() : String(address);
  return createHash('sha256').update(`${channel}:${normalised}`).digest('hex');
}
