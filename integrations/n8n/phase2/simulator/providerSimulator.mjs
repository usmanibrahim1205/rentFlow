/**
 * CONTROLLED PROVIDER SIMULATOR — automation Phase 2 (development and tests only).
 *
 * A local HTTP server bound to 127.0.0.1 that stands in for:
 *   Brevo   POST /v3/smtp/email, GET /v3/account
 *   WAHA    GET /api/sessions/:session, POST /api/sendText
 *
 * It never forwards anything: it has no outbound HTTP client at all. "Accepted"
 * only means this process recorded the request; it is never proof that a person
 * received a message. Recipients are recorded as SHA-256 hashes, never in clear;
 * message bodies, credentials and template parameters are not recorded.
 *
 * Behaviour is scripted per channel, consumed in order (the last one repeats):
 *
 *   Brevo (channel "email"):
 *     accept            201 { messageId }
 *     duplicate         400 { code: 'duplicate_parameter' }  (forced; also automatic, see below)
 *     auth401           401 { code: 'unauthorized' }
 *     invalidRecipient  400 { code: 'invalid_parameter' }
 *     rate429           429 + Retry-After
 *     http500 | http503 transient server failure
 *     timeoutBefore     holds the request open, never records acceptance (client times out)
 *     timeoutAfter      records acceptance, then holds the request open (client times out)
 *
 *   WAHA (channel "whatsapp"):
 *     accept            201 { id: { _serialized } }
 *     http400           permanent request failure
 *     rate429           429 + Retry-After
 *     notConnected      422 session not WORKING (certainly not sent)
 *     auth401           401
 *     timeoutAfter      records acceptance, then holds the request open (uncertain)
 *     holdNoAccept      holds the request open without accepting (crash before acceptance)
 *
 *   WAHA session state ("session"): WORKING | STOPPED | SCAN_QR_CODE | FAILED | STARTING.
 *   Brevo account ("brevoAccount"): ok | auth401 | http503.
 *
 *     ip401             401 naming an unauthorised IP (Phase 4)
 *     credits402        402 not_enough_credits (Phase 4)
 *     perm403           403 permission_denied (Phase 4)
 *
 * Brevo idempotency (Phase 2 contract, UNVERIFIED against a real account — Brevo documents
 * `IdempotencyKey` only as an example header): the key travels in the body's
 * `headers.IdempotencyKey` (Phase 2: `idempotencyKey`, still accepted); a repeat inside 30
 * minutes is refused with 400 `duplicate_parameter` and is not processed. The
 * simulator models exactly that, with a controllable clock (`/__clock`).
 *
 * Gmail (workflow 05, prepaid Phase 4): GET /gmail/v1/users/me/messages?q=, GET …/messages/:id,
 * POST …/messages/:id/modify. Messages are seeded with POST /__gmail {messages} (sanitised
 * fixtures only); the label query is modelled as "not yet labelled by a modify call".
 *
 * Control endpoints (harness only):
 *   GET  /__report   POST /__reset   POST /__script {channel, behaviours, retryAfterSeconds?}
 *   POST /__session {status}   POST /__clock {offsetMs}   POST /__session-delay {ms}
 */
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';

const hash = (value) =>
  createHash('sha256')
    .update(String(value ?? ''))
    .digest('hex')
    .slice(0, 16);
const BREVO_WINDOW_MS = 30 * 60_000;

/**
 * Milestone A: digests of every link and 6-digit number in a message, so a harness can prove that
 * a one-time link/code arrived intact without the simulator keeping any message text.
 */
