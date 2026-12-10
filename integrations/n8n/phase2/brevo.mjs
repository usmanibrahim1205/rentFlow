/**
 * Automation Phase 4 — the Brevo adapter used by the n8n workflows (S3, S4, W7, W8).
 *
 * Every function here is self-contained (no imports, no closures, no secrets, no environment)
 * because the builder inlines its source into n8n Code nodes. The same functions are unit-tested
 * in backend/tests/brevoAdapter.test.js, so the logic n8n runs is the logic that was tested.
 *
 * Brevo behaviour, as documented on developers.brevo.com (checked 8 Dec 2026):
 *  - POST /v3/smtp/email, `api-key` header, JSON body. `subject` + `htmlContent` are required when
 *    no `templateId` is given; only one body type per request. 201 → `{ messageId }`.
 *  - Errors: `{ code, message }`. 400 invalid/missing parameter, 401 invalid or missing key,
 *    402 credits / activation, 403 insufficient permission, 429 rate limit. A request from an IP
 *    that is not on the account's Authorized IPs list is blocked; the exact answer is NOT
 *    documented (observed in practice as 401 `unauthorized` with a message naming the IP).
 *  - Rate limit headers: `x-sib-ratelimit-limit|remaining|reset` (reset "typically seconds").
 *    `Retry-After` is not documented.
 *  - `IdempotencyKey` appears only as an example custom header. Its retention and the answer to a
 *    repeat are NOT documented, so a LIVE send is never repeated automatically when its outcome
 *    is ambiguous (RentFlow's `brevo_live` policy). The simulator keeps the Phase 2 behaviour.
 *  - The send answer's `messageId` is `<…@relay…>`; webhook events carry `message-id` without the
 *    angle brackets. Both sides are normalised to the bare form so receipts can be matched.
 *  - A message id means "accepted for sending", never "delivered". Delivery, deferral, bounces,
 *    blocks and complaints arrive later as webhook events (W8).
 */

/** Bare Brevo message id: surrounding angle brackets and whitespace removed. */
export function brevoMessageId(value) {
  const id = String(value == null ? '' : value)
    .trim()
    .replace(/^<+/, '')
    .replace(/>+$/, '')
    .trim();
  return id ? id.slice(0, 200) : null;
}

/**
 * Subject, HTML and text from a rendered RentFlow template — the same structure as RentFlow's
 * own e-mail (backend/src/modules/automation/templates.js `render`). Every value is HTML-escaped.
 */
