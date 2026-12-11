import { CapturedMessage } from './automation.models.js';
import { maskEmail, maskPhone } from './phone.js';

/**
 * Delivery provider adapters. Every `send` resolves to a normalised outcome:
 *
 *   { outcome: 'delivered' | 'retryable' | 'permanent' | 'uncertain',
 *     environment: 'captured' | 'mock' | 'live', provider, providerMessageId?, errorCode?, errorMessage? }
 *
 * - delivered  the provider accepted the message (or capture recorded it)
 * - retryable  definitely not sent, or safe to resend (idempotency key)
 * - permanent  will never succeed as configured (bad address, auth, policy)
 * - uncertain  may have been sent; resending could duplicate it
 *
 * `environment` says what the endpoint really is: 'captured' (recorded
 * locally), 'mock' (a local stand-in server) or 'live' (the real provider).
 *
 * Adapters never log or return credentials, and error messages are trimmed.
 */

export const OFFICIAL_RESEND_URL = 'https://api.resend.com';
const REQUEST_TIMEOUT_MS = 15_000;
const trim = (value, max = 300) => String(value ?? '').slice(0, max);
// Sent explicitly: Resend refuses requests without a User-Agent.
const USER_AGENT = 'RentFlow-notifications/1.0';

/**
 * `Retry-After` (seconds or an HTTP date) as milliseconds, or null. The worker
 * waits at least this long before the next automatic attempt (capped at 1 h).
 */
