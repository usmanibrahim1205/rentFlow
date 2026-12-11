import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BusinessEvent,
  Notification,
  NotificationJob,
  WaitlistEntry,
} from '../src/modules/automation/automation.models.js';
import {
  setEventRouting,
  transferDeliveryOwner,
  updateDeliveryControl,
} from '../src/modules/automation/control.js';
import { signIntegrationRequestV2 } from '../src/modules/automation/integrationAuth.js';
import { processEvents } from '../src/modules/automation/worker.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { createAutomationApp, SERVICE_TOKEN } from './automationHelpers.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, makeUnit, signedIn } from './inventoryHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

/**
 * Batch A close-out: availability alerts under n8n event routing. RentFlow writes the
 * in-app notice and offers `waitlist.available` to n8n; n8n decides the channels, and
 * RentFlow's /dispatch still enforces the alert's own channel choice on top of consent.
 * Capture providers and a test-only routing configuration: nothing is sent, and the
 * project's real ownership configuration is not touched.
 */

let ctx;
let vendor;
let alice;
let bob;
let bobId;

function n8n(method, path, body) {
  const url = `/api/v1/integrations/n8n${path}`;
  const raw = body === undefined ? '' : JSON.stringify(body);
  const timestamp = String(Date.now());
  const nonce = randomUUID().replaceAll('-', '');
  const signature = signIntegrationRequestV2(SERVICE_TOKEN, {
    timestamp,
    nonce,
    method,
    path: url,
    rawBody: raw,
  });
  const req = request(ctx.app)
    [method](url)
    .set('Authorization', `Bearer ${SERVICE_TOKEN}`)
    .set('X-RentFlow-Timestamp', timestamp)
    .set('X-RentFlow-Signature-Version', '2')
    .set('X-RentFlow-Nonce', nonce)
    .set('X-RentFlow-Signature', signature);
  return body === undefined ? req : req.set('Content-Type', 'application/json').send(raw);
}

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp({ DELIVERY_OWNER: 'n8n', N8N_AUTH_FAILURE_LIMIT: '1000' });
  vendor = await signedIn(ctx.app, 'vendor');
  alice = await signedIn(ctx.app, 'customer');
  bob = await signedIn(ctx.app, 'customer');
  const bobUser = await User.findOne({ email: (await bob.get('/auth/me')).body.user.email });
  bobId = bobUser._id;
  // Bob has consented to everything and has a verified number, so only the alert's own
  // channel choice can narrow delivery.
  await User.updateOne(
    { _id: bobId },
    {
      $set: {
        phone: '+923001234567',
        phoneVerifiedAt: new Date(),
        emailVerifiedAt: new Date(),
        'notificationPreferences.whatsappOptIn': true,
      },
    },
  );
  await transferDeliveryOwner('n8n', { env: ctx.env });
  await setEventRouting('n8n', { env: ctx.env });
  await updateDeliveryControl(
    {
      quietHours: { enabled: false },
      channels: { email: { allowlist: [String(bobId)] }, whatsapp: { allowlist: [String(bobId)] } },
    },
    { env: ctx.env },
  );
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

describe('availability alerts under n8n event routing', () => {
  it('hands the alert to n8n, and /dispatch honours the alert’s channel choice', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const body = selection({
      items: [{ equipment: stock.equipment.slug, quantity: 1 }],
      startAt: at(40),
      endAt: at(50),
    });
    await expectStatus(book(alice, body), 201);
    const joined = await expectStatus(
      bob.post('/customer/waitlist', { ...body, channels: { email: true, whatsapp: false } }),
      201,
    );
    const entryId = joined.body.entry.id;

    await makeUnit(vendor, stock.equipment.id); // inventory.available
    await processEvents({ env: ctx.env }); // evaluates → waitlist.available
    await processEvents({ env: ctx.env }); // in-app by RentFlow; offered to n8n

    const entry = await WaitlistEntry.findById(entryId).lean();
    expect(entry.status).toBe('notified');
    expect(
      await Notification.countDocuments({ 'entity.id': entry._id, type: 'waitlist_available' }),
    ).toBe(1);
    // With n8n routing RentFlow plans no external job itself.
    expect(await NotificationJob.countDocuments({ waitlistEntry: entry._id })).toBe(0);

    const event = await BusinessEvent.findOne({
      type: 'waitlist.available',
      'entity.id': entry._id,
    }).lean();
    expect(event.handoff?.state).toBe('ready');
    const claim = await expectStatus(n8n('post', `/events/${event._id}/claim`, {}), 200);
    const dispatched = await expectStatus(
      n8n('post', `/events/${event._id}/dispatch`, {
        claimToken: claim.body.item.claimToken,
        template: 'waitlist_available',
        templateVersion: '1',
        channels: ['email', 'whatsapp'],
      }),
      200,
    );
    expect(dispatched.body.messages.map((m) => m.channel)).toEqual(['email']);
    expect(dispatched.body.skipped).toEqual([
      { channel: 'whatsapp', reason: expect.stringMatching(/did not choose whatsapp/) },
    ]);
    const jobs = await NotificationJob.find({ waitlistEntry: entry._id }).lean();
    expect(jobs.map((j) => [j.channel, j.owner])).toEqual([['email', 'n8n']]);
  });

  it('/dispatch refuses an alert that was cancelled before n8n got to it', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const body = selection({
      items: [{ equipment: stock.equipment.slug, quantity: 1 }],
      startAt: at(60),
      endAt: at(70),
    });
    const booked = await expectStatus(book(alice, body), 201);
    const joined = await expectStatus(bob.post('/customer/waitlist', body), 201);
    const reservation = await Reservation.findOne({ reference: booked.body.reservation.reference });
    await expectStatus(
      vendor.post(`/vendor/reservations/${reservation._id}/reject`, { reason: 'Stock check' }),
      200,
    );
    await processEvents({ env: ctx.env });
    await processEvents({ env: ctx.env });
    const event = await BusinessEvent.findOne({
      type: 'waitlist.available',
      'entity.id': joined.body.entry.id,
    }).lean();
    await expectStatus(bob.post(`/customer/waitlist/${joined.body.entry.id}/cancel`, {}), 200);

    const claim = await expectStatus(n8n('post', `/events/${event._id}/claim`, {}), 200);
    const dispatched = await expectStatus(
      n8n('post', `/events/${event._id}/dispatch`, {
        claimToken: claim.body.item.claimToken,
        template: 'waitlist_available',
        templateVersion: '1',
        channels: ['email'],
      }),
      200,
    );
    expect(dispatched.body.messages).toEqual([]);
    expect(dispatched.body.skipped[0].reason).toMatch(/cancelled/);
  });
});
