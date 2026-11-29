/**
 * Phase 10A — local backend response-time and query-count measurement.
 *
 *   node scripts/api-perf.js [--runs 30] [--json]
 *
 * Starts its OWN throwaway in-memory MongoDB replica set (mongodb-memory-server,
 * a dev dependency) — it never connects to MONGODB_URI or any existing database.
 * Seeds a synthetic dataset through the real services/API, then measures
 * server-side latency (in-process supertest, no network) and the number of
 * MongoDB commands each endpoint issues, plus `explain` plans for the hot
 * queries. These are LOCAL measurements of server + database processing only:
 * they say nothing about network latency, browser loading or deployment capacity.
 */
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { disconnectDatabase } from '../src/config/database.js';
import { loadEnv } from '../src/config/env.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { createUser } from '../src/modules/users/users.service.js';

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '30' },
    json: { type: 'boolean', default: false },
    equipment: { type: 'string', default: '40' },
    reservations: { type: 'string', default: '200' },
  },
});
const RUNS = Number(values.runs);
const EQUIPMENT = Number(values.equipment);
const RESERVATIONS = Number(values.reservations);
const HOUR = 3600_000;

const replSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: 'wiredTiger' },
});
const uri = replSet.getUri('rentflow_perf');
const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-perf-'));
const env = loadEnv({
  NODE_ENV: 'test',
  MONGODB_URI: uri,
  JWT_SECRET: `perf-jwt-${randomUUID()}-${randomUUID()}`,
  CSRF_SECRET: `perf-csrf-${randomUUID()}-${randomUUID()}`,
  UPLOAD_DIR: uploadDir,
  REGISTER_RATE_LIMIT_MAX: '100000',
  LOGIN_RATE_LIMIT_MAX: '100000',
  EMAIL_PROVIDER: 'capture',
  AI_PROVIDER: 'disabled',
});
await mongoose.connect(uri, { monitorCommands: true });
const app = createApp(env);
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

// Count MongoDB commands per request.
let commands = 0;
mongoose.connection.getClient().on('commandStarted', (event) => {
  if (!['hello', 'isMaster', 'ping', 'endSessions'].includes(event.commandName)) commands += 1;
});

