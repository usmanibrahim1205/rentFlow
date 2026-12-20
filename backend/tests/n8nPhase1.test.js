import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createProviders } from '../src/modules/automation/providers.js';
import {
  BusinessEvent,
  Notification,
  NotificationJob,
} from '../src/modules/automation/automation.models.js';
import {
  getDeliveryControl,
  setEventRouting,
  transferDeliveryOwner,
  updateDeliveryControl,
} from '../src/modules/automation/control.js';
import { createEventNotifier, repushReadyEvents } from '../src/modules/automation/handoff.js';
import {
  signEventPush,
  signIntegrationRequestV2,
} from '../src/modules/automation/integrationAuth.js';
import { signIntegrationRequest } from '../src/modules/automation/integrations.routes.js';
import {
  AutomationControl,
  DeliveryReceipt,
  DeliverySuppression,
  WorkflowError,
} from '../src/modules/automation/n8n.models.js';
import { redact } from '../src/modules/automation/n8nDelivery.js';
import {
  definitelyNotSent,
  nameUuid,
  providerIdempotencyKey,
  safeOutcome,
} from '../src/modules/automation/providerPolicy.js';
import { quietHoursState } from '../src/modules/automation/quietHours.js';
import {
  deliverJobs,
  processEvents,
  recoverExpiredJobs,
} from '../src/modules/automation/worker.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { op } from '../src/utils/query.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp, SERVICE_TOKEN } from './automationHelpers.js';
import { book, selection, stockedEquipment } from './reservationHelpers.js';

/**
 * Automation Phase 1 — the RentFlow side of the n8n integration: event handoff,
 * claims, dispatch, the pre-send checkpoint, provider-specific safety, receipts,
 * health, configuration, ownership and integration security.
 * Nothing here contacts a real provider; no message is ever sent.
 */

const RECEIPTS_TOKEN = 'test-n8n-receipts-token-fedcba9876543210fedcba';
const PUSH_SECRET = 'test-n8n-event-push-signing-secret-0123456789abcdef';
const MINUTE = 60_000;

let ctx;
let vendor;
const allowlist = [];

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp({
    DELIVERY_OWNER: 'n8n',
    N8N_RECEIPTS_TOKEN: RECEIPTS_TOKEN,
    N8N_EVENT_WEBHOOK_TOKEN: PUSH_SECRET,
    N8N_AUTH_FAILURE_LIMIT: '1000',
  });
  vendor = await signedIn(ctx.app, 'vendor');
  await transferDeliveryOwner('n8n', { env: ctx.env });
  await setEventRouting('n8n', { env: ctx.env });
  // Quiet hours and pacing are exercised explicitly where they matter.
  await updateDeliveryControl(
    {
      quietHours: { enabled: false },
      recipientLimits: { email: { perDay: 100 }, whatsapp: { perDay: 50 } },
    },
    { env: ctx.env },
  );
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

// ---- helpers ------------------------------------------------------------------------------

const nonce = () => randomUUID().replaceAll('-', '');

/** A v2-signed service request (method + path + body + single-use nonce). */
function n8n(method, path, body, opts = {}) {
  const {
    token = SERVICE_TOKEN,
    timestamp = String(Date.now()),
    n = nonce(),
    signPath,
    app = ctx.app,
  } = opts;
  const url = `/api/v1/integrations/n8n${path}`;
  const raw = body === undefined ? '' : JSON.stringify(body);
  const signature = signIntegrationRequestV2(token, {
    timestamp,
    nonce: n,
    method,
    path: signPath ?? url,
    rawBody: raw,
  });
  const req = request(app)
    [method](url)
    .set('Authorization', `Bearer ${token}`)
    .set('X-RentFlow-Timestamp', timestamp)
    .set('X-RentFlow-Signature-Version', '2')
    .set('X-RentFlow-Nonce', n)
    .set('X-RentFlow-Signature', signature);
  return body === undefined ? req : req.set('Content-Type', 'application/json').send(raw);
}

/** A legacy (v1) signed request, as the Phase 10B workflows send it. */
function n8nV1(method, path, body) {
  const raw = body === undefined ? '' : JSON.stringify(body);
  const ts = String(Date.now());
  const req = request(ctx.app)
    [method](`/api/v1/integrations/n8n${path}`)
    .set('Authorization', `Bearer ${SERVICE_TOKEN}`)
    .set('X-RentFlow-Timestamp', ts)
    .set('X-RentFlow-Signature', signIntegrationRequest(SERVICE_TOKEN, ts, raw));
  return body === undefined ? req : req.set('Content-Type', 'application/json').send(raw);
}

/** A signed-in customer, allowlisted for n8n dispatch, optionally WhatsApp-consenting. */
async function newCustomer({ whatsapp = true, allow = true } = {}) {
  const api = await signedIn(ctx.app, 'customer');
  const user = await User.findOne({ role: 'customer' }).sort({ createdAt: -1, _id: -1 }).lean();
  if (whatsapp) {
    await User.updateOne(
      { _id: user._id },
      {
        $set: {
          phone: `+92300${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`,
          phoneVerifiedAt: new Date(),
          'notificationPreferences.whatsappOptIn': true,
          'notificationPreferences.whatsappOptInAt': new Date(),
        },
      },
    );
  }
  if (allow) {
    allowlist.push(String(user._id));
    await updateDeliveryControl(
      { channels: { email: { allowlist }, whatsapp: { allowlist } } },
      { env: ctx.env },
    );
  }
  return { api, id: user._id };
}

