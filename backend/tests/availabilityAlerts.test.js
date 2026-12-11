import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BusinessEvent,
  Notification,
  NotificationJob,
  WaitlistEntry,
} from '../src/modules/automation/automation.models.js';
import { MAX_ACTIVE_ALERTS } from '../src/modules/automation/waitlist.js';
import { processEvents, suppressionReason } from '../src/modules/automation/worker.js';
import { waitlistView } from '../src/modules/automation/serializers.js';
import { Category } from '../src/modules/inventory/category.model.js';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import { RentalPackage } from '../src/modules/packages/package.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { createAutomationApp } from './automationHelpers.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, makeUnit, signedIn } from './inventoryHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

/**
 * Batch A — availability alerts: the existing waitlist with per-alert channels, an
 * expiry, a per-customer cap, an inventory trigger and a published-listing guard.
 * Capture providers only: nothing is ever sent.
 */

let ctx;
let vendor;
let alice;
let bob;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
  vendor = await signedIn(ctx.app, 'vendor');
  alice = await signedIn(ctx.app, 'customer');
  bob = await signedIn(ctx.app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

const item = (stock, quantity = 1) => ({ equipment: stock.equipment.slug, quantity });
const join = (api, body) => api.post('/customer/waitlist', body);
const runEvents = async () => {
  await processEvents({ env: ctx.env });
  await processEvents({ env: ctx.env });
};

async function bookedByAlice({ startAt = at(30), endAt = at(40) } = {}) {
  const stock = await stockedEquipment(vendor, { units: 1 });
  const body = selection({ items: [item(stock)], startAt, endAt });
  const res = await expectStatus(book(alice, body), 201);
  const doc = await Reservation.findOne({ reference: res.body.reservation.reference });
  return { stock, body, reservationId: String(doc._id) };
}

describe('availability alerts (Batch A)', () => {
  it('stores the chosen channels and shows the expiry; omitted channels keep account preferences', async () => {
    const { body } = await bookedByAlice();
    const chosen = await expectStatus(
      join(bob, { ...body, channels: { email: false, whatsapp: true } }),
      201,
    );
    expect(chosen.body.entry).toMatchObject({
      status: 'waiting',
      channels: { inApp: true, email: false, whatsapp: true },
      expiresAt: body.startAt,
    });

    const other = await bookedByAlice({ startAt: at(50), endAt: at(60) });
    const plain = await expectStatus(join(bob, other.body), 201);
    expect(plain.body.entry.channels).toBeNull();

    // Unknown channels or fields are refused.
    const bad = await join(bob, { ...body, channels: { sms: true } });
    expect(bad.status).toBe(422);
  });

  it('caps active alerts per customer', async () => {
    const carol = await signedIn(ctx.app, 'customer');
    const { body, stock } = await bookedByAlice({ startAt: at(70), endAt: at(80) });
    const me = await User.findOne({ role: 'customer' }).sort({ createdAt: -1 }).lean();
    const docs = Array.from({ length: MAX_ACTIVE_ALERTS }, (_, i) => ({
      customer: me._id,
      startAt: new Date(Date.now() + 100 * 3_600_000),
      endAt: new Date(Date.now() + 110 * 3_600_000),
      selection: { items: [], packages: [] },
      demand: [
        { equipment: stock.equipment.id, name: 'x', slug: stock.equipment.slug, quantity: 1 },
      ],
      selectionKey: `cap-${i}`,
      status: 'waiting',
    }));
    await WaitlistEntry.insertMany(docs);
    const refused = await expectStatus(join(carol, body), 409);
    expect(refused.body.error.code).toBe('ALERT_LIMIT');
    await WaitlistEntry.updateMany({ customer: me._id }, { $set: { status: 'cancelled' } });
    await expectStatus(join(carol, body), 201);
  });

  it('a unit added to stock triggers evaluation through an inventory.available event', async () => {
    const { stock, body } = await bookedByAlice({ startAt: at(90), endAt: at(100) });
    const { entry } = (await expectStatus(join(bob, { ...body, channels: { email: false } }), 201))
      .body;
    await makeUnit(vendor, stock.equipment.id);
    const event = await BusinessEvent.findOne({
      type: 'inventory.available',
      'data.equipment': stock.equipment.id,
    }).lean();
    expect(event.data.reason).toBe('unit_added');
    expect(JSON.stringify(event.data)).not.toMatch(/assetCode/);

    await runEvents();
    const current = await WaitlistEntry.findById(entry.id).lean();
    expect(current.status).toBe('notified');
    // In-app always; email was turned off for this alert, so no email job exists.
    expect(
      await Notification.exists({ 'entity.id': current._id, type: 'waitlist_available' }),
    ).toBeTruthy();
    expect(await NotificationJob.countDocuments({ waitlistEntry: current._id })).toBe(0);
  });

  it('an email-only alert gets an email job and no WhatsApp job', async () => {
    const { stock, body } = await bookedByAlice({ startAt: at(110), endAt: at(120) });
    const { entry } = (await expectStatus(join(bob, { ...body, channels: { email: true } }), 201))
      .body;
    await makeUnit(vendor, stock.equipment.id);
    await runEvents();
    const jobs = await NotificationJob.find({ waitlistEntry: entry.id }).lean();
    expect(jobs.map((j) => j.channel)).toEqual(['email']);
    expect(await suppressionReason(jobs[0])).toBeNull();
    expect(await suppressionReason({ ...jobs[0], channel: 'whatsapp' })).toMatch(
      /did not choose whatsapp/,
    );
  });

  it('never notifies about an unpublished listing; restoring it notifies', async () => {
    const { stock, body, reservationId } = await bookedByAlice({
      startAt: at(130),
      endAt: at(140),
    });
    const { entry } = (await expectStatus(join(bob, body), 201)).body;
    await Equipment.updateOne(
      { _id: stock.equipment.id },
      { $set: { status: 'archived', archivedAt: new Date() } },
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${reservationId}/reject`, { reason: 'Stock check' }),
      200,
    );
    await runEvents();
    expect((await WaitlistEntry.findById(entry.id).lean()).status).toBe('waiting');

    await expectStatus(vendor.post(`/vendor/equipment/${stock.equipment.id}/restore`, {}), 200);
    await runEvents();
    const current = await WaitlistEntry.findById(entry.id).lean();
    expect(current.status).toBe('notified');

    // A delivery queued before the listing was archived again is suppressed.
    await Equipment.updateOne({ _id: stock.equipment.id }, { $set: { status: 'archived' } });
    expect(
      await suppressionReason({ template: 'waitlist_available', waitlistEntry: current._id }),
    ).toMatch(/no longer listed/);
  });

  it('expires alerts whose expiry has passed', async () => {
    const { body } = await bookedByAlice({ startAt: at(150), endAt: at(160) });
    const { entry } = (await expectStatus(join(bob, body), 201)).body;
    await WaitlistEntry.updateOne(
      { _id: entry.id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    await processEvents({ env: ctx.env });
    const { evaluateWaitlist } = await import('../src/modules/automation/waitlist.js');
    await evaluateWaitlist();
    expect((await WaitlistEntry.findById(entry.id).lean()).status).toBe('expired');
  });
});

describe('alert verification (Batch A close-out)', () => {
  const userOf = async (api) =>
    User.findOne({ email: (await api.get('/auth/me')).body.user.email });
  const notificationsFor = (entryId) =>
    Notification.countDocuments({ 'entity.id': entryId, type: 'waitlist_available' });

  it('a unit back from maintenance triggers the alert', async () => {
    const { stock, body } = await bookedByAlice({ startAt: at(200), endAt: at(210) });
    const spare = await makeUnit(vendor, stock.equipment.id);
    await expectStatus(
      vendor.post(`/vendor/units/${spare.id}/status`, { status: 'maintenance' }),
      200,
    );
    await runEvents(); // the earlier unit_added event finds nothing waiting yet
    const { entry } = (await expectStatus(join(bob, body), 201)).body;
    await expectStatus(
      vendor.post(`/vendor/units/${spare.id}/status`, { status: 'available' }),
      200,
    );
    const event = await BusinessEvent.findOne({
      type: 'inventory.available',
      'data.reason': 'unit_returned_to_service',
      'data.equipment': stock.equipment.id,
    }).lean();
    expect(event).toBeTruthy();
    await runEvents();
    expect((await WaitlistEntry.findById(entry.id).lean()).status).toBe('notified');
  });

  it('restoring a category or a package triggers the alert for their equipment', async () => {
    // Category restore.
    const c = await bookedByAlice({ startAt: at(220), endAt: at(230) });
    const cEntry = (await expectStatus(join(bob, c.body), 201)).body.entry;
    await Category.updateOne({ _id: c.stock.category.id }, { $set: { status: 'archived' } });
    await expectStatus(
      vendor.post(`/vendor/reservations/${c.reservationId}/reject`, { reason: 'Stock check' }),
      200,
    );
    await runEvents();
    expect((await WaitlistEntry.findById(cEntry.id).lean()).status).toBe('waiting');
    await expectStatus(vendor.post(`/vendor/categories/${c.stock.category.id}/restore`, {}), 200);
    expect(
      await BusinessEvent.exists({
        type: 'inventory.available',
        'data.reason': 'category_restored',
      }),
    ).toBeTruthy();
    await runEvents();
    expect((await WaitlistEntry.findById(cEntry.id).lean()).status).toBe('notified');

    // Package restore.
    const p = await bookedByAlice({ startAt: at(240), endAt: at(250) });
    const pkg = (
      await expectStatus(
        vendor.post('/vendor/packages', {
          name: `Alert kit ${p.stock.equipment.slug}`,
          components: [{ equipment: p.stock.equipment.id, quantity: 1 }],
        }),
        201,
      )
    ).body.package;
    const pEntry = (
      await expectStatus(
        join(
          bob,
          selection({
            packages: [{ package: pkg.slug, quantity: 1 }],
            startAt: at(240),
            endAt: at(250),
          }),
        ),
        201,
      )
    ).body.entry;
    await RentalPackage.updateOne({ _id: pkg.id }, { $set: { status: 'archived' } });
    await expectStatus(
      vendor.post(`/vendor/reservations/${p.reservationId}/reject`, { reason: 'Stock check' }),
      200,
    );
    await runEvents();
    expect((await WaitlistEntry.findById(pEntry.id).lean()).status).toBe('waiting');
    await expectStatus(vendor.post(`/vendor/packages/${pkg.id}/restore`, {}), 200);
    await runEvents();
    expect((await WaitlistEntry.findById(pEntry.id).lean()).status).toBe('notified');
  });

  it('a customer cancellation triggers the alert', async () => {
    const { body } = await bookedByAlice({ startAt: at(260), endAt: at(270) });
    const { entry } = (await expectStatus(join(bob, body), 201)).body;
    const mine = await expectStatus(alice.get('/customer/reservations'), 200);
    const reference = mine.body.items.find((r) => r.startAt === body.startAt).reference;
    await expectStatus(alice.post(`/customer/reservations/${reference}/cancel`, {}), 200);
    await runEvents();
    expect((await WaitlistEntry.findById(entry.id).lean()).status).toBe('notified');
  });

  it('deduplicates: repeated triggers and reprocessing notify once', async () => {
    const { stock, body } = await bookedByAlice({ startAt: at(280), endAt: at(290) });
    const { entry } = (await expectStatus(join(bob, { ...body, channels: { email: true } }), 201))
      .body;
    await makeUnit(vendor, stock.equipment.id);
    await makeUnit(vendor, stock.equipment.id); // a second trigger for the same alert
    await runEvents();
    await runEvents();
    const { evaluateWaitlist } = await import('../src/modules/automation/waitlist.js');
    await evaluateWaitlist(); // periodic reconciliation inside the cooldown
    const current = await WaitlistEntry.findById(entry.id).lean();
    expect(current.notifyCount).toBe(1);
    expect(
      await BusinessEvent.countDocuments({ type: 'waitlist.available', 'entity.id': current._id }),
    ).toBe(1);
    expect(await notificationsFor(current._id)).toBe(1);
    expect(await NotificationJob.countDocuments({ waitlistEntry: current._id })).toBe(1);
  });

  it('enforces account consent: a chosen channel never overrides the account settings', async () => {
    const dana = await signedIn(ctx.app, 'customer');
    const user = await userOf(dana);
    // WhatsApp chosen for the alert, but no WhatsApp opt-in or verified number; e-mail
    // chosen, but the account turned e-mail updates off.
    await User.updateOne(
      { _id: user._id },
      { $set: { 'notificationPreferences.emailUpdates': false } },
    );
    const { stock, body } = await bookedByAlice({ startAt: at(300), endAt: at(310) });
    const { entry } = (
      await expectStatus(join(dana, { ...body, channels: { email: true, whatsapp: true } }), 201)
    ).body;
    await makeUnit(vendor, stock.equipment.id);
    await runEvents();
    expect((await WaitlistEntry.findById(entry.id).lean()).status).toBe('notified');
    expect(await notificationsFor(entry.id)).toBe(1); // in-app is always on
    expect(await NotificationJob.countDocuments({ waitlistEntry: entry.id })).toBe(0);
  });

  it('cancelling an alert stops a queued message and any later notice', async () => {
    const { stock, body } = await bookedByAlice({ startAt: at(320), endAt: at(330) });
    const { entry } = (await expectStatus(join(bob, { ...body, channels: { email: true } }), 201))
      .body;
    await makeUnit(vendor, stock.equipment.id);
    await runEvents();
    const job = await NotificationJob.findOne({ waitlistEntry: entry.id }).lean();
    expect(job.channel).toBe('email');
    await expectStatus(bob.post(`/customer/waitlist/${entry.id}/cancel`, {}), 200);
    expect(await suppressionReason(job)).toMatch(/cancelled/);

    await WaitlistEntry.updateOne({ _id: entry.id }, { $set: { notifiedAt: new Date(0) } });
    await makeUnit(vendor, stock.equipment.id);
    await runEvents();
    const after = await WaitlistEntry.findById(entry.id).lean();
    expect(after.status).toBe('cancelled');
    expect(after.notifyCount).toBe(1);
  });

  it('pre-Batch A entries (no channels, no expiry) keep working with the account settings', async () => {
    const { stock, body } = await bookedByAlice({ startAt: at(340), endAt: at(350) });
    const bobUser = await userOf(bob);
    const legacy = await WaitlistEntry.collection.insertOne({
      customer: bobUser._id,
      startAt: new Date(body.startAt),
      endAt: new Date(body.endAt),
      selection: { items: body.items, packages: [] },
      packages: [],
      demand: [
        {
          equipment: new (await import('mongoose')).default.Types.ObjectId(stock.equipment.id),
          name: stock.equipment.name,
          slug: stock.equipment.slug,
          quantity: 1,
        },
      ],
      selectionKey: `legacy-${stock.equipment.id}`,
      status: 'waiting',
      notifiedAt: null,
      notifyCount: 0,
      history: [{ status: 'waiting', at: new Date(), note: 'Joined the waitlist' }],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const listed = await expectStatus(bob.get('/customer/waitlist?status=active'), 200);
    const view = listed.body.items.find((e) => e.id === String(legacy.insertedId));
    expect(view).toMatchObject({ channels: null, expiresAt: body.startAt });

    await makeUnit(vendor, stock.equipment.id);
    await runEvents();
    const doc = await WaitlistEntry.findById(legacy.insertedId).lean();
    expect(doc.status).toBe('notified');
    // Account settings decide: e-mail updates are on by default, WhatsApp is not opted in.
    const jobs = await NotificationJob.find({ waitlistEntry: doc._id }).lean();
    expect(jobs.map((j) => j.channel)).toEqual(['email']);
    expect(await suppressionReason(jobs[0])).toBeNull();
    expect(waitlistView(doc).channels).toBeNull();

    // Expiry still follows the requested start.
    await WaitlistEntry.updateOne(
      { _id: doc._id },
      { $set: { startAt: new Date(Date.now() - 1000) } },
    );
    const { expireWaitlist } = await import('../src/modules/automation/waitlist.js');
    await expireWaitlist();
    expect((await WaitlistEntry.findById(doc._id).lean()).status).toBe('expired');
  });

  it('keeps alerts private and refuses vendors', async () => {
    const { body } = await bookedByAlice({ startAt: at(360), endAt: at(370) });
    const { entry } = (await expectStatus(join(bob, body), 201)).body;
    await expectStatus(alice.get(`/customer/waitlist/${entry.id}`), 404);
    await expectStatus(alice.post(`/customer/waitlist/${entry.id}/cancel`, {}), 404);
    await expectStatus(vendor.post('/customer/waitlist', body), 403);
  });
});