const secretDigests = (text) => ({
  linkHashes: [...String(text ?? '').matchAll(/https?:\/\/[^\s"<>]+/g)].map((m) => hash(m[0])),
  codeHashes: [...String(text ?? '').matchAll(/\b\d{6}\b/g)].map((m) => hash(m[0])),
});

export async function startPhase2Simulator({
  port = 0,
  brevoKey = 'sim-brevo-key',
  wahaKey = 'sim-waha-key',
} = {}) {
  const state = {
    scripts: { email: ['accept'], whatsapp: ['accept'] },
    session: 'WORKING',
    brevoAccount: 'ok',
    retryAfterSeconds: 30,
    clockOffsetMs: 0,
    holdSession: false,
    sessionDelayMs: 0,
    sessionChecks: 0,
  };
  const requests = [];
  const accepted = { email: 0, whatsapp: 0 };
  const keys = new Map(); // brevo idempotency key → { at, messageId }
  const held = new Set();
  const now = () => Date.now() + state.clockOffsetMs;

  const next = (channel) => {
    const list = state.scripts[channel];
    return list.length > 1 ? list.shift() : list[0];
  };
  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };
  const hold = (res) => {
    held.add(res);
    res.on('close', () => held.delete(res));
  };

  function brevoSend(req, res, body) {
    const behaviour = next('email');
    const key = body?.headers?.IdempotencyKey ?? body?.headers?.idempotencyKey ?? null;
    const record = {
      seq: requests.length + 1,
      at: new Date(now()).toISOString(),
      provider: 'brevo',
      behaviour,
      idempotencyKey: key,
      apiKeyPresent: Boolean(req.headers['api-key']),
      recipientHash: hash(body?.to?.[0]?.email),
      templateId: body?.templateId ?? null,
      // Phase 4: rendered content (lengths/hashes only — the simulator keeps no message text).
      subjectHash: body?.subject ? hash(body.subject) : null,
      htmlBytes: typeof body?.htmlContent === 'string' ? body.htmlContent.length : 0,
      textBytes: typeof body?.textContent === 'string' ? body.textContent.length : 0,
      senderHash: hash(body?.sender?.email),
      ...secretDigests(body?.textContent),
      tags: Array.isArray(body?.tags) ? body.tags : [],
      correlation: body?.headers?.['X-Mailin-custom'] ?? null,
      fields: body ? Object.keys(body).sort() : [],
      messageId: null,
      accepted: false,
    };
    requests.push(record);
    if (req.headers['api-key'] !== brevoKey || behaviour === 'auth401') {
      record.behaviour = 'auth401';
      return json(res, 401, { code: 'unauthorized', message: 'Key not found' });
    }
    const seen = key && keys.get(key);
    if (behaviour === 'duplicate' || (seen && now() - seen.at < BREVO_WINDOW_MS)) {
      record.behaviour = 'duplicate';
      return json(res, 400, {
        code: 'duplicate_parameter',
        message: 'A request with this idempotency key was already processed',
      });
    }
    const accept = () => {
      const messageId = `<${randomUUID()}@smtp-relay.sim.invalid>`;
      record.messageId = messageId;
      record.accepted = true;
      accepted.email += 1;
      if (key) keys.set(key, { at: now(), messageId });
      return messageId;
    };
    switch (behaviour) {
      case 'accept':
        return json(res, 201, { messageId: accept() });
      case 'ip401':
        return json(res, 401, {
          code: 'unauthorized',
          message: 'We have detected you are using an unrecognised IP address 203.0.113.9.',
        });
      case 'credits402':
        return json(res, 402, { code: 'not_enough_credits', message: 'Not enough credits' });
      case 'perm403':
        return json(res, 403, { code: 'permission_denied', message: 'Permission denied' });
      case 'invalidRecipient':
        return json(res, 400, { code: 'invalid_parameter', message: 'email is not valid in to' });
      case 'rate429':
        return json(
          res,
          429,
          { code: 'too_many_requests', message: 'Rate limit' },
          {
            'Retry-After': String(state.retryAfterSeconds),
            'x-sib-ratelimit-limit': '1000',
            'x-sib-ratelimit-remaining': '0',
            'x-sib-ratelimit-reset': String(state.retryAfterSeconds),
          },
        );
      case 'http500':
        return json(res, 500, { code: 'internal_error', message: 'Internal error' });
      case 'http503':
        return json(res, 503, { code: 'service_unavailable', message: 'Unavailable' });
      case 'timeoutBefore':
        return hold(res);
      case 'timeoutAfter':
        accept();
        return hold(res);
      default:
        return json(res, 500, { code: 'unknown_behaviour' });
    }
  }

  function wahaSend(req, res, body) {
    const behaviour = state.session === 'WORKING' ? next('whatsapp') : 'notConnected';
    const record = {
      seq: requests.length + 1,
      at: new Date(now()).toISOString(),
      provider: 'waha',
      behaviour,
      apiKeyPresent: Boolean(req.headers['x-api-key']),
      recipientHash: hash(body?.chatId),
      session: body?.session ?? null,
      ...secretDigests(body?.text),
      fields: body ? Object.keys(body).sort() : [],
      messageId: null,
      accepted: false,
    };
    requests.push(record);
    if (req.headers['x-api-key'] !== wahaKey || behaviour === 'auth401') {
      record.behaviour = 'auth401';
      return json(res, 401, { message: 'Unauthorized' });
    }
    const accept = () => {
      const id = `true_${hash(body?.chatId)}@c.us_${randomUUID().slice(0, 12).toUpperCase()}`;
      record.messageId = id;
      record.accepted = true;
      accepted.whatsapp += 1;
      return id;
    };
    switch (behaviour) {
      case 'accept':
        return json(res, 201, { id: { _serialized: accept() }, ack: 1 });
      case 'http400':
        return json(res, 400, { message: 'chatId is invalid' });
      case 'rate429':
        return json(
          res,
          429,
          { message: 'Too many requests' },
          { 'Retry-After': String(state.retryAfterSeconds) },
        );
      case 'notConnected':
        return json(res, 422, {
          message: `Session status is not as expected. Status: ${state.session}`,
          status: state.session,
        });
      case 'timeoutAfter':
        accept();
        return hold(res);
      case 'holdNoAccept': // crash test: request received, never processed (not sent)
        return hold(res);
      default:
        return json(res, 500, { message: 'unknown behaviour' });
    }
  }

  const gmail = { messages: [], labels: new Map() };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }
      const url = new URL(req.url, 'http://sim');
      const route = `${req.method} ${url.pathname}`;
      // ---- control ----
      if (route === 'GET /__report') return json(res, 200, { requests, accepted, state });
      if (route === 'POST /__reset') {
        requests.length = 0;
        accepted.email = 0;
        accepted.whatsapp = 0;
        keys.clear();
        Object.assign(state, {
          scripts: { email: ['accept'], whatsapp: ['accept'] },
          session: 'WORKING',
          brevoAccount: 'ok',
          retryAfterSeconds: 30,
          clockOffsetMs: 0,
          holdSession: false,
          sessionDelayMs: 0,
          sessionChecks: 0,
        });
        return json(res, 200, { ok: true });
      }
      if (route === 'POST /__script') {
        state.scripts[body.channel] = [...body.behaviours];
        if (body.retryAfterSeconds) state.retryAfterSeconds = body.retryAfterSeconds;
        return json(res, 200, { ok: true });
      }
      if (route === 'POST /__session') {
        state.session = body.status;
        return json(res, 200, { ok: true });
      }
      if (route === 'POST /__brevo-account') {
        state.brevoAccount = body.status;
        return json(res, 200, { ok: true });
      }
      if (route === 'POST /__hold-session') {
        state.holdSession = Boolean(body.hold);
        return json(res, 200, { ok: true });
      }
      if (route === 'POST /__session-delay') {
        // Phase 2B: answer session checks late (a slow workflow step, not a failure).
        state.sessionDelayMs = Math.max(0, Number(body.ms) || 0);
        return json(res, 200, { ok: true });
      }
      if (route === 'POST /__clock') {
        state.clockOffsetMs = Number(body.offsetMs) || 0;
        return json(res, 200, { ok: true });
      }
      // ---- Brevo ----
      if (route === 'POST /v3/smtp/email') return brevoSend(req, res, body);
      if (route === 'GET /v3/account') {
        if (req.headers['api-key'] !== brevoKey || state.brevoAccount === 'auth401')
          return json(res, 401, { code: 'unauthorized', message: 'Key not found' });
        if (state.brevoAccount === 'http503')
          return json(res, 503, { code: 'service_unavailable' });
        return json(res, 200, {
          plan: [{ type: 'free', credits: 300 - accepted.email, creditsType: 'sendLimit' }],
        });
      }
      // ---- Gmail (workflow 05) ----
      if (route === 'POST /__gmail') {
        gmail.messages = Array.isArray(body?.messages) ? body.messages : [];
        gmail.labels.clear();
        return json(res, 200, { ok: true });
      }
      if (url.pathname.startsWith('/gmail/v1/users/me/messages')) {
        if (!/^Bearer \S+/.test(req.headers.authorization ?? ''))
          return json(res, 401, { error: { code: 401, message: 'Unauthenticated' } });
        requests.push({ channel: 'gmail', route, at: Date.now() });
        const one = url.pathname.match(/^\/gmail\/v1\/users\/me\/messages\/([\w-]+)(\/modify)?$/);
        if (route === 'GET /gmail/v1/users/me/messages') {
          const open = gmail.messages.filter((m) => !gmail.labels.has(m.id));
          return json(
            res,
            200,
            open.length ? { messages: open.map(({ id, threadId }) => ({ id, threadId })) } : {},
          );
        }
        const message = one && gmail.messages.find((m) => m.id === one[1]);
        if (!message) return json(res, 404, { error: { code: 404, message: 'Not Found' } });
        if (req.method === 'GET' && !one[2]) return json(res, 200, message);
        if (req.method === 'POST' && one[2]) {
          gmail.labels.set(message.id, body?.addLabelIds ?? []);
          return json(res, 200, { id: message.id, labelIds: body?.addLabelIds ?? [] });
        }
      }
      // ---- WAHA ----
      const session = url.pathname.match(/^\/api\/sessions\/([\w-]+)$/);
      if (req.method === 'GET' && session) {
        if (req.headers['x-api-key'] !== wahaKey)
          return json(res, 401, { message: 'Unauthorized' });
        state.sessionChecks += 1;
        if (state.holdSession) return hold(res); // crash test: n8n stopped before its checkpoint
        const answer = () => json(res, 200, { name: session[1], status: state.session });
        if (state.sessionDelayMs > 0) return void setTimeout(answer, state.sessionDelayMs);
        return answer();
      }
      if (route === 'POST /api/sendText') return wahaSend(req, res, body);
      return json(res, 404, { message: 'Not found' });
    });
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    requests,
    accepted,
    state,
    gmail,
    close: () =>
      new Promise((resolve) => {
        for (const res of held) res.destroy();
        server.closeAllConnections?.();
        server.close(resolve);
      }),
  };
}
