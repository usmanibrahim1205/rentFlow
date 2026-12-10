/**
 * Phase 7 §2 — regression tests for the Phase 6 follow-up corrections:
 * delivery labels, date-specific waitlist eligibility (with its stricter
 * exclusions), fair waitlist ordering, confirmed retries of uncertain
 * deliveries and the Resend 24-hour idempotency window.
 */
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NotificationJob, WaitlistEntry } from '../src/modules/automation/automation.models.js';
import {
  classifyN8nEnvironment,
  signIntegrationRequest,
} from '../src/modules/automation/integrations.routes.js';
import { createResendProvider } from '../src/modules/automation/providers.js';
import { deliveryLabel, jobView } from '../src/modules/automation/serializers.js';
import { evaluateWaitlist } from '../src/modules/automation/waitlist.js';
import {
  deliverJobs,
  IDEMPOTENCY_SAFETY_MARGIN_MS,
  processEvents,
  recoverExpiredJobs,
  RESEND_IDEMPOTENCY_WINDOW_MS,
} from '../src/modules/automation/worker.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { op } from '../src/utils/query.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import {
  createAutomationApp,
  scriptedProvider,
  SERVICE_TOKEN,
  useDeliveryOwner,
} from './automationHelpers.js';
import { checkedOutRental, HOUR, makeOverdue, unitIdsOf } from './lifecycleHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

let ctx;
let vendor;
let alice;
let bob;
let carol;
let vendorUser;
let customerUser;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
  vendor = await signedIn(ctx.app, 'vendor');
  vendorUser = await User.findOne({ role: 'vendor' }).lean();
  alice = await signedIn(ctx.app, 'customer');
  bob = await signedIn(ctx.app, 'customer');
  carol = await signedIn(ctx.app, 'customer');
  customerUser = await User.findOne({ role: 'customer' }).lean();
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

const item = (stock) => ({ equipment: stock.equipment.slug, quantity: 1 });
const entry = (id) => WaitlistEntry.findById(id).lean();
const idOf = async (res) =>
  String((await Reservation.findOne({ reference: res.body.reservation.reference }))._id);

function n8n(method, path, body) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const ts = String(Date.now());
  const req = request(ctx.app)
    [method](`/api/v1/integrations/n8n${path}`)
    .set('Authorization', `Bearer ${SERVICE_TOKEN}`)
    .set('X-RentFlow-Timestamp', ts)
    .set('X-RentFlow-Signature', signIntegrationRequest(SERVICE_TOKEN, ts, raw));
  if (body !== undefined) req.set('Content-Type', 'application/json').send(raw);
  return req;
}

let jobCounter = 0;
function makeJob(overrides = {}) {
  jobCounter += 1;
  return NotificationJob.create({
    jobKey: `followup-${jobCounter}`,
    template: 'reservation_confirmed',
    channel: 'email',
    recipient: customerUser._id,
    vars: { reference: 'RF-TEST01', startAt: at(10), endAt: at(20), equipment: '1 × Camera' },
    owner: 'express',
    status: 'retry',
    notBefore: new Date(),
    nextAttemptAt: new Date(Date.now() - 1000),
    idempotencyKey: `followup-${jobCounter}`,
    ...overrides,
  });
}

// ---- delivery environment labels ---------------------------------------------------------

