/**
 * Milestone B — the WAHA (WhatsApp HTTP API) adapter that n8n runs (S5/S5X/W7/W9).
 *
 * Pure functions with no imports and no network: build-workflows.mjs inlines their source into
 * Code nodes (like brevo.mjs) and backend/tests/wahaAdapter.test.js tests them directly, so n8n
 * runs exactly the tested logic. The HTTP requests themselves are native HTTP Request nodes that
 * authenticate with an n8n credential (header `X-Api-Key`); no key is ever visible here.
 *
 * Facts used (official documentation, waha.devlike.pro, read 2026-12-09 — see
 * docs/AUTOMATION-WAHA.md for the source of each):
 *   - POST /api/sendText  body { session, chatId, text }; chatId for a phone number is
 *     "<digits, no +>@c.us"; answer 201 with a WAMessage. The id is a string such as
 *     "true_<chatId>_<msgId>" in events; older/WEBJS answers may carry { _serialized }.
 *   - GET /api/sessions/{session} → { status }: STOPPED, STARTING, SCAN_QR_CODE, WORKING, FAILED
 *     (newer: PASSKEY_REQUIRED, PASSKEY_CONFIRMATION_REQUIRED).
 *   - Webhook envelope { id, timestamp (ms), event, session, payload }; message.ack payload
 *     { id, ack, ackName }: -1 ERROR, 0 PENDING, 1 SERVER, 2 DEVICE, 3 READ, 4 PLAYED.
 *   - "server returned error 463" (reach-out timelock) and "… 475" (message capping): WhatsApp
 *     refused messages to new contacts; the session stays WORKING and must not be restarted.
 * Not documented (treated conservatively): sendText error status codes and their bodies.
 */

/**
 * Where WhatsApp may be sent, by mode. `simulated`: only the local simulator (loopback http).
 * `live`: the operator's own WAHA, reachable only on a private network — loopback, a Docker
 * service name, a private IPv4 address — or an https:// reverse proxy. WAHA's documentation says
 * never to expose it publicly; RentFlow additionally refuses live sends unless
 * N8N_LIVE_WHATSAPP_ENABLED is on and the number is an authorised test recipient.
 */
