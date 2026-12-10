/**
 * Phase 10B — controlled provider integration.
 *
 * Real business operations through the real API → transactional events →
 * outbox jobs → the real Express delivery worker → the REAL Resend and WAHA
 * adapters (HTTP) → a local, scripted provider SIMULATOR on 127.0.0.1
 * (tests/support/providerSimulator.js). No real provider is contacted and no
 * message reaches a person: "accepted" means the simulator recorded it.
 *
 * Retries are driven by passing a later `now` to the worker (controlled time),
 * never by waiting for real backoff intervals.
 */
import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { createResendProvider, createWahaProvider } from '../src/modules/automation/providers.js';
import {
  backoffMs,
  deliverJobs,
  JOB_LEASE_MS,
  processEvents,
  recoverExpiredJobs,
} from '../src/modules/automation/worker.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { createAutomationApp } from './automationHelpers.js';
import { confirmTestPhone, connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';
import { closedPortUrl, startProviderSimulator } from './support/providerSimulator.js';

const HOUR = 3600_000;
const sha = (v) => createHash('sha256').update(String(v)).digest('hex');
const toId = (v) => new mongoose.Types.ObjectId(String(v));

let sim;
let ctx; // { app, env, providers, cleanup }
let vendor;
let customer;
let customerUser;
let slot = 0;

function providersFor(url, { timeoutMs = 400 } = {}) {
  return {
    email: createResendProvider({
      apiKey: 're_simulated_test_key_not_real',
      from: 'RentFlow <notifications@example.test>',
      baseUrl: url,
      timeoutMs,
    }),
    whatsapp: createWahaProvider({
      baseUrl: url,
      session: 'default',
      apiKey: 'simulated-waha-key',
      environment: 'mock',
      timeoutMs,
    }),
  };
}

beforeAll(async () => {
  await connectTestDatabase();
  sim = await startProviderSimulator({ delayMs: 900 });
  ctx = await createAutomationApp(
    {
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_simulated_test_key_not_real',
      WHATSAPP_PROVIDER: 'waha',
      WAHA_BASE_URL: sim.url,
    },
    { providers: providersFor(sim.url) },
  );
  vendor = await signedIn(ctx.app, 'vendor');
  customer = await signedIn(ctx.app, 'customer');
  customerUser = await User.findOne({ role: 'customer' }).sort({ createdAt: -1 });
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
  // Only the jobs of the current scenario are due.
  await NotificationJob.updateMany(
    { status: mongoose.trusted({ $in: ['pending', 'retry'] }) },
    { $set: { status: 'suppressed', suppressedReason: 'test isolation' } },
  );
});

/** Books a reservation through the API (reservation.created) and plans its jobs. */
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
  const jobs = await NotificationJob.find({ reservation: reservation._id }).lean();
  return {
    reservation,
    jobs,
    email: jobs.find((j) => j.channel === 'email'),
    whatsapp: jobs.find((j) => j.channel === 'whatsapp'),
  };
}

const deliver = (now = new Date(), providers = ctx.providers) =>
  deliverJobs({ env: ctx.env, providers, now });
const job = (id) => NotificationJob.findById(id).lean();