describe('delivery labels: mechanism is tracked separately from environment', () => {
  it('n8n results are never labelled live just because n8n ran', () => {
    expect(classifyN8nEnvironment('email', {})).toBe('unverified');
    expect(classifyN8nEnvironment('email', { environment: 'unverified' })).toBe('unverified');
    expect(classifyN8nEnvironment('email', { environment: 'mock', providerHost: 'x' })).toBe(
      'mock',
    );
    // Declared live, but the endpoint was not the real Resend host.
    expect(
      classifyN8nEnvironment('email', { environment: 'live', providerHost: '127.0.0.1' }),
    ).toBe('unverified');
    expect(
      classifyN8nEnvironment('email', { environment: 'live', providerHost: 'api.resend.com' }),
    ).toBe('live');
    expect(classifyN8nEnvironment('whatsapp', { environment: 'live' })).toBe('unverified');
    expect(
      classifyN8nEnvironment('whatsapp', { environment: 'live', providerHost: 'waha.internal' }),
    ).toBe('live');
  });

  it('records mechanism n8n + environment mock for a mock-provider n8n delivery', async () => {
    const { env, providers } = ctx;
    const stock = await stockedEquipment(vendor, { units: 1 });
    await NotificationJob.updateMany({}, { $set: { status: 'suppressed' } }); // isolate
    await expectStatus(book(alice, selection({ items: [item(stock)] })), 201);
    await useDeliveryOwner('n8n', env);
    await processEvents({ env });
    const claimed = await expectStatus(n8n('post', '/jobs/claim', { limit: 1 }), 200);
    const job = claimed.body.items[0];
    expect(job).toBeTruthy();
    await expectStatus(
      n8n('post', `/jobs/${job.jobId}/result`, {
        claimToken: job.claimToken,
        outcome: 'delivered',
        provider: job.channel === 'email' ? 'resend' : 'waha',
        providerMessageId: 'mock_1',
        environment: 'mock',
        providerHost: '127.0.0.1',
      }),
      200,
    );
    const stored = await NotificationJob.findById(job.jobId).lean();
    expect(stored).toMatchObject({ mechanism: 'n8n', environment: 'mock', status: 'delivered' });
    expect(stored.attempts.at(-1)).toMatchObject({ mechanism: 'n8n', environment: 'mock' });
    expect(deliveryLabel(stored)).toBe('mock');
    // The vendor API shows the same labels.
    const list = await expectStatus(vendor.get('/vendor/automation/jobs?status=delivered'), 200);
    const view = list.body.items.find((j) => j.id === job.jobId);
    expect(view).toMatchObject({ mechanism: 'n8n', environment: 'mock', deliveryLabel: 'mock' });
    expect(await deliverJobs({ env, providers })).toBe(0); // Express never touches n8n jobs
    await useDeliveryOwner('express', env);
  });

  it('labels captured, live, uncertain and legacy Phase 6 records correctly', () => {
    const base = { _id: new mongoose.Types.ObjectId(), attempts: [], vars: {} };
    expect(deliveryLabel({ ...base, status: 'delivered', environment: 'captured' })).toBe(
      'captured',
    );
    expect(deliveryLabel({ ...base, status: 'delivered', environment: 'live' })).toBe('live');
    expect(deliveryLabel({ ...base, status: 'uncertain', environment: 'live' })).toBe('uncertain');
    // Phase 6 wrote mode 'live' for every n8n result — that was never verified.
    const legacy = { ...base, status: 'delivered', owner: 'n8n', mode: 'live' };
    expect(deliveryLabel(legacy)).toBe('unverified');
    expect(jobView(legacy, null)).toMatchObject({
      mechanism: 'n8n',
      environment: 'unverified',
      deliveryLabel: 'unverified',
    });
    expect(
      deliveryLabel({ ...base, status: 'delivered', owner: 'express', mode: 'captured' }),
    ).toBe('captured');
  });

  it('the Resend adapter is live only against the official endpoint', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ id: 'e_1' }), { status: 200 });
    const job = { idempotencyKey: 'k1' };
    const message = { to: 'a@example.test', subject: 's', text: 't', html: '<p>t</p>' };
    const official = createResendProvider({ apiKey: 'k', from: 'f', fetchImpl });
    const local = createResendProvider({
      apiKey: 'k',
      from: 'f',
      fetchImpl,
      baseUrl: 'http://127.0.0.1:5201',
    });
    expect((await official.send(message, job)).environment).toBe('live');
    expect((await local.send(message, job)).environment).toBe('mock');
  });
});

