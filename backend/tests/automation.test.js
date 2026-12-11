import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runTransaction } from '../src/config/transactions.js';
import {
  BusinessEvent,
  CapturedMessage,
  Notification,
  NotificationJob,
} from '../src/modules/automation/automation.models.js';
import { recordEvent } from '../src/modules/automation/events.js';
import { normalizePhone } from '../src/modules/automation/phone.js';
import { planEvent } from '../src/modules/automation/planner.js';
import { escapeHtml, render, TEMPLATE_NAMES } from '../src/modules/automation/templates.js';
import {
  backoffMs,
  claimEvent,
  claimJob,
  deliverJobs,
  JOB_LEASE_MS,
  processEvents,
  recoverExpiredJobs,
} from '../src/modules/automation/worker.js';
import { User } from '../src/modules/users/user.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { confirmTestPhone, connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp, drain, scriptedProvider } from './automationHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

let ctx;
let vendor;
let customer;
let other;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
  vendor = await signedIn(ctx.app, 'vendor');
  customer = await signedIn(ctx.app, 'customer');
  other = await signedIn(ctx.app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

const me = async (api) => (await expectStatus(api.get('/users/me'), 200)).body.user;

async function reservationFor(api, { name, startAt = at(0), endAt = at(24) } = {}) {
  const stock = await stockedEquipment(vendor, { units: 1, ...(name && { name }) });
  const res = await expectStatus(
    book(
      api,
      selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }], startAt, endAt }),
    ),
    201,
  );
  const doc = await Reservation.findOne({ reference: res.body.reservation.reference });
  return { stock, doc, reference: doc.reference, id: String(doc._id) };
}

describe('durable business events', () => {
  it('records reservation.created atomically with the reservation', async () => {
    const { doc } = await reservationFor(customer);
    const events = await BusinessEvent.find({ reservation: doc._id }).lean();
    expect(events.map((e) => e.type)).toEqual(['reservation.created']);
    expect(events[0]).toMatchObject({ status: 'pending', actorType: 'customer' });
    expect(events[0].data).toEqual({ reference: doc.reference }); // minimal payload, no PII
  });

  it('leaves no orphan event when the business operation fails or rolls back', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    // Counted after stocking: adding units records inventory.available (Batch A).
    const before = await BusinessEvent.countDocuments();
    const body = selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] });
    // Stale quotation → the creation transaction aborts.
    const res = await customer.post(
      '/customer/reservations',
      { ...body, quoteVersion: 'f'.repeat(64) },
      { 'Idempotency-Key': `orphan-test-${Date.now()}` },
    );
    expect(res.status).toBe(409);
    await expect(
      runTransaction(async (session) => {
        await recordEvent(session, { type: 'payment.recorded', actorType: 'system', data: {} });
        throw new Error('business failure after the event was written');
      }),
    ).rejects.toThrow('business failure');
    expect(await BusinessEvent.countDocuments()).toBe(before);
  });

  it('records lifecycle events for confirm, reject and cancel', async () => {
    const a = await reservationFor(customer);
    await expectStatus(vendor.post(`/vendor/reservations/${a.id}/confirm`, {}), 200);
    await expectStatus(
      vendor.post(`/vendor/reservations/${a.id}/cancel`, { reason: 'Shop closed' }),
      200,
    );
    const b = await reservationFor(customer);
    await expectStatus(
      vendor.post(`/vendor/reservations/${b.id}/reject`, { reason: 'Not available' }),
      200,
    );
    const types = async (id) =>
      (await BusinessEvent.find({ reservation: id }).sort({ occurredAt: 1 }).lean()).map(
        (e) => e.type,
      );
    expect(await types(a.id)).toEqual([
      'reservation.created',
      'reservation.confirmed',
      'reservation.cancelled',
    ]);
    expect(await types(b.id)).toEqual(['reservation.created', 'reservation.rejected']);
  });
});