function client() {
  const agent = request.agent(app);
  const csrf = async () => (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
  // The token is fetched BEFORE the request is created (the agent attaches cookies at creation).
  const unsafe =
    (method) =>
    async (url, body, headers = {}) => {
      const token = await csrf();
      return agent[method](`/api/v1${url}`)
        .set({ ...headers, 'X-CSRF-Token': token })
        .send(body);
    };
  return { agent, get: (url) => agent.get(`/api/v1${url}`), post: unsafe('post') };
}
async function signIn(role) {
  const email = `${role}-${randomUUID().slice(0, 8)}@example.test`;
  await createUser({ email, fullName: `Perf ${role}`, password: 'perf password 1' }, role);
  const api = client();
  const res = await api.post('/auth/login', { email, password: 'perf password 1', portal: role });
  if (res.status !== 200) throw new Error(`login failed ${res.status}`);
  return api;
}
const must = async (pending, status) => {
  const res = await pending;
  if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

// ---- seed ----------------------------------------------------------------------------
const vendor = await signIn('vendor');
const customers = [];
for (let i = 0; i < 10; i += 1) customers.push(await signIn('customer'));
const categories = [];
for (let i = 0; i < 5; i += 1) {
  categories.push(
    (await must(vendor.post('/vendor/categories', { name: `Category ${i}` }), 201)).body.category,
  );
}
const equipment = [];
for (let i = 0; i < EQUIPMENT; i += 1) {
  const item = (
    await must(
      vendor.post('/vendor/equipment', {
        name: `Perf Camera ${i}`,
        category: categories[i % categories.length].id,
        brand: 'Brand',
        pricing: { dailyRate: 4000 + i, hourlyRate: 600, securityDeposit: 10000 },
      }),
      201,
    )
  ).body.equipment;
  for (let u = 0; u < 4; u += 1) {
    await must(
      vendor.post(`/vendor/equipment/${item.id}/units`, { assetCode: `P${i}-U${u}` }),
      201,
    );
  }
  equipment.push(item);
}
const base = Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR;
let created = 0;
for (let i = 0; created < RESERVATIONS && i < RESERVATIONS * 3; i += 1) {
  const item = equipment[i % equipment.length];
  const startAt = new Date(base + (i % 60) * 12 * HOUR).toISOString();
  const endAt = new Date(base + (i % 60) * 12 * HOUR + 10 * HOUR).toISOString();
  const body = { startAt, endAt, items: [{ equipment: item.slug, quantity: 1 }], packages: [] };
  const quoted = await vendor.post('/catalog/quotes', body);
  if (!quoted.body.quote?.available) continue;
  const customer = customers[i % customers.length];
  const res = await customer.post(
    '/customer/reservations',
    { ...body, quoteVersion: quoted.body.quote.quoteVersion },
    { 'Idempotency-Key': randomUUID() },
  );
  if (res.status === 201) {
    created += 1;
    if (created % 2 === 0) {
      const id = (await Reservation.findOne({ reference: res.body.reservation.reference }))._id;
      await vendor.post(`/vendor/reservations/${id}/confirm`, {});
    }
  }
}
const sample = await Reservation.findOne({}).lean();
const sampleCustomer = customers.find(() => true);
const owner = customers[customers.length - 1];

// ---- measure ------------------------------------------------------------------------------
const quoteBody = {
  startAt: new Date(base + 2 * HOUR).toISOString(),
  endAt: new Date(base + 30 * HOUR).toISOString(),
  items: equipment.slice(0, 5).map((e) => ({ equipment: e.slug, quantity: 1 })),
  packages: [],
};
const ownerRef = (await owner.get('/customer/reservations?limit=1')).body.items?.[0]?.reference;

const endpoints = [
  ['GET /auth/csrf (anonymous)', () => request(app).get('/api/v1/auth/csrf')],
  ['GET /auth/me (session restore)', () => sampleCustomer.get('/auth/me')],
  ['GET /notifications/unread-count', () => sampleCustomer.get('/notifications/unread-count')],
  ['GET /users/me/preferences', () => sampleCustomer.get('/users/me/preferences')],
  ['GET /catalog/categories', () => request(app).get('/api/v1/catalog/categories')],
  ['GET /catalog/equipment', () => request(app).get('/api/v1/catalog/equipment?limit=12')],
  [
    'GET /catalog/equipment/:slug',
    () => request(app).get(`/api/v1/catalog/equipment/${equipment[0].slug}`),
  ],
  ['POST /catalog/quotes (5 items)', () => vendor.post('/catalog/quotes', quoteBody)],
  ['GET /customer/reservations', () => owner.get('/customer/reservations?limit=10')],
  ...(ownerRef
    ? [
        [
          'GET /customer/reservations/:ref/charges',
          () => owner.get(`/customer/reservations/${ownerRef}/charges`),
        ],
      ]
    : []),
  ['GET /vendor/dashboard', () => vendor.get('/vendor/dashboard')],
  ['GET /vendor/reservations', () => vendor.get('/vendor/reservations?limit=20')],
  [
    'GET /vendor/reservations?search',
    () => vendor.get('/vendor/reservations?search=perf&limit=20'),
  ],
  ['GET /vendor/reservations/:id', () => vendor.get(`/vendor/reservations/${sample._id}`)],
  [
    'GET /vendor/reservations/:id/finance',
    () => vendor.get(`/vendor/reservations/${sample._id}/finance`),
  ],
  [
    'GET /vendor/calendar (14 d)',
    () =>
      vendor.get(
        `/vendor/calendar?equipment=${equipment[0].id}&from=${new Date(base).toISOString().slice(0, 10)}&days=14`,
      ),
  ],
  ['GET /vendor/equipment', () => vendor.get('/vendor/equipment?limit=20')],
  ['GET /vendor/inventory/summary', () => vendor.get('/vendor/inventory/summary')],
  ['GET /vendor/analytics/overview (30d)', () => vendor.get('/vendor/analytics/overview')],
  [
    'GET /vendor/analytics/utilization (90d)',
    () => vendor.get('/vendor/analytics/utilization?preset=90d'),
  ],
  ['GET /vendor/automation/status', () => vendor.get('/vendor/automation/status')],
];

const results = [];
for (const [name, call] of endpoints) {
  const first = await call(); // warm-up (also checks status)
  if (first.status >= 400)
    throw new Error(`${name} → ${first.status} ${JSON.stringify(first.body)}`);
  const times = [];
  let queryCount = 0;
  for (let i = 0; i < RUNS; i += 1) {
    commands = 0;
    const started = process.hrtime.bigint();
    const res = await call();
    times.push(Number(process.hrtime.bigint() - started) / 1e6);
    queryCount = commands;
    void res;
  }
  times.sort((a, b) => a - b);
  const bytes = (await call()).text?.length ?? 0;
  results.push({
    endpoint: name,
    medianMs: Math.round(times[Math.floor(times.length / 2)] * 10) / 10,
    p90Ms: Math.round(times[Math.floor(times.length * 0.9)] * 10) / 10,
    dbCommands: queryCount,
    responseBytes: bytes,
  });
}

// ---- query plans of hot queries ------------------------------------------------------------
const plan = async (label, query) => {
  const explained = await query.explain('executionStats');
  const stats = explained.executionStats;
  const stage = JSON.stringify(explained.queryPlanner.winningPlan);
  return {
    query: label,
    index: (stage.match(/"indexName":"([^"]+)"/g) ?? []).map((s) => s.slice(13, -1)),
    collectionScan: stage.includes('COLLSCAN'),
    keysExamined: stats.totalKeysExamined,
    docsExamined: stats.totalDocsExamined,
    returned: stats.nReturned,
  };
};
const now = new Date();
const plans = [
  await plan(
    'availability: units busy in period',
    Reservation.find({
      allocatedUnits: mongoose.trusted({ $in: sample.allocatedUnits }),
      startAt: mongoose.trusted({ $lt: new Date(base + 48 * HOUR) }),
      endAt: mongoose.trusted({ $gt: new Date(base) }),
      $or: [
        {
          status: mongoose.trusted({
            $in: [
              'confirmed',
              'preparing',
              'ready_for_pickup',
              'active',
              'overdue',
              'partially_returned',
            ],
          }),
        },
        { status: 'pending_confirmation', holdExpiresAt: mongoose.trusted({ $gt: now }) },
      ],
    }),
  ),
  await plan(
    'customer history',
    Reservation.find({ customer: sample.customer }).sort({ createdAt: -1, _id: -1 }).limit(10),
  ),
  await plan(
    'vendor list (status=all, sort start)',
    Reservation.find({}).sort({ startAt: 1, _id: 1 }).limit(20),
  ),
  await plan(
    'vendor search (regex)',
    Reservation.find({
      $or: [{ reference: /perf/i }, { 'customerSnapshot.fullName': /perf/i }],
    }).limit(20),
  ),
];

const report = {
  measuredAt: new Date().toISOString(),
  node: process.version,
  platform: `${os.type()} ${os.release()} ${os.cpus()[0]?.model}`,
  dataset: {
    equipment: EQUIPMENT,
    units: EQUIPMENT * 4,
    reservations: created,
    customers: customers.length,
  },
  runsPerEndpoint: RUNS,
  results,
  plans,
};
if (values.json) console.log(JSON.stringify(report, null, 2));
else {
  console.log(
    `Dataset: ${JSON.stringify(report.dataset)}; ${RUNS} runs per endpoint; ${report.platform}; Node ${process.version}`,
  );
  console.table(results);
  console.table(plans);
}

await disconnectDatabase();
await replSet.stop();
await rm(uploadDir, { recursive: true, force: true });