// ---- waitlist eligibility -----------------------------------------------------------------

/**
 * Alice has the only unit now (on time, back in 4 h). Carol booked a later
 * period; Bob waits for it. Returns what the scenario needs.
 */
async function laterPeriodScenario() {
  const rental = await checkedOutRental(vendor, alice, { hoursLeft: 4 });
  const start = new Date(Date.now() + 10 * HOUR);
  const body = selection({
    items: [item(rental.stock)],
    startAt: start,
    endAt: new Date(start.getTime() + 4 * HOUR),
  });
  const carolsId = await idOf(await expectStatus(book(carol, body), 201));
  const joined = (await expectStatus(bob.post('/customer/waitlist', body), 201)).body.entry;
  return { rental, body, carolsId, entryId: joined.id };
}

const rejectAndEvaluate = async (id) => {
  await expectStatus(vendor.post(`/vendor/reservations/${id}/reject`, { reason: 'Test' }), 200);
  await processEvents({ env: ctx.env });
  await evaluateWaitlist();
};

describe('waitlist eligibility uses the date-specific availability engine', () => {
  it('a unit out on an on-time rental is eligible for a LATER period', async () => {
    const { carolsId, entryId } = await laterPeriodScenario();
    await rejectAndEvaluate(carolsId);
    expect((await entry(entryId)).status).toBe('notified');
  });

  it('a unit in OVERDUE custody never triggers a notice', async () => {
    const { rental, carolsId, entryId } = await laterPeriodScenario();
    await makeOverdue(rental.id, 30);
    await rejectAndEvaluate(carolsId);
    expect((await entry(entryId)).status).toBe('waiting');
  });

  it('a unit with an unresolved attention flag never triggers a notice', async () => {
    const { rental, carolsId, entryId } = await laterPeriodScenario();
    await Reservation.updateOne(
      { _id: new mongoose.Types.ObjectId(rental.id) },
      {
        $push: {
          attention: {
            type: 'late_return_risk',
            unit: new mongoose.Types.ObjectId(unitIdsOf(rental.reservation)[0]),
            message: 'Customer reported the camera may come back late',
            detectedAt: new Date(),
          },
        },
      },
    );
    await rejectAndEvaluate(carolsId);
    expect((await entry(entryId)).status).toBe('waiting');
  });

  it('a unit in maintenance never counts', async () => {
    const { rental, carolsId, entryId } = await laterPeriodScenario();
    const unitId = unitIdsOf(rental.reservation)[0];
    await mongoose.connection
      .collection('equipmentunits')
      .updateOne({ _id: new mongoose.Types.ObjectId(unitId) }, { $set: { status: 'maintenance' } });
    await rejectAndEvaluate(carolsId);
    expect((await entry(entryId)).status).toBe('waiting');
  });
});

