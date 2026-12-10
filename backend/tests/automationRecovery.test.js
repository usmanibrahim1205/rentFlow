/**
 * Phase 10B — claim/lease concurrency and crash recovery with independent
 * worker PROCESSES, real adapters and the local provider simulator.
 * Evidence is the database state plus the simulator's request counts.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { createResendProvider, createWahaProvider } from '../src/modules/automation/providers.js';
import {
  claimJob,
  deliverJobs,
  finalizeJob,
  JOB_LEASE_MS,
  processEvents,
  recoverExpiredJobs,
  retryJob,
} from '../src/modules/automation/worker.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { createAutomationApp } from './automationHelpers.js';
import {
  confirmTestPhone,
  connectTestDatabase,
  dropTestDatabase,
  testDatabaseUri,
} from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';
import { startProviderSimulator } from './support/providerSimulator.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(HERE, 'support', 'simDeliveryWorker.js');
const HOUR = 3600_000;

let sim;
let ctx;
let uri;
let vendor;
let customer;
let slot = 0;

beforeAll(async () => {
  await connectTestDatabase();
  uri = testDatabaseUri(mongoose.connection.name);
  sim = await startProviderSimulator();
  const providers = {
    email: createResendProvider({
      apiKey: 're_simulated_test_key_not_real',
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
  ctx = await createAutomationApp(
    {
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_simulated_test_key_not_real',
      WHATSAPP_PROVIDER: 'waha',
      WAHA_BASE_URL: sim.url,
    },
    { providers },
  );
  vendor = await signedIn(ctx.app, 'vendor');
  customer = await signedIn(ctx.app, 'customer');
  await expectStatus(
    customer.put('/users/me/preferences', {
      phone: '+923001234567',
      notificationPreferences: { whatsappOptIn: true },
    }),
    200,
  );
  await confirmTestPhone('+923001234567');
});
afterAll(async () => {
  await sim.close();
  await dropTestDatabase();
  await ctx.cleanup();
});
beforeEach(async () => {
  sim.reset();
  await NotificationJob.updateMany(
    { status: mongoose.trusted({ $in: ['pending', 'retry', 'processing'] }) },
    { $set: { status: 'suppressed', suppressedReason: 'test isolation' } },
  );
});

function run(mode, channel) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [WORKER, uri, sim.url, mode, ...(channel ? [channel] : [])],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('exit', (code) => {
      const line = out.trim().split('\n').at(-1);
      try {
        resolve({ code, ...JSON.parse(line) });
      } catch {
        reject(new Error(`worker ${mode} exited ${code}: ${err || out}`));
      }
    });
  });
}

async function bookAndPlan() {
  slot += 1;
  const stock = await stockedEquipment(vendor);
  const res = await expectStatus(
    book(
      customer,
      selection({
        items: [{ equipment: stock.equipment.slug, quantity: 1 }],
        startAt: at(10 + slot * 30),
        endAt: at(20 + slot * 30),
      }),
    ),
    201,
  );
  const reservation = await Reservation.findOne({ reference: res.body.reservation.reference });
  await processEvents({ env: ctx.env });
  return NotificationJob.find({ reservation: reservation._id }).lean();
}
const job = (id) => NotificationJob.findById(id).lean();

describe('several worker processes', () => {
  it('four processes racing over the same eight jobs deliver each exactly once', async () => {
    const jobs = [];
    for (let i = 0; i < 4; i += 1) jobs.push(...(await bookAndPlan()));
    expect(jobs).toHaveLength(8);
    const results = await Promise.all([1, 2, 3, 4].map(() => run('deliver')));
    expect(results.reduce((s, r) => s + r.delivered, 0)).toBe(8);
    for (const j of jobs) {
      const doc = await job(j._id);
      expect(doc.status).toBe('delivered');
      expect(doc.attemptCount).toBe(1);
    }
    expect(sim.requests).toHaveLength(8);
    expect(sim.sent).toEqual({ email: 4, whatsapp: 4 });
  }, 60_000);
});

describe('crash recovery (real process termination)', () => {
  it('killed after the claim, before the provider: retried and delivered once', async () => {
    const jobs = await bookAndPlan();
    const email = jobs.find((j) => j.channel === 'email');
    const crashed = await run('crash-before-provider', 'email');
    expect(crashed).toMatchObject({ code: 137, claimed: String(email._id) });
    expect((await job(email._id)).status).toBe('processing');
    expect(sim.requests).toHaveLength(0);
    // Restart: the lease expires and recovery classifies it as safe (no provider call).
    expect(await recoverExpiredJobs(new Date(Date.now() + JOB_LEASE_MS + 1000))).toBe(1);
    const recovered = await job(email._id);
    expect(recovered.status).toBe('retry');
    expect(recovered.attempts[0].outcome).toBe('abandoned');
    const restarted = await run('deliver');
    expect(restarted.delivered).toBeGreaterThanOrEqual(0);
    await deliverJobs({ env: ctx.env, providers: ctx.providers, now: new Date(Date.now() + HOUR) });
    expect((await job(email._id)).status).toBe('delivered');
    expect(sim.sent.email).toBe(1);
  }, 60_000);

  it('killed after provider acceptance: email resent safely (deduplicated), WhatsApp uncertain', async () => {
    const jobs = await bookAndPlan();
    const email = jobs.find((j) => j.channel === 'email');
    const whatsapp = jobs.find((j) => j.channel === 'whatsapp');
    expect(await run('crash-after-acceptance', 'email')).toMatchObject({
      code: 137,
      outcome: 'delivered',
    });
    expect(await run('crash-after-acceptance', 'whatsapp')).toMatchObject({
      code: 137,
      outcome: 'delivered',
    });
    expect(sim.sent).toEqual({ email: 1, whatsapp: 1 });
    expect(await recoverExpiredJobs(new Date(Date.now() + JOB_LEASE_MS + 1000))).toBe(2);
    expect((await job(email._id)).status).toBe('retry');
    expect((await job(whatsapp._id)).status).toBe('uncertain');
    await deliverJobs({ env: ctx.env, providers: ctx.providers, now: new Date(Date.now() + HOUR) });
    const mail = await job(email._id);
    expect(mail.status).toBe('delivered');
    const emailRequests = sim.requestsFor(email.idempotencyKey);
    expect(emailRequests).toHaveLength(2);
    expect(emailRequests[1].duplicate).toBe(true);
    expect(mail.providerMessageId).toBe(emailRequests[0].messageId);
    expect(sim.sent).toEqual({ email: 1, whatsapp: 1 }); // no duplicate message
    expect((await job(whatsapp._id)).status).toBe('uncertain'); // waits for a person
  }, 60_000);

  it('a restarted process picks up scheduled retries when they are due', async () => {
    const jobs = await bookAndPlan();
    sim.script('email', ['http503', 'accept']);
    await deliverJobs({ env: ctx.env, providers: ctx.providers });
    const email = jobs.find((j) => j.channel === 'email');
    const queued = await job(email._id);
    expect(queued.status).toBe('retry');
    // Make the scheduled retry due (as if the restart happened after the backoff).
    await NotificationJob.updateOne(
      { _id: email._id },
      { $set: { nextAttemptAt: new Date(Date.now() - 1000) } },
    );
    const restarted = await run('deliver');
    expect(restarted.delivered).toBe(1);
    expect(await job(email._id)).toMatchObject({ status: 'delivered', attemptCount: 2 });
  }, 60_000);
});

describe('stale claims and concurrent decisions', () => {
  it('a stale worker cannot overwrite the newer owner’s result', async () => {
    const jobs = await bookAndPlan();
    const email = jobs.find((j) => j.channel === 'email');
    const stale = await claimJob({
      owner: 'express',
      worker: 'slow-worker',
      filter: { _id: email._id },
    });
    await recoverExpiredJobs(new Date(Date.now() + JOB_LEASE_MS + 1000));
    await deliverJobs({ env: ctx.env, providers: ctx.providers, now: new Date(Date.now() + HOUR) });
    expect((await job(email._id)).status).toBe('delivered');
    // The slow worker finally reports a failure with its old claim token.
    const late = await finalizeJob(stale, stale.claimToken, {
      outcome: 'permanent',
      errorCode: 'LATE',
    });
    expect(late.accepted).toBe(false);
    const doc = await job(email._id);
    expect(doc.status).toBe('delivered');
    expect(doc.lastError.code).toBeNull();
  }, 60_000);

  it('a manual retry racing two workers sends at most once more', async () => {
    const jobs = await bookAndPlan();
    sim.script('email', ['http401', 'accept']);
    await deliverJobs({ env: ctx.env, providers: ctx.providers });
    const email = jobs.find((j) => j.channel === 'email');
    expect((await job(email._id)).status).toBe('failed');
    const before = sim.requestsFor(email.idempotencyKey).length;
    const vendorUser = await User.findOne({ role: 'vendor' }).lean();
    await Promise.all([
      retryJob(email._id, { vendor: vendorUser }),
      retryJob(email._id, { vendor: vendorUser }),
      deliverJobs({ env: ctx.env, providers: ctx.providers }),
      deliverJobs({ env: ctx.env, providers: ctx.providers }),
    ]);
    await deliverJobs({ env: ctx.env, providers: ctx.providers });
    const doc = await job(email._id);
    expect(doc.status).toBe('delivered');
    expect(doc.manualRetries).toHaveLength(1);
    expect(sim.requestsFor(email.idempotencyKey).length - before).toBe(1);
  }, 60_000);
});
