/**
 * Phase 10D — local PRODUCTION-MODE startup, shutdown and recovery verification.
 * Development tool, not part of the application.
 *
 *   npm run build                                   (the SPA the API will serve)
 *   npm run verify:production -w backend -- --out <report.json>
 *
 * Everything is isolated and synthetic:
 *   - its own mongod processes (the binary mongodb-memory-server already
 *     downloaded) on 127.0.0.1 with temporary data folders: a single-node
 *     replica set it can stop and restart, plus a standalone server;
 *   - temporary upload folders; random secrets; capture-only notifications
 *     (nothing is sent anywhere), AI disabled;
 *   - the real server entry (src/server.js) started as child processes with
 *     NODE_ENV=production and PRODUCTION_LOCAL_VERIFICATION=true (loopback only).
 * It never touches backend/.env, the development database or any remote host.
 * Crash states are produced by fault injection (killing processes, an expired
 * claim lease, an elapsed hold): the application then recovers by itself.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MongoBinary } from 'mongodb-memory-server';
import mongoose from 'mongoose';

const { values } = parseArgs({ options: { out: { type: 'string' } } });
const BACKEND = fileURLToPath(new URL('..', import.meta.url));
const SERVER = path.join(BACKEND, 'src', 'server.js');
const PROVISION = path.join(BACKEND, 'scripts', 'provision-vendor.js');
const DIST = path.join(BACKEND, '..', 'frontend', 'dist');
const RS_PORT = 27141;
const STANDALONE_PORT = 27142;
const API_PORT = 5310;
const API2_PORT = 5311;
const DB = 'rentflow_prodcheck';
const ORIGIN = `http://localhost:${API_PORT}`;
const report = { startedAt: new Date().toISOString(), scenarios: [] };
const children = new Set();

function record(id, description, ok, details = {}) {
  report.scenarios.push({ id, description, ok, ...details });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${description}`);
}

// ---- processes ------------------------------------------------------------------
function launch(command, args, { env, ipc = false } = {}) {
  const child = spawn(command, args, {
    env,
    stdio: ipc ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'],
  });
  child.output = '';
  child.stdout.on('data', (d) => (child.output += d));
  child.stderr.on('data', (d) => (child.output += d));
  child.exited = new Promise((resolve) => child.on('exit', (code) => resolve(code)));
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

async function waitFor(check, { timeoutMs = 30_000, everyMs = 250 } = {}) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      const value = await check();
      if (value) return value;
    } catch {
      // not yet
    }
    await sleep(everyMs);
  }
  return null;
}

const mongodBinary = await MongoBinary.getPath();
function startMongod(dbPath, port, { replSet = true } = {}) {
  return launch(mongodBinary, [
    ...(replSet ? ['--replSet', 'rs0'] : []),
    '--dbpath',
    dbPath,
    '--port',
    String(port),
    '--bind_ip',
    '127.0.0.1',
  ]);
}
async function initiateReplicaSet(port) {
  const client = new mongoose.mongo.MongoClient(
    `mongodb://127.0.0.1:${port}/?directConnection=true`,
    {
      serverSelectionTimeoutMS: 2000,
    },
  );
  await waitFor(() => client.connect().then(() => true));
  const admin = client.db('admin');
  try {
    await admin.command({
      replSetInitiate: { _id: 'rs0', members: [{ _id: 0, host: `127.0.0.1:${port}` }] },
    });
  } catch (error) {
    if (error.codeName !== 'AlreadyInitialized') throw error;
  }
  await waitFor(async () => (await admin.command({ hello: 1 })).isWritablePrimary);
  await client.close();
}

const secrets = {
  JWT_SECRET: randomBytes(48).toString('base64url'),
  CSRF_SECRET: randomBytes(48).toString('base64url'),
};
const work = await mkdtemp(path.join(os.tmpdir(), 'rentflow-prodcheck-'));
const uploadDir = path.join(work, 'uploads');
const baseEnv = (overrides = {}) => ({
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  NODE_ENV: 'production',
  PRODUCTION_LOCAL_VERIFICATION: 'true',
  PORT: String(API_PORT),
  MONGODB_URI: `mongodb://127.0.0.1:${RS_PORT}/${DB}?replicaSet=rs0`,
  ...secrets,
  CLIENT_ORIGINS: ORIGIN,
  APP_BASE_URL: ORIGIN,
  TRUST_PROXY: 'loopback',
  DELIVERY_OWNER: 'express',
  EMAIL_PROVIDER: 'capture',
  WHATSAPP_PROVIDER: 'disabled',
  AI_PROVIDER: 'disabled',
  FRONTEND_DIST_DIR: DIST,
  UPLOAD_DIR: uploadDir,
  RESERVATION_SWEEP_SECONDS: '1',
  AUTOMATION_WORKER_SECONDS: '1',
  SHUTDOWN_TIMEOUT_MS: '8000',
  ...overrides,
});
const startServer = (overrides) =>
  launch(process.execPath, [SERVER], { env: baseEnv(overrides), ipc: true });

async function waitReady(port = API_PORT) {
  return waitFor(async () => (await fetch(`http://127.0.0.1:${port}/api/v1/health/ready`)).ok, {
    timeoutMs: 40_000,
  });
}
async function stopGracefully(child) {
  child.send('shutdown');
  return Promise.race([child.exited, sleep(15_000).then(() => 'timeout')]);
}

// ---- tiny HTTP client with a cookie jar (cookies are Secure; we send them by hand) ----
function browser(port = API_PORT) {
  const jar = new Map();
  const base = `http://127.0.0.1:${port}`;
  const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function call(method, url, { body, headers = {}, form } = {}) {
    let csrf = {};
    if (!['GET', 'HEAD'].includes(method)) {
      const res = await call('GET', '/api/v1/auth/csrf');
      csrf = { 'X-CSRF-Token': res.body.csrfToken };
    }
    const res = await fetch(base + url, {
      method,
      headers: {
        ...(jar.size && { Cookie: cookieHeader() }),
        ...(body && { 'Content-Type': 'application/json' }),
        ...csrf,
        ...headers,
      },
      body: form ?? (body ? JSON.stringify(body) : undefined),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const [name, ...rest] = pair.split('=');
      jar.set(name, rest.join('='));
    }
    const type = res.headers.get('content-type') ?? '';
    const parsed = type.includes('json') ? await res.json() : await res.text();
    return {
      status: res.status,
      headers: res.headers,
      body: parsed,
      setCookie: res.headers.getSetCookie(),
    };
  }
  return {
    jar,
    get: (url, opts) => call('GET', url, opts),
    post: (url, body, headers) => call('POST', url, { body, headers }),
    upload: (url, buffer, type) => {
      const form = new FormData();
      form.append('image', new Blob([buffer], { type }), 'photo.jpg');
      return call('POST', url, { form });
    },
  };
}

// ---- main -------------------------------------------------------------------------
const rsPath = path.join(work, 'rs');
const standalonePath = path.join(work, 'standalone');
await Promise.all(
  [rsPath, standalonePath].map((p) => import('node:fs/promises').then((fs) => fs.mkdir(p))),
);

let exitCode = 0;
try {
  if (!existsSync(path.join(DIST, 'index.html'))) throw new Error('Run `npm run build` first');

  // P1 — configuration failures exit clearly, before touching the database.
  {
    const cases = [
      ['P1a', 'no NODE_ENV', { NODE_ENV: '' }, /NODE_ENV is not set/],
      ['P1b', 'production without TRUST_PROXY', { TRUST_PROXY: '' }, /TRUST_PROXY/],
      ['P1c', 'production with a weak secret', { JWT_SECRET: 'x'.repeat(40) }, /JWT_SECRET/],
      // Batch F: sharp is now 0.35.6 (patched), so real (non-loopback) production passes the
      // dependency guard (DEP-10A-01) and stops only because no database is running yet. The
      // guard's refusal of an unpatched sharp is covered by tests/productionReadiness.test.js.
      [
        'P1d',
        'real (non-loopback) production: patched sharp passes the dependency guard, then the missing database stops it',
        {
          PRODUCTION_LOCAL_VERIFICATION: 'false',
          CLIENT_ORIGINS: 'https://rentals.rentflow-shop.app',
          APP_BASE_URL: 'https://rentals.rentflow-shop.app',
        },
        /Could not connect to MongoDB/,
        /DEP-10A-01|sharp/i,
      ],
    ];
    for (const [id, label, overrides, pattern, forbidden] of cases) {
      const child = launch(process.execPath, [SERVER], { env: baseEnv(overrides) });
      const code = await Promise.race([child.exited, sleep(15_000).then(() => 'timeout')]);
      const ok = code === 1 && pattern.test(child.output) && !forbidden?.test(child.output);
      record(id, `startup refused: ${label}`, ok, {
        exitCode: code,
        message: child.output.trim().split('\n').slice(0, 3).join(' | '),
      });
    }
  }

  // P2 — database unavailable at startup: clear exit, no hang.
  {
    const started = Date.now();
    const child = launch(process.execPath, [SERVER], {
      env: baseEnv({ MONGODB_URI: `mongodb://127.0.0.1:27149/${DB}?replicaSet=rs0` }),
    });
    const code = await Promise.race([child.exited, sleep(20_000).then(() => 'timeout')]);
    record(
      'P2',
      'database unavailable at startup: exits 1',
      code === 1 && /Could not connect to MongoDB/.test(child.output),
      {
        exitCode: code,
        seconds: Math.round((Date.now() - started) / 1000),
      },
    );
  }

  // P3 — standalone MongoDB (no transactions): production refuses to serve.
  {
    const mongod = startMongod(standalonePath, STANDALONE_PORT, { replSet: false });
    await sleep(1500);
    const child = launch(process.execPath, [SERVER], {
      env: baseEnv({ MONGODB_URI: `mongodb://127.0.0.1:${STANDALONE_PORT}/${DB}` }),
    });
    const code = await Promise.race([child.exited, sleep(30_000).then(() => 'timeout')]);
    record(
      'P3',
      'standalone MongoDB is never a silent substitute: exits 1',
      code === 1 && /transactions are unavailable/.test(child.output),
      { exitCode: code },
    );
    mongod.kill();
    await mongod.exited;
  }

  // Replica set for the remaining scenarios.
  let mongod = startMongod(rsPath, RS_PORT);
  await initiateReplicaSet(RS_PORT);

  // P4 — clean production startup serving SPA + API on one origin.
  let server = startServer();
  const ready = await waitReady();
  const health = await (await fetch(`http://127.0.0.1:${API_PORT}/api/v1/health`)).json();
  record(
    'P4',
    'clean production startup; ready; public health has no infrastructure detail',
    Boolean(ready) &&
      !/rentflow_prodcheck|27141|production|uptime/.test(JSON.stringify(health)) &&
      /mode=production/.test(server.output) &&
      /LOCAL-VERIFICATION/.test(server.output),
    {
      health,
      log: server.output.split('\n').filter((l) => /listening|WARNING/.test(l)),
    },
  );

  const anon = browser();
  const spa = await anon.get('/vendor/reservations', { headers: { Accept: 'text/html' } });
  const api404 = await anon.get('/api/v1/nope', { headers: { Accept: 'text/html' } });
  record(
    'P5',
    'same origin: client route refresh gets the SPA; unknown API path stays JSON 404',
    spa.status === 200 &&
      // TanStack Start prerendered shell (there is no static <div id="root"> any more).
      /<title>RentFlow<\/title>/.test(spa.body) &&
      /src="\/assets\/[\w.-]+\.js"|href="\/assets\/index-[\w-]+\.js"/.test(spa.body) &&
      api404.status === 404 &&
      typeof api404.body === 'object',
    {
      spaStatus: spa.status,
      apiStatus: api404.status,
    },
  );

  // Vendor through the production provisioning script; customer through the API.
  const vendorPassword = `vendor-${randomBytes(9).toString('base64url')}`;
  const provisioned = await new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [
        PROVISION,
        '--email',
        'owner@prodcheck.rentflow-shop.app',
        '--name',
        'Prod Check Owner',
        '--confirm-database',
        DB,
        '--password-stdin',
        '--audit-log',
        path.join(work, 'audit.log'),
      ],
      { env: baseEnv(), stdio: ['pipe', 'pipe', 'pipe'] },
    );
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => resolve({ code, out }));
    child.stdin.end(`${vendorPassword}\n`);
  });
  const vendor = browser();
  const vLogin = await vendor.post('/api/v1/auth/login', {
    email: 'owner@prodcheck.rentflow-shop.app',
    password: vendorPassword,
    portal: 'vendor',
  });
  const sessionCookie = vLogin.setCookie.find((c) => c.startsWith('__Host-rf_session='));
  record(
    'P6',
    'vendor provisioned by the operator script signs in with Secure __Host- cookies',
    provisioned.code === 0 &&
      vLogin.status === 200 &&
      /Secure/.test(sessionCookie ?? '') &&
      /HttpOnly/.test(sessionCookie ?? ''),
    {
      provisionExit: provisioned.code,
      loginStatus: vLogin.status,
    },
  );

  const customer = browser();
  await customer.post('/api/v1/auth/register', {
    fullName: 'Prod Check Customer',
    email: 'customer@prodcheck.rentflow-shop.app',
    password: 'customer pass 12345',
  });

  // Catalogue, a photo and a booking (holds a unit, creates outbox jobs).
  const { body: cat } = await vendor.post('/api/v1/vendor/categories', { name: 'Cameras' });
  const { body: eq } = await vendor.post('/api/v1/vendor/equipment', {
    name: 'Prod Check Camera',
    category: cat.category.id,
    pricing: { dailyRate: 5000, hourlyRate: 800, securityDeposit: 20000 },
  });
  await vendor.post(`/api/v1/vendor/equipment/${eq.equipment.id}/units`, { assetCode: 'PCK-1' });
  const sharp = (await import('sharp')).default;
  const photo = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#468' } })
    .jpeg()
    .toBuffer();
  const uploaded = await vendor.upload(
    `/api/v1/vendor/equipment/${eq.equipment.id}/images`,
    photo,
    'image/jpeg',
  );
  const imageUrl = uploaded.body.equipment?.images?.[0]?.url;
  const HOUR = 3600_000;
  const startAt = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR);
  const selection = {
    startAt: startAt.toISOString(),
    endAt: new Date(startAt.getTime() + 24 * HOUR).toISOString(),
    items: [{ equipment: eq.equipment.slug, quantity: 1 }],
    packages: [],
  };
  const quote = await customer.post('/api/v1/catalog/quotes', selection);
  const booked = await customer.post(
    '/api/v1/customer/reservations',
    { ...selection, quoteVersion: quote.body.quote?.quoteVersion },
    { 'Idempotency-Key': randomBytes(12).toString('hex') },
  );
  const reference = booked.body.reservation?.reference;
  const delivered = await waitFor(
    async () => {
      const res = await vendor.get('/api/v1/vendor/automation/jobs?status=delivered');
      if (res.status !== 200 || !reference) return null;
      return (
        res.body.items.find(
          (job) => job.reference === reference && !job.security && job.deliveryLabel === 'captured',
        ) ?? null
      );
    },
    { timeoutMs: 20_000 },
  );
  record(
    'P7',
    'workers run in production mode: booking → events → captured delivery',
    Boolean(reference) && Boolean(imageUrl) && Boolean(delivered),
    {
      reference,
      deliveredJob: delivered?.id ?? null,
    },
  );

  // P8 — database interruption: readiness 503 while away, recovery without restart.
  mongod.kill();
  await mongod.exited;
  const notReady = await waitFor(
    async () => {
      const res = await fetch(`http://127.0.0.1:${API_PORT}/api/v1/health/ready`);
      return res.status === 503 ? await res.json() : null;
    },
    { timeoutMs: 40_000 },
  );
  const liveWhileDown = (await fetch(`http://127.0.0.1:${API_PORT}/api/v1/health`)).status;
  mongod = startMongod(rsPath, RS_PORT);
  const backAgain = await waitReady();
  const afterOutage = await customer.get(`/api/v1/customer/reservations/${reference}`);
  record(
    'P8',
    'MongoDB interruption: readiness 503 + liveness 200 while down; recovers by itself',
    Boolean(notReady) && liveWhileDown === 200 && Boolean(backAgain) && afterOutage.status === 200,
    {
      readinessWhileDown: notReady,
      logLines: server.output.split('\n').filter((l) => /MongoDB connection/.test(l)),
    },
  );

  // P9 — graceful shutdown.
  const code = await stopGracefully(server);
  record(
    'P9',
    'graceful shutdown: HTTP closed, MongoDB closed, exit 0',
    code === 0 &&
      /HTTP server closed/.test(server.output) &&
      /MongoDB connection closed/.test(server.output),
    { exitCode: code },
  );

  // Fault injection while stopped: an elapsed hold, and a delivery claim abandoned mid-flight.
  const client = new mongoose.mongo.MongoClient(`mongodb://127.0.0.1:${RS_PORT}/?replicaSet=rs0`);
  await client.connect();
  const db = client.db(DB);
  await db
    .collection('reservations')
    .updateOne({ reference }, { $set: { holdExpiresAt: new Date(Date.now() - 60_000) } });
  // A delivered business notification is put back mid-flight as if its worker crashed BEFORE
  // the provider call (no pre-send checkpoint), so it is safe to redeliver. Account-security
  // jobs are excluded: their one-time challenge is already used, so they are (correctly)
  // suppressed rather than resent. A crash AFTER the provider call is never redelivered
  // automatically (`uncertain`); that path is covered by the worker and n8n test suites.
  if (!delivered) throw new Error('P10 requires a captured notification from the P7 booking.');
  const job = await db.collection('notificationjobs').findOne({
    _id: new mongoose.Types.ObjectId(delivered.id),
    status: 'delivered',
    origin: { $ne: 'security' },
  });
  if (!job) throw new Error('P10 could not find the captured booking notification after shutdown.');
  await db.collection('capturedmessages').deleteMany({ job: job._id });
  await db.collection('notificationjobs').updateOne(
    { _id: job._id },
    {
      $set: {
        status: 'processing',
        leaseUntil: new Date(Date.now() - 60_000),
        lockedBy: 'crashed-worker',
        claimToken: 'crashed',
        deliveredAt: null,
      },
      $unset: { [`attempts.${job.attemptCount - 1}.providerCalledAt`]: '' },
    },
  );

  // P10 — restart recovery: photo still served, session still valid, hold expired, job recovered once.
  server = startServer();
  await waitReady();
  const image = await fetch(`http://127.0.0.1:${API_PORT}${imageUrl}`);
  const me = await vendor.get('/api/v1/auth/me');
  const expired = await waitFor(
    async () => {
      const r = await db.collection('reservations').findOne({ reference });
      return r.status === 'expired' ? r : null;
    },
    { timeoutMs: 20_000 },
  );
  const recovered = await waitFor(
    async () => {
      const j = await db.collection('notificationjobs').findOne({ _id: job._id });
      return j.status === 'delivered' ? j : null;
    },
    // Recovery puts the job in `retry` with a 27–33 s backoff (30 s ± 10 %) before redelivery.
    { timeoutMs: 90_000 },
  );
  const copies = await db.collection('capturedmessages').countDocuments({ job: job._id });
  record(
    'P10',
    'restart: images persist, sessions survive, elapsed hold expires, abandoned delivery recovered exactly once',
    image.status === 200 &&
      me.status === 200 &&
      Boolean(expired) &&
      Boolean(recovered) &&
      copies === 1,
    {
      imageStatus: image.status,
      sessionStatus: me.status,
      holdStatus: expired?.status,
      recoveredJobAttempts: recovered?.attemptCount,
      capturedCopies: copies,
      ...(!recovered && {
        job: await db.collection('notificationjobs').findOne(
          { _id: job._id },
          {
            projection: {
              status: 1,
              channel: 1,
              owner: 1,
              origin: 1,
              lastError: 1,
              nextAttemptAt: 1,
              attempts: 1,
            },
          },
        ),
      }),
    },
  );

  // P11 — two instances (duplicate workers) on one database: each job delivered once.
  const second = startServer({
    PORT: String(API2_PORT),
    CLIENT_ORIGINS: `${ORIGIN},http://localhost:${API2_PORT}`,
  });
  await waitReady(API2_PORT);
  for (let i = 0; i < 3; i += 1) {
    const s = new Date(startAt.getTime() + (i + 2) * 48 * HOUR);
    const sel = {
      ...selection,
      startAt: s.toISOString(),
      endAt: new Date(s.getTime() + 24 * HOUR).toISOString(),
    };
    const q = await customer.post('/api/v1/catalog/quotes', sel);
    await customer.post(
      '/api/v1/customer/reservations',
      { ...sel, quoteVersion: q.body.quote?.quoteVersion },
      { 'Idempotency-Key': randomBytes(12).toString('hex') },
    );
  }
  await sleep(8000);
  const perJob = await db
    .collection('capturedmessages')
    .aggregate([{ $group: { _id: '$job', n: { $sum: 1 } } }, { $match: { n: { $gt: 1 } } }])
    .toArray();
  const jobs = await db.collection('notificationjobs').countDocuments({ status: 'delivered' });
  record(
    'P11',
    'two API processes (duplicate workers): every job delivered exactly once',
    perJob.length === 0 && jobs >= 4,
    { deliveredJobs: jobs, duplicates: perJob.length },
  );

  await client.close();
  await Promise.all([stopGracefully(second), stopGracefully(server)]);
  mongod.kill();
  await mongod.exited;
} catch (error) {
  console.error(error);
  report.error = String(error?.stack ?? error);
  exitCode = 1;
} finally {
  for (const child of children) child.kill();
  report.finishedAt = new Date().toISOString();
  report.passed = report.scenarios.filter((s) => s.ok).length;
  report.failed = report.scenarios.filter((s) => !s.ok).length;
  if (values.out) await writeFile(values.out, `${JSON.stringify(report, null, 2)}\n`);
  await rm(work, { recursive: true, force: true }).catch(() => {});
  console.log(`${report.passed} passed, ${report.failed} failed`);
  process.exit(exitCode || (report.failed ? 1 : 0));
}
