/**
 * LOCAL VERIFICATION HARNESS for the n8n workflows (development only).
 *
 *   node integrations/n8n/local-verify/harness.mjs <state-file.json>
 *
 * Starts, on 127.0.0.1 only:
 *   - the real RentFlow API on a throwaway in-memory MongoDB replica set, with
 *     DELIVERY_OWNER=n8n and a random N8N_SERVICE_TOKEN (never a real database);
 *   - a MOCK provider server standing in for Resend (POST /emails) and WAHA
 *     (POST /api/sendText). Nothing is ever sent to a real provider;
 *   - seed data that gives each of the four workflows real work to do.
 * Writes {apiUrl, token, mockUrl} to <state-file.json> for the n8n run, and
 * serves GET <mockUrl>/__report with the resulting job states.
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import http from 'node:http';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../../backend/src/app.js';
import { connectDatabase } from '../../../backend/src/config/database.js';
import { loadEnv } from '../../../backend/src/config/env.js';
import {
  CapturedMessage,
  NotificationJob,
  WaitlistEntry,
} from '../../../backend/src/modules/automation/automation.models.js';
import { startAutomationWorker } from '../../../backend/src/modules/automation/runner.js';
import { Reservation } from '../../../backend/src/modules/reservations/reservation.model.js';
import { createUser } from '../../../backend/src/modules/users/users.service.js';

const stateFile = process.argv[2];
if (!stateFile) throw new Error('Usage: harness.mjs <state-file.json>');

const API_PORT = 5200;
const MOCK_PORT = 5201;
const HOUR = 60 * 60 * 1000;
const token = randomBytes(32).toString('base64url');

const replSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: 'wiredTiger' },
});
const uri = new URL(replSet.getUri());
uri.pathname = '/rentflow_n8n_verify';
const env = loadEnv({
  NODE_ENV: 'development',
  PORT: String(API_PORT),
  MONGODB_URI: uri.toString(),
  CLIENT_ORIGINS: 'http://127.0.0.1:5173',
  JWT_SECRET: randomBytes(32).toString('hex'),
  CSRF_SECRET: randomBytes(32).toString('hex'),
  API_RATE_LIMIT_MAX: '100000',
  REGISTER_RATE_LIMIT_MAX: '1000',
  LOGIN_RATE_LIMIT_MAX: '1000',
  EMAIL_PROVIDER: 'capture', // only used if Express delivered — it does not (owner n8n)
  WHATSAPP_PROVIDER: 'capture',
  DELIVERY_OWNER: 'n8n',
  N8N_SERVICE_TOKEN: token,
  AUTOMATION_WORKER_SECONDS: '1',
  APP_BASE_URL: 'http://127.0.0.1:5173',
});
await connectDatabase(env.MONGODB_URI);
const app = createApp(env);
await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

// ---- seed through the real API -----------------------------------------------------

function client() {
  const agent = request.agent(app);
  const csrf = async () => (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
  const send =
    (method) =>
    async (url, body, headers = {}) => {
      // Fetch the token BEFORE creating the request: the agent attaches its
      // cookies (including the CSRF nonce) when the request is created.
      const token = await csrf();
      return agent[method](`/api/v1${url}`)
        .set({ ...headers, 'X-CSRF-Token': token })
        .send(body);
    };
  return { get: (url) => agent.get(`/api/v1${url}`), post: send('post'), put: send('put') };
}
async function signIn(role, name) {
  const email = `${name.toLowerCase().replace(/\s/g, '.')}@verify.local`;
  await createUser({ email, fullName: name, password: 'local verify password' }, role);
  const api = client();
  const res = await api.post('/auth/login', {
    email,
    password: 'local verify password',
    portal: role,
  });
  if (res.status !== 200) throw new Error(`login ${res.status}`);
  return api;
}
const ok = async (pending, status = 200) => {
  const res = await pending;
  if (res.status !== status) throw new Error(`${res.req?.path}: ${res.status} ${res.text}`);
  return res.body;
};
const iso = (ms) => new Date(ms).toISOString();

const vendor = await signIn('vendor', 'Verify Vendor');
const alice = await signIn('customer', 'Alice Verify');
const bob = await signIn('customer', 'Bob Verify');
await ok(
  alice.put('/users/me/preferences', {
    phone: '03001234567',
    notificationPreferences: { whatsappOptIn: true },
  }),
);

const { category } = await ok(vendor.post('/vendor/categories', { name: 'Verify Cameras' }), 201);
async function equipment(name, code) {
  const { equipment: eq } = await ok(
    vendor.post('/vendor/equipment', {
      name,
      category: category.id,
      brand: 'Test',
      model: 'T1',
      description: 'Local verification equipment.',
      specifications: [],
      includedAccessories: [],
      pricing: { dailyRate: 5000, hourlyRate: 800, securityDeposit: 10000 },
    }),
    201,
  );
  await ok(vendor.post(`/vendor/equipment/${eq.id}/units`, { assetCode: code }), 201);
  return eq;
}
async function book(api, eq, startMs, endMs) {
  const selection = {
    startAt: iso(startMs),
    endAt: iso(endMs),
    items: [{ equipment: eq.slug, quantity: 1 }],
    packages: [],
  };
  const { quote } = await ok(api.post('/catalog/quotes', selection));
  const { reservation } = await ok(
    api.post(
      '/customer/reservations',
      { ...selection, quoteVersion: quote.quoteVersion },
      { 'Idempotency-Key': randomBytes(12).toString('hex') },
    ),
    201,
  );
  return {
    reservation,
    selection,
    doc: await Reservation.findOne({ reference: reservation.reference }),
  };
}

const base = Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR;
const cam1 = await equipment('Verify Camera One', 'VRF-CAM-1');
const cam2 = await equipment('Verify Camera Two', 'VRF-CAM-2');
const cam3 = await equipment('Verify Camera Three', 'VRF-CAM-3');

// Workflow 01: Alice's reservation → acknowledgement (email + WhatsApp), then confirmation.
const a = await book(alice, cam1, base, base + 24 * HOUR);
await ok(vendor.post(`/vendor/reservations/${a.doc._id}/confirm`, {}));

// Workflow 03: Bob waits for camera two; Alice's booking of it is rejected → availability.
const b = await book(alice, cam2, base + 48 * HOUR, base + 72 * HOUR);
await ok(bob.post('/customer/waitlist', b.selection), 201);
await ok(vendor.post(`/vendor/reservations/${b.doc._id}/reject`, { reason: 'Local verification' }));

// Workflow 02: a confirmed booking whose pickup is 23 h away (confirmed days ago).
const c = await book(alice, cam3, base, base + 24 * HOUR);
await ok(vendor.post(`/vendor/reservations/${c.doc._id}/confirm`, {}));
await Reservation.updateOne(
  { _id: c.doc._id },
  {
    $set: {
      startAt: new Date(Date.now() + 23 * HOUR),
      endAt: new Date(Date.now() + 40 * HOUR),
      'statusHistory.$[c].at': new Date(Date.now() - 72 * HOUR),
    },
  },
  { arrayFilters: [{ 'c.to': 'confirmed' }] },
);

// Workflow 04: one n8n job claimed by a "crashed" n8n run (expired lease) and one failed job.
const [abandoned, failed] = await NotificationJob.insertMany(
  ['abandoned', 'failed'].map((tag) => ({
    jobKey: `verify-${tag}`,
    template: 'reservation_confirmed',
    channel: 'email',
    recipient: a.doc.customer,
    reservation: a.doc._id,
    vars: {
      reference: a.doc.reference,
      startAt: a.doc.startAt,
      endAt: a.doc.endAt,
      equipment: '1 × Verify Camera One',
    },
    owner: 'n8n',
    status: tag === 'failed' ? 'failed' : 'processing',
    notBefore: new Date(),
    nextAttemptAt: new Date(),
    attemptCount: 1,
    attempts: [
      { number: 1, worker: 'n8n', owner: 'n8n', startedAt: new Date(Date.now() - 10 * 60_000) },
    ],
    leaseUntil: tag === 'failed' ? null : new Date(Date.now() - 60_000),
    claimToken: tag === 'failed' ? null : 'expired-claim-token-000000000000',
    lastError:
      tag === 'failed'
        ? { code: 'validation_error', message: 'seeded failure', retryable: false }
        : undefined,
    idempotencyKey: `verify-${tag}`,
  })),
);

// Events → jobs are planned by the normal worker (it never delivers: owner is n8n).
const stopWorker = startAutomationWorker({ env, providers: app.locals.providers });
const server = app.listen(API_PORT, '127.0.0.1');

// ---- mock providers (Resend + WAHA), localhost only ----------------------------------
const received = [];
let counter = 0;
const mock = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
  const reply = (status, json) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(json));
  };
  if (req.method === 'POST' && req.url === '/emails') {
    received.push({
      provider: 'resend-mock',
      to: body?.to,
      subject: body?.subject,
      hasHtml: Boolean(body?.html),
      hasText: Boolean(body?.text),
      idempotencyKey: req.headers['idempotency-key'] ?? null,
      authorized: req.headers.authorization === 'Bearer re_local_mock_key',
    });
    return reply(200, { id: `mock_email_${++counter}` });
  }
  if (req.method === 'POST' && req.url === '/api/sendText') {
    received.push({
      provider: 'waha-mock',
      chatId: body?.chatId,
      session: body?.session,
      textStart: String(body?.text ?? '').slice(0, 60),
      apiKeyPresent: req.headers['x-api-key'] === 'waha_local_mock_key',
    });
    return reply(201, { id: { _serialized: `true_${body?.chatId}_mock${++counter}` } });
  }
  if (req.method === 'GET' && req.url === '/__report') {
    const jobs = await NotificationJob.find(
      {},
      {
        template: 1,
        channel: 1,
        status: 1,
        owner: 1,
        provider: 1,
        mode: 1,
        providerMessageId: 1,
        attemptCount: 1,
        attempts: 1,
        jobKey: 1,
      },
    ).lean();
    const waitlist = await WaitlistEntry.find({}, { status: 1, notifyCount: 1 }).lean();
    return reply(200, {
      jobs: jobs.map((j) => ({
        template: j.template,
        channel: j.channel,
        status: j.status,
        owner: j.owner,
        provider: j.provider,
        mode: j.mode,
        providerMessageId: j.providerMessageId,
        attempts: j.attempts.map((x) => x.outcome),
        seeded: j.jobKey.startsWith('verify-') ? j.jobKey : null,
      })),
      providerRequests: received,
      expressCaptured: await CapturedMessage.countDocuments(),
      waitlist,
      seeded: { abandoned: String(abandoned._id), failed: String(failed._id) },
    });
  }
  return reply(404, { message: 'not found' });
});
mock.listen(MOCK_PORT, '127.0.0.1');

writeFileSync(
  stateFile,
  JSON.stringify({
    apiUrl: `http://127.0.0.1:${API_PORT}/api/v1`,
    token,
    mockUrl: `http://127.0.0.1:${MOCK_PORT}`,
  }),
);
console.log(`HARNESS READY api=127.0.0.1:${API_PORT} mock=127.0.0.1:${MOCK_PORT}`);

async function stop() {
  stopWorker();
  server.close();
  mock.close();
  await mongoose.disconnect();
  await replSet.stop();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
