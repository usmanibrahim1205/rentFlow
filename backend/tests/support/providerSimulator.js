/**
 * CONTROLLED PROVIDER SIMULATOR — development and tests only (Phase 10B).
 *
 * A local HTTP server on 127.0.0.1 that stands in for Resend (`POST /emails`)
 * and WAHA (`POST /api/sendText`). It is NOT part of the application: nothing
 * under backend/src imports it, no API route exposes it, and the frontend build
 * never includes it. Nothing is ever sent anywhere: "accepted" only means this
 * simulator recorded the request. It never proves delivery to a person.
 *
 * Behaviour is scripted per request, in order:
 *
 *   sim.script('email', ['http503', 'accept'])      // first email 503, then accepted
 *   sim.script('whatsapp', ['acceptThenTerminate'])  // records acceptance, drops the socket
 *
 * Behaviours (the last one in a script repeats):
 *   accept                 201/200 with a message id
 *   http400 | http401 | http403 | http422 | http500 | http503
 *   http429                429 with `Retry-After: <retryAfterSeconds>`
 *   quotaExceeded          429 daily_quota_exceeded (with Retry-After)
 *   terminate              drops the connection BEFORE recording acceptance
 *   acceptThenTerminate    records acceptance, then drops the connection (uncertain)
 *   delay                  waits `delayMs`, then accepts (a slow but successful provider)
 *   acceptThenDelay        records acceptance, then waits `delayMs` (client times out first)
 *   invalidJson            200 with a body that is not JSON
 *   noId                   200 with a JSON body without an id
 *
 * Resend-style idempotency is emulated for email: the same Idempotency-Key with
 * the same body returns the ORIGINAL message id without "sending" again; with a
 * different body → 409 invalid_idempotent_request; while the first request with
 * a key is still in flight → 409 concurrent_idempotent_requests.
 *
 * Recorded per request (no message bodies, no credentials): sequence, channel,
 * path, behaviour, idempotency key, whether an Authorization / X-Api-Key header
 * was present, a SHA-256 hash of the recipient, the body's field names, the
 * accepted message id and whether it was a deduplicated replay.
 *
 * Control endpoints (for out-of-process callers such as an n8n run):
 *   GET  /__report        → { requests, sent: { email, whatsapp } }
 *   POST /__script        { channel, behaviours, retryAfterSeconds?, delayMs? }
 *   POST /__reset
 */
import { createHash, randomUUID } from 'node:crypto';
import http from 'node:http';

const hash = (value) =>
  createHash('sha256')
    .update(String(value ?? ''))
    .digest('hex');