export function retryAfterMs(response, now = Date.now()) {
  const value = response?.headers?.get?.('retry-after');
  if (!value) return null;
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? null : Math.max(0, date - now);
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

// ---- capture (development / tests) -------------------------------------------------

export function createCaptureProvider(channel) {
  return {
    name: 'capture',
    channel,
    environment: 'captured',
    describe: () => ({
      provider: 'capture',
      state: 'capture',
      detail: 'Messages are recorded locally; nothing is sent.',
    }),
    async send(message, job) {
      const doc = await CapturedMessage.create({
        job: job._id,
        channel,
        to: channel === 'email' ? maskEmail(message.to) : maskPhone(message.to),
        subject: message.subject ?? '',
        // Account-security messages: the link / code is never kept in local records.
        text: message.redacted ?? message.text,
        html: message.redacted ? '' : (message.html ?? ''),
        template: job.template,
      });
      return {
        outcome: 'delivered',
        environment: 'captured',
        provider: 'capture',
        providerMessageId: `capture_${doc._id}`,
      };
    },
  };
}

export function createDisabledProvider(channel) {
  return {
    name: 'disabled',
    channel,
    environment: null,
    describe: () => ({
      provider: 'disabled',
      state: 'disabled',
      detail: `${channel} delivery is turned off.`,
    }),
    async send() {
      return {
        outcome: 'permanent',
        provider: 'disabled',
        errorCode: 'CHANNEL_DISABLED',
        errorMessage: `${channel} delivery is disabled`,
      };
    },
  };
}

// ---- Resend (transactional email) -------------------------------------------------

/**
 * POST https://api.resend.com/emails with an `Idempotency-Key` header, so a
 * retry after a timeout or lost response does not send twice (Resend keeps
 * idempotency keys for 24 hours). Configuration: RESEND_API_KEY, EMAIL_FROM.
 */
export function createResendProvider({
  apiKey,
  from,
  fetchImpl = fetch,
  baseUrl = OFFICIAL_RESEND_URL,
  environment: declared,
  timeoutMs = REQUEST_TIMEOUT_MS,
}) {
  // Only the official endpoint is "live"; any other base URL is a stand-in.
  const environment =
    declared ?? (String(baseUrl).replace(/\/+$/, '') === OFFICIAL_RESEND_URL ? 'live' : 'mock');
  return {
    name: 'resend',
    channel: 'email',
    environment,
    idempotent: true,
    describe: () =>
      // Phase 10B: a stand-in endpoint is never presented as a configured live provider.
      environment === 'mock'
        ? {
            provider: 'resend',
            state: 'mock',
            detail: `Simulated endpoint (${new URL(baseUrl).host}) — nothing reaches Resend.`,
          }
        : {
            provider: 'resend',
            state: apiKey ? 'configured' : 'misconfigured',
            detail: apiKey
              ? `Sends from ${from}. Configured — live delivery not verified by RentFlow.`
              : 'RESEND_API_KEY is missing.',
          },
    async send(message, job) {
      let response;
      try {
        response = await fetchImpl(`${baseUrl}/emails`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'User-Agent': USER_AGENT,
            'Idempotency-Key': job.idempotencyKey,
          },
          body: JSON.stringify({
            from,
            to: [message.to],
            subject: message.subject,
            html: message.html,
            text: message.text,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        // Timeout / network: the request may have arrived. Resending with the
        // same idempotency key is safe, so this is retryable.
        return {
          outcome: 'retryable',
          environment,
          provider: 'resend',
          errorCode: error?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK_ERROR',
          errorMessage: trim(error?.message),
        };
      }
      const body = await readJson(response);
      if (response.ok && typeof body?.id === 'string') {
        return {
          outcome: 'delivered',
          environment,
          provider: 'resend',
          providerMessageId: body.id,
        };
      }
      const errorCode = trim(body?.name ?? `HTTP_${response.status}`, 80);
      const errorMessage = trim(body?.message ?? response.statusText);
      if (response.ok) {
        return {
          outcome: 'uncertain',
          environment,
          provider: 'resend',
          errorCode: 'NO_MESSAGE_ID',
          errorMessage: 'Accepted without a message id',
        };
      }
      // 409 invalid_idempotent_request: a request with this key was ALREADY
      // processed (with a different body) — the original email may well have
      // been sent, so this is never "definitely unsent" (Phase 10B).
      if (response.status === 409 && errorCode === 'invalid_idempotent_request') {
        return { outcome: 'uncertain', environment, provider: 'resend', errorCode, errorMessage };
      }
      // 409 concurrent_idempotent_requests: the same key is still in flight.
      const retryable =
        response.status === 429 ||
        response.status >= 500 ||
        (response.status === 409 && /concurrent/i.test(errorCode));
      return {
        outcome: retryable ? 'retryable' : 'permanent',
        environment,
        provider: 'resend',
        errorCode,
        errorMessage,
        ...(retryable && { retryAfterMs: retryAfterMs(response) }),
      };
    },
  };
}

// ---- WAHA (optional, unofficial WhatsApp HTTP API) ------------------------------------

/**
 * POST {WAHA_BASE_URL}/api/sendText  { session, chatId: "<digits>@c.us", text }
 * with the `X-Api-Key` header (WAHA docs: send-messages, security).
 *
 * WAHA has no idempotency keys: any outcome where the request may have reached
 * WhatsApp (timeout, 5xx) is reported as `uncertain` and never retried
 * automatically. Only a refused connection (nothing sent) is retryable.
 * The docs do not specify where the message id is in the success response,
 * so it is read defensively.
 */
export function createWahaProvider({
  baseUrl,
  session,
  apiKey,
  fetchImpl = fetch,
  environment = 'live', // a configured WAHA server sends real WhatsApp messages
  timeoutMs = REQUEST_TIMEOUT_MS,
}) {
  const root = String(baseUrl ?? '').replace(/\/+$/, '');
  return {
    name: 'waha',
    channel: 'whatsapp',
    environment,
    idempotent: false,
    describe: () =>
      environment === 'mock'
        ? {
            provider: 'waha',
            state: 'mock',
            detail: 'Simulated endpoint — nothing reaches WhatsApp.',
          }
        : {
            provider: 'waha',
            state: root ? 'configured' : 'misconfigured',
            detail: root
              ? `Session "${session}". Configured — RentFlow has not verified a connected WhatsApp account.`
              : 'WAHA_BASE_URL is missing.',
          },
    async send(message) {
      const digits = String(message.to ?? '').replace(/^\+/, '');
      if (!/^[1-9]\d{7,14}$/.test(digits)) {
        return {
          outcome: 'permanent',
          environment,
          provider: 'waha',
          errorCode: 'INVALID_PHONE',
          errorMessage: 'Invalid phone number',
        };
      }
      let response;
      try {
        response = await fetchImpl(`${root}/api/sendText`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': USER_AGENT,
            ...(apiKey && { 'X-Api-Key': apiKey }),
          },
          body: JSON.stringify({ session, chatId: `${digits}@c.us`, text: message.text }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        const refused = /ECONNREFUSED|ENOTFOUND/.test(String(error?.cause?.code ?? error?.message));
        return {
          outcome: refused ? 'retryable' : 'uncertain',
          environment,
          provider: 'waha',
          errorCode: refused
            ? 'CONNECTION_REFUSED'
            : error?.name === 'TimeoutError'
              ? 'TIMEOUT'
              : 'NETWORK_ERROR',
          errorMessage: trim(error?.message),
        };
      }
      const body = await readJson(response);
      if (response.ok) {
        const id =
          body?.id?._serialized ??
          body?.id?.id ??
          (typeof body?.id === 'string' ? body.id : null) ??
          body?.key?.id ??
          null;
        return {
          outcome: 'delivered',
          environment,
          provider: 'waha',
          providerMessageId: id ? trim(id, 200) : null,
        };
      }
      const errorCode = `HTTP_${response.status}`;
      const errorMessage = trim(body?.message ?? body?.error ?? response.statusText);
      // 401/403 auth, 404/422 unknown session, 463/475 WhatsApp send restrictions.
      if (response.status === 429) {
        return {
          outcome: 'retryable',
          environment,
          provider: 'waha',
          errorCode,
          errorMessage,
          retryAfterMs: retryAfterMs(response),
        };
      }
      if (response.status >= 500) {
        return { outcome: 'uncertain', environment, provider: 'waha', errorCode, errorMessage };
      }
      return { outcome: 'permanent', environment, provider: 'waha', errorCode, errorMessage };
    },
  };
}

/** Providers selected by environment configuration. */
export function createProviders(env, { fetchImpl } = {}) {
  const email =
    env.EMAIL_PROVIDER === 'resend'
      ? createResendProvider({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, fetchImpl })
      : env.EMAIL_PROVIDER === 'capture'
        ? createCaptureProvider('email')
        : createDisabledProvider('email');
  const whatsapp =
    env.WHATSAPP_PROVIDER === 'waha'
      ? createWahaProvider({
          baseUrl: env.WAHA_BASE_URL,
          session: env.WAHA_SESSION,
          apiKey: env.WAHA_API_KEY,
          fetchImpl,
        })
      : env.WHATSAPP_PROVIDER === 'capture'
        ? createCaptureProvider('whatsapp')
        : createDisabledProvider('whatsapp');
  return { email, whatsapp };
}