describe('waitlist ordering does not starve newer entries', () => {
  it('a notified entry holds its place only during the cooldown, then yields', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const body = selection({ items: [item(stock)], startAt: at(300), endAt: at(310) });
    const alicesId = await idOf(await expectStatus(book(alice, body), 201));
    const bobs = (await expectStatus(bob.post('/customer/waitlist', body), 201)).body.entry.id;
    const carols = (await expectStatus(carol.post('/customer/waitlist', body), 201)).body.entry.id;

    await rejectAndEvaluate(alicesId);
    expect((await entry(bobs)).status).toBe('notified');
    expect((await entry(carols)).status).toBe('waiting'); // Bob's notice holds the unit

    await evaluateWaitlist();
    expect((await entry(carols)).status).toBe('waiting'); // still inside Bob's cooldown

    // Bob's cooldown passes without a booking: Carol is told before Bob is re-told.
    await WaitlistEntry.updateOne(
      { _id: bobs },
      { $set: { notifiedAt: new Date(Date.now() - 13 * HOUR) } },
    );
    await evaluateWaitlist();
    expect(await entry(carols)).toMatchObject({ status: 'notified', notifyCount: 1 });
    expect((await entry(bobs)).notifyCount).toBe(1);

    // Entries that used every notice claim nothing and are never told again.
    await WaitlistEntry.updateMany(
      { _id: op({ $in: [bobs, carols].map((id) => new mongoose.Types.ObjectId(id)) }) },
      { $set: { notifiedAt: new Date(Date.now() - 13 * HOUR), notifyCount: 3 } },
    );
    const template = await entry(bobs);
    const dave = await signedIn(ctx.app, 'customer');
    const daveUser = await User.findOne({ role: 'customer' }).sort({ createdAt: -1 }).lean();
    expect(dave).toBeTruthy();
    const { _id, ...rest } = template;
    void _id;
    const daves = await WaitlistEntry.create({
      ...rest,
      customer: daveUser._id,
      status: 'waiting',
      notifyCount: 0,
      notifiedAt: null,
      history: [],
      createdAt: new Date(),
    });
    await evaluateWaitlist();
    expect((await entry(daves._id)).status).toBe('notified');
    expect((await entry(bobs)).notifyCount).toBe(3);
  });
});

// ---- uncertain retries need confirmation ---------------------------------------------------

describe('manual retry of an uncertain delivery', () => {
  it('requires explicit confirmation and records who decided, when and what', async () => {
    const uncertain = await makeJob({ status: 'uncertain', attemptCount: 1 });
    const refused = await expectStatus(
      vendor.post(`/vendor/automation/jobs/${uncertain._id}/retry`, {}),
      409,
    );
    expect(refused.body.error.code).toBe('CONFIRMATION_REQUIRED');
    expect(refused.body.error.message).toMatch(/may already have reached/);
    expect((await NotificationJob.findById(uncertain._id).lean()).status).toBe('uncertain');

    const accepted = await expectStatus(
      vendor.post(`/vendor/automation/jobs/${uncertain._id}/retry`, {
        confirmPossibleDuplicate: true,
      }),
      200,
    );
    expect(accepted.body.job.status).toBe('retry');
    expect(accepted.body.job.manualRetries).toEqual([
      expect.objectContaining({
        by: String(vendorUser._id),
        previousStatus: 'uncertain',
        decision: 'resend_uncertain_confirmed',
        acknowledgedPossibleDuplicate: true,
      }),
    ]);
    expect(new Date(accepted.body.job.manualRetries[0].at).getTime()).toBeGreaterThan(
      Date.now() - 60_000,
    );
  });

  it('a failed job can be retried without the duplicate warning; bodies are strict', async () => {
    const failed = await makeJob({ status: 'failed', attemptCount: 6 });
    await expectStatus(
      vendor.post(`/vendor/automation/jobs/${failed._id}/retry`, { anything: 1 }),
      422,
    );
    const res = await expectStatus(
      vendor.post(`/vendor/automation/jobs/${failed._id}/retry`, {}),
      200,
    );
    expect(res.body.job.manualRetries[0]).toMatchObject({
      decision: 'resend_failed',
      acknowledgedPossibleDuplicate: false,
    });
    await expectStatus(alice.post(`/vendor/automation/jobs/${failed._id}/retry`, {}), 403);
  });
});

// ---- Resend idempotency window ----------------------------------------------------------------