describe('successful provider acceptance (end to end)', () => {
  it('reservation request → event → outbox → Resend + WAHA adapters → simulator → recorded', async () => {
    const { reservation, email, whatsapp } = await bookAndPlan();
    expect(email).toMatchObject({
      template: 'reservation_received',
      status: 'pending',
      owner: 'express',
    });
    expect(whatsapp).toMatchObject({ template: 'reservation_received', status: 'pending' });
    expect(String(email.recipient)).toBe(String(customerUser._id));
    expect(email.vars.reference).toBe(reservation.reference);

    await deliver();
    const [mail, wa] = [await job(email._id), await job(whatsapp._id)];
    expect(mail).toMatchObject({
      status: 'delivered',
      provider: 'resend',
      environment: 'mock',
      attemptCount: 1,
    });
    expect(wa).toMatchObject({ status: 'delivered', provider: 'waha', environment: 'mock' });

    const [mailReq] = sim.requestsFor(email.idempotencyKey);
    expect(mailReq).toMatchObject({
      channel: 'email',
      authorizationPresent: true,
      behaviour: 'accept',
    });
    expect(mailReq.recipientHash).toBe(sha(customerUser.email));
    expect(mailReq.fields).toEqual(['from', 'html', 'subject', 'text', 'to']);
    expect(mail.providerMessageId).toBe(mailReq.messageId);
    const waReq = sim.requests.find((r) => r.channel === 'whatsapp');
    expect(waReq.recipientHash).toBe(sha('923001234567@c.us'));
    expect(waReq.apiKeyPresent).toBe(true);
    expect(waReq.idempotencyKey).toBeNull(); // WAHA has no idempotency keys
    expect(sim.sent).toEqual({ email: 1, whatsapp: 1 });

    // The vendor automation view reports the real state: provider acceptance, simulated endpoint.
    const list = await expectStatus(
      vendor.get('/vendor/automation/jobs?status=all&limit=100'),
      200,
    );
    const shown = list.body.items.find((j) => j.id === String(email._id));
    expect(shown.status).toBe('delivered');
    expect(JSON.stringify(shown)).not.toMatch(/re_simulated_test_key|simulated-waha-key/);
  });
});

describe('failed delivery', () => {
  it('temporary failure (503) retries with the SAME idempotency key and succeeds once', async () => {
    const { email } = await bookAndPlan();
    sim.script('email', ['http503', 'accept']);
    await deliver();
    let mail = await job(email._id);
    expect(mail).toMatchObject({ status: 'retry', attemptCount: 1 });
    expect(mail.lastError).toMatchObject({ code: 'service_unavailable', retryable: true });
    const wait = mail.nextAttemptAt.getTime() - Date.now();
    expect(wait).toBeGreaterThan(20_000);
    expect(wait).toBeLessThan(40_000); // 30 s ±10 % backoff for attempt 1
    // Not due yet: nothing is sent.
    await deliver();
    expect(sim.requestsFor(email.idempotencyKey)).toHaveLength(1);
    await deliver(new Date(Date.now() + HOUR));
    mail = await job(email._id);
    expect(mail).toMatchObject({ status: 'delivered', attemptCount: 2 });
    expect(mail.attempts.map((a) => a.outcome)).toEqual(['retryable', 'delivered']);
    expect(sim.requestsFor(email.idempotencyKey)).toHaveLength(2);
    expect(sim.sent.email).toBe(1);
  });

  it.each([
    ['http400', 'validation_error'],
    ['http401', 'validation_error'],
    ['http403', 'validation_error'],
    ['http422', 'missing_required_field'],
  ])(
    'permanent rejection (%s) fails once and is never retried automatically',
    async (behaviour, code) => {
      const { email } = await bookAndPlan();
      sim.script('email', [behaviour]);
      await deliver();
      for (const later of [HOUR, 24 * HOUR]) await deliver(new Date(Date.now() + later));
      const mail = await job(email._id);
      expect(mail).toMatchObject({ status: 'failed', attemptCount: 1 });
      expect(mail.lastError).toMatchObject({ code, retryable: false });
      expect(sim.requestsFor(email.idempotencyKey)).toHaveLength(1);
    },
  );

  it('rate limiting (429 Retry-After) waits at least what the provider asked', async () => {
    const { email } = await bookAndPlan();
    sim.script('email', ['http429', 'accept'], { retryAfterSeconds: 600 });
    const before = Date.now();
    await deliver();
    const mail = await job(email._id);
    expect(mail.status).toBe('retry');
    expect(mail.lastError.code).toBe('rate_limit_exceeded');
    expect(mail.nextAttemptAt.getTime() - before).toBeGreaterThanOrEqual(600_000);
    expect(mail.nextAttemptAt.getTime() - before).toBeLessThanOrEqual(60 * 60_000 + 5_000);
    await deliver(new Date(Date.now() + 2 * HOUR));
    expect((await job(email._id)).status).toBe('delivered');
  });

  it('retries are bounded: a provider that keeps failing ends in "failed" after maxAttempts', async () => {
    const { email } = await bookAndPlan();
    sim.script('email', ['http500']);
    let clock = Date.now();
    for (let i = 0; i < 10; i += 1) {
      await deliver(new Date(clock));
      clock += 2 * HOUR; // past the 1 h backoff cap
    }
    const mail = await job(email._id);
    expect(mail.status).toBe('failed');
    expect(mail.attemptCount).toBe(mail.maxAttempts);
    expect(mail.attemptCount).toBe(6);
    expect(sim.requestsFor(email.idempotencyKey)).toHaveLength(6);
    expect(backoffMs(20, () => 0.5)).toBe(60 * 60_000); // capped at one hour
  });

  it('a failed job can be retried manually by a vendor; recovery does not duplicate', async () => {
    const { email, whatsapp } = await bookAndPlan();
    sim.script('email', ['http401', 'accept']);
    await deliver();
    expect((await job(email._id)).status).toBe('failed');
    expect((await job(whatsapp._id)).status).toBe('delivered');
    // Customers cannot retry jobs.
    expect((await customer.post(`/vendor/automation/jobs/${email._id}/retry`, {})).status).toBe(
      403,
    );
    const retried = await expectStatus(
      vendor.post(`/vendor/automation/jobs/${email._id}/retry`, {}),
      200,
    );
    expect(retried.body.job.status).toBe('retry');
    // Retrying an already-queued job again is refused.
    expect((await vendor.post(`/vendor/automation/jobs/${email._id}/retry`, {})).status).toBe(409);
    await deliver();
    const mail = await job(email._id);
    expect(mail.status).toBe('delivered');
    expect(mail.manualRetries).toHaveLength(1);
    expect(mail.manualRetries[0]).toMatchObject({
      decision: 'resend_failed',
      acknowledgedPossibleDuplicate: false,
    });
    // The WhatsApp job that had already succeeded was not touched.
    expect(sim.sent.whatsapp).toBe(1);
    expect((await job(whatsapp._id)).attemptCount).toBe(1);
  });
});

