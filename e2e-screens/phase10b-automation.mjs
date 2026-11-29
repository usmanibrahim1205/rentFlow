/**
 * Phase 10B — screenshots of GENUINE delivery-job states in the vendor
 * Automation screen (development only; output is git-ignored).
 *
 *   node e2e-screens/phase10b-automation.mjs
 *
 * Starts, on 127.0.0.1 only:
 *   - a throwaway in-memory MongoDB replica set (never a real database);
 *   - the real RentFlow API with the real Resend and WAHA ADAPTERS pointed at
 *     the local provider SIMULATOR (backend/tests/support/providerSimulator.js);
 *   - the Vite dev server for the real frontend.
 * Business operations run through the real API, and the real worker delivers
 * the resulting jobs; the simulator answers with scripted outcomes (accept,
 * 503, 429, 401, accept-then-drop). Nothing reaches a real provider or person.
 * Then Chromium signs in as a vendor and screenshots the Automation screen.
 *
 * Writes design-review/screenshots/phase-10b/*.png and evidence.json.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../backend/src/app.js';
import { connectDatabase, disconnectDatabase } from '../backend/src/config/database.js';
import { loadEnv } from '../backend/src/config/env.js';
import {
  BusinessEvent,
  NotificationJob,
} from '../backend/src/modules/automation/automation.models.js';
import {
  createResendProvider,
  createWahaProvider,
} from '../backend/src/modules/automation/providers.js';
import { deliverJobs, processEvents } from '../backend/src/modules/automation/worker.js';
import { Reservation } from '../backend/src/modules/reservations/reservation.model.js';
import { createUser } from '../backend/src/modules/users/users.service.js';
import { startProviderSimulator } from '../backend/tests/support/providerSimulator.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, 'design-review', 'screenshots', 'phase-10b');
const API_PORT = 5321;
const WEB_PORT = 5320;
const WEB = `http://127.0.0.1:${WEB_PORT}`;
const HOUR = 3600_000;
mkdirSync(OUT, { recursive: true });

const replSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: 'wiredTiger' },
});
const uri = new URL(replSet.getUri());
uri.pathname = '/rentflow_phase10b_screens';
const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-10b-'));
const sim = await startProviderSimulator();
const env = loadEnv({
  NODE_ENV: 'development',
  PORT: String(API_PORT),
  MONGODB_URI: uri.toString(),
  CLIENT_ORIGINS: WEB,
  JWT_SECRET: `screens-jwt-${'x'.repeat(40)}`,
  CSRF_SECRET: `screens-csrf-${'y'.repeat(40)}`,
  API_RATE_LIMIT_MAX: '100000',
  REGISTER_RATE_LIMIT_MAX: '1000',
  LOGIN_RATE_LIMIT_MAX: '1000',
  UPLOAD_DIR: uploadDir,
  EMAIL_PROVIDER: 'resend',
  RESEND_API_KEY: 're_simulated_screens_key_not_real',
  WHATSAPP_PROVIDER: 'waha',
  WAHA_BASE_URL: sim.url,
  APP_BASE_URL: WEB,
});
const providers = {
  email: createResendProvider({
    apiKey: env.RESEND_API_KEY,
    from: 'RentFlow <notifications@example.test>',
    baseUrl: sim.url,
    timeoutMs: 2000,
  }),
  whatsapp: createWahaProvider({
    baseUrl: sim.url,
    session: 'default',
    apiKey: 'simulated-waha-key',
    environment: 'mock',
    timeoutMs: 2000,
  }),
};
await connectDatabase(env.MONGODB_URI);
const app = createApp(env, { providers });
await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
const server = app.listen(API_PORT, '127.0.0.1');

function client() {
  const agent = request.agent(app);
  const csrf = async () => (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
  const send =
    (method) =>
    async (url, body, headers = {}) => {
      const token = await csrf();
      return agent[method](`/api/v1${url}`)
        .set({ ...headers, 'X-CSRF-Token': token })
        .send(body);
    };
  return { get: (url) => agent.get(`/api/v1${url}`), post: send('post'), put: send('put') };
}
const must = async (pending, status) => {
  const res = await pending;
  if (res.status !== status) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

// ---- seed through the real API -----------------------------------------------------
const VENDOR = { email: 'staff@screens.example.test', password: 'screens vendor password' };
await createUser(
  { email: VENDOR.email, fullName: 'Shop Staff', password: VENDOR.password },
  'vendor',
);
const vendor = client();
await must(vendor.post('/auth/login', { ...VENDOR, portal: 'vendor' }), 200);
const customer = client();
await must(
  customer.post('/auth/register', {
    fullName: 'Ayesha Khan',
    email: 'ayesha@screens.example.test',
    password: 'screens customer password',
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
const category = (await must(vendor.post('/vendor/categories', { name: 'Cameras' }), 201)).body
  .category;
const base = Math.ceil(Date.now() / HOUR) * HOUR + 48 * HOUR;

async function bookingWith({ email, whatsapp }, n) {
  const equipment = (
    await must(
      vendor.post('/vendor/equipment', {
        name: `Mirrorless camera ${n}`,
        category: category.id,
        pricing: { dailyRate: 6000, hourlyRate: 900, securityDeposit: 20000 },
      }),
      201,
    )
  ).body.equipment;
  await must(
    vendor.post(`/vendor/equipment/${equipment.id}/units`, { assetCode: `CAM-10B-${n}` }),
    201,
  );
  const body = {
    startAt: new Date(base + n * 30 * HOUR).toISOString(),
    endAt: new Date(base + n * 30 * HOUR + 8 * HOUR).toISOString(),
    items: [{ equipment: equipment.slug, quantity: 1 }],
    packages: [],
  };
  const quote = await must(customer.post('/catalog/quotes', body), 200);
  const created = await must(
    customer.post(
      '/customer/reservations',
      { ...body, quoteVersion: quote.body.quote.quoteVersion },
      { 'Idempotency-Key': `screens-booking-${n}-0123456789` },
    ),
    201,
  );
  await processEvents({ env });
  sim.script('email', email);
  sim.script('whatsapp', whatsapp);
  await deliverJobs({ env, providers });
  const reservation = await Reservation.findOne({
    reference: created.body.reservation.reference,
  }).lean();
  return reservation;
}

const scenarios = [
  ['S1 accepted', { email: ['accept'], whatsapp: ['accept'] }],
  ['S3 permanent failure', { email: ['http401'], whatsapp: ['accept'] }],
  [
    'S4 uncertain (WhatsApp accepted, response lost)',
    { email: ['accept'], whatsapp: ['acceptThenTerminate'] },
  ],
  ['S5 uncertain then confirmed resend', { email: ['accept'], whatsapp: ['acceptThenTerminate'] }],
  [
    'S6 email accepted, response lost, deduplicated retry',
    { email: ['acceptThenTerminate'], whatsapp: ['accept'] },
  ],
];
const created = [];
for (const [i, [label, script]] of scenarios.entries()) {
  created.push({ label, reservation: await bookingWith(script, i + 1) });
}
// S5: a vendor resends the uncertain WhatsApp job after acknowledging the duplicate risk.
const s5 = await NotificationJob.findOne({
  reservation: created.find((c) => c.label.startsWith('S5')).reservation._id,
  channel: 'whatsapp',
});
await must(
  vendor.post(`/vendor/automation/jobs/${s5._id}/retry`, { confirmPossibleDuplicate: true }),
  200,
);
sim.script('whatsapp', ['accept']);
await deliverJobs({ env, providers });
// S6: the scheduled retry runs (controlled time); the provider deduplicates by key.
sim.script('email', ['accept']);
await deliverJobs({ env, providers, now: new Date(Date.now() + HOUR) });
// S2 last, so its scheduled retries are still waiting when the screenshots are taken.
created.push({
  label: 'S2 temporary failure + rate limit',
  reservation: await bookingWith({ email: ['http503'], whatsapp: ['http429'] }, 7),
});

// ---- evidence ------------------------------------------------------------------------
const evidence = {
  generatedAt: new Date().toISOString(),
  provider: 'LOCAL SIMULATOR (not a real provider)',
  scenarios: [],
};
for (const { label, reservation } of created) {
  const jobs = await NotificationJob.find({ reservation: reservation._id }).lean();
  for (const job of jobs) {
    const event = await BusinessEvent.findById(job.event).lean();
    const reqs =
      job.channel === 'email'
        ? sim.requestsFor(job.idempotencyKey)
        : sim.requests.filter(
            (r) =>
              r.channel === 'whatsapp' &&
              r.recipientHash &&
              r.at >= job.createdAt.toISOString() &&
              r.at <= (job.updatedAt ?? new Date()).toISOString(),
          );
    evidence.scenarios.push({
      scenario: label,
      reservation: reservation.reference,
      event: { id: String(event._id), type: event.type },
      job: String(job._id),
      template: job.template,
      channel: job.channel,
      status: job.status,
      attemptCount: job.attemptCount,
      attempts: job.attempts.map((a) => ({
        outcome: a.outcome,
        errorCode: a.errorCode,
        environment: a.environment,
      })),
      lastError: job.lastError?.code ?? null,
      nextAttemptAt: job.status === 'retry' ? job.nextAttemptAt : null,
      manualRetries: job.manualRetries.map((m) => ({
        decision: m.decision,
        acknowledgedPossibleDuplicate: m.acknowledgedPossibleDuplicate,
      })),
      simulatorRequests:
        job.channel === 'email'
          ? reqs.map((r) => r.behaviour + (r.duplicate ? ' (dedup replay)' : ''))
          : undefined,
    });
  }
}
evidence.simulatorTotals = { requests: sim.requests.length, accepted: sim.sent };
writeFileSync(path.join(OUT, 'evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);

// ---- frontend + browser --------------------------------------------------------------
const vite = spawn(
  process.platform === 'win32' ? 'npm.cmd' : 'npm',
  [
    'run',
    'dev',
    '-w',
    'frontend',
    '--',
    '--host',
    '127.0.0.1',
    '--port',
    String(WEB_PORT),
    '--strictPort',
  ],
  {
    cwd: ROOT,
    env: { ...process.env, VITE_API_BASE_URL: `http://127.0.0.1:${API_PORT}/api/v1` },
    shell: process.platform === 'win32',
  },
);
// Wait until the dev server really answers (its log line can appear earlier).
for (let i = 0; ; i += 1) {
  try {
    if ((await fetch(`${WEB}/vendor/login`)).ok) break;
  } catch {
    // not listening yet
  }
  if (i > 120) throw new Error('Vite did not start');
  await new Promise((resolve) => setTimeout(resolve, 500));
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const shot = async (name, options = {}) => {
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.playState !== 'running'),
  );
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true, ...options });
  console.log(`saved ${name}.png`);
};
try {
  await page.goto(`${WEB}/vendor/login`);
  await page.getByLabel('Email').fill(VENDOR.email);
  await page.getByLabel('Password').fill(VENDOR.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/vendor(\/)?$/);

  await page.goto(`${WEB}/vendor/automation?tab=delivery&status=all`);
  await page.getByTestId('job').first().waitFor();
  await shot('01-simulated-provider-status-and-all-jobs');

  await page.goto(`${WEB}/vendor/automation?tab=delivery&status=failed`);
  await page.getByTestId('job').first().waitFor();
  await shot('02-simulated-failed-job');
  await page.getByTestId('job').first().getByRole('button', { name: 'Details' }).click();
  await shot('03-simulated-failed-job-details', { fullPage: false });
  await page.keyboard.press('Escape');

  await page.goto(`${WEB}/vendor/automation?tab=delivery&status=retry`);
  await page.getByTestId('job').first().waitFor();
  await shot('04-simulated-retry-scheduled');

  await page.goto(`${WEB}/vendor/automation?tab=delivery&status=uncertain`);
  await page.getByTestId('job').first().waitFor();
  await shot('05-simulated-uncertain-job');
  await page.getByTestId('job').first().getByRole('button', { name: 'Retry' }).click();
  await page.getByRole('dialog', { name: 'Confirm resend' }).waitFor();
  await shot('06-simulated-uncertain-duplicate-risk-confirmation', { fullPage: false });
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.goto(`${WEB}/vendor/automation?tab=delivery&status=delivered`);
  await page.getByTestId('job').first().waitFor();
  await shot('07-simulated-accepted-jobs');
  const resent = page
    .getByTestId('job')
    .filter({ hasText: 'Attempt 2 of' })
    .filter({ hasText: 'WhatsApp' })
    .first();
  await resent.getByRole('button', { name: 'Details' }).click();
  await shot('08-simulated-confirmed-resend-audit', { fullPage: false });
} finally {
  await browser.close();
  vite.kill();
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(vite.pid), '/T', '/F']);
  server.close();
  await sim.close();
  await disconnectDatabase();
  await replSet.stop();
  await rm(uploadDir, { recursive: true, force: true });
}
console.log(`Screenshots and evidence.json in ${OUT}`);
process.exit(0);