/** Books a reservation and processes it: returns its handoff-ready reservation.created event. */
async function readyEvent(customer, { notifier = null } = {}) {
  const stock = await stockedEquipment(vendor, { units: 1 });
  const booked = await expectStatus(
    book(customer.api, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
    201,
  );
  const reservation = await Reservation.findOne({ reference: booked.body.reservation.reference });
  await processEvents({ env: ctx.env, notifier });
  return BusinessEvent.findOne({
    reservation: reservation._id,
    type: 'reservation.created',
  }).lean();
}

/** Closes every open handoff and waiting job, so a test sees only its own work. */
async function isolate() {
  await BusinessEvent.updateMany(
    { 'handoff.state': op({ $in: ['ready', 'claimed'] }) },
    { $set: { 'handoff.state': 'expired' } },
  );
  await NotificationJob.updateMany(
    { status: op({ $in: ['pending', 'retry', 'deferred', 'processing'] }) },
    { $set: { status: 'suppressed' } },
  );
  await AutomationControl.updateOne(
    { _id: 'delivery' },
    {
      $set: {
        'pacing.whatsapp.nextAllowedAt': null,
        'pacing.whatsapp.transportNextAllowedAt': null,
      },
    },
  );
}

async function claimAndDispatch(event, channels = ['email', 'whatsapp']) {
  const claim = await expectStatus(n8n('post', `/events/${event._id}/claim`, {}), 200);
  return expectStatus(
    n8n('post', `/events/${event._id}/dispatch`, {
      claimToken: claim.body.item.claimToken,
      template: 'reservation_received',
      templateVersion: 'v1',
      channels,
    }),
    200,
  );
}

async function claimMessage(eventId, channel) {
  await AutomationControl.updateOne(
    { _id: 'delivery' },
    {
      $set: {
        'pacing.whatsapp.nextAllowedAt': null,
        'pacing.whatsapp.transportNextAllowedAt': null,
      },
    },
  );
  const res = await expectStatus(
    n8n('post', '/jobs/claim', {
      limit: 5,
      channels: [channel],
      ...(eventId && { eventId: String(eventId) }),
    }),
    200,
  );
  return res.body.items[0];
}

// ---- event persistence and handoff ---------------------------------------------------------

describe('event handoff', () => {
  it('writes in-app notifications, creates no external job and marks the event ready', async () => {
    await isolate();
    const pushed = [];
    const customer = await newCustomer();
    const event = await readyEvent(customer, {
      notifier: async (payload) => {
        pushed.push(payload);
        return { ok: true };
      },
    });
    expect(event.status).toBe('processed');
    expect(event.handoff).toMatchObject({ state: 'ready', claimCount: 0 });
    expect(event.handoff.notify.notifiedAt).toBeTruthy();
    expect(await NotificationJob.countDocuments({ event: event._id })).toBe(0);
    expect(await Notification.countDocuments({ recipient: customer.id })).toBeGreaterThan(0);
    // The push carries identifiers only — no names, addresses or phone numbers.
    expect(pushed).toEqual([{ eventId: event._id, type: 'reservation.created' }]);
  });

  it('keeps business operations independent of n8n: a failed push is recorded and retried', async () => {
    await isolate();
    const customer = await newCustomer();
    const down = createEventNotifier({
      N8N_EVENT_WEBHOOK_URL: 'http://127.0.0.1:9/webhook/rentflow',
      N8N_EVENT_WEBHOOK_TOKEN: 'x'.repeat(40),
      N8N_EVENT_WEBHOOK_TIMEOUT_MS: 500,
    });
    const event = await readyEvent(customer, { notifier: down }); // the booking itself succeeded
    expect(event.handoff.state).toBe('ready');
    expect(event.handoff.notify.notifiedAt).toBeNull();
    expect(['NETWORK_ERROR', 'TIMEOUT']).toContain(event.handoff.notify.lastError);
    expect(event.handoff.notify.nextAt.getTime()).toBeGreaterThan(Date.now());

    // Later, n8n is back: the re-push loop delivers it.
    const received = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        received.push({ headers: req.headers, body: JSON.parse(body) });
        res.end('{}');
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const up = createEventNotifier({
      N8N_EVENT_WEBHOOK_URL: `http://127.0.0.1:${server.address().port}/webhook/rentflow`,
      N8N_EVENT_WEBHOOK_TOKEN: 'y'.repeat(40),
      N8N_EVENT_WEBHOOK_TIMEOUT_MS: 2000,
    });
    const result = await repushReadyEvents({
      notifier: up,
      now: new Date(Date.now() + 10 * MINUTE),
    });
    server.close();
    expect(result.pushed).toBe(1);
    expect(received.map((r) => r.body)).toEqual([
      { eventId: String(event._id), type: 'reservation.created' },
    ]);
    // Phase 2B: the push is signed with a short-lived JWT; the secret itself is never sent.
    const [{ headers }] = received;
    expect(JSON.stringify(headers)).not.toContain('y'.repeat(40));
    expect(headers['x-rentflow-token']).toBeUndefined();
    const claims = jwt.verify(headers.authorization.slice(7), 'y'.repeat(40), {
      algorithms: ['HS256'],
      audience: 'rentflow-n8n-event-intake',
      issuer: 'rentflow',
    });
    expect(claims).toMatchObject({
      evt: String(event._id),
      etype: 'reservation.created',
      mth: 'POST',
    });
    expect(claims.exp - claims.iat).toBe(60);
    const after = await BusinessEvent.findById(event._id).lean();
    expect(after.handoff.notify).toMatchObject({ attempts: 2, lastError: null });

    // Even without any push, n8n's sweep finds a ready event.
    const unpushed = await readyEvent(customer); // no notifier configured at all
    const sweep = await expectStatus(n8n('post', '/events/claim', { limit: 10 }), 200);
    expect(sweep.body.items.map((i) => i.eventId)).toEqual(
      expect.arrayContaining([String(event._id), String(unpushed._id)]),
    );
    expect(Object.keys(sweep.body.items[0]).sort()).toEqual(
      ['claimCount', 'claimToken', 'claimedUntil', 'eventId', 'occurredAt', 'type'].sort(),
    );
  });

  it('hands each event to exactly one of many concurrent claimers', async () => {
    await isolate();
    const customer = await newCustomer();
    const events = [];
    for (let i = 0; i < 4; i += 1) events.push(await readyEvent(customer));
    const responses = await Promise.all([
      ...Array.from({ length: 6 }, () => n8n('post', '/events/claim', { limit: 1 })),
      ...events.map((e) => n8n('post', `/events/${e._id}/claim`, {})),
    ]);
    const claimed = responses.flatMap((r) =>
      r.status === 200 ? (r.body.items ?? [r.body.item]).map((i) => i.eventId) : [],
    );
    expect(claimed.sort()).toEqual(events.map((e) => String(e._id)).sort());
    for (const r of responses.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('EVENT_CLAIMED');
    }
  });

  it('recovers expired claims; the old claim can no longer dispatch', async () => {
    await isolate();
    const event = await readyEvent(await newCustomer());
    const first = await expectStatus(n8n('post', `/events/${event._id}/claim`, {}), 200);
    await BusinessEvent.updateOne(
      { _id: event._id },
      { $set: { 'handoff.claimedUntil': new Date(Date.now() - 1000) } },
    );
    const second = await expectStatus(n8n('post', '/events/claim', { limit: 5 }), 200);
    const reclaimed = second.body.items.find((i) => i.eventId === String(event._id));
    expect(reclaimed.claimCount).toBe(2);
    expect(reclaimed.claimToken).not.toBe(first.body.item.claimToken);
    const stale = await n8n('post', `/events/${event._id}/dispatch`, {
      claimToken: first.body.item.claimToken,
      template: 'reservation_received',
      channels: ['email'],
    });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_CLAIM');
  });

  it('closes events that are too old or claimed too often without a dispatch', async () => {
    await isolate();
    const customer = await newCustomer();
    const old = await readyEvent(customer);
    await BusinessEvent.updateOne(
      { _id: old._id },
      { $set: { occurredAt: new Date(Date.now() - 2 * 24 * 60 * MINUTE) } },
    );
    const looping = await readyEvent(customer);
    await BusinessEvent.updateOne(
      { _id: looping._id },
      {
        $set: {
          'handoff.state': 'claimed',
          'handoff.claimCount': 5,
          'handoff.claimedUntil': new Date(Date.now() - 1000),
        },
      },
    );
    await expectStatus(n8n('post', '/events/claim', { limit: 5 }), 200);
    expect((await BusinessEvent.findById(old._id).lean()).handoff.state).toBe('expired');
    expect((await BusinessEvent.findById(looping._id).lean()).handoff.state).toBe('failed');
  });
});

// ---- dispatch ---------------------------------------------------------------------------------

describe('dispatch', () => {
  it('is repeat-safe: duplicate and concurrent dispatches create one message per channel', async () => {
    await isolate();
    const event = await readyEvent(await newCustomer());
    const claim = await expectStatus(n8n('post', `/events/${event._id}/claim`, {}), 200);
    const body = {
      claimToken: claim.body.item.claimToken,
      template: 'reservation_received',
      templateVersion: 'v3',
      channels: ['email', 'whatsapp'],
    };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => n8n('post', `/events/${event._id}/dispatch`, body)),
    );
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.duplicate === false)).toHaveLength(1);
    const jobs = await NotificationJob.find({ event: event._id }).lean();
    expect(jobs.map((j) => j.channel).sort()).toEqual(['email', 'whatsapp']);
    expect(jobs.every((j) => j.origin === 'dispatch' && j.owner === 'n8n')).toBe(true);
    expect(jobs[0].templateVersion).toBe('v3');
    const again = await expectStatus(n8n('post', `/events/${event._id}/dispatch`, body), 200);
    expect(again.body).toMatchObject({ duplicate: true });
    expect(again.body.messages).toHaveLength(2);
    expect(await NotificationJob.countDocuments({ event: event._id })).toBe(2);
    expect((await BusinessEvent.findById(event._id).lean()).handoff.state).toBe('dispatched');
  });

  it('rejects templates that do not belong to the event type, and malformed requests', async () => {
    await isolate();
    const event = await readyEvent(await newCustomer());
    const claim = await expectStatus(n8n('post', `/events/${event._id}/claim`, {}), 200);
    const token = claim.body.item.claimToken;
    const wrong = await n8n('post', `/events/${event._id}/dispatch`, {
      claimToken: token,
      template: 'overdue_reminder',
      channels: ['email'],
    });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('TEMPLATE_NOT_ALLOWED');
    for (const bad of [
      { claimToken: token, channels: ['email'] }, // channels without a template
      { claimToken: token, template: 'reservation_received', channels: ['sms'] },
      { claimToken: token, template: 'reservation_received', channels: ['email', 'email'] },
      { claimToken: token, template: 'reservation_received', channels: [], to: 'x@example.com' },
    ]) {
      expect((await n8n('post', `/events/${event._id}/dispatch`, bad)).status).toBe(422);
    }
    expect(await NotificationJob.countDocuments({ event: event._id })).toBe(0);
    // A decision to send nothing is a valid dispatch.
    const none = await expectStatus(
      n8n('post', `/events/${event._id}/dispatch`, { claimToken: token, channels: [] }),
      200,
    );
    expect(none.body).toMatchObject({ dispatched: true, messages: [], skipped: [] });
  });

  it('chooses the recipient itself and enforces consent and the allowlist audience', async () => {
    await isolate();
    const noWhatsapp = await newCustomer({ whatsapp: false });
    const first = await readyEvent(noWhatsapp);
    const dispatched = await claimAndDispatch(first);
    expect(dispatched.body.skipped).toEqual([{ channel: 'whatsapp', reason: 'NO_CONSENT' }]);
    const [job] = await NotificationJob.find({ event: first._id }).lean();
    expect(String(job.recipient)).toBe(String(noWhatsapp.id)); // the event's own customer

    const outsider = await newCustomer({ allow: false });
    const second = await readyEvent(outsider);
    const blocked = await claimAndDispatch(second);
    expect(blocked.body.skipped.map((s) => s.reason)).toEqual([
      'NOT_ALLOWLISTED',
      'NOT_ALLOWLISTED',
    ]);
    expect(await NotificationJob.countDocuments({ event: second._id })).toBe(0);

    // Email notifications switched off by the customer.
    const optedOut = await newCustomer();
    await User.updateOne(
      { _id: optedOut.id },
      { $set: { 'notificationPreferences.emailUpdates': false } },
    );
    const third = await readyEvent(optedOut);
    const out = await claimAndDispatch(third, ['email']);
    expect(out.body.skipped).toEqual([{ channel: 'email', reason: 'NO_CONSENT' }]);
  });

  it('the verified audience cannot be activated before recipient verification exists', async () => {
    await expect(
      updateDeliveryControl({ channels: { email: { audience: 'verified' } } }, { env: ctx.env }),
    ).rejects.toMatchObject({ code: 'LIVE_DELIVERY_NOT_READY' });
    expect((await getDeliveryControl(ctx.env)).channels.email.audience).toBe('allowlist');
  });

  it('does not create messages for events that are no longer relevant', async () => {
    await isolate();
    const customer = await newCustomer();
    const event = await readyEvent(customer);
    // A pickup reminder for a reservation that was cancelled meanwhile.
    const [reminder] = await BusinessEvent.create([
      {
        type: 'reminder.pickup',
        occurredAt: new Date(),
        reservation: event.reservation,
        customer: customer.id,
        entity: { kind: 'reservation', id: event.reservation },
        actorType: 'system',
        data: {},
        status: 'pending',
      },
    ]);
    await Reservation.updateOne({ _id: event.reservation }, { $set: { status: 'cancelled' } });
    await processEvents({ env: ctx.env });
    const claim = await expectStatus(n8n('post', `/events/${reminder._id}/claim`, {}), 200);
    const res = await expectStatus(
      n8n('post', `/events/${reminder._id}/dispatch`, {
        claimToken: claim.body.item.claimToken,
        template: 'pickup_reminder',
        channels: ['email'],
      }),
      200,
    );
    expect(res.body.skipped[0].reason).toMatch(/^NOT_RELEVANT: Reservation is cancelled/);
  });

  it('suppresses an already-dispatched message that became irrelevant before it was claimed', async () => {
    await isolate();
    const customer = await newCustomer();
    const event = await readyEvent(customer);
    const [reminder] = await BusinessEvent.create([
      {
        type: 'reminder.pickup',
        occurredAt: new Date(),
        reservation: event.reservation,
        customer: customer.id,
        entity: { kind: 'reservation', id: event.reservation },
        actorType: 'system',
        data: {},
        status: 'pending',
      },
    ]);
    await Reservation.updateOne({ _id: event.reservation }, { $set: { status: 'confirmed' } });
    await processEvents({ env: ctx.env });
    const claim = await expectStatus(n8n('post', `/events/${reminder._id}/claim`, {}), 200);
    await expectStatus(
      n8n('post', `/events/${reminder._id}/dispatch`, {
        claimToken: claim.body.item.claimToken,
        template: 'pickup_reminder',
        channels: ['email'],
      }),
      200,
    );
    // Rescheduled after the dispatch: the reminder's pickup time is stale.
    await Reservation.updateOne(
      { _id: event.reservation },
      { $set: { startAt: new Date(Date.now() + 72 * 60 * MINUTE) } },
    );
    expect(await claimMessage(reminder._id, 'email')).toBeUndefined();
    const [job] = await NotificationJob.find({ event: reminder._id }).lean();
    expect(job).toMatchObject({ status: 'suppressed', suppressedReason: 'Pickup time changed' });
  });
});