export async function startProviderSimulator({
  port = 0,
  retryAfterSeconds = 7,
  delayMs = 800,
} = {}) {
  const scripts = { email: ['accept'], whatsapp: ['accept'] };
  const options = { retryAfterSeconds, delayMs };
  const requests = [];
  const sent = { email: 0, whatsapp: 0 };
  const idempotency = new Map(); // key → { bodyHash, id, inFlight }
  const sockets = new Set();

  const next = (channel) => {
    const list = scripts[channel];
    return list.length > 1 ? list.shift() : list[0];
  };

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', async () => {
      if (req.method === 'GET' && req.url === '/__report')
        return json(res, 200, { requests, sent });
      if (req.method === 'POST' && req.url === '/__reset') {
        requests.length = 0;
        sent.email = 0;
        sent.whatsapp = 0;
        idempotency.clear();
        scripts.email = ['accept'];
        scripts.whatsapp = ['accept'];
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && req.url === '/__script') {
        const body = JSON.parse(raw || '{}');
        scripts[body.channel] = [...body.behaviours];
        if (body.retryAfterSeconds) options.retryAfterSeconds = body.retryAfterSeconds;
        if (body.delayMs) options.delayMs = body.delayMs;
        return json(res, 200, { ok: true });
      }

      const channel =
        req.url === '/emails' ? 'email' : req.url === '/api/sendText' ? 'whatsapp' : null;
      if (!channel || req.method !== 'POST') return json(res, 404, { message: 'Not found' });

      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        body = null; // not JSON: recorded with no field names
      }
      const behaviour = next(channel);
      const key = req.headers['idempotency-key'] ?? null;
      const record = {
        seq: requests.length + 1,
        at: new Date().toISOString(),
        channel,
        path: req.url,
        behaviour,
        idempotencyKey: key,
        authorizationPresent: Boolean(req.headers.authorization),
        apiKeyPresent: Boolean(req.headers['x-api-key']),
        userAgent: req.headers['user-agent'] ?? null,
        recipientHash: hash(channel === 'email' ? body?.to?.[0] : body?.chatId),
        fields: body ? Object.keys(body).sort() : [],
        messageId: null,
        duplicate: false,
      };
      requests.push(record);

      // Resend-style idempotency (email only; WAHA has none).
      const bodyHash = hash(raw);
      if (channel === 'email' && key && idempotency.has(key)) {
        const seen = idempotency.get(key);
        if (seen.inFlight) {
          record.behaviour = 'concurrentIdempotentRequest';
          return json(res, 409, {
            name: 'concurrent_idempotent_requests',
            message: 'There is another request in progress with the same idempotency key.',
          });
        }
        if (seen.bodyHash !== bodyHash) {
          record.behaviour = 'invalidIdempotentRequest';
          return json(res, 409, {
            name: 'invalid_idempotent_request',
            message: 'The request body was modified and does not match the original request.',
          });
        }
        if (seen.id) {
          record.duplicate = true;
          record.messageId = seen.id;
          return json(res, 200, { id: seen.id });
        }
      }

      const accept = () => {
        const id = channel === 'email' ? randomUUID() : `true_${randomUUID()}@c.us`;
        sent[channel] += 1;
        record.messageId = id;
        if (channel === 'email' && key) idempotency.set(key, { bodyHash, id, inFlight: false });
        return id;
      };
      const respondAccepted = (id) =>
        channel === 'email'
          ? json(res, 200, { id })
          : json(res, 201, { id: { _serialized: id }, ack: 1 });
      const status = (code, name, message, headers) =>
        json(
          res,
          code,
          channel === 'email' ? { statusCode: code, name, message } : { message },
          headers,
        );

      switch (behaviour) {
        case 'accept':
          return respondAccepted(accept());
        case 'http400':
          return status(400, 'validation_error', 'Invalid `to` field');
        case 'http401':
          return status(401, 'validation_error', 'API key is invalid');
        case 'http403':
          return status(403, 'validation_error', 'The sending domain is not verified');
        case 'http422':
          return status(422, 'missing_required_field', 'Missing `subject`');
        case 'http429':
          return status(429, 'rate_limit_exceeded', 'Too many requests', {
            'Retry-After': String(options.retryAfterSeconds),
          });
        case 'quotaExceeded':
          return status(429, 'daily_quota_exceeded', 'Daily quota exceeded', {
            'Retry-After': String(options.retryAfterSeconds),
          });
        case 'http500':
          return status(500, 'application_error', 'Internal server error');
        case 'http503':
          return status(503, 'service_unavailable', 'Service unavailable');
        case 'terminate':
          return req.socket.destroy();
        case 'acceptThenTerminate':
          accept();
          return req.socket.destroy();
        case 'delay':
          await new Promise((resolve) => setTimeout(resolve, options.delayMs));
          return respondAccepted(accept());
        case 'acceptThenDelay': {
          const id = accept();
          // The original request is "in progress" until it answers.
          if (channel === 'email' && key) idempotency.get(key).inFlight = true;
          await new Promise((resolve) => setTimeout(resolve, options.delayMs));
          if (channel === 'email' && key) idempotency.get(key).inFlight = false;
          if (!res.writableEnded && !res.destroyed) respondAccepted(id);
          return undefined;
        }
        case 'invalidJson':
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end('<html>gateway page</html>');
        case 'noId':
          return json(res, 200, {});
        default:
          return json(res, 500, { message: `Unknown simulator behaviour ${behaviour}` });
      }
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  return {
    url,
    requests,
    sent,
    script(channel, behaviours, overrides = {}) {
      scripts[channel] = [...behaviours];
      Object.assign(options, overrides);
    },
    reset() {
      requests.length = 0;
      sent.email = 0;
      sent.whatsapp = 0;
      idempotency.clear();
      scripts.email = ['accept'];
      scripts.whatsapp = ['accept'];
    },
    requestsFor: (key) => requests.filter((r) => r.idempotencyKey === key),
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** A URL on 127.0.0.1 where nothing listens (connection refused). */
export async function closedPortUrl() {
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return `http://127.0.0.1:${port}`;
}