describe('uncertain delivery', () => {
  it('email accepted then connection dropped: safe automatic retry, provider deduplicates', async () => {
    const { email } = await bookAndPlan();
    sim.script('email', ['acceptThenTerminate', 'accept']);
    await deliver();
    let mail = await job(email._id);
    expect(mail.status).toBe('retry'); // same Idempotency-Key → resending is safe within 24 h
    expect(mail.lastError.code).toBe('NETWORK_ERROR');
    await deliver(new Date(Date.now() + HOUR));
    mail = await job(email._id);
    const reqs = sim.requestsFor(email.idempotencyKey);
    expect(reqs).toHaveLength(2);
    expect(reqs[1].duplicate).toBe(true); // the provider answered with the ORIGINAL id
    expect(mail).toMatchObject({ status: 'delivered', providerMessageId: reqs[0].messageId });
    expect(sim.sent.email).toBe(1); // accepted once
  });

  it('email accepted but answered after the client timeout: same safe outcome', async () => {
    const { email } = await bookAndPlan();
    sim.script('email', ['acceptThenDelay', 'accept'], { delayMs: 900 });
    await deliver();
    expect((await job(email._id)).lastError.code).toBe('TIMEOUT');
    await new Promise((resolve) => setTimeout(resolve, 1000)); // let the original finish
    await deliver(new Date(Date.now() + HOUR));
    expect((await job(email._id)).status).toBe('delivered');
    expect(sim.sent.email).toBe(1);
  });

  it('a retry with the same key but a changed body is NOT treated as definitely unsent', async () => {
    const { email } = await bookAndPlan();
    sim.script('email', ['acceptThenTerminate', 'accept']);
    await deliver();
    // The rendered message changes between attempts (the customer renamed themselves).
    await User.updateOne({ _id: customerUser._id }, { $set: { fullName: 'Renamed Customer' } });
    await deliver(new Date(Date.now() + HOUR));
    const mail = await job(email._id);
    expect(sim.requestsFor(email.idempotencyKey).map((r) => r.behaviour)).toEqual([
      'acceptThenTerminate',
      'invalidIdempotentRequest',
    ]);
    expect(mail.status).toBe('uncertain');
    expect(mail.lastError.code).toBe('invalid_idempotent_request');
    await User.updateOne({ _id: customerUser._id }, { $set: { fullName: customerUser.fullName } });
  });

  it('WhatsApp accepted then dropped: uncertain, no automatic retry, audited confirmed resend', async () => {
    const { whatsapp } = await bookAndPlan();
    sim.script('whatsapp', ['acceptThenTerminate', 'accept']);
    await deliver();
    let wa = await job(whatsapp._id);
    expect(wa.status).toBe('uncertain');
    for (const later of [HOUR, 24 * HOUR]) await deliver(new Date(Date.now() + later));
    expect(sim.sent.whatsapp).toBe(1); // never resent automatically
    const unconfirmed = await vendor.post(`/vendor/automation/jobs/${whatsapp._id}/retry`, {});
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.error.code).toBe('CONFIRMATION_REQUIRED');
    const vendorUser = await User.findOne({ role: 'vendor' }).sort({ createdAt: -1 });
    await expectStatus(
      vendor.post(`/vendor/automation/jobs/${whatsapp._id}/retry`, {
        confirmPossibleDuplicate: true,
      }),
      200,
    );
    // Repeated confirmations while queued are refused (no stacked resends).
    expect(
      (
        await vendor.post(`/vendor/automation/jobs/${whatsapp._id}/retry`, {
          confirmPossibleDuplicate: true,
        })
      ).status,
    ).toBe(409);
    await deliver();
    wa = await job(whatsapp._id);
    expect(wa.status).toBe('delivered');
    expect(wa.manualRetries).toEqual([
      expect.objectContaining({
        decision: 'resend_uncertain_confirmed',
        acknowledgedPossibleDuplicate: true,
        previousStatus: 'uncertain',
      }),
    ]);
    expect(String(wa.manualRetries[0].by)).toBe(String(vendorUser._id));
    expect(sim.sent.whatsapp).toBe(2); // the documented duplicate risk the vendor accepted
  });

  it('WhatsApp 5xx is uncertain; 429 is retryable; a refused connection is retryable', async () => {
    const first = await bookAndPlan();
    sim.script('whatsapp', ['http503']);
    await deliver();
    expect((await job(first.whatsapp._id)).status).toBe('uncertain');

    const second = await bookAndPlan();
    sim.script('whatsapp', ['http429']);
    await deliver();
    expect((await job(second.whatsapp._id)).status).toBe('retry');

    const third = await bookAndPlan();
    const refused = providersFor(await closedPortUrl());
    await deliverJobs({
      env: ctx.env,
      providers: { email: ctx.providers.email, whatsapp: refused.whatsapp },
    });
    const wa = await job(third.whatsapp._id);
    expect(wa.status).toBe('retry');
    expect(wa.lastError.code).toBe('CONNECTION_REFUSED');
  });

  it('a 200 response without a message id, or with a non-JSON body, is uncertain for email', async () => {
    for (const behaviour of ['noId', 'invalidJson']) {
      const { email } = await bookAndPlan();
      sim.script('email', [behaviour]);
      await deliver();
      const mail = await job(email._id);
      expect(mail.status, behaviour).toBe('uncertain');
      expect(mail.lastError.code).toBe('NO_MESSAGE_ID');
    }
  });
});