export function brevoEmailContent({ title, greeting, lines, link, footer, action }) {
  const esc = (v) =>
    String(v == null ? '' : v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  const body = (lines || []).filter(Boolean).map(String);
  const subject = String(title || 'RentFlow').slice(0, 200);
  const htmlContent = [
    '<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2933;line-height:1.5">',
    `<p>${esc(greeting || 'Hello,')}</p>`,
    ...body.map((line) => `<p>${esc(line)}</p>`),
    link ? `<p><a href="${esc(link)}">${esc(action || 'Open in RentFlow')}</a></p>` : '',
    `<p style="color:#6b7280;font-size:12px">${esc(
      `RentFlow — equipment rentals. ${footer || 'Times are Pakistan Standard Time (PKT).'}`,
    )}</p>`,
    '</body></html>',
  ].join('');
  const textContent = [
    greeting || 'Hello,',
    '',
    ...body,
    '',
    ...(link ? [`${action || 'View'}: ${link}`, ''] : []),
    '— RentFlow',
  ].join('\n');
  return { subject, htmlContent, textContent };
}

/**
 * The Brevo request body. Correlation: RentFlow's job id in `X-Mailin-custom` and the template in
 * `tags` (both returned in webhook events); the idempotency key as Brevo's documented header name.
 */
export function brevoRequestBody({ sender, recipient, content, idempotencyKey, jobId, template }) {
  const name = recipient && recipient.firstName ? String(recipient.firstName).slice(0, 70) : null;
  return {
    sender: { email: sender.email, name: String(sender.name || 'RentFlow').slice(0, 70) },
    to: [{ email: recipient.address, ...(name && { name }) }],
    subject: content.subject,
    htmlContent: content.htmlContent,
    textContent: content.textContent,
    tags: ['rentflow', String(template || 'unknown').slice(0, 60)],
    headers: {
      ...(idempotencyKey && { IdempotencyKey: idempotencyKey }),
      'X-Mailin-custom': `rentflow_job:${jobId}`,
    },
  };
}

/**
 * Classifies one Brevo answer. Returns either a final report (`{ final: true, report, providerDown? }`)
 * or a same-request retry (`{ final: false, waitSeconds }`).
 *
 * `live` = the real Brevo API. Live sends never retry an ambiguous outcome (5xx, timeout, network
 * error, unexpected duplicate answer); they report `uncertain` and RentFlow keeps them for a person.
 * Only answers that prove nothing was sent (429, 401/402/403) may be tried again later.
 */
export function classifyBrevoAnswer({
  status,
  body,
  headers,
  attempt = 1,
  windowClosesAt = null,
  live = false,
  now = Date.now(),
}) {
  const b = body && typeof body === 'object' ? body : {};
  const h = headers || {};
  const code = String(b.code || '').slice(0, 60);
  const message = String(b.message || '');
  const done = (outcome, extra = {}) => ({ final: true, report: { outcome, ...extra } });
  const windowLeftMs = windowClosesAt ? new Date(windowClosesAt).getTime() - now : 0;

  // Accepted (201; 202 = scheduled). A message id proves acceptance, not delivery.
  if (status >= 200 && status < 300) {
    const id = brevoMessageId(b.messageId || (Array.isArray(b.messageIds) ? b.messageIds[0] : ''));
    return done('delivered', {
      providerMessageId: id,
      ...(!id && {
        errorCode: 'BREVO_NO_MESSAGE_ID',
        errorMessage: 'Accepted without a message id',
      }),
    });
  }
  if (status === 400 && (code === 'duplicate_parameter' || code === 'duplicate_request')) {
    if (live)
      // Undocumented for IdempotencyKey: it may or may not mean "already sent".
      return done('uncertain', {
        errorCode: 'BREVO_DUPLICATE',
        errorMessage: 'Brevo reported a duplicate request; delivery state unknown',
      });
    // Simulator (Phase 2 contract): a repeat of an accepted key.
    return done('delivered', {
      providerMessageId: null,
      errorCode: 'BREVO_DUPLICATE_KEY',
      errorMessage: 'Brevo refused a repeat of an accepted request',
    });
  }
  if (status === 401) {
    const ip = /\bip\b|ip address|unrecogni[sz]ed ip|authori[sz]ed ips?/i.test(message);
    return {
      ...done('deferred', {
        errorCode: 'HTTP_401',
        errorMessage: ip
          ? 'Brevo refused the request: this IP address is not authorised (Brevo → Security → Authorized IPs)'
          : 'Brevo rejected the API key (invalid, revoked or missing)',
        retryAfterMs: 900000,
      }),
      providerDown: true,
      providerDetail: ip ? 'IP_NOT_AUTHORIZED' : 'AUTH_FAILED',
    };
  }
  if (status === 402 || status === 403) {
    return {
      ...done('deferred', {
        errorCode: `HTTP_${status}`,
        errorMessage:
          status === 402
            ? 'Brevo account needs activation or credits'
            : 'The Brevo API key lacks permission to send transactional e-mail',
        retryAfterMs: 900000,
      }),
      providerDown: true,
      providerDetail: status === 402 ? 'NO_CREDITS' : 'PERMISSION_DENIED',
    };
  }
  if (status === 429) {
    const reset = Number(h['x-sib-ratelimit-reset']);
    const after = Number(h['retry-after']);
    const wait =
      Number.isFinite(reset) && reset > 0
        ? reset
        : Number.isFinite(after) && after > 0
          ? after
          : 60;
    const roomForRetry = live ? true : windowLeftMs > (wait + 60) * 1000;
    if (wait <= 20 && attempt < 3 && roomForRetry) return { final: false, waitSeconds: wait };
    return done('retryable', {
      errorCode: 'RATE_LIMITED',
      errorMessage: 'Brevo rate limit',
      retryAfterMs: Math.min(Math.ceil(wait), 3600) * 1000,
    });
  }
  if (status >= 400 && status < 500)
    return done('permanent', {
      errorCode: `HTTP_${status}`,
      errorMessage: `Brevo rejected the request (${code || 'rejected'})`.slice(0, 120),
    });
  // 5xx, timeout or network error: Brevo may or may not have accepted it.
  const ambiguous = {
    errorCode: status ? `HTTP_${status}` : 'TIMEOUT_OR_NETWORK',
    errorMessage: 'No definite answer from Brevo',
  };
  if (live) return done('uncertain', ambiguous);
  if (attempt < 3 && windowLeftMs > 5 * 60 * 1000)
    return { final: false, waitSeconds: 2 ** attempt };
  return done('uncertain', ambiguous);
}

/** Provider health from the `/v3/account` probe. A restricted key may not read the account. */
export function brevoHealth({ status, body, mode }) {
  const b = body && typeof body === 'object' ? body : {};
  const tag = mode === 'live' ? 'live' : 'simulated';
  if (mode !== 'simulated' && mode !== 'live')
    return { state: 'unknown', detail: 'provider mode not recognised' };
  if (status === 200) {
    const credits = Array.isArray(b.plan)
      ? b.plan.find((p) => p.creditsType === 'sendLimit')
      : null;
    return {
      state: 'healthy',
      detail: `account reachable (${tag})`,
      ...(credits && {
        quota: { remaining: Math.max(0, Number(credits.credits) || 0), limit: null },
      }),
    };
  }
  // 403: the key works but may not read the account (a send-only key) — not an outage.
  if (status === 403 && mode === 'live')
    return { state: 'unknown', detail: 'account check not permitted for this key (live)' };
  if (status === 401 || status === 403 || status === 0 || status >= 500)
    return { state: 'unavailable', detail: `account check HTTP ${status || 'no answer'} (${tag})` };
  return { state: 'degraded', detail: `account check HTTP ${status} (${tag})` };
}

/**
 * Brevo transactional webhook events → RentFlow receipts. Only the message id, the mapped status,
 * the event name, Brevo's event key and the time leave n8n (no address, subject, IP or reason).
 * Opens and clicks are not delivery receipts and are dropped; so are events without a message id.
 */
export function brevoReceipts(payload) {
  const MAP = {
    request: 'accepted',
    sent: 'accepted',
    delivered: 'delivered',
    deferred: 'deferred',
    soft_bounce: 'soft_bounce',
    hard_bounce: 'hard_bounce',
    invalid_email: 'invalid',
    blocked: 'blocked',
    spam: 'spam',
    complaint: 'spam',
    unsubscribed: 'unsubscribed',
    error: 'failed',
  };
  const out = [];
  for (const e of Array.isArray(payload) ? payload : [payload]) {
    if (!e || typeof e !== 'object') continue;
    const event = String(e.event || '').toLowerCase();
    const status = MAP[event];
    const messageId = brevoMessageId(e['message-id'] || e.messageId);
    if (!status || !messageId) continue;
    const ms = Number(e.ts_epoch);
    const seconds = Number(e.ts_event || e.ts);
    const at =
      Number.isFinite(ms) && ms > 1e12
        ? new Date(ms)
        : Number.isFinite(seconds) && seconds > 0
          ? new Date(seconds * 1000)
          : null;
    if (!at || Number.isNaN(at.getTime())) continue; // no trustworthy time → not applied
    const eventKey = [event, messageId, at.getTime()].join(':');
    out.push({
      provider: 'brevo',
      providerMessageId: messageId,
      status,
      providerEvent: event.slice(0, 60),
      providerEventId: eventKey.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 200),
      occurredAt: at.toISOString(),
    });
  }
  return out;
}