describe('planning and in-app notifications', () => {
  it('notifies the customer and every vendor, once, even if planned twice', async () => {
    const { doc } = await reservationFor(customer);
    await processEvents({ env: ctx.env });
    const event = await BusinessEvent.findOne({ reservation: doc._id }).lean();
    expect(event.status).toBe('processed');
    await planEvent(event, { env: ctx.env }); // duplicate processing
    const notes = await Notification.find({ 'entity.id': doc._id }).lean();
    const customerNotes = notes.filter((n) => n.audience === 'customer');
    const vendorNotes = notes.filter((n) => n.audience === 'vendor');
    expect(customerNotes).toHaveLength(1);
    expect(customerNotes[0]).toMatchObject({
      type: 'reservation_received',
      link: `/account/reservations/${doc.reference}`,
    });
    expect(vendorNotes.length).toBeGreaterThanOrEqual(1);
    expect(new Set(vendorNotes.map((n) => String(n.recipient))).size).toBe(vendorNotes.length);
    const jobs = await NotificationJob.find({ reservation: doc._id }).lean();
    expect(jobs.map((j) => j.channel)).toEqual(['email']); // no WhatsApp without consent
  });

  it('keeps notifications private and supports read / unread / read-all / pagination', async () => {
    await reservationFor(customer);
    await reservationFor(customer);
    await drain(ctx);
    const list = await expectStatus(customer.get('/notifications?limit=1'), 200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.pagination.total).toBeGreaterThanOrEqual(2);
    const first = list.body.items[0];
    expect(first.read).toBe(false);

    // Another customer can neither see nor mark it.
    const others = await expectStatus(other.get('/notifications?limit=50'), 200);
    expect(others.body.items.map((n) => n.id)).not.toContain(first.id);
    await expectStatus(other.post(`/notifications/${first.id}/read`, {}), 404);

    const unread = (await expectStatus(customer.get('/notifications/unread-count'), 200)).body
      .unread;
    const marked = await expectStatus(customer.post(`/notifications/${first.id}/read`, {}), 200);
    expect(marked.body.notification.read).toBe(true);
    expect((await customer.get('/notifications/unread-count')).body.unread).toBe(unread - 1);
    await expectStatus(customer.post('/notifications/read-all', {}), 200);
    expect((await customer.get('/notifications/unread-count')).body.unread).toBe(0);
    expect((await customer.get('/notifications?unread=true')).body.items).toHaveLength(0);
    await expectStatus(customer.post('/notifications/read-all', {}), 200); // idempotent
  });
});