describe('lease recovery after an interrupted worker', () => {
  it('a worker that stops after acceptance: email retried safely (dedup), WhatsApp marked uncertain', async () => {
    const { email, whatsapp } = await bookAndPlan();
    // Simulate a worker that claimed both jobs, called the provider, and died
    // before recording the result (the real worker code, interrupted).
    const { claimJob, markProviderCalled } = await import('../src/modules/automation/worker.js');
    for (const channel of ['email', 'whatsapp']) {
      const claimed = await claimJob({
        owner: 'express',
        worker: 'crashed-worker',
        filter: { channel },
      });
      await markProviderCalled(claimed);
      const prepared = await (
        await import('../src/modules/automation/worker.js')
      ).prepareMessage(claimed, ctx.env);
      await ctx.providers[channel].send(prepared.message, claimed);
      // …process dies here: no finalizeJob.
    }
    expect(sim.sent).toEqual({ email: 1, whatsapp: 1 });
    const recovered = await recoverExpiredJobs(new Date(Date.now() + JOB_LEASE_MS + 1000));
    expect(recovered).toBe(2);
    expect((await job(email._id)).status).toBe('retry');
    expect((await job(whatsapp._id)).status).toBe('uncertain');
    await deliver(new Date(Date.now() + HOUR));
    expect((await job(email._id)).status).toBe('delivered');
    expect(sim.sent).toEqual({ email: 1, whatsapp: 1 }); // nothing was sent twice
    expect(sim.requestsFor(email.idempotencyKey).at(-1).duplicate).toBe(true);
  });
});