/**
 * Provider guard for S4: which Brevo endpoint may be called in which mode. `simulated` = loopback
 * simulator only. `live` = exactly https://api.brevo.com with a real sender. Anything else stops
 * before the checkpoint (certainly not sent).
 */
export function brevoGuard(settings) {
  const s = settings || {};
  const mode = String(s.email_provider_mode || s.provider_mode || 'simulated');
  const base = String(s.brevo_base_url || '').replace(/\/+$/, '');
  const sender = String(s.sender_email || '').trim();
  if (mode === 'simulated') {
    const loopback = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(base);
    return loopback
      ? {
          ok: true,
          mode,
          base,
          environment: 'mock',
          providerHost: base.replace(/^https?:\/\//, ''),
        }
      : { ok: false, reason: 'Simulated e-mail may only reach the local simulator' };
  }
  if (mode === 'live') {
    if (base !== 'https://api.brevo.com')
      return { ok: false, reason: 'Live e-mail may only call https://api.brevo.com' };
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(sender) || /\.(invalid|test|example)$/i.test(sender))
      return { ok: false, reason: 'Live e-mail needs a verified Brevo sender address' };
    return { ok: true, mode, base, environment: 'live', providerHost: 'api.brevo.com' };
  }
  return { ok: false, reason: `Unknown e-mail provider mode "${mode}"` };
}