describe('automatic email resends stay inside Resend’s 24-hour deduplication window', () => {
  const ago = (ms) => new Date(Date.now() - ms);
  const lastSafe = RESEND_IDEMPOTENCY_WINDOW_MS - IDEMPOTENCY_SAFETY_MARGIN_MS;

  it('an abandoned email claim is retried inside the window, uncertain outside it', async () => {
    const claim = (windowStart) =>
      makeJob({
        status: 'processing',
        attemptCount: 1,
        attempts: [
          {
            number: 1,
            owner: 'express',
            startedAt: ago(10 * 60_000),
            providerCalledAt: ago(9 * 60_000),
          },
        ],
        leaseUntil: ago(60_000),
        claimToken: `token-${jobCounter}-abcdefghijklmnop`,
        idempotencyWindowStartedAt: windowStart,
      });
    const fresh = await claim(ago(2 * HOUR));
    const stale = await claim(ago(lastSafe + 60_000));
    await recoverExpiredJobs();
    expect((await NotificationJob.findById(fresh._id).lean()).status).toBe('retry');
    const parked = await NotificationJob.findById(stale._id).lean();
    expect(parked.status).toBe('uncertain');
    expect(parked.lastError.retryable).toBe(false);
  });

  it('the worker does not call the provider once the window has closed', async () => {
    await NotificationJob.updateMany(
      { status: op({ $in: ['pending', 'retry'] }) },
      { $set: { status: 'suppressed' } },
    );
    const provider = scriptedProvider('email', [{ outcome: 'delivered', providerMessageId: 'x' }]);
    const providers = { email: provider, whatsapp: provider };
    const inside = await makeJob({ idempotencyWindowStartedAt: ago(3 * HOUR), attemptCount: 1 });
    const outside = await makeJob({
      idempotencyWindowStartedAt: ago(RESEND_IDEMPOTENCY_WINDOW_MS + HOUR),
      attemptCount: 1,
    });
    await deliverJobs({ env: ctx.env, providers });
    expect(provider.calls.map((c) => c.jobId)).toEqual([String(inside._id)]);
    expect((await NotificationJob.findById(inside._id).lean()).status).toBe('delivered');
    const parked = await NotificationJob.findById(outside._id).lean();
    expect(parked).toMatchObject({ status: 'uncertain' });
    expect(parked.lastError.code).toBe('IDEMPOTENCY_WINDOW_EXPIRED');
    expect(parked.attempts.at(-1).providerCalledAt ?? null).toBeNull();
  });

  it('n8n is not handed an email whose window has closed', async () => {
    await NotificationJob.updateMany(
      { status: op({ $in: ['pending', 'retry'] }) },
      { $set: { status: 'suppressed' } },
    );
    await useDeliveryOwner('n8n', ctx.env);
    const outside = await makeJob({
      owner: 'n8n',
      idempotencyWindowStartedAt: ago(RESEND_IDEMPOTENCY_WINDOW_MS),
      attemptCount: 1,
    });
    const claimed = await expectStatus(n8n('post', '/jobs/claim', { limit: 5 }), 200);
    expect(claimed.body.items.map((i) => i.jobId)).not.toContain(String(outside._id));
    expect((await NotificationJob.findById(outside._id).lean()).status).toBe('uncertain');
    await useDeliveryOwner('express', ctx.env);
  });

  it('the first provider call opens the window; later attempts keep it', async () => {
    await NotificationJob.updateMany(
      { status: op({ $in: ['pending', 'retry'] }) },
      { $set: { status: 'suppressed' } },
    );
    const provider = scriptedProvider('email', [
      { outcome: 'retryable', errorCode: 'rate_limit', errorMessage: '429' },
    ]);
    const job = await makeJob();
    await deliverJobs({ env: ctx.env, providers: { email: provider, whatsapp: provider } });
    const first = (await NotificationJob.findById(job._id).lean()).idempotencyWindowStartedAt;
    expect(first).toBeInstanceOf(Date);
    await NotificationJob.updateOne({ _id: job._id }, { $set: { nextAttemptAt: ago(1000) } });
    await deliverJobs({ env: ctx.env, providers: { email: provider, whatsapp: provider } });
    const again = await NotificationJob.findById(job._id).lean();
    expect(again.attemptCount).toBe(2);
    expect(again.idempotencyWindowStartedAt.getTime()).toBe(first.getTime());
  });
});