export function wahaGuard(settings) {
  const s = settings || {};
  const mode = String(s.whatsapp_provider_mode || 'simulated');
  const base = String(s.waha_base_url || '').replace(/\/+$/, '');
  const session = String(s.waha_session || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(session))
    return { ok: false, reason: 'waha_session must be a WAHA session name' };
  const host = (base.match(/^https?:\/\/([^/:?#]+|\[[^\]]+\])(:\d+)?$/) || [])[1] || '';
  const loopback = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(host);
  if (mode === 'simulated') {
    return /^http:\/\//.test(base) && loopback
      ? { ok: true, mode, base, session, environment: 'mock', providerHost: host }
      : { ok: false, reason: 'Simulated WhatsApp may only reach the local simulator' };
  }
  if (mode === 'live') {
    const privateV4 =
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host);
    // A Docker service / container name (no dot), e.g. rentflow-waha or waha.
    const serviceName = /^[a-z][a-z0-9-]{0,62}$/.test(host) && host !== 'localhost';
    const https = /^https:\/\//.test(base);
    if (!host || !(loopback || privateV4 || serviceName || (https && host.includes('.'))))
      return {
        ok: false,
        reason:
          'Live WhatsApp may only reach a private WAHA (loopback, service name, private IP or https)',
      };
    return { ok: true, mode, base, session, environment: 'live', providerHost: host };
  }
  return { ok: false, reason: `Unknown WhatsApp provider mode "${mode}"` };
}

/** "+92 300-1234567" → "923001234567@c.us"; null when it is not a plausible E.164 number. */
export function wahaChatId(address) {
  const raw = String(address || '').trim();
  // Batch F: a Flo reply to a WhatsApp privacy-id chat goes back to that LID unchanged.
  const lid = /^lid:(\d{6,25})$/.exec(raw);
  if (lid) return `${lid[1]}@lid`;
  if (!/^\+?[\d\s().-]{8,24}$/.test(raw)) return null;
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) return null;
  return `${digits}@c.us`;
}

/** The message id from a WAHA answer or event (string, or the WEBJS { _serialized } object). */
export function wahaMessageId(value) {
  const id = typeof value === 'string' ? value : value && value._serialized;
  const clean = String(id || '')
    .replace(/[^\w@.:+-]/g, '')
    .slice(0, 200);
  return clean || null;
}

/** GET /api/sessions/{session} answer → the session state (or AUTH_FAILED / UNREACHABLE). */
export function wahaSessionState({ status, body }) {
  if (status === 200 && body && typeof body === 'object')
    return String(body.status || 'UNKNOWN')
      .toUpperCase()
      .replace(/[^A-Z_]/g, '_')
      .slice(0, 40);
  if (status === 401 || status === 403) return 'AUTH_FAILED';
  if (status === 404) return 'SESSION_NOT_FOUND';
  return 'UNREACHABLE';
}

/** Session state → provider health as RentFlow records it. */
export function wahaHealth(state) {
  if (state === 'WORKING') return 'healthy';
  if (state === 'STARTING') return 'degraded';
  return 'unavailable';
}

/**
 * Classifies the answer to ONE POST /api/sendText. WAHA has no idempotency key, so the request is
 * never repeated: anything that does not prove "not sent" is `uncertain` and RentFlow keeps it
 * for a person. Returns { report: { outcome, … }, providerDown? }.
 *
 * `delivered` here is RentFlow's job outcome for "the provider accepted it" (a message id exists);
 * real delivery is only known from message.ack receipts (W9: SERVER → sent, DEVICE → delivered).
 */
export function classifyWahaAnswer({ status, body, headers }) {
  const b = body && typeof body === 'object' ? body : {};
  const text = JSON.stringify(body == null ? '' : body).slice(0, 2000);
  const report = (outcome, extra = {}) => ({ report: { outcome, ...extra } });
  if (status === 200 || status === 201) {
    const id = wahaMessageId(b.id) || wahaMessageId(b.key && b.key.id);
    if (id) return report('delivered', { providerMessageId: id });
    // Accepted without an id we can track: it may well have been sent.
    return report('uncertain', {
      errorCode: 'WAHA_NO_MESSAGE_ID',
      errorMessage: 'WAHA answered without a message id; delivery state unknown',
    });
  }
  // WhatsApp refused messages to new contacts (documented account states). Not sent.
  if (/error 463\b/.test(text))
    return {
      ...report('permanent', {
        errorCode: 'WAHA_REACHOUT_TIMELOCK',
        errorMessage: 'WhatsApp temporarily refuses messages to new contacts (463)',
      }),
      providerDown: true,
    };
  if (/error 475\b/.test(text))
    return {
      ...report('permanent', {
        errorCode: 'WAHA_MESSAGE_CAPPED',
        errorMessage: 'WhatsApp message capping reached (475)',
      }),
      providerDown: true,
    };
  if (status === 429) {
    const header = headers ? Number(headers['retry-after']) : NaN;
    return report('retryable', {
      errorCode: 'RATE_LIMITED',
      errorMessage: 'WAHA rate limit',
      retryAfterMs: (Number.isFinite(header) && header > 0 ? Math.min(header, 3600) : 60) * 1000,
    });
  }
  if (status === 401 || status === 403)
    return {
      ...report('deferred', {
        errorCode: `HTTP_${status}`,
        errorMessage: 'WAHA rejected the API key',
        retryAfterMs: 900000,
      }),
      providerDown: true,
    };
  if (status === 404)
    return {
      ...report('deferred', {
        errorCode: 'SESSION_NOT_FOUND',
        errorMessage: 'WAHA does not know this session',
        retryAfterMs: 900000,
      }),
      providerDown: true,
    };
  if (status === 422)
    return {
      ...report('deferred', {
        errorCode: 'SESSION_NOT_WORKING',
        errorMessage: 'Session not working',
        retryAfterMs: 300000,
      }),
      providerDown: true,
    };
  if (status === 400)
    return report('permanent', {
      errorCode: 'HTTP_400',
      errorMessage: 'WAHA refused the request',
    });
  // 5xx, 408, timeouts, network errors, unknown answers: it may have been sent.
  return report('uncertain', {
    errorCode: status ? `HTTP_${status}` : 'TIMEOUT_OR_NETWORK',
    errorMessage: 'No definite answer from WAHA',
  });
}

/** WAHA ack (number or name) → RentFlow receipt status; null = ignore (PENDING / unknown). */
export function wahaAckStatus(payload) {
  const p = payload || {};
  const NAME = {
    ERROR: 'failed',
    SERVER: 'sent',
    DEVICE: 'delivered',
    READ: 'read',
    PLAYED: 'read',
  };
  const ACK = { '-1': 'failed', 1: 'sent', 2: 'delivered', 3: 'read', 4: 'read' };
  return NAME[String(p.ackName || '').toUpperCase()] || ACK[String(p.ack)] || null;
}

/**
 * One WAHA webhook delivery → RentFlow calls (S1 request items). message.ack → POST /receipts
 * (receipts scope; RentFlow ignores repeats and only moves a message's state forward);
 * session.status → POST /health. Only our own outgoing messages (fromMe) are receipts; the
 * envelope id (evt_…) is the provider event id used for de-duplication.
 */
export function wahaEvents(envelope, { executionId = null, expectedSession = null } = {}) {
  const e = envelope && typeof envelope === 'object' ? envelope : {};
  const ts = Number(e.timestamp);
  const at =
    Number.isFinite(ts) && ts > 0
      ? new Date(ts > 1e12 ? ts : ts * 1000).toISOString()
      : new Date().toISOString();
  if (expectedSession && e.session && String(e.session) !== String(expectedSession)) return [];
  const eventId = e.id
    ? String(e.id)
        .replace(/[^A-Za-z0-9._:-]/g, '')
        .slice(0, 200)
    : null;
  if (e.event === 'message.ack' && e.payload) {
    if (e.payload.fromMe === false) return [];
    const status = wahaAckStatus(e.payload);
    const id = wahaMessageId(e.payload.id);
    if (!status || !id) return [];
    return [
      {
        method: 'POST',
        path: '/receipts',
        scope: 'receipts',
        body: {
          provider: 'waha',
          providerMessageId: id,
          status,
          providerEvent: 'message.ack',
          ...(eventId && { providerEventId: eventId }),
          occurredAt: at,
        },
      },
    ];
  }
  if (e.event === 'session.status' && e.payload) {
    const s = String(e.payload.status || 'UNKNOWN')
      .toUpperCase()
      .replace(/[^A-Z_]/g, '')
      .slice(0, 40);
    return [
      {
        method: 'POST',
        path: '/health',
        scope: 'core',
        body: {
          kind: 'provider',
          name: 'waha',
          channel: 'whatsapp',
          state: wahaHealth(s),
          detail: `session ${s} (webhook)`,
          checkedAt: at,
          ...(executionId && { executionId: String(executionId) }),
        },
      },
    ];
  }
  return [];
}