describe('notification preferences and WhatsApp consent', () => {
  it('normalises phone numbers', () => {
    expect(normalizePhone('0300-1234567')).toBe('+923001234567');
    expect(normalizePhone('92 300 1234567')).toBe('+923001234567');
    expect(normalizePhone('00923001234567')).toBe('+923001234567');
    expect(normalizePhone('+44 7700 900123')).toBe('+447700900123');
    expect(normalizePhone('+92 21 1234567')).toBeNull(); // landline: not WhatsApp-capable
    expect(normalizePhone('12345')).toBeNull();
    expect(normalizePhone('call me')).toBeNull();
  });

  it('never opts anyone into WhatsApp by default and requires a phone for consent', async () => {
    const api = await signedIn(ctx.app, 'customer');
    const prefs = (await expectStatus(api.get('/users/me/preferences'), 200)).body.preferences;
    expect(prefs).toMatchObject({ phone: null, notificationPreferences: { whatsappOptIn: false } });

    const noPhone = await expectStatus(
      api.put('/users/me/preferences', { notificationPreferences: { whatsappOptIn: true } }),
      422,
    );
    expect(noPhone.body.error.details[0].path).toBe('phone');
    const bad = await api.put('/users/me/preferences', { phone: 'not a phone' });
    expect(bad.status).toBe(422);

    const ok = await expectStatus(
      api.put('/users/me/preferences', {
        phone: '0300 1234567',
        notificationPreferences: { whatsappOptIn: true, emailReminders: false },
      }),
      200,
    );
    expect(ok.body.preferences.phone).toBe('+923001234567');
    expect(ok.body.preferences.notificationPreferences.whatsappOptIn).toBe(true);
    expect(ok.body.preferences.notificationPreferences.whatsappOptInAt).toBeTruthy();

    // Removing the phone withdraws WhatsApp consent.
    const removed = await expectStatus(api.put('/users/me/preferences', { phone: null }), 200);
    expect(removed.body.preferences.notificationPreferences.whatsappOptIn).toBe(false);
    // Unknown fields (e.g. another user's id) are rejected.
    expect((await api.put('/users/me/preferences', { userId: 'x' })).status).toBe(422);
  });

  it('only creates WhatsApp jobs with consent and suppresses them if consent is withdrawn', async () => {
    const api = await signedIn(ctx.app, 'customer');
    await expectStatus(
      api.put('/users/me/preferences', {
        phone: '03001234567',
        notificationPreferences: { whatsappOptIn: true },
      }),
      200,
    );
    await confirmTestPhone('+923001234567');
    const { doc } = await reservationFor(api);
    await processEvents({ env: ctx.env });
    const jobs = await NotificationJob.find({ reservation: doc._id }).lean();
    expect(jobs.map((j) => j.channel).sort()).toEqual(['email', 'whatsapp']);
    // Customer withdraws consent before delivery.
    await expectStatus(
      api.put('/users/me/preferences', { notificationPreferences: { whatsappOptIn: false } }),
      200,
    );
    await deliverJobs(ctx);
    const after = await NotificationJob.find({ reservation: doc._id }).lean();
    const wa = after.find((j) => j.channel === 'whatsapp');
    expect(wa.status).toBe('suppressed');
    expect(wa.suppressedReason).toMatch(/WhatsApp consent/);
    expect(after.find((j) => j.channel === 'email').status).toBe('delivered');
  });
});

describe('templates', () => {
  const vars = {
    reference: 'RF-ABC234',
    reservationId: new mongoose.Types.ObjectId().toString(),
    startAt: new Date('2026-12-01T05:00:00Z'),
    endAt: new Date('2026-12-02T05:00:00Z'),
    equipment: '1 × <script>alert(1)</script> Camera',
    amount: 1500,
    charge: 1500,
    balance: 700,
    reason: 'Cracked <b>screen</b>',
    count: 2,
    unitsReturned: 1,
    unitsOut: 1,
    refunded: 100,
    deducted: 200,
    outstanding: 0,
  };

  it('renders every template with escaped HTML, Karachi time and safe links', () => {
    for (const name of TEMPLATE_NAMES) {
      const out = render(name, vars, { recipientName: 'Casey <Q>', appBaseUrl: 'https://rf.test' });
      expect(out.title.length).toBeGreaterThan(3);
      expect(out.html).not.toContain('<script>');
      expect(out.html).not.toContain('<b>');
      expect(out.html).not.toContain('Casey <Q>');
      expect(out.link === null || out.link.startsWith('/')).toBe(true);
      expect(out.text).toContain('https://rf.test');
    }
    const confirmed = render('reservation_confirmed', vars, { appBaseUrl: 'https://rf.test' });
    expect(confirmed.text).toContain('Tue, 1 Dec 2026, 10:00 PKT'); // 05:00 UTC = 10:00 PKT
    expect(escapeHtml('"<&>\'')).toBe('&quot;&lt;&amp;&gt;&#39;');
  });

  it('never includes asset codes or internal notes in delivered content', async () => {
    const { doc } = await reservationFor(customer, { name: 'Template Camera' });
    await drain(ctx);
    const captured = await CapturedMessage.find({}).lean();
    const assetCodes = doc.items.flatMap((i) => i.unitAssetCodes);
    const mine = captured.filter((c) => c.text.includes(doc.reference));
    expect(mine.length).toBeGreaterThan(0);
    for (const message of mine) {
      for (const code of assetCodes) expect(message.text + message.html).not.toContain(code);
      expect(message.to).toMatch(/•••@/); // masked in the capture log
    }
  });
});

