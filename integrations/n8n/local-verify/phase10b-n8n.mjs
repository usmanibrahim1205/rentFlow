/**
 * Phase 10B — REAL n8n workflow execution against the RentFlow API and the
 * local provider SIMULATOR (development only; nothing reaches a real provider).
 *
 *   node integrations/n8n/local-verify/phase10b-n8n.mjs <path-to-n8n-runtime> <out.json>
 *
 * <path-to-n8n-runtime> is a folder where `npm install n8n@2.49.6 --ignore-scripts`
 * was run (outside this repository). The script:
 *   - starts the real API on an in-memory MongoDB with DELIVERY_OWNER=n8n and a
 *     random service token (127.0.0.1 only);
 *   - starts the provider simulator (Resend /emails, WAHA /api/sendText);
 *   - imports the four committed workflows into an ISOLATED n8n user folder and
 *     runs them with the n8n CLI (`n8n execute --id`), i.e. the n8n engine itself;
 *   - after each scenario records the job states (MongoDB) and the simulator's
 *     request log, and writes everything to <out.json>.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../../backend/src/app.js';
import { connectDatabase, disconnectDatabase } from '../../../backend/src/config/database.js';
import { loadEnv } from '../../../backend/src/config/env.js';
import {
  NotificationJob,
  WaitlistEntry,
} from '../../../backend/src/modules/automation/automation.models.js';
import { signIntegrationRequest } from '../../../backend/src/modules/automation/integrations.routes.js';
import { claimJob, processEvents } from '../../../backend/src/modules/automation/worker.js';
import { Reservation } from '../../../backend/src/modules/reservations/reservation.model.js';
import { createUser } from '../../../backend/src/modules/users/users.service.js';
import { startProviderSimulator } from '../../../backend/tests/support/providerSimulator.js';

const [, , runtimeDir, outFile] = process.argv;
if (!runtimeDir || !outFile)
  throw new Error('Usage: phase10b-n8n.mjs <n8n-runtime-dir> <out.json>');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOWS = path.join(HERE, '..', 'workflows');
const N8N_BIN = path.join(runtimeDir, 'node_modules', 'n8n', 'bin', 'n8n');
const API_PORT = 5240;
const HOUR = 3600_000;
const token = randomBytes(32).toString('base64url');
const report = { startedAt: new Date().toISOString(), n8nVersion: null, scenarios: [] };

// ---- RentFlow API (n8n owns external delivery) -------------------------------------
const replSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: 'wiredTiger' },
});
const uri = new URL(replSet.getUri());
uri.pathname = '/rentflow_phase10b_n8n';
const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-n8n-10b-'));
const sim = await startProviderSimulator({ retryAfterSeconds: 600 });
const env = loadEnv({
  NODE_ENV: 'development',
  PORT: String(API_PORT),
  MONGODB_URI: uri.toString(),
  CLIENT_ORIGINS: 'http://127.0.0.1:5173',
  JWT_SECRET: randomBytes(32).toString('hex'),
  CSRF_SECRET: randomBytes(32).toString('hex'),
  API_RATE_LIMIT_MAX: '100000',
  UPLOAD_DIR: uploadDir,
  EMAIL_PROVIDER: 'capture', // never used: DELIVERY_OWNER=n8n
  WHATSAPP_PROVIDER: 'capture',
  DELIVERY_OWNER: 'n8n',
  N8N_SERVICE_TOKEN: token,
  APP_BASE_URL: 'http://127.0.0.1:5173',
});
await connectDatabase(env.MONGODB_URI);
const app = createApp(env);
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
const server = app.listen(API_PORT, '127.0.0.1');
const API = `http://127.0.0.1:${API_PORT}/api/v1`;

function client() {
  const agent = request.agent(app);
  const csrf = async () => (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
  const send =
    (method) =>
    async (url, body, headers = {}) => {
      const t = await csrf();
      return agent[method](`/api/v1${url}`)
        .set({ ...headers, 'X-CSRF-Token': t })
        .send(body);
    };
  return { get: (url) => agent.get(`/api/v1${url}`), post: send('post'), put: send('put') };
}
const must = async (pending, status) => {
  const res = await pending;
  if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

await createUser(
  { email: 'staff@n8n.example.test', fullName: 'Shop Staff', password: 'n8n staff password' },
  'vendor',
);
const vendor = client();
await must(
  vendor.post('/auth/login', {
    email: 'staff@n8n.example.test',
    password: 'n8n staff password',
    portal: 'vendor',
  }),
  200,
);
const customer = client();
await must(
  customer.post('/auth/register', {
    fullName: 'Bilal Ahmed',
    email: 'bilal@n8n.example.test',
    password: 'n8n customer password',
  }),
  201,
);
await must(
  customer.put('/users/me/preferences', {
    phone: '+923001234567',
    notificationPreferences: { whatsappOptIn: true },
  }),
  200,
);
const other = client();
await must(
  other.post('/auth/register', {
    fullName: 'Sana Iqbal',
    email: 'sana@n8n.example.test',
    password: 'n8n customer password',
  }),
  201,
);
const category = (await must(vendor.post('/vendor/categories', { name: 'Lighting' }), 201)).body
  .category;
let n = 0;
async function equipment() {
  n += 1;
  const eq = (
    await must(
      vendor.post('/vendor/equipment', {
        name: `LED panel ${n}`,
        category: category.id,
        pricing: { dailyRate: 3000, hourlyRate: 500, securityDeposit: 5000 },
      }),
      201,
    )
  ).body.equipment;
  await must(vendor.post(`/vendor/equipment/${eq.id}/units`, { assetCode: `LED-10B-${n}` }), 201);
  return eq;
}
async function book(api, eq, startAt, hours = 6) {
  const body = {
    startAt: new Date(startAt).toISOString(),
    endAt: new Date(startAt + hours * HOUR).toISOString(),
    items: [{ equipment: eq.slug, quantity: 1 }],
    packages: [],
  };
  const quote = await must(api.post('/catalog/quotes', body), 200);
  const res = await must(
    api.post(
      '/customer/reservations',
      { ...body, quoteVersion: quote.body.quote.quoteVersion },
      { 'Idempotency-Key': `n8n-10b-${randomBytes(8).toString('hex')}` },
    ),
    201,
  );
  return Reservation.findOne({ reference: res.body.reservation.reference });
}
const base = Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR;

// ---- n8n (isolated user folder; the four committed workflows) -----------------------
const userFolder = await mkdtemp(path.join(os.tmpdir(), 'rentflow-n8n-home-'));
const ids = {};
const importDir = path.join(userFolder, 'import');
mkdirSync(importDir, { recursive: true });
const n8nEnv = (overrides = {}) => ({
  ...process.env,
  N8N_USER_FOLDER: userFolder,
  N8N_ENCRYPTION_KEY: randomBytes(24).toString('hex'),
  N8N_DIAGNOSTICS_ENABLED: 'false',
  N8N_PERSONALIZATION_ENABLED: 'false',
  N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  NODE_FUNCTION_ALLOW_BUILTIN: 'crypto',
  N8N_BLOCK_ENV_ACCESS_IN_NODE: 'false',
  GENERIC_TIMEZONE: 'Asia/Karachi',
  RENTFLOW_API_URL: API,
  RENTFLOW_SERVICE_TOKEN: token,
  RESEND_API_URL: sim.url, // the simulator, not api.resend.com
  RESEND_API_KEY: 're_simulated_n8n_key_not_real',
  EMAIL_FROM: 'RentFlow <notifications@example.test>',
  WAHA_BASE_URL: sim.url,
  WAHA_SESSION: 'default',
  WAHA_API_KEY: 'simulated-waha-key',
  RENTFLOW_DELIVERY_ENVIRONMENT: 'mock',
  ...overrides,
});
let encryptionKey = null;
function n8n(args, overrides = {}) {
  encryptionKey ??= randomBytes(24).toString('hex');
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [N8N_BIN, ...args], {
      env: { ...n8nEnv(overrides), N8N_ENCRYPTION_KEY: encryptionKey },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => resolve({ code, out }));
  });
}

report.n8nVersion = (await n8n(['--version'])).out.trim().split('\n').at(-1);
for (const [i, file] of [
  '01-lifecycle-notifications.json',
  '02-scheduled-reminders.json',
  '03-waitlist-availability.json',
  '04-delivery-failures.json',
].entries()) {
  const workflow = JSON.parse(readFileSync(path.join(WORKFLOWS, file), 'utf8'));
  workflow.id = `rentflow10b000${i + 1}`.padEnd(16, 'x');
  ids[file.slice(0, 2)] = workflow.id;
  const target = path.join(importDir, file);
  writeFileSync(target, JSON.stringify(workflow));
  const imported = await n8n(['import:workflow', `--input=${target}`]);
  report.scenarios.push({
    id: `IMPORT-${file.slice(0, 2)}`,
    workflow: workflow.name,
    importExit: imported.code,
    ok: imported.code === 0,
  });
}
const execute = (key, overrides) => n8n(['execute', `--id=${ids[key]}`], overrides);

const jobState = async (filter) =>
  (await NotificationJob.find(filter).sort({ createdAt: 1 }).lean()).map((j) => ({
    job: String(j._id),
    event: String(j.event),
    template: j.template,
    channel: j.channel,
    status: j.status,
    attemptCount: j.attemptCount,
    mechanism: j.mechanism,
    environment: j.environment,
    provider: j.provider,
    lastError: j.lastError?.code ?? null,
    nextAttemptInSeconds:
      j.status === 'retry' ? Math.round((j.nextAttemptAt - Date.now()) / 1000) : null,
    idempotencyKey: j.idempotencyKey,
  }));
const simDelta = (from) =>
  sim.requests.slice(from).map((r) => ({
    channel: r.channel,
    behaviour: r.behaviour,
    duplicate: r.duplicate,
    idempotencyKey: r.idempotencyKey,
    authorizationPresent: r.authorizationPresent,
    apiKeyPresent: r.apiKeyPresent,
  }));
async function scenario(id, description, setup, workflowKey, check, overrides) {
  const start = sim.requests.length;
  const filter = await setup();
  const run = await execute(workflowKey, overrides);
  const jobs = await jobState(filter);
  const requests = simDelta(start);
  const verdict = await check({ jobs, requests, run });
  report.scenarios.push({
    id,
    description,
    workflow: workflowKey,
    n8nExit: run.code,
    n8nSaysSuccess: /Execution was successful/i.test(run.out),
    jobs,
    simulatorRequests: requests,
    ok: verdict === true,
    ...(verdict !== true && { problem: verdict, n8nOutputTail: run.out.slice(-1500) }),
  });
  console.log(
    `${verdict === true ? 'PASS' : 'FAIL'} ${id} ${description}${verdict === true ? '' : ` — ${verdict}`}`,
  );
}

// N1 — successful acceptance through n8n (reservation request → email + WhatsApp)
let r1;
await scenario(
  'N1',
  'reservation request delivered by n8n to the simulated providers',
  async () => {
    sim.script('email', ['accept']);
    sim.script('whatsapp', ['accept']);
    r1 = await book(customer, await equipment(), base);
    await processEvents({ env });
    return { reservation: r1._id };
  },
  '01',
  ({ jobs, requests }) => {
    const ok =
      jobs.length === 2 &&
      jobs.every(
        (j) => j.status === 'delivered' && j.mechanism === 'n8n' && j.environment === 'mock',
      ) &&
      requests.length === 2 &&
      requests.find((r) => r.channel === 'email')?.idempotencyKey ===
        jobs.find((j) => j.channel === 'email').idempotencyKey &&
      requests.every((r) => r.authorizationPresent || r.apiKeyPresent);
    return ok || 'expected 2 delivered jobs labelled n8n/mock and 2 provider requests';
  },
);

// N2 — temporary failure + rate limit with Retry-After, and a permanent rejection
await scenario(
  'N2',
  'email 503 → retry; WhatsApp 429 Retry-After 600 → retry ≥ 600 s',
  async () => {
    sim.script('email', ['http503']);
    sim.script('whatsapp', ['http429']);
    const r = await book(customer, await equipment(), base + 30 * HOUR);
    await processEvents({ env });
    return { reservation: r._id };
  },
  '01',
  ({ jobs }) => {
    const mail = jobs.find((j) => j.channel === 'email');
    const wa = jobs.find((j) => j.channel === 'whatsapp');
    return (
      (mail.status === 'retry' &&
        mail.lastError === 'service_unavailable' &&
        wa.status === 'retry' &&
        wa.nextAttemptInSeconds >= 590) ||
      `got ${JSON.stringify(jobs.map((j) => [j.status, j.lastError, j.nextAttemptInSeconds]))}`
    );
  },
);
await scenario(
  'N3',
  'email 401 → failed, not retried',
  async () => {
    sim.script('email', ['http401']);
    sim.script('whatsapp', ['accept']);
    const r = await book(customer, await equipment(), base + 60 * HOUR);
    await processEvents({ env });
    return { reservation: r._id, channel: 'email' };
  },
  '01',
  ({ jobs, requests }) =>
    (jobs[0].status === 'failed' &&
      jobs[0].attemptCount === 1 &&
      requests.filter((q) => q.channel === 'email').length === 1) ||
    `got ${JSON.stringify(jobs)}`,
);

// N4 — uncertain: provider accepted, response lost
await scenario(
  'N4',
  'WhatsApp accepted then connection dropped → uncertain; email same → retryable',
  async () => {
    sim.script('email', ['acceptThenTerminate']);
    sim.script('whatsapp', ['acceptThenTerminate']);
    const r = await book(customer, await equipment(), base + 90 * HOUR);
    await processEvents({ env });
    return { reservation: r._id };
  },
  '01',
  ({ jobs }) => {
    const mail = jobs.find((j) => j.channel === 'email');
    const wa = jobs.find((j) => j.channel === 'whatsapp');
    return (
      (wa.status === 'uncertain' && mail.status === 'retry') ||
      `got ${JSON.stringify(jobs.map((j) => [j.channel, j.status, j.lastError]))}`
    );
  },
);

// N5 — two n8n executions at the same time over the same pending jobs
{
  sim.script('email', ['accept']);
  sim.script('whatsapp', ['accept']);
  const rs = [];
  for (let i = 0; i < 3; i += 1)
    rs.push(await book(customer, await equipment(), base + (120 + i * 30) * HOUR));
  await processEvents({ env });
  const start = sim.requests.length;
  const runs = await Promise.all([execute('01'), execute('01')]);
  const jobs = await jobState({ reservation: mongoose.trusted({ $in: rs.map((r) => r._id) }) });
  const requests = simDelta(start);
  const ok =
    jobs.length === 6 &&
    jobs.every((j) => j.status === 'delivered' && j.attemptCount === 1) &&
    requests.length === 6;
  report.scenarios.push({
    id: 'N5',
    description: 'two concurrent n8n executions over 6 pending jobs',
    n8nExits: runs.map((r) => r.code),
    jobs,
    simulatorRequests: requests,
    ok,
  });
  console.log(`${ok ? 'PASS' : 'FAIL'} N5 concurrent executions`);
}

// N6 — duplicate result callback for a finished n8n job (signed replay)
{
  const job = await NotificationJob.findOne({ reservation: r1._id, channel: 'email' }).lean();
  const body = JSON.stringify({
    claimToken: job.finalizedClaimToken,
    outcome: 'permanent',
    provider: 'resend',
    errorCode: 'REPLAY',
  });
  const ts = String(Date.now());
  const res = await fetch(`${API}/integrations/n8n/jobs/${job._id}/result`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'X-RentFlow-Timestamp': ts,
      'X-RentFlow-Signature': signIntegrationRequest(token, ts, body),
      'Content-Type': 'application/json',
    },
    body,
  });
  const json = await res.json();
  const after = await NotificationJob.findById(job._id).lean();
  const ok = res.status === 200 && json.duplicate === true && after.status === 'delivered';
  report.scenarios.push({
    id: 'N6',
    description:
      'duplicate callback (signed replay of a finished claim, sent directly — not through n8n)',
    http: res.status,
    response: json,
    statusAfter: after.status,
    ok,
  });
  console.log(`${ok ? 'PASS' : 'FAIL'} N6 duplicate callback`);
}

// N7 — scheduled reminders workflow: RentFlow decides eligibility, n8n delivers
await scenario(
  'N7',
  'pickup reminder planned by RentFlow and delivered by workflow 02',
  async () => {
    sim.script('email', ['accept']);
    sim.script('whatsapp', ['accept']);
    const r = await book(customer, await equipment(), Date.now() + 24 * HOUR - 5 * 60_000);
    await must(vendor.post(`/vendor/reservations/${r._id}/confirm`, {}), 200);
    await processEvents({ env });
    // The confirmation message is not part of this scenario: deliver it first.
    await execute('01');
    // Confirmed BEFORE the reminder window opened (as if booked days earlier).
    await Reservation.updateOne(
      { _id: r._id },
      { $set: { 'statusHistory.$[c].at': new Date(Date.now() - 5 * 24 * HOUR) } },
      { arrayFilters: [{ 'c.to': 'confirmed' }] },
    );
    return { reservation: r._id, template: 'pickup_reminder' };
  },
  '02',
  ({ jobs }) =>
    (jobs.length === 2 && jobs.every((j) => j.status === 'delivered' && j.mechanism === 'n8n')) ||
    `got ${JSON.stringify(jobs)}`,
);

// N8 — waitlist workflow: a cancellation frees the unit; RentFlow notifies, n8n delivers
let waitEntry;
await scenario(
  'N8',
  'waitlist availability planned by RentFlow and delivered by workflow 03',
  async () => {
    const eq = await equipment();
    const start = base + 400 * HOUR;
    const held = await book(other, eq, start);
    const body = {
      startAt: new Date(start).toISOString(),
      endAt: new Date(start + 6 * HOUR).toISOString(),
      items: [{ equipment: eq.slug, quantity: 1 }],
      packages: [],
    };
    waitEntry = (await must(customer.post('/customer/waitlist', body), 201)).body.entry;
    await must(
      other.post(`/customer/reservations/${held.reference}/cancel`, { reason: 'Not needed' }),
      200,
    );
    await processEvents({ env });
    await execute('01'); // cancellation message to the other customer
    sim.script('email', ['accept']);
    sim.script('whatsapp', ['accept']);
    return { template: 'waitlist_available' };
  },
  '03',
  async ({ jobs }) => {
    const entry = await WaitlistEntry.findById(waitEntry.id).lean();
    const holds = await Reservation.countDocuments({
      customer: entry.customer,
      startAt: entry.startAt,
    });
    return (
      (jobs.length >= 1 &&
        jobs.every((j) => j.status === 'delivered') &&
        entry.status === 'notified' &&
        holds === 0) ||
      `got ${JSON.stringify({ jobs, status: entry.status, holds })}`
    );
  },
);

// N9 — recovery workflow: an n8n run that "crashed" after claiming (expired lease)
await scenario(
  'N9',
  'abandoned n8n claim recovered by workflow 04, then delivered by 01',
  async () => {
    sim.script('email', ['accept']);
    sim.script('whatsapp', ['accept']);
    const r = await book(customer, await equipment(), base + 500 * HOUR);
    await processEvents({ env });
    const claimed = await claimJob({
      owner: 'n8n',
      worker: 'n8n-crashed',
      filter: { reservation: r._id, channel: 'email' },
      // Claimed now with a lease that has already expired: an n8n run that died.
      leaseMs: -60_000,
    });
    report.crashedClaim = String(claimed._id);
    return { reservation: r._id, channel: 'email' };
  },
  '04',
  async ({ jobs }) => {
    const afterRecovery = jobs[0].status;
    // The recovered job waits for its normal backoff; the next scheduled n8n run picks it up.
    const due = await NotificationJob.findById(jobs[0].job, { nextAttemptAt: 1 }).lean();
    await new Promise((resolve) =>
      setTimeout(resolve, Math.max(0, due.nextAttemptAt - Date.now()) + 1000),
    );
    const run = await execute('01');
    const [final] = await jobState({ _id: jobs[0].job });
    report.scenarios.push({
      id: 'N9b',
      description: 'delivery after recovery',
      n8nExit: run.code,
      job: final,
      ok: final.status === 'delivered',
    });
    return (
      (afterRecovery === 'retry' && final.status === 'delivered' && final.attemptCount === 2) ||
      `recovery ${afterRecovery}, final ${JSON.stringify(final)}`
    );
  },
);

// N10 — safe failure: n8n with a WRONG service token changes nothing
{
  sim.script('email', ['accept']);
  const r = await book(customer, await equipment(), base + 600 * HOUR);
  await processEvents({ env });
  const start = sim.requests.length;
  const run = await execute('01', {
    RENTFLOW_SERVICE_TOKEN: randomBytes(32).toString('base64url'),
  });
  const jobs = await jobState({ reservation: r._id });
  const ok =
    jobs.every((j) => j.status === 'pending' && j.attemptCount === 0) &&
    sim.requests.length === start;
  report.scenarios.push({
    id: 'N10',
    description: 'wrong service token: n8n cannot claim; jobs stay pending; nothing sent',
    n8nExit: run.code,
    n8nSaysSuccess: /Execution was successful/i.test(run.out),
    jobs,
    ok,
  });
  console.log(`${ok ? 'PASS' : 'FAIL'} N10 wrong token`);
  // N11 — restart: the next (correctly configured) n8n process picks the waiting jobs up.
  sim.script('whatsapp', ['accept']);
  const again = await execute('01');
  const after = await jobState({ reservation: r._id });
  const ok2 = after.every((j) => j.status === 'delivered');
  report.scenarios.push({
    id: 'N11',
    description: 'restart: a fresh n8n process delivers jobs left waiting',
    n8nExit: again.code,
    jobs: after,
    ok: ok2,
  });
  console.log(`${ok2 ? 'PASS' : 'FAIL'} N11 restart`);
}

report.simulatorTotals = { requests: sim.requests.length, accepted: sim.sent };
report.finishedAt = new Date().toISOString();
report.allPassed = report.scenarios.every((s) => s.ok);
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
console.log(
  `n8n ${report.n8nVersion}: ${report.scenarios.filter((s) => s.ok).length}/${report.scenarios.length} checks passed → ${outFile}`,
);

server.close();
await sim.close();
await disconnectDatabase();
await replSet.stop();
await rm(uploadDir, { recursive: true, force: true });
await rm(userFolder, { recursive: true, force: true });
process.exit(report.allPassed ? 0 : 1);
