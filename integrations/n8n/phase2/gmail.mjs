/**
 * Prepaid Phase 4 — the Gmail adapter that workflow 05 (NayaPay payment intake) runs.
 *
 * Pure functions with no imports and no network: build-workflows.mjs inlines their source into
 * Code nodes and backend/tests/gmailAdapter.test.js tests them directly, so n8n runs exactly the
 * tested logic. The Gmail requests themselves are native HTTP Request nodes authenticated with
 * n8n's Gmail OAuth2 credential; no token is ever visible here.
 *
 * Gmail API facts used (developers.google.com/gmail/api/reference/rest):
 *   - GET users/me/messages?q=&maxResults= → { messages: [{ id, threadId }], nextPageToken }
 *     (no `messages` key when nothing matches).
 *   - GET users/me/messages/{id}?format=full → { id, threadId, labelIds, internalDate (ms, as a
 *     string), payload: { headers: [{ name, value }] (top-to-bottom), mimeType, body: { data },
 *     parts: [...] } }; body data is base64url.
 *   - POST users/me/messages/{id}/modify { addLabelIds, removeLabelIds }.
 *
 * Only the labelled NayaPay mail is ever listed (the search query), and only an allowlist of
 * headers plus that email's own body leave n8n. RentFlow parses and decides; this adapter
 * never interprets the payment.
 */

/** Gmail base URL by mode: Google itself (live) or the local simulator (simulated). */
export function gmailGuard(settings) {
  const s = settings || {};
  const mode = String(s.gmail_mode || 'simulated');
  const base = String(s.gmail_api_base_url || '').replace(/\/+$/, '');
  const query = String(s.nayapay_gmail_query || '');
  const labels = [s.nayapay_ingested_label_id, s.nayapay_attention_label_id].map(String);
  if (!labels.every((l) => /^[A-Za-z0-9_-]{1,64}$/.test(l)))
    return { ok: false, reason: 'nayapay label ids must be Gmail label ids' };
  // The query must be confined to the dedicated label and exclude what was already handled,
  // so personal mail is never listed and handled mail is never fetched again.
  if (!/(^|\s)label:[A-Za-z0-9_/-]+/.test(query) || !/-label:/.test(query) || query.length > 300)
    return { ok: false, reason: 'nayapay_gmail_query must select a dedicated label' };
  if (mode === 'live') {
    return base === 'https://gmail.googleapis.com'
      ? { ok: true, base, query }
      : { ok: false, reason: 'live Gmail must use https://gmail.googleapis.com' };
  }
  if (mode === 'simulated') {
    return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)
      ? { ok: true, base, query }
      : { ok: false, reason: 'simulated Gmail must be a loopback address' };
  }
  return { ok: false, reason: `unknown gmail_mode ${mode}` };
}

/** Message ids from a list answer (oldest first, so payments are recorded in arrival order). */
export function gmailMessageIds(answer, limit) {
  const list = answer && Array.isArray(answer.messages) ? answer.messages : [];
  return list
    .map((m) => String((m && m.id) || ''))
    .filter((id) => /^[A-Za-z0-9_-]{6,64}$/.test(id))
    .slice(0, limit || 10)
    .reverse();
}

/**
 * The payload RentFlow's POST /payments/nayapay/emails accepts, built from a format=full
 * message: allowlisted headers in order, the text and HTML parts (attachments skipped), HTML
 * stripped of <head>/<style>/<script>/comments to fit, `bodyTruncated` when it still does not.
 */
export function paymentEmailPayload(message, options) {
  const opts = options || {};
  const maxText = opts.maxText || 60000;
  const maxHtml = opts.maxHtml || 80000;
  // RentFlow accepts JSON bodies up to 100 kB; stay under it after JSON escaping.
  const maxJson = opts.maxJson || 95000;
  // The headers RentFlow needs to authenticate the email (its allowlist; nothing else leaves).
  const allowed = [
    'from',
    'to',
    'delivered-to',
    'subject',
    'date',
    'message-id',
    'authentication-results',
    'arc-authentication-results',
    'received-spf',
    'return-path',
  ];
  const m = message || {};
  const payload = m.payload || {};
  const headers = (Array.isArray(payload.headers) ? payload.headers : [])
    .map((h) => ({ name: String(h.name || '').toLowerCase(), value: String(h.value || '') }))
    .filter((h) => allowed.indexOf(h.name) !== -1)
    .slice(0, 30)
    .map((h) => ({ name: h.name, value: h.value.slice(0, 4000) }));
  const decode = (data) => {
    const b64 = String(data || '')
      .replace(/-/g, '+')
      .replace(/_/g, '/');
    return Buffer.from(b64, 'base64').toString('utf8');
  };
  let text = '';
  let html = '';
  const walk = (part, depth) => {
    if (!part || depth > 8) return;
    const type = String(part.mimeType || '').toLowerCase();
    const isAttachment = Boolean(part.filename) || (part.body && part.body.attachmentId);
    if (!isAttachment && part.body && part.body.data) {
      if (type === 'text/plain' && !text) text = decode(part.body.data);
      if (type === 'text/html' && !html) html = decode(part.body.data);
    }
    (Array.isArray(part.parts) ? part.parts : []).forEach((p) => walk(p, depth + 1));
  };
  walk(payload, 0);
  // One body is enough: RentFlow reads the text part when there is one.
  if (text.trim()) html = '';
  html = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(head|style|script)\b[\s\S]*?<\/\1>/gi, '')
    .replace(
      /\s(style|class|id|width|height|align|valign|bgcolor|cellpadding|cellspacing|border)="[^"]*"/gi,
      '',
    )
    .replace(/\s+/g, ' ');
  let bodyTruncated = false;
  if (text.length > maxText) {
    text = text.slice(0, maxText);
    bodyTruncated = true;
  }
  if (html.length > maxHtml) {
    html = html.slice(0, maxHtml);
    bodyTruncated = true;
  }
  const out = {
    gmailMessageId: String(m.id || ''),
    gmailThreadId: m.threadId ? String(m.threadId) : null,
    internalDate: String(m.internalDate || ''),
    headers,
    text: text || null,
    html: html || null,
    bodyTruncated,
  };
  for (let i = 0; i < 20 && JSON.stringify(out).length > maxJson; i += 1) {
    const key = out.html ? 'html' : 'text';
    if (!out[key]) break;
    out[key] = out[key].slice(0, Math.floor(out[key].length * 0.85));
    out.bodyTruncated = true;
  }
  return out;
}

/**
 * What to do with the Gmail message after RentFlow answered (S1 result):
 *   recorded (2xx)          → label "ingested" (never fetched again)
 *   rejected (4xx, final)   → label "attention" (a person looks; no endless retries)
 *   transient / conflict    → leave unlabelled: the next run retries (idempotent in RentFlow)
 */
export function gmailAfterIntake(result, settings) {
  const r = result || {};
  const s = settings || {};
  if (r.ok) return { modify: true, addLabelIds: [String(s.nayapay_ingested_label_id)] };
  // Only a refusal of the email itself is final. 401/403 are configuration problems: leave the
  // email for the next run once the credential is fixed.
  if (r.kind === 'rejected' && [400, 413, 422].indexOf(Number(r.status)) !== -1)
    return { modify: true, addLabelIds: [String(s.nayapay_attention_label_id)] };
  return { modify: false, addLabelIds: [] };
}