// ---- messages: claim, checkpoint, results ----------------------------------------------------

describe('message claims and the pre-send checkpoint', () => {
  it('releases address and variables only to a claim; n8n renders, RentFlow checks first', async () => {
    await isolate();
    const customer = await newCustomer();
    const event = await readyEvent(customer);
    await claimAndDispatch(event, ['email']);
    const item = await claimMessage(event._id, 'email');
    expect(item).toMatchObject({
      origin: 'dispatch',
      channel: 'email',
      template: 'reservation_received',
      templateVersion: 'v1',
      checkpointRequired: true,
      recipient: { address: expect.stringMatching(/@example\.test$/) },
    });
    expect(item).not.toHaveProperty('html');
    expect(item).not.toHaveProperty('text');
    expect(Object.keys(item.vars).some((k) => /email|phone/i.test(k))).toBe(false);

    const go = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/sending`, {
        claimToken: item.claimToken,
        provider: 'brevo',
        executionId: 'exec-1',
      }),
      200,
    );
    expect(go.body).toMatchObject({ proceed: true, provider: 'brevo', idempotent: true });
    expect(go.body.idempotencyKey).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    // Brevo: a repeated checkpoint inside the window gets the SAME key (harmless).
    const repeat = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/sending`, {
        claimToken: item.claimToken,
        provider: 'brevo',
      }),
      200,
    );
    expect(repeat.body).toMatchObject({ proceed: true, repeat: true });
    expect(repeat.body.idempotencyKey).toBe(go.body.idempotencyKey);
    // A provider that cannot send this channel is refused.
    const wrongProvider = await n8n('post', `/jobs/${item.jobId}/sending`, {
      claimToken: item.claimToken,
      provider: 'waha',
    });
    expect(wrongProvider.status).toBe(422);

    const done = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/result`, {
        claimToken: item.claimToken,
        outcome: 'delivered',
        provider: 'brevo',
        providerMessageId: `<brevo-${randomUUID()}@relay>`,
        templateId: 'brevo-12',
        templateVersion: 'v1',
        executionId: 'exec-1',
      }),
      200,
    );
    expect(done.body).toEqual({ accepted: true, duplicate: false, status: 'delivered' });
    // Duplicate result report: recognised and ignored.
    const dup = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/result`, {
        claimToken: item.claimToken,
        outcome: 'permanent',
      }),
      200,
    );
    expect(dup.body).toMatchObject({ accepted: false, duplicate: true, status: 'delivered' });
    const job = await NotificationJob.findById(item.jobId).lean();
    expect(job).toMatchObject({
      status: 'delivered',
      provider: 'brevo',
      idempotencyProvider: 'brevo',
      templateId: 'brevo-12',
      confirmedDeliveredAt: null, // accepted by the provider is not "delivered"
    });
    expect(job.attempts[0]).toMatchObject({
      provider: 'brevo',
      idempotentProvider: true,
      executionId: 'exec-1',
      templateVersion: 'v1',
    });
    expect(job.attempts[0].addressHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("origin 'dispatch' claims only messages n8n dispatched, never legacy pre-rendered jobs", async () => {
    await isolate();
    const customer = await newCustomer();
    const [legacy] = await NotificationJob.create([
      {
        template: 'reservation_confirmed',
        channel: 'email',
        recipient: customer.id,
        notBefore: new Date(),
        nextAttemptAt: new Date(),
        status: 'pending',
        owner: 'n8n',
        jobKey: `legacy-${randomUUID()}`,
        idempotencyKey: `legacy-${randomUUID()}`,
        vars: {
          reference: 'RF-LEGACY',
          equipment: 'Legacy job',
          startAt: new Date(),
          endAt: new Date(),
        },
      },
    ]);
    const event = await readyEvent(customer);
    await claimAndDispatch(event, ['email']);

    const phase2 = await expectStatus(
      n8n('post', '/jobs/claim', { limit: 5, channels: ['email'], origin: 'dispatch' }),
      200,
    );
    expect(phase2.body.items).toHaveLength(1);
    expect(phase2.body.items[0]).toMatchObject({ origin: 'dispatch', checkpointRequired: true });
    expect((await NotificationJob.findById(legacy._id).lean()).status).toBe('pending');

    // Without the filter (the Phase 10B workflows) the legacy job is still handed over.
    const old = await expectStatus(
      n8n('post', '/jobs/claim', { limit: 5, channels: ['email'] }),
      200,
    );
    expect(old.body.items.map((i) => i.jobId)).toEqual([String(legacy._id)]);
    await expectStatus(n8n('post', '/jobs/claim', { origin: 'planner' }), 422);
  });

  it('WAHA: a second checkpoint for the same claim is refused (no double send)', async () => {
    await isolate();
    const event = await readyEvent(await newCustomer());
    await claimAndDispatch(event, ['whatsapp']);
    const item = await claimMessage(event._id, 'whatsapp');
    const go = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/sending`, { claimToken: item.claimToken, provider: 'waha' }),
      200,
    );
    expect(go.body).toMatchObject({ proceed: true, idempotent: false, idempotencyKey: null });
    const again = await n8n('post', `/jobs/${item.jobId}/sending`, {
      claimToken: item.claimToken,
      provider: 'waha',
    });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CHECKPOINT_REPEATED');
  });

  it('WAHA: a timeout or 5xx after the checkpoint is uncertain, never retried; 429 is retried', async () => {
    await isolate();
    const customer = await newCustomer();
    const outcomes = [];
    for (const errorCode of ['TIMEOUT', 'HTTP_503', 'HTTP_429']) {
      const event = await readyEvent(customer);
      await claimAndDispatch(event, ['whatsapp']);
      const item = await claimMessage(event._id, 'whatsapp');
      await expectStatus(
        n8n('post', `/jobs/${item.jobId}/sending`, {
          claimToken: item.claimToken,
          provider: 'waha',
        }),
        200,
      );
      const res = await expectStatus(
        n8n('post', `/jobs/${item.jobId}/result`, {
          claimToken: item.claimToken,
          outcome: 'retryable',
          provider: 'waha',
          errorCode,
        }),
        200,
      );
      outcomes.push(res.body.status);
    }
    expect(outcomes).toEqual(['uncertain', 'uncertain', 'retry']);
  });

  it('Brevo: an uncertain result inside the 30-minute window is retried with the same key', async () => {
    await isolate();
    const event = await readyEvent(await newCustomer());
    await claimAndDispatch(event, ['email']);
    const item = await claimMessage(event._id, 'email');
    const go = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/sending`, {
        claimToken: item.claimToken,
        provider: 'brevo',
      }),
      200,
    );
    const res = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/result`, {
        claimToken: item.claimToken,
        outcome: 'uncertain',
        provider: 'brevo',
        errorCode: 'TIMEOUT',
      }),
      200,
    );
    expect(res.body.status).toBe('retry');
    await NotificationJob.updateOne({ _id: item.jobId }, { $set: { nextAttemptAt: new Date() } });
    const next = await claimMessage(event._id, 'email');
    expect(next.jobId).toBe(item.jobId);
    const second = await expectStatus(
      n8n('post', `/jobs/${next.jobId}/sending`, {
        claimToken: next.claimToken,
        provider: 'brevo',
      }),
      200,
    );
    expect(second.body.idempotencyKey).toBe(go.body.idempotencyKey);

    // Outside the safety window (20 min used of 30), the same report stays uncertain.
    await NotificationJob.updateOne(
      { _id: item.jobId },
      { $set: { idempotencyWindowStartedAt: new Date(Date.now() - 21 * MINUTE) } },
    );
    const late = await expectStatus(
      n8n('post', `/jobs/${next.jobId}/result`, {
        claimToken: next.claimToken,
        outcome: 'uncertain',
        provider: 'brevo',
        errorCode: 'TIMEOUT',
      }),
      200,
    );
    expect(late.body.status).toBe('uncertain');
  });

  it('recovers expired claims by provider: unsent → retry, WAHA sent → uncertain, Brevo → retry', async () => {
    await isolate();
    const customer = await newCustomer();
    const make = async (channel, provider) => {
      const event = await readyEvent(customer);
      await claimAndDispatch(event, [channel]);
      const item = await claimMessage(event._id, channel);
      if (provider) {
        await expectStatus(
          n8n('post', `/jobs/${item.jobId}/sending`, { claimToken: item.claimToken, provider }),
          200,
        );
      }
      await NotificationJob.updateOne(
        { _id: item.jobId },
        { $set: { leaseUntil: new Date(Date.now() - 1000) } },
      );
      return item;
    };
    const unsent = await make('whatsapp', null);
    const wahaSent = await make('whatsapp', 'waha');
    const brevoSent = await make('email', 'brevo');
    // A checkpoint after the claim expired is refused: n8n must not send.
    const late = await n8n('post', `/jobs/${unsent.jobId}/sending`, {
      claimToken: unsent.claimToken,
      provider: 'waha',
    });
    expect(late.body.error.code).toBe('CLAIM_EXPIRED');
    expect(await recoverExpiredJobs()).toBeGreaterThanOrEqual(3);
    const status = async (item) => (await NotificationJob.findById(item.jobId).lean()).status;
    expect(await status(unsent)).toBe('retry');
    expect(await status(wahaSent)).toBe('uncertain');
    expect(await status(brevoSent)).toBe('retry');
    // The abandoned claim's late result is rejected.
    const stale = await n8n('post', `/jobs/${wahaSent.jobId}/result`, {
      claimToken: wahaSent.claimToken,
      outcome: 'delivered',
    });
    expect(stale.status).toBe(409);
  });

  it('defers instead of sending during quiet hours, pauses and provider outages', async () => {
    await isolate();
    const customer = await newCustomer();
    const event = await readyEvent(customer);
    await claimAndDispatch(event, ['email', 'whatsapp']);
    const hour = Number(
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Karachi',
        hour: '2-digit',
        hourCycle: 'h23',
      }).format(new Date()),
    );
    const hh = (h) => `${String((h + 24) % 24).padStart(2, '0')}:00`;
    await updateDeliveryControl(
      { quietHours: { enabled: true, start: hh(hour), end: hh(hour + 2) } },
      { env: ctx.env },
    );
    const quiet = await expectStatus(
      n8n('post', '/jobs/claim', { limit: 5, eventId: String(event._id) }),
      200,
    );
    expect(quiet.body.items.map((i) => i.channel)).toEqual(['email']); // email has no quiet hours
    expect(quiet.body.blocked.whatsapp.reason).toBe('QUIET_HOURS');
    const config = await expectStatus(n8n('get', '/config'), 200);
    expect(config.body.config.quietHours).toMatchObject({ active: true, appliesTo: ['whatsapp'] });

    // Quiet hours start between the claim and the checkpoint → deferred, nothing sent.
    await updateDeliveryControl({ quietHours: { enabled: false } }, { env: ctx.env });
    const wa = await claimMessage(event._id, 'whatsapp');
    await updateDeliveryControl({ quietHours: { enabled: true } }, { env: ctx.env });
    const stop = await expectStatus(
      n8n('post', `/jobs/${wa.jobId}/sending`, { claimToken: wa.claimToken, provider: 'waha' }),
      200,
    );
    expect(stop.body).toEqual({ proceed: false, status: 'deferred', reason: 'QUIET_HOURS' });
    const deferred = await NotificationJob.findById(wa.jobId).lean();
    expect(deferred).toMatchObject({ status: 'deferred', deferral: { reason: 'QUIET_HOURS' } });
    expect(deferred.attempts[0].providerCalledAt ?? null).toBeNull();
    expect(deferred.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    await updateDeliveryControl({ quietHours: { enabled: false } }, { env: ctx.env });

    // Administrative pause.
    await NotificationJob.updateOne({ _id: wa.jobId }, { $set: { nextAttemptAt: new Date() } });
    await updateDeliveryControl({ pause: { all: true, reason: 'maintenance' } }, { env: ctx.env });
    const paused = await expectStatus(n8n('post', '/jobs/claim', { limit: 5 }), 200);
    expect(paused.body.items).toEqual([]);
    expect(paused.body.blocked).toMatchObject({ email: { reason: 'PAUSED' } });
    await updateDeliveryControl({ pause: { all: false } }, { env: ctx.env });

    // A fresh "unavailable" provider snapshot holds that channel back.
    await expectStatus(
      n8n('post', '/health', {
        kind: 'provider',
        name: 'waha',
        channel: 'whatsapp',
        state: 'unavailable',
        detail: 'session STOPPED',
        checkedAt: new Date().toISOString(),
      }),
      200,
    );
    const offline = await expectStatus(
      n8n('post', '/jobs/claim', { limit: 5, channels: ['whatsapp'] }),
      200,
    );
    expect(offline.body.blocked.whatsapp.reason).toBe('PROVIDER_UNAVAILABLE');
    await expectStatus(
      n8n('post', '/health', {
        kind: 'provider',
        name: 'waha',
        channel: 'whatsapp',
        state: 'healthy',
        checkedAt: new Date().toISOString(),
      }),
      200,
    );
  });

  it('paces WhatsApp at the pre-send checkpoint: overlapping executions get one slot, no attempt used', async () => {
    await isolate();
    const customer = await newCustomer();
    const events = [await readyEvent(customer), await readyEvent(customer)];
    for (const event of events) await claimAndDispatch(event, ['whatsapp']);
    const a = await claimMessage(events[0]._id, 'whatsapp');
    // Claim-time check is advisory: a second WhatsApp message is not handed out while one is
    // between claim and result.
    const blocked = await expectStatus(
      n8n('post', '/jobs/claim', { limit: 5, channels: ['whatsapp'] }),
      200,
    );
    expect(blocked.body.items).toHaveLength(0);
    expect(blocked.body.blocked.whatsapp.reason).toBe('PACING');
    // Two executions that both got past the advisory claim check (a race): simulated by
    // claiming B while A is briefly not marked processing.
    await NotificationJob.updateOne({ _id: a.jobId }, { $set: { status: 'retry' } });
    const b = await claimMessage(events[1]._id, 'whatsapp');
    await NotificationJob.updateOne({ _id: a.jobId }, { $set: { status: 'processing' } });
    expect(b).toBeDefined();

    const answers = await Promise.all(
      [a, b].map((item) =>
        expectStatus(
          n8n('post', `/jobs/${item.jobId}/sending`, {
            claimToken: item.claimToken,
            provider: 'waha',
          }),
          200,
        ),
      ),
    );
    const winners = answers.filter((r) => r.body.proceed === true);
    const losers = answers.filter((r) => r.body.proceed === false);
    expect(winners).toHaveLength(1);
    expect(winners[0].body.sendWithinMs).toBe(5000);
    expect(losers[0].body).toMatchObject({ status: 'paced', reason: 'PACING', attemptUsed: false });
    const winner = answers[0].body.proceed ? a : b;
    const loser = winner === a ? b : a;
    const control = await AutomationControl.findById('delivery').lean();
    const cpAt = (await NotificationJob.findById(winner.jobId).lean()).attempts[0].providerCalledAt;
    // Reserved from the latest possible send start: checkpoint + 10 s window + 30 s interval.
    expect(control.pacing.whatsapp.nextAllowedAt.getTime()).toBe(cpAt.getTime() + 40_000);
    expect(control.pacing.whatsapp.slotHolder).toBe(`${winner.jobId}:1`);
    // The loser used no delivery attempt and waits for the slot.
    const paced = await NotificationJob.findById(loser.jobId).lean();
    expect(paced).toMatchObject({
      status: 'deferred',
      attemptCount: 0,
      deferral: { reason: 'PACING', count: 0 },
    });
    expect(paced.attempts).toHaveLength(0);
    expect(paced.nextAttemptAt.getTime()).toBe(control.pacing.whatsapp.nextAllowedAt.getTime());
    // Its stale claim token can no longer report anything.
    await expectStatus(
      n8n('post', `/jobs/${loser.jobId}/sending`, {
        claimToken: loser.claimToken,
        provider: 'waha',
      }),
      409,
    );

    // The result reports when n8n really started the request: the next slot opens 30 s later.
    const sendAttemptAt = new Date(cpAt.getTime() + 250);
    await new Promise((resolve) => setTimeout(resolve, 400)); // the request "took" a moment
    await expectStatus(
      n8n('post', `/jobs/${winner.jobId}/result`, {
        claimToken: winner.claimToken,
        outcome: 'delivered',
        provider: 'waha',
        providerMessageId: 'wa-pacing-1',
        sendAttemptAt: sendAttemptAt.toISOString(),
      }),
      200,
    );
    const settled = await AutomationControl.findById('delivery').lean();
    expect(settled.pacing.whatsapp).toMatchObject({ slotHolder: null });
    expect(settled.pacing.whatsapp.nextAllowedAt.getTime()).toBe(sendAttemptAt.getTime() + 30_000);
    expect(settled.pacing.whatsapp.lastSendAttemptAt.getTime()).toBe(sendAttemptAt.getTime());
    const sent = await NotificationJob.findById(winner.jobId).lean();
    expect(sent.attempts[0].sendAttemptAt.getTime()).toBe(sendAttemptAt.getTime());
    // Still inside the interval: nothing is handed out.
    const early = await expectStatus(
      n8n('post', '/jobs/claim', { limit: 5, channels: ['whatsapp'] }),
      200,
    );
    expect(early.body.items).toHaveLength(0);
    expect(new Date(early.body.blocked.whatsapp.until).getTime()).toBe(
      sendAttemptAt.getTime() + 30_000,
    );
  });

  it('clamps the reported send time to the checkpoint window and hands back an unused slot', async () => {
    await isolate();
    const customer = await newCustomer();
    const event = await readyEvent(customer);
    await claimAndDispatch(event, ['whatsapp']);
    await AutomationControl.updateOne(
      { _id: 'delivery' },
      { $set: { 'pacing.whatsapp.lastSendAttemptAt': null } },
    );
    let item = await claimMessage(event._id, 'whatsapp');
    let cp = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/sending`, { claimToken: item.claimToken, provider: 'waha' }),
      200,
    );
    expect(cp.body.proceed).toBe(true);
    // n8n was too slow to start the request: it does not send and reports SEND_WINDOW_MISSED.
    await expectStatus(
      n8n('post', `/jobs/${item.jobId}/result`, {
        claimToken: item.claimToken,
        outcome: 'deferred',
        provider: 'waha',
        errorCode: 'SEND_WINDOW_MISSED',
        retryAfterMs: 0,
      }),
      200,
    );
    let job = await NotificationJob.findById(item.jobId).lean();
    expect(job.status).toBe('deferred'); // certainly not sent; attempt budget kept
    expect(job.maxAttempts).toBe(7);
    expect(job.attempts[0].providerCalledAt).toBeNull();
    let control = await AutomationControl.findById('delivery').lean();
    expect(control.pacing.whatsapp.slotHolder).toBeNull();
    expect(control.pacing.whatsapp.nextAllowedAt.getTime()).toBeLessThanOrEqual(Date.now());

    // A reported send time outside [checkpoint, checkpoint + window] is clamped.
    await NotificationJob.updateOne({ _id: item.jobId }, { $set: { nextAttemptAt: new Date() } });
    item = await claimMessage(event._id, 'whatsapp');
    cp = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/sending`, { claimToken: item.claimToken, provider: 'waha' }),
      200,
    );
    expect(cp.body.proceed).toBe(true);
    job = await NotificationJob.findById(item.jobId).lean();
    const cpAt = job.attempts[1].providerCalledAt.getTime();
    await expectStatus(
      n8n('post', `/jobs/${item.jobId}/result`, {
        claimToken: item.claimToken,
        outcome: 'delivered',
        provider: 'waha',
        providerMessageId: 'wa-pacing-2',
        sendAttemptAt: new Date(cpAt - 60_000).toISOString(), // a clock far behind
      }),
      200,
    );
    control = await AutomationControl.findById('delivery').lean();
    expect(control.pacing.whatsapp.lastSendAttemptAt.getTime()).toBe(cpAt);
    expect(control.pacing.whatsapp.nextAllowedAt.getTime()).toBe(cpAt + 30_000);
  });

  it('a crash after the checkpoint keeps the conservative reservation; the next slot waits', async () => {
    await isolate();
    const customer = await newCustomer();
    const events = [await readyEvent(customer), await readyEvent(customer)];
    for (const event of events) await claimAndDispatch(event, ['whatsapp']);
    const a = await claimMessage(events[0]._id, 'whatsapp');
    await expectStatus(
      n8n('post', `/jobs/${a.jobId}/sending`, { claimToken: a.claimToken, provider: 'waha' }),
      200,
    );
    const reserved = (await AutomationControl.findById('delivery').lean()).pacing.whatsapp
      .nextAllowedAt;
    // n8n dies: no result. The lease expires and recovery parks A as uncertain (WAHA).
    await NotificationJob.updateOne({ _id: a.jobId }, { $set: { leaseUntil: new Date(0) } });
    await recoverExpiredJobs();
    expect((await NotificationJob.findById(a.jobId).lean()).status).toBe('uncertain');
    // The reservation still stands (A may have sent at the end of its window).
    const control = await AutomationControl.findById('delivery').lean();
    expect(control.pacing.whatsapp.nextAllowedAt.getTime()).toBe(reserved.getTime());
    const res = await expectStatus(
      n8n('post', '/jobs/claim', { limit: 5, channels: ['whatsapp'] }),
      200,
    );
    expect(res.body.items).toHaveLength(0);
    expect(res.body.blocked.whatsapp.reason).toBe('PACING');
  });

  it('enforces per-recipient limits and channel caps without using attempts for caps', async () => {
    await isolate();
    const customer = await newCustomer();
    const events = [await readyEvent(customer), await readyEvent(customer)];
    for (const event of events) await claimAndDispatch(event, ['whatsapp']);
    // "Ready for pickup" is essential: only its own abuse cap holds it (priority.js).
    await updateDeliveryControl(
      { recipientLimits: { whatsapp: { essentialPerDay: 1 } } },
      { env: ctx.env },
    );
    const first = await claimMessage(undefined, 'whatsapp');
    await expectStatus(
      n8n('post', `/jobs/${first.jobId}/sending`, {
        claimToken: first.claimToken,
        provider: 'waha',
      }),
      200,
    );
    await expectStatus(
      n8n('post', `/jobs/${first.jobId}/result`, {
        claimToken: first.claimToken,
        outcome: 'delivered',
        provider: 'waha',
        providerMessageId: 'wa-limit-1',
        sendAttemptAt: new Date().toISOString(),
      }),
      200,
    );
    const second = await claimMessage(undefined, 'whatsapp');
    expect(second).toBeUndefined();
    const limited = await NotificationJob.findOne({
      event: op({ $in: events.map((e) => e._id) }),
      _id: op({ $ne: first.jobId }),
    }).lean();
    expect(limited).toMatchObject({
      status: 'deferred',
      deferral: { reason: 'ESSENTIAL_RECIPIENT_LIMIT' },
    });
    await updateDeliveryControl(
      { recipientLimits: { whatsapp: { essentialPerDay: 50 } } },
      { env: ctx.env },
    );

    // Channel cap reached between claim and checkpoint: released, no attempt used.
    await NotificationJob.updateOne({ _id: limited._id }, { $set: { nextAttemptAt: new Date() } });
    const item = await claimMessage(undefined, 'whatsapp');
    const attemptsBefore = (await NotificationJob.findById(item.jobId).lean()).attemptCount - 1;
    await updateDeliveryControl({ pacing: { whatsapp: { maxPerHour: 1 } } }, { env: ctx.env });
    const capped = await expectStatus(
      n8n('post', `/jobs/${item.jobId}/sending`, { claimToken: item.claimToken, provider: 'waha' }),
      200,
    );
    expect(capped.body).toMatchObject({
      proceed: false,
      status: 'paced',
      reason: 'CHANNEL_HOURLY_LIMIT',
    });
    const after = await NotificationJob.findById(item.jobId).lean();
    expect(after.attemptCount).toBe(attemptsBefore);
    await updateDeliveryControl({ pacing: { whatsapp: { maxPerHour: 40 } } }, { env: ctx.env });
  });
});

describe('backlog sweep throughput (Batch F closure)', () => {
  it('a large claim is bounded by N8N_CLAIM_MAX_BATCH and the remaining hourly budget, oldest first', async () => {
    await isolate();
    const customer = await newCustomer({ whatsapp: false });
    const jobIds = [];
    for (let i = 0; i < 4; i += 1) {
      const event = await readyEvent(customer);
      await claimAndDispatch(event, ['email']);
      const job = await NotificationJob.findOne({ event: event._id, channel: 'email' }).lean();
      // A backlog: every job is due, oldest first.
      await NotificationJob.updateOne(
        { _id: job._id },
        { $set: { nextAttemptAt: new Date(Date.now() - (10 - i) * 60_000) } },
      );
      jobIds.push(String(job._id));
    }
    const claim = (limit, app) =>
      expectStatus(
        n8n('post', '/jobs/claim', { limit, channels: ['email'], origin: 'dispatch' }, { app }),
        200,
      );
    const release = (items) =>
      NotificationJob.updateMany(
        { _id: op({ $in: items.map((i) => i.jobId) }) },
        { $set: { status: 'pending', leaseUntil: null, claimToken: null } },
      );

    // 1. The operator's batch bound: a request for 50 gets at most N8N_CLAIM_MAX_BATCH.
    const small = createApp(Object.freeze({ ...ctx.env, N8N_CLAIM_MAX_BATCH: 3 }), {
      providers: createProviders(ctx.env),
    });
    const bounded = await claim(50, small);
    expect(bounded.body.items.map((i) => i.jobId)).toEqual(jobIds.slice(0, 3));
    await release(bounded.body.items);

    // 2. The provider cap: only the remaining hourly budget is handed out, never more, and the
    // rest stays queued (not claimed, no attempt used).
    const [row] = await NotificationJob.aggregate([
      {
        $match: {
          channel: 'email',
          owner: 'n8n',
          origin: { $ne: 'conversation' },
          'attempts.providerCalledAt': { $gte: new Date(Date.now() - 3_600_000) },
        },
      },
      { $unwind: '$attempts' },
      { $match: { 'attempts.providerCalledAt': { $gte: new Date(Date.now() - 3_600_000) } } },
      { $count: 'n' },
    ]);
    const sentLastHour = row?.n ?? 0;
    await updateDeliveryControl(
      { pacing: { email: { maxPerHour: sentLastHour + 2 } } },
      { env: ctx.env },
    );
    try {
      const capped = await claim(50);
      expect(capped.body.items.map((i) => i.jobId)).toEqual(jobIds.slice(0, 2));
      expect(capped.body.blocked.email).toMatchObject({ reason: 'CHANNEL_BUDGET_USED' });
      const waiting = await NotificationJob.find({ _id: op({ $in: jobIds.slice(2) }) }).lean();
      expect(waiting.map((j) => j.status)).toEqual(['pending', 'pending']);
      // While those two are in flight, a second claim gets nothing (no overshoot).
      const second = await claim(50);
      expect(second.body.items).toEqual([]);
      await release(capped.body.items);
    } finally {
      await updateDeliveryControl({ pacing: { email: { maxPerHour: 100 } } }, { env: ctx.env });
    }

    // 3. Without a binding cap the default batch (20) covers the whole backlog in one run.
    const all = await claim(50);
    expect(all.body.items.map((i) => i.jobId)).toEqual(jobIds);
    await release(all.body.items);
    await isolate();
  });
});

// ---- receipts ------------------------------------------------------------------------------------

describe('delivery receipts', () => {
  async function deliveredEmail(customer, messageId, { reportResult = true } = {}) {
    const event = await readyEvent(customer);
    await claimAndDispatch(event, ['email']);
    const item = await claimMessage(event._id, 'email');
    await expectStatus(
      n8n('post', `/jobs/${item.jobId}/sending`, {
        claimToken: item.claimToken,
        provider: 'brevo',
      }),
      200,
    );
    const report = () =>
      expectStatus(
        n8n('post', `/jobs/${item.jobId}/result`, {
          claimToken: item.claimToken,
          outcome: 'delivered',
          provider: 'brevo',
          providerMessageId: messageId,
        }),
        200,
      );
    if (reportResult) await report();
    return { item, report };
  }
  const base = Date.now();
  const receipt = (messageId, status, minutes = 0, extra = {}) =>
    n8n(
      'post',
      '/receipts',
      {
        provider: 'brevo',
        providerMessageId: messageId,
        status,
        providerEvent: status,
        occurredAt: new Date(base + minutes * MINUTE).toISOString(),
        ...extra,
      },
      { token: RECEIPTS_TOKEN },
    );

  it('ignores repeats, only moves forward, and applies receipts that arrive early', async () => {
    await isolate();
    const customer = await newCustomer();
    const messageId = `<m-${randomUUID()}@relay>`;
    const { item } = await deliveredEmail(customer, messageId);
    const first = await expectStatus(receipt(messageId, 'delivered', 1), 200);
    expect(first.body).toMatchObject({ matched: true, providerStatus: 'delivered' });
    const repeat = await expectStatus(receipt(messageId, 'delivered', 1), 200);
    expect(repeat.body).toEqual({ accepted: false, duplicate: true });
    await expectStatus(receipt(messageId, 'accepted', 2), 200); // late, lower rank
    const job = await NotificationJob.findById(item.jobId).lean();
    expect(job.providerStatus.state).toBe('delivered');
    expect(job.confirmedDeliveredAt).toBeTruthy();
    expect(await DeliveryReceipt.countDocuments({ providerMessageId: messageId })).toBe(2);

    // A receipt before the send result is kept, then applied when the id is known.
    const earlyId = `<m-${randomUUID()}@relay>`;
    const pending = await deliveredEmail(customer, earlyId, { reportResult: false });
    const early = await expectStatus(receipt(earlyId, 'delivered', 1), 200);
    expect(early.body.matched).toBe(false);
    await pending.report();
    const applied = await NotificationJob.findById(pending.item.jobId).lean();
    expect(applied.providerStatus.state).toBe('delivered');
  });

  it('a hard bounce suppresses the address for later messages', async () => {
    await isolate();
    const customer = await newCustomer();
    const messageId = `<m-${randomUUID()}@relay>`;
    await deliveredEmail(customer, messageId);
    await expectStatus(receipt(messageId, 'hard_bounce', 1, { providerEventId: 'b-1' }), 200);
    await expectStatus(receipt(messageId, 'read', 2), 200); // never overrides a bounce
    const job = await NotificationJob.findOne({ providerMessageId: messageId }).lean();
    expect(job.providerStatus.state).toBe('hard_bounce');
    expect(
      await DeliverySuppression.countDocuments({ user: customer.id, reason: 'hard_bounce' }),
    ).toBe(1);
    const next = await readyEvent(customer);
    const res = await claimAndDispatch(next, ['email']);
    expect(res.body.skipped).toEqual([{ channel: 'email', reason: 'SUPPRESSED_ADDRESS' }]);
  });
});

// ---- health, errors, configuration -----------------------------------------------------------

describe('health, workflow errors and configuration', () => {
  it('stores heartbeats, ignores out-of-order snapshots and redacts workflow errors', async () => {
    const at = (m) => new Date(Date.now() - m * MINUTE).toISOString();
    await expectStatus(
      n8n('post', '/health', { kind: 'workflow', name: 'event-sweep', checkedAt: at(1) }),
      200,
    );
    const older = await expectStatus(
      n8n('post', '/health', {
        kind: 'workflow',
        name: 'event-sweep',
        state: 'unavailable',
        checkedAt: at(5),
      }),
      200,
    );
    expect(older.body).toEqual({ recorded: false, stale: true });

    const body = {
      workflow: 'send-email-brevo',
      executionId: 'exec-77',
      node: 'Brevo',
      message:
        'Bad request for jane.doe@example.com / +923001234567 with api-key xkeysib-abcdefghijklmnopqrstuvwxyz0123456789',
      occurredAt: new Date().toISOString(),
    };
    expect((await expectStatus(n8n('post', '/workflow-errors', body), 200)).body).toEqual({
      recorded: true,
      duplicate: false,
    });
    expect((await expectStatus(n8n('post', '/workflow-errors', body), 200)).body).toEqual({
      recorded: false,
      duplicate: true,
    });
    const stored = await WorkflowError.findOne({ executionId: 'exec-77' }).lean();
    expect(stored.message).not.toMatch(/jane|3001234567|xkeysib/);
    expect(stored.message).toContain('[email]');
  });

  it('exposes operational settings without secrets or personal data', async () => {
    const res = await expectStatus(n8n('get', '/config'), 200);
    const text = JSON.stringify(res.body);
    expect(res.body.config).toMatchObject({
      deliveryOwner: 'n8n',
      eventRouting: 'n8n',
      timezone: 'Asia/Karachi',
      quietHours: { appliesTo: ['whatsapp'] },
      pacing: { whatsapp: { minIntervalSeconds: 30, maxPerHour: 40, maxPerClaim: 1 } },
    });
    expect(text).not.toContain(SERVICE_TOKEN);
    expect(text).not.toMatch(/@example\.test|\+92/);
    for (const id of allowlist) expect(text).not.toContain(id); // allowlisted accounts stay private
  });
});

// ---- ownership ----------------------------------------------------------------------------------

describe('single active delivery owner', () => {
  it('only the active owner may deliver; a change adopts unsent jobs and parks sent ones', async () => {
    await isolate();
    const customer = await newCustomer();
    const base = {
      template: 'reservation_confirmed',
      channel: 'email',
      recipient: customer.id,
      notBefore: new Date(),
      nextAttemptAt: new Date(),
      status: 'pending',
    };
    const [unsent, reached] = await NotificationJob.create([
      { ...base, jobKey: `own-a-${randomUUID()}`, owner: 'n8n', idempotencyKey: 'a' },
      {
        ...base,
        jobKey: `own-b-${randomUUID()}`,
        owner: 'n8n',
        idempotencyKey: 'b',
        status: 'retry',
        attemptCount: 1,
        attempts: [
          { number: 1, owner: 'n8n', startedAt: new Date(), providerCalledAt: new Date() },
        ],
      },
    ]);
    const moved = await transferDeliveryOwner('express', { env: ctx.env });
    expect(moved).toMatchObject({ changed: true, owner: 'express', adopted: 1, parked: 1 });
    expect((await NotificationJob.findById(unsent._id).lean()).owner).toBe('express');
    expect(await NotificationJob.findById(reached._id).lean()).toMatchObject({
      status: 'uncertain',
      lastError: { code: 'OWNER_CHANGED' },
    });
    const control = await getDeliveryControl(ctx.env);
    expect(control).toMatchObject({ deliveryOwner: 'express', eventRouting: 'rentflow' });

    // n8n can no longer claim messages or events.
    const claim = await n8n('post', '/jobs/claim', { limit: 5 });
    expect(claim.body.error.code).toBe('DELIVERY_OWNER_INACTIVE');
    const events = await n8n('post', '/events/claim', { limit: 5 });
    expect(events.body.error.code).toBe('ROUTING_INACTIVE');
    await expect(setEventRouting('n8n', { env: ctx.env })).rejects.toMatchObject({
      code: 'OWNER_NOT_N8N',
    });

    // Back to n8n: Express — whatever its own DELIVERY_OWNER says — sends nothing.
    await transferDeliveryOwner('n8n', { env: ctx.env });
    await setEventRouting('n8n', { env: ctx.env });
    expect(
      await deliverJobs({
        env: { ...ctx.env, DELIVERY_OWNER: 'express' },
        providers: ctx.providers,
      }),
    ).toBe(0);
    expect((await NotificationJob.findById(unsent._id).lean()).owner).toBe('n8n');
  });

  it('returns undispatched events to RentFlow when routing goes back to RentFlow', async () => {
    await isolate();
    const event = await readyEvent(await newCustomer());
    await setEventRouting('rentflow', { env: ctx.env });
    const { returnHandoffEvents } = await import('../src/modules/automation/handoff.js');
    expect(await returnHandoffEvents({ env: ctx.env })).toBeGreaterThanOrEqual(1);
    expect((await BusinessEvent.findById(event._id).lean()).handoff.state).toBe('returned');
    const jobs = await NotificationJob.find({ event: event._id }).lean();
    expect(jobs.length).toBeGreaterThan(0);
    expect(jobs.every((j) => j.origin === 'planner' && j.owner === 'n8n')).toBe(true);
    await setEventRouting('n8n', { env: ctx.env });
  });
});

// ---- integration security ------------------------------------------------------------------------

describe('integration security', () => {
  it('Phase 1 endpoints require the path-bound v2 signature; nonces are single-use', async () => {
    const v1 = await n8nV1('post', '/events/claim', { limit: 1 });
    expect(v1.status).toBe(401);
    expect(v1.body.error.code).toBe('SIGNATURE_VERSION_REQUIRED');
    // Legacy endpoints keep accepting v1 (existing workflows).
    expect((await n8nV1('get', '/health')).status).toBe(200);

    const n = nonce();
    const ts = String(Date.now());
    expect((await n8n('get', '/config', undefined, { n, timestamp: ts })).status).toBe(200);
    const replay = await n8n('get', '/config', undefined, { n, timestamp: ts });
    expect(replay.body.error.code).toBe('REQUEST_REPLAYED');

    // A signature made for one endpoint cannot be used on another.
    const retarget = await n8n(
      'post',
      '/events/claim',
      { limit: 1 },
      {
        signPath: '/api/v1/integrations/n8n/jobs/recover',
      },
    );
    expect(retarget.body.error.code).toBe('SIGNATURE_INVALID');
    const stale = await n8n('get', '/config', undefined, {
      timestamp: String(Date.now() - 10 * MINUTE),
    });
    expect(stale.body.error.code).toBe('SIGNATURE_EXPIRED');
    const noNonce = await n8n('get', '/config', undefined, { n: 'short' });
    expect(noNonce.body.error.code).toBe('NONCE_INVALID');
    // Errors never echo credentials.
    expect(JSON.stringify(stale.body)).not.toContain(SERVICE_TOKEN);
  });

  it('scopes credentials: the receipts credential can record receipts and nothing else', async () => {
    for (const [method, path, body] of [
      ['post', '/events/claim', { limit: 1 }],
      ['post', '/jobs/claim', { limit: 1 }],
      ['get', '/config', undefined],
      ['post', '/reminders/run', {}],
    ]) {
      const res = await n8n(method, path, body, { token: RECEIPTS_TOKEN });
      expect(res.status, path).toBe(403);
      expect(res.body.error.code).toBe('SCOPE_FORBIDDEN');
    }
    const ok = await n8n(
      'post',
      '/receipts',
      {
        provider: 'waha',
        providerMessageId: 'true_923001234567@c.us_ABC',
        status: 'read',
        occurredAt: new Date().toISOString(),
      },
      { token: RECEIPTS_TOKEN },
    );
    expect(ok.status).toBe(200);
    const wrong = await n8n('get', '/config', undefined, { token: 'z'.repeat(44) });
    expect(wrong.body.error.code).toBe('SERVICE_UNAUTHENTICATED');
  });

  it('enforces the source allowlist, failed-authentication and per-credential limits', async () => {
    const fenced = await createAutomationApp({
      DELIVERY_OWNER: 'n8n',
      N8N_ALLOWED_IPS: '10.20.30.40',
    });
    const blocked = await n8n('get', '/config', undefined, { app: fenced.app });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('SOURCE_NOT_ALLOWED');
    await fenced.cleanup();

    const local = await createAutomationApp({
      DELIVERY_OWNER: 'n8n',
      N8N_ALLOWED_IPS: '127.0.0.1, ::1',
      N8N_AUTH_FAILURE_LIMIT: '3',
      N8N_RATE_LIMIT_PER_MINUTE: '4',
    });
    expect((await n8n('get', '/config', undefined, { app: local.app })).status).toBe(200);
    const statuses = [];
    for (let i = 0; i < 4; i += 1) {
      statuses.push(
        (await n8n('get', '/config', undefined, { app: local.app, token: 'q'.repeat(44) })).status,
      );
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
    const local2 = await createAutomationApp({
      DELIVERY_OWNER: 'n8n',
      N8N_RATE_LIMIT_PER_MINUTE: '2',
    });
    const ok = [];
    for (let i = 0; i < 3; i += 1) {
      ok.push((await n8n('get', '/config', undefined, { app: local2.app })).status);
    }
    expect(ok).toEqual([200, 200, 429]);
    await local.cleanup();
    await local2.cleanup();
  });
});

describe('signed event pushes (Phase 2B)', () => {
  const claimWith = (event, pushToken) => n8n('post', `/events/${event._id}/claim`, { pushToken });
  const resign = (claims, secret = PUSH_SECRET) => jwt.sign(claims, secret, { algorithm: 'HS256' });

  it('accepts a valid push once and rejects replays, expiry, tampering and other events', async () => {
    await isolate();
    const customer = await newCustomer();
    const event = await readyEvent(customer);
    const other = await readyEvent(customer);
    const token = signEventPush(PUSH_SECRET, { eventId: event._id, type: event.type });
    const claims = jwt.decode(token);

    // Tampered: payload changed (signature no longer matches).
    const [h, , sig] = token.split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...claims, evt: String(other._id), sub: String(other._id) }),
    ).toString('base64url');
    expect(
      (await expectStatus(claimWith(other, `${h}.${forged}.${sig}`), 401)).body.error.code,
    ).toBe('PUSH_SIGNATURE_INVALID');
    // Signed with another secret.
    expect(
      (await expectStatus(claimWith(event, resign(claims, 'w'.repeat(48))), 401)).body.error.code,
    ).toBe('PUSH_SIGNATURE_INVALID');
    // Expired (issued 2 minutes ago, 60 s lifetime).
    const old = signEventPush(
      PUSH_SECRET,
      { eventId: event._id, type: event.type },
      new Date(Date.now() - 2 * MINUTE),
    );
    expect((await expectStatus(claimWith(event, old), 401)).body.error.code).toBe('PUSH_EXPIRED');
    // A lifetime longer than 60 s is refused even if not yet expired.
    expect(
      (
        await expectStatus(
          claimWith(event, resign({ ...claims, jti: nonce(), exp: claims.iat + 3600 })),
          401,
        )
      ).body.error.code,
    ).toBe('PUSH_SIGNATURE_INVALID');
    // Wrong audience (a token meant for something else).
    expect(
      (await expectStatus(claimWith(event, resign({ ...claims, aud: 'elsewhere' })), 401)).body
        .error.code,
    ).toBe('PUSH_SIGNATURE_INVALID');
    // A valid push for event A cannot claim event B.
    expect((await expectStatus(claimWith(other, token), 401)).body.error.code).toBe(
      'PUSH_EVENT_MISMATCH',
    );

    // Valid: claimed. Replayed: refused before anything happens.
    const ok = await expectStatus(claimWith(event, token), 200);
    expect(ok.body.item.eventId).toBe(String(event._id));
    const replay = await expectStatus(claimWith(event, token), 409);
    expect(replay.body.error.code).toBe('PUSH_REPLAYED');
    // Error answers never echo the token.
    expect(JSON.stringify(replay.body)).not.toContain(token.split('.')[2]);
    // A fresh push for the same event is valid but finds it already claimed.
    const again = signEventPush(PUSH_SECRET, { eventId: event._id, type: event.type });
    expect((await expectStatus(claimWith(event, again), 409)).body.error.code).toBe(
      'EVENT_CLAIMED',
    );
    // The sweep path (no push token) is unchanged.
    await expectStatus(n8n('post', `/events/${other._id}/claim`, {}), 200);
  });

  it('rejects a malformed push token at validation', async () => {
    await isolate();
    const customer = await newCustomer();
    const event = await readyEvent(customer);
    await expectStatus(claimWith(event, 'not-a-jwt'), 422);
  });
});

describe('integration configuration', () => {
  it('validates the new n8n settings', () => {
    const t = 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6q7r8';
    expect(() => testEnv({ N8N_SERVICE_TOKEN: t, N8N_RECEIPTS_TOKEN: t })).toThrow(
      /different value/,
    );
    expect(() =>
      testEnv({ N8N_SERVICE_TOKEN: t, N8N_EVENT_WEBHOOK_URL: 'http://n8n/hook' }),
    ).toThrow(/N8N_EVENT_WEBHOOK_TOKEN/);
    expect(() => testEnv({ N8N_RECEIPTS_TOKEN: `x${t}` })).toThrow(/Requires N8N_SERVICE_TOKEN/);
    expect(() => testEnv({ N8N_SERVICE_TOKEN: t, N8N_ALLOWED_IPS: '10.0.0.0/99' })).toThrow(
      /N8N_ALLOWED_IPS/,
    );
    expect(testEnv({ N8N_SERVICE_TOKEN: t, N8N_ALLOWED_IPS: '10.0.0.0/8, ::1' })).toBeTruthy();
  });
});

// ---- pure rules ------------------------------------------------------------------------------------

describe('provider policy and quiet hours', () => {
  it('evaluates 21:00–09:00 Asia/Karachi across midnight (UTC+5, no DST)', () => {
    const qh = { enabled: true, start: '21:00', end: '09:00', timezone: 'Asia/Karachi' };
    const pkt = (h, m = 0) => new Date(Date.UTC(2026, 11, 8, h - 5, m));
    expect(quietHoursState(qh, pkt(20, 59)).active).toBe(false);
    expect(quietHoursState(qh, pkt(21, 0))).toEqual({ active: true, endsAt: pkt(33, 0) });
    expect(quietHoursState(qh, pkt(26, 30)).active).toBe(true); // 02:30 next day
    expect(quietHoursState(qh, pkt(33, 0)).active).toBe(false); // 09:00
    expect(quietHoursState({ ...qh, enabled: false }, pkt(23)).active).toBe(false);
  });

  it('never converts a possibly-sent WAHA message into an automatic retry', () => {
    const waha = { channel: 'whatsapp', idempotencyProvider: 'waha' };
    for (const errorCode of ['TIMEOUT', 'NETWORK_ERROR', 'HTTP_500', 'HTTP_408', null]) {
      expect(
        safeOutcome(waha, { outcome: 'retryable', errorCode }, { checkpointed: true }),
      ).toMatchObject({ outcome: 'uncertain', converted: true });
    }
    expect(
      safeOutcome(waha, { outcome: 'retryable', errorCode: 'HTTP_503' }, { checkpointed: false })
        .outcome,
    ).toBe('retryable'); // never reached the provider
    expect(definitelyNotSent('SESSION_STOPPED')).toBe(true);
    const brevo = {
      channel: 'email',
      idempotencyProvider: 'brevo',
      idempotencyKey: 'rentflow-abc',
      idempotencyWindowStartedAt: new Date(Date.now() - 5 * MINUTE),
    };
    expect(
      safeOutcome(brevo, { outcome: 'uncertain', errorCode: 'TIMEOUT' }, { checkpointed: true })
        .outcome,
    ).toBe('retryable');
    expect(providerIdempotencyKey(brevo, 'brevo')).toBe(nameUuid('rentflow-abc:brevo'));
    expect(providerIdempotencyKey(brevo, 'waha')).toBeNull();
    expect(redact('Bearer abc.def token=xyz jane@x.io')).toBe(
      'Bearer [redacted] token=[redacted] [email]',
    );
  });
});

// ---- notification priority (rental lifecycle automation) -------------------------------------

describe('notification priority and held-message relevance', () => {
  /** A dispatched job for a fresh booking of `customer`, optionally re-labelled. */
  async function dispatchedJob(customer, channel, set = {}) {
    const event = await readyEvent(customer);
    await claimAndDispatch(event, [channel]);
    const job = await NotificationJob.findOne({ event: event._id, channel }).lean();
    if (Object.keys(set).length) await NotificationJob.updateOne({ _id: job._id }, { $set: set });
    return { event, job };
  }
  const sentNow = () => ({
    status: 'delivered',
    attempts: [
      { worker: 'n8n', owner: 'n8n', startedAt: new Date(), providerCalledAt: new Date() },
    ],
    attemptCount: 1,
  });
  const resetLimits = () =>
    updateDeliveryControl(
      {
        recipientLimits: {
          email: { perDay: 100, essentialPerDay: 200 },
          whatsapp: { perDay: 50, essentialPerDay: 100 },
        },
      },
      { env: ctx.env },
    );

  it('holds routine messages at the general limit while essential ones still go out', async () => {
    await isolate();
    const customer = await newCustomer();
    await updateDeliveryControl(
      { recipientLimits: { email: { perDay: 1, essentialPerDay: 50 } } },
      { env: ctx.env },
    );
    // One routine message already sent today: the general limit (1) is used up.
    await dispatchedJob(customer, 'email', { template: 'review_request', ...sentNow() });
    const routine = await dispatchedJob(customer, 'email', { template: 'review_request' });
    const essential = await dispatchedJob(customer, 'email');

    const items = [];
    for (let i = 0; i < 2; i += 1) {
      const item = await claimMessage(undefined, 'email');
      if (item) items.push(item);
    }
    expect(items.map((i) => i.jobId)).toEqual([String(essential.job._id)]);
    expect(await NotificationJob.findById(routine.job._id).lean()).toMatchObject({
      status: 'deferred',
      deferral: { reason: 'RECIPIENT_LIMIT' },
    });
    await resetLimits();
  });

  it('does not count essential or security messages against the routine limit', async () => {
    await isolate();
    const customer = await newCustomer();
    await updateDeliveryControl(
      { recipientLimits: { email: { perDay: 1, essentialPerDay: 50 } } },
      { env: ctx.env },
    );
    await dispatchedJob(customer, 'email', sentNow());
    await dispatchedJob(customer, 'email', sentNow());
    const routine = await dispatchedJob(customer, 'email', { template: 'review_request' });
    const item = await claimMessage(undefined, 'email');
    expect(item?.jobId).toBe(String(routine.job._id));
    await resetLimits();
  });

  it('re-validates held messages: superseded status updates go, financial records stay', async () => {
    await isolate();
    const customer = await newCustomer();
    const held = { 'deferral.count': 1, 'deferral.reason': 'RECIPIENT_LIMIT' };
    const received = await dispatchedJob(customer, 'email', held);
    await Reservation.updateOne(
      { _id: received.event.reservation },
      { $set: { status: 'ready_for_pickup' } },
    );
    const receipt = await dispatchedJob(customer, 'email', {
      ...held,
      template: 'payment_received',
    });
    await Reservation.updateOne(
      { _id: receipt.event.reservation },
      { $set: { status: 'completed' } },
    );
    const stale = await dispatchedJob(customer, 'email', {
      ...held,
      template: 'review_request',
      createdAt: new Date(Date.now() - 25 * 3600_000),
      notBefore: new Date(Date.now() - 25 * 3600_000),
    });

    const item = await claimMessage(undefined, 'email');
    expect(item?.jobId).toBe(String(receipt.job._id));
    const after = async (id) => NotificationJob.findById(id).lean();
    expect(await after(received.job._id)).toMatchObject({ status: 'suppressed' });
    expect((await after(received.job._id)).attempts.at(-1).outcome).toBe('suppressed');
    expect(await after(stale.job._id)).toMatchObject({ status: 'suppressed' });
  });

  it('expires a day-old held WhatsApp copy when the e-mail copy carries the event', async () => {
    await isolate();
    const customer = await newCustomer();
    const event = await readyEvent(customer);
    await claimAndDispatch(event, ['email', 'whatsapp']);
    const old = new Date(Date.now() - 25 * 3600_000);
    await NotificationJob.updateMany(
      { event: event._id },
      { $set: { createdAt: old, notBefore: old, 'deferral.count': 1 } },
    );
    await NotificationJob.updateOne({ event: event._id, channel: 'email' }, { $set: sentNow() });
    expect(await claimMessage(undefined, 'whatsapp')).toBeUndefined();
    const wa = await NotificationJob.findOne({ event: event._id, channel: 'whatsapp' }).lean();
    expect(wa.status).toBe('suppressed');
  });

  it('drips a held backlog: one held message per recipient and channel per claim', async () => {
    await isolate();
    const customer = await newCustomer();
    const held = { 'deferral.count': 1, 'deferral.reason': 'RECIPIENT_LIMIT' };
    const a = await dispatchedJob(customer, 'email', { ...held, template: 'payment_received' });
    const b = await dispatchedJob(customer, 'email', { ...held, template: 'payment_received' });
    const res = await expectStatus(
      n8n('post', '/jobs/claim', { limit: 5, channels: ['email'] }),
      200,
    );
    expect(res.body.items).toHaveLength(1);
    const ids = [String(a.job._id), String(b.job._id)];
    const other = ids.find((id) => id !== res.body.items[0].jobId);
    const waiting = await NotificationJob.findById(other).lean();
    expect(waiting).toMatchObject({ status: 'deferred', deferral: { reason: 'BACKLOG_PACING' } });
    expect(waiting.attemptCount).toBe(0);
  });

  it('lets a one-off quiet-hours exception reach only its own account, within its budget', async () => {
    await isolate();
    const { setQuietHoursException, clearQuietHoursException } =
      await import('../src/modules/automation/control.js');
    const owner = await newCustomer();
    const other = await newCustomer();
    const theirs = await dispatchedJob(other, 'whatsapp');
    const mine = await dispatchedJob(owner, 'whatsapp');
    // Quiet hours that cover "now" in Karachi.
    const hhmm = (d) =>
      new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Karachi',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(d);
    await updateDeliveryControl(
      {
        quietHours: {
          enabled: true,
          start: hhmm(new Date(Date.now() - 3600_000)),
          end: hhmm(new Date(Date.now() + 3600_000)),
        },
      },
      { env: ctx.env },
    );
    try {
      expect(await claimMessage(undefined, 'whatsapp')).toBeUndefined();
      await setQuietHoursException(
        { recipient: String(owner.id), minutes: 10, maxMessages: 1, reason: 'delivery test' },
        { env: ctx.env },
      );
      const item = await claimMessage(undefined, 'whatsapp');
      expect(item).toMatchObject({ jobId: String(mine.job._id), quietHoursException: true });
      const sent = await expectStatus(
        n8n('post', `/jobs/${item.jobId}/sending`, {
          claimToken: item.claimToken,
          provider: 'waha',
        }),
        200,
      );
      expect(sent.body.proceed).toBe(true);
      const control = await getDeliveryControl(ctx.env);
      expect(control.quietHoursException.remaining).toBe(0);
      // Budget used: nobody else (and nothing more) gets through quiet hours.
      expect(await claimMessage(undefined, 'whatsapp')).toBeUndefined();
      expect((await NotificationJob.findById(theirs.job._id).lean()).status).toBe('pending');
    } finally {
      await clearQuietHoursException({ env: ctx.env });
      await updateDeliveryControl({ quietHours: { enabled: false } }, { env: ctx.env });
    }
  });

  it('refuses an exception that is too long or too large', async () => {
    const { setQuietHoursException } = await import('../src/modules/automation/control.js');
    const customer = await newCustomer();
    await expect(
      setQuietHoursException(
        { recipient: String(customer.id), minutes: 120, maxMessages: 1 },
        { env: ctx.env },
      ),
    ).rejects.toThrow();
    await expect(
      setQuietHoursException(
        { recipient: String(customer.id), minutes: 10, maxMessages: 50 },
        { env: ctx.env },
      ),
    ).rejects.toThrow();
  });
});