describe('outbox delivery', () => {
  async function plannedJob(provider) {
    const { doc } = await reservationFor(customer);
    await processEvents({ env: ctx.env });
    const job = await NotificationJob.findOne({ reservation: doc._id, channel: 'email' }).lean();
    const providers = { email: provider, whatsapp: provider };
    return { job, providers, doc };
  }

  it('delivers with the capture provider and records mechanism, environment, provider id and attempt', async () => {
    const { job } = await plannedJob(ctx.providers.email);
    await deliverJobs(ctx);
    const done = await NotificationJob.findById(job._id).lean();
    expect(done).toMatchObject({
      status: 'delivered',
      environment: 'captured',
      mechanism: 'express',
      provider: 'capture',
      attemptCount: 1,
    });
    expect(done.providerMessageId).toMatch(/^capture_/);
    expect(done.attempts[0]).toMatchObject({
      outcome: 'delivered',
      environment: 'captured',
      mechanism: 'express',
    });
    expect(await CapturedMessage.countDocuments({ job: job._id })).toBe(1);
  });

  it('retries retryable failures with exponential backoff, then fails', async () => {
    const provider = scriptedProvider('email', [
      { outcome: 'retryable', errorCode: 'HTTP_503', errorMessage: 'unavailable' },
    ]);
    const { job, providers } = await plannedJob(provider);
    await NotificationJob.updateOne({ _id: job._id }, { $set: { maxAttempts: 3 } });
    const start = Date.now();
    await deliverJobs({ env: ctx.env, providers });
    let current = await NotificationJob.findById(job._id).lean();
    expect(current.status).toBe('retry');
    const delay = current.nextAttemptAt.getTime() - start;
    expect(delay).toBeGreaterThanOrEqual(26_000);
    expect(delay).toBeLessThanOrEqual(34_000 + 1000);
    expect(backoffMs(2, () => 0.5)).toBe(60_000);
    expect(backoffMs(20, () => 0.5)).toBe(3_600_000); // capped at 1 hour

    for (let i = 0; i < 2; i += 1) {
      await NotificationJob.updateOne({ _id: job._id }, { $set: { nextAttemptAt: new Date() } });
      await deliverJobs({ env: ctx.env, providers });
    }
    current = await NotificationJob.findById(job._id).lean();
    expect(current.status).toBe('failed');
    expect(current.attemptCount).toBe(3);
    expect(provider.calls.every((c) => c.idempotencyKey === job.idempotencyKey)).toBe(true);
  });

  it('does not retry permanent failures; a vendor can retry them explicitly', async () => {
    const provider = scriptedProvider('email', [
      { outcome: 'permanent', errorCode: 'validation_error', errorMessage: 'Invalid `to`' },
    ]);
    const { job, providers } = await plannedJob(provider);
    await deliverJobs({ env: ctx.env, providers });
    const failed = await NotificationJob.findById(job._id).lean();
    expect(failed).toMatchObject({ status: 'failed', attemptCount: 1 });
    expect(failed.lastError).toMatchObject({ code: 'validation_error', retryable: false });

    const list = await expectStatus(
      vendor.get('/vendor/automation/jobs?status=attention&limit=100'),
      200,
    );
    const view = list.body.items.find((j) => j.id === String(job._id));
    expect(view.canRetry).toBe(true);
    expect(view.recipient.address).toMatch(/•••@/);
    expect(JSON.stringify(list.body)).not.toMatch(/idempotencyKey|claimToken/);
    const retried = await expectStatus(
      vendor.post(`/vendor/automation/jobs/${job._id}/retry`, {}),
      200,
    );
    expect(retried.body.job.status).toBe('retry');
    await expectStatus(vendor.post(`/vendor/automation/jobs/${job._id}/retry`, {}), 409);
    await expectStatus(customer.post(`/vendor/automation/jobs/${job._id}/retry`, {}), 403);
  });

  it('marks uncertain outcomes for review and never resends them automatically', async () => {
    const provider = scriptedProvider('email', [
      { outcome: 'uncertain', errorCode: 'NO_MESSAGE_ID' },
    ]);
    const { job, providers } = await plannedJob(provider);
    await deliverJobs({ env: ctx.env, providers });
    await deliverJobs({ env: ctx.env, providers });
    const current = await NotificationJob.findById(job._id).lean();
    expect(current.status).toBe('uncertain');
    expect(provider.calls.filter((c) => c.jobId === String(job._id))).toHaveLength(1);
  });

  it('suppresses a reminder whose reservation is no longer eligible', async () => {
    const { doc, id } = await reservationFor(customer);
    await expectStatus(vendor.post(`/vendor/reservations/${id}/confirm`, {}), 200);
    await processEvents({ env: ctx.env });
    const [job] = await NotificationJob.create([
      {
        jobKey: `manual-pickup-${id}`,
        template: 'pickup_reminder',
        channel: 'email',
        recipient: doc.customer,
        reservation: doc._id,
        vars: { reference: doc.reference, startAt: doc.startAt, endAt: doc.endAt, equipment: 'x' },
        owner: 'express',
        notBefore: new Date(),
        nextAttemptAt: new Date(),
        idempotencyKey: `k-${id}`,
      },
    ]);
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/cancel`, { reason: 'Customer called' }),
      200,
    );
    await deliverJobs(ctx);
    const current = await NotificationJob.findById(job._id).lean();
    expect(current.status).toBe('suppressed');
    expect(current.suppressedReason).toMatch(/cancelled/);
  });

  it('recovers abandoned leases: safe channels retry, uncertain ones are flagged', async () => {
    const { job } = await plannedJob(ctx.providers.email);
    const claimed = await claimJob({
      owner: 'express',
      worker: 'crashed-worker',
      filter: { _id: job._id },
    });
    expect(claimed.status).toBe('processing');
    // Worker "crashes": nothing finalised. Before the lease ends nothing happens.
    expect(await recoverExpiredJobs(new Date())).toBe(0);
    const later = new Date(Date.now() + JOB_LEASE_MS + 1000);
    expect(await recoverExpiredJobs(later)).toBeGreaterThanOrEqual(1);
    const email = await NotificationJob.findById(job._id).lean();
    expect(email.status).toBe('retry'); // email: provider deduplicates by idempotency key
    expect(email.attempts[0].outcome).toBe('abandoned');

    // WhatsApp after the provider was called: may have been sent → uncertain.
    const [wa] = await NotificationJob.create([
      {
        jobKey: `wa-${job._id}`,
        template: 'reservation_confirmed',
        channel: 'whatsapp',
        recipient: job.recipient,
        vars: job.vars,
        owner: 'express',
        notBefore: new Date(),
        nextAttemptAt: new Date(),
        idempotencyKey: `wa-${job._id}`,
      },
    ]);
    const waClaim = await claimJob({
      owner: 'express',
      worker: 'crashed',
      filter: { _id: wa._id },
    });
    await NotificationJob.updateOne(
      { _id: wa._id },
      { $set: { 'attempts.0.providerCalledAt': new Date() } },
    );
    expect(waClaim.status).toBe('processing');
    await recoverExpiredJobs(later);
    expect((await NotificationJob.findById(wa._id).lean()).status).toBe('uncertain');
  });

  it('recovers events abandoned by a crashed worker', async () => {
    const { doc } = await reservationFor(customer);
    const claimed = await claimEvent('crashed-worker');
    expect(claimed).toBeTruthy();
    // Within the lease no other worker takes it.
    expect(await processEvents({ env: ctx.env, limit: 1 })).toBeLessThanOrEqual(1);
    await BusinessEvent.updateOne(
      { _id: claimed._id },
      { $set: { leaseUntil: new Date(Date.now() - 1) } },
    );
    await processEvents({ env: ctx.env });
    expect((await BusinessEvent.findById(claimed._id).lean()).status).toBe('processed');
    expect(await Notification.countDocuments({ 'entity.id': doc._id, audience: 'customer' })).toBe(
      1,
    );
  });

  it('a failing provider never rolls back the business operation', async () => {
    const broken = scriptedProvider('email', [new Error('provider exploded')]);
    const { doc, providers } = await plannedJob(broken);
    await deliverJobs({ env: ctx.env, providers });
    expect(await Reservation.exists({ _id: doc._id })).toBeTruthy();
    const job = await NotificationJob.findOne({ reservation: doc._id }).lean();
    expect(job.status).toBe('uncertain');
    expect(job.lastError.code).toBe('ADAPTER_ERROR');
  });
});

describe('vendor automation area', () => {
  it('reports real provider states and captured messages, vendors only', async () => {
    await reservationFor(customer);
    await drain(ctx);
    const status = await expectStatus(vendor.get('/vendor/automation/status'), 200);
    expect(status.body.providers.email).toMatchObject({ provider: 'capture', state: 'capture' });
    expect(status.body.providers.whatsapp).toMatchObject({ provider: 'capture', state: 'capture' });
    expect(status.body.n8n.state).toBe('configured');
    expect(JSON.stringify(status.body)).not.toContain('test-n8n-service-token');
    const captured = await expectStatus(vendor.get('/vendor/automation/captured'), 200);
    expect(captured.body.items.length).toBeGreaterThan(0);
    await expectStatus(customer.get('/vendor/automation/status'), 403);
    await expectStatus(customer.get('/vendor/automation/captured'), 403);

    const dashboard = await expectStatus(vendor.get('/vendor/dashboard'), 200);
    for (const key of [
      'failedNotifications',
      'activeWaitlist',
      'missedPickups',
      'automationFailures',
    ]) {
      expect(typeof dashboard.body.counts[key]).toBe('number');
    }
  });

  it('versions reminder settings and validates them', async () => {
    const { settings } = (await expectStatus(vendor.get('/vendor/automation/settings'), 200)).body;
    expect(settings.reminders).toMatchObject({ pickupHoursBefore: 24, missedPickupMinutes: 60 });
    const saved = await expectStatus(
      vendor.put('/vendor/automation/settings', {
        version: settings.version,
        reminders: { pickupHoursBefore: 12 },
      }),
      200,
    );
    expect(saved.body.settings.reminders.pickupHoursBefore).toBe(12);
    expect(saved.body.settings.version).toBe(settings.version + 1);
    await expectStatus(
      vendor.put('/vendor/automation/settings', { version: settings.version, reminders: {} }),
      409,
    );
    expect(
      (
        await vendor.put('/vendor/automation/settings', {
          version: 99,
          reminders: { pickupHoursBefore: 0 },
        })
      ).status,
    ).toBe(422);
    await expectStatus(
      vendor.put('/vendor/automation/settings', {
        version: saved.body.settings.version,
        reminders: { pickupHoursBefore: 24 },
      }),
      200,
    );
  });
});

describe('recipient isolation', () => {
  it('vendor alerts go only to active vendor accounts', async () => {
    const disabled = await signedIn(ctx.app, 'vendor');
    const disabledUser = await me(disabled);
    await User.updateOne({ _id: disabledUser.id }, { $set: { status: 'disabled' } });
    const { doc } = await reservationFor(customer);
    await processEvents({ env: ctx.env });
    const vendorNotes = await Notification.find({
      'entity.id': doc._id,
      audience: 'vendor',
    }).lean();
    expect(vendorNotes.map((n) => String(n.recipient))).not.toContain(disabledUser.id);
    const customerNotes = await Notification.find({
      'entity.id': doc._id,
      audience: 'customer',
    }).lean();
    expect(customerNotes.map((n) => String(n.recipient))).toEqual([String(doc.customer)]);
  });
});