describe('suppression and eligibility at delivery time', () => {
  it('a stale reminder for a cancelled reservation is suppressed without calling the provider', async () => {
    const { reservation, email } = await bookAndPlan();
    await expectStatus(
      customer.post(`/customer/reservations/${reservation.reference}/cancel`, {
        reason: 'Plans changed',
      }),
      200,
    );
    // A pickup reminder that was queued before the cancellation.
    const reminder = await NotificationJob.create({
      ...email,
      _id: undefined,
      jobKey: `stale-reminder-${reservation._id}`,
      template: 'pickup_reminder',
      vars: { ...email.vars, startAt: reservation.startAt },
      status: 'pending',
      attempts: [],
      attemptCount: 0,
      idempotencyKey: `rentflow-stale-${reservation._id}`,
    });
    await deliver();
    const doc = await job(reminder._id);
    expect(doc.status).toBe('suppressed');
    expect(doc.suppressedReason).toMatch(/cancelled/);
    expect(sim.requestsFor(reminder.idempotencyKey)).toHaveLength(0);
  });

  it('a customer without WhatsApp consent never gets WhatsApp jobs (no fallback channel)', async () => {
    await expectStatus(
      customer.put('/users/me/preferences', { notificationPreferences: { whatsappOptIn: false } }),
      200,
    );
    const { jobs } = await bookAndPlan();
    expect(jobs.map((j) => j.channel)).toEqual(['email']);
    await deliver();
    expect(sim.sent.whatsapp).toBe(0);
    await expectStatus(
      customer.put('/users/me/preferences', { notificationPreferences: { whatsappOptIn: true } }),
      200,
    );
  });

  it('external messages carry no staff notes, asset codes or evidence', async () => {
    const { reservation } = await bookAndPlan();
    await Reservation.updateOne(
      { _id: reservation._id },
      { $set: { vendorNotes: 'INTERNAL-NOTE-XYZ' } },
    );
    const confirmed = await expectStatus(
      vendor.post(`/vendor/reservations/${reservation._id}/confirm`, {}),
      200,
    );
    void confirmed;
    await processEvents({ env: ctx.env });
    const jobs = await NotificationJob.find({
      reservation: reservation._id,
      template: 'reservation_confirmed',
    }).lean();
    const { prepareMessage } = await import('../src/modules/automation/worker.js');
    for (const j of jobs) {
      const { message } = await prepareMessage(j, ctx.env);
      const text = JSON.stringify(message);
      expect(text).not.toContain('INTERNAL-NOTE-XYZ');
      for (const code of reservation.items.flatMap((i) => i.unitAssetCodes))
        expect(text).not.toContain(code);
      expect(text).not.toMatch(/evidence|\.jpg|\.png/i);
      expect(text).toContain(reservation.reference);
    }
    expect(jobs.length).toBeGreaterThan(0);
  });
});

void toId;

describe('provider status presentation', () => {
  it('simulated endpoints are labelled as such and credentials are never exposed', async () => {
    const res = await expectStatus(vendor.get('/vendor/automation/status'), 200);
    expect(res.body.providers.email).toMatchObject({ provider: 'resend', state: 'mock' });
    expect(res.body.providers.whatsapp).toMatchObject({ provider: 'waha', state: 'mock' });
    expect(JSON.stringify(res.body)).not.toMatch(/re_simulated_test_key|simulated-waha-key/);
    expect((await customer.get('/vendor/automation/status')).status).toBe(403);
    // The official endpoint with a key is "configured", never "live" or "verified".
    const official = createResendProvider({ apiKey: 're_x', from: 'a@b.c' }).describe();
    expect(official.state).toBe('configured');
    expect(official.detail).toMatch(/not verified/);
  });
});
