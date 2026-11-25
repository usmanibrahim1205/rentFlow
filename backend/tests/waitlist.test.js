import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BusinessEvent,
  Notification,
  WaitlistEntry,
} from '../src/modules/automation/automation.models.js';
import { evaluateWaitlist } from '../src/modules/automation/waitlist.js';
import { processEvents } from '../src/modules/automation/worker.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp } from './automationHelpers.js';
import { checkedOutRental, HOUR, idem, returnBody, unitIdsOf } from './lifecycleHelpers.js';
import { at, book, iso, selection, stockedEquipment } from './reservationHelpers.js';

let ctx;
let vendor;
let alice;
let bob;
let carol;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
  vendor = await signedIn(ctx.app, 'vendor');
  alice = await signedIn(ctx.app, 'customer');
  bob = await signedIn(ctx.app, 'customer');
  carol = await signedIn(ctx.app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

const item = (stock, quantity = 1) => ({ equipment: stock.equipment.slug, quantity });
const join = (api, body) => api.post('/customer/waitlist', body);
const entry = (id) => WaitlistEntry.findById(id).lean();

/** One unit of fresh equipment, booked by Alice for the period. Returns ids. */
async function bookedByAlice({ startAt = at(0), endAt = at(24) } = {}) {
  const stock = await stockedEquipment(vendor, { units: 1 });
  const body = selection({ items: [item(stock)], startAt, endAt });
  const res = await expectStatus(book(alice, body), 201);
  const doc = await Reservation.findOne({ reference: res.body.reservation.reference });
  return { stock, body, reservationId: String(doc._id) };
}

describe('joining the waitlist', () => {
  it('accepts unavailable selections only, once, and keeps them private', async () => {
    const { stock, body } = await bookedByAlice();
    const joined = await expectStatus(join(bob, body), 201);
    expect(joined.body.entry).toMatchObject({
      status: 'waiting',
      items: [{ slug: stock.equipment.slug, quantity: 1 }],
      selection: { items: [item(stock)] },
    });
    expect(JSON.stringify(joined.body)).not.toMatch(/assetCode|unit"/);

    const duplicate = await expectStatus(join(bob, body), 409);
    expect(duplicate.body.error.code).toBe('WAITLIST_DUPLICATE');

    const free = await stockedEquipment(vendor, { units: 1 });
    const available = await expectStatus(join(bob, selection({ items: [item(free)] })), 409);
    expect(available.body.error.code).toBe('ALREADY_AVAILABLE');

    const past = await join(bob, {
      ...body,
      startAt: new Date(Date.now() - HOUR).toISOString(),
    });
    expect(past.status).toBe(422);
    expect(
      (await join(bob, { ...body, items: [{ equipment: 'no-such-thing', quantity: 1 }] })).status,
    ).toBe(409);
    expect((await join(bob, { ...body, customer: 'someone' })).status).toBe(422);

    const id = joined.body.entry.id;
    await expectStatus(carol.get(`/customer/waitlist/${id}`), 404);
    await expectStatus(carol.post(`/customer/waitlist/${id}/cancel`, {}), 404);
    await expectStatus(vendor.post('/customer/waitlist', body), 403);
    const mine = await expectStatus(bob.get('/customer/waitlist?status=active'), 200);
    expect(mine.body.items.map((e) => e.id)).toContain(id);
    const theirs = await expectStatus(carol.get('/customer/waitlist'), 200);
    expect(theirs.body.items.map((e) => e.id)).not.toContain(id);

    const cancelled = await expectStatus(bob.post(`/customer/waitlist/${id}/cancel`, {}), 200);
    expect(cancelled.body.entry.status).toBe('cancelled');
    await expectStatus(bob.post(`/customer/waitlist/${id}/cancel`, {}), 409);
    await expectStatus(join(bob, body), 201); // may join again after cancelling
  });
});

describe('availability-triggered notifications', () => {
  it('a cancellation notifies the waiting customer (in-app and email), without a hold', async () => {
    const { body, reservationId } = await bookedByAlice({ startAt: at(30), endAt: at(40) });
    const { entry: joined } = (await expectStatus(join(bob, body), 201)).body;
    await expectStatus(
      vendor.post(`/vendor/reservations/${reservationId}/reject`, {
        reason: 'Double-checked stock',
      }),
      200,
    );
    await processEvents({ env: ctx.env }); // reservation.rejected → waitlist evaluation
    await processEvents({ env: ctx.env }); // waitlist.available → notifications
    const current = await entry(joined.id);
    expect(current).toMatchObject({ status: 'notified', notifyCount: 1 });
    const note = await Notification.findOne({
      'entity.id': current._id,
      type: 'waitlist_available',
    }).lean();
    expect(note.message).toMatch(/not a reservation/);
    expect(note.link).toBe('/account/waitlist');
    // No units were held for Bob: Carol can still book them first.
    await expectStatus(book(carol, body), 201);
  });

  it('a multi-item request is only notified when EVERY item is available', async () => {
    const camera = await bookedByAlice({ startAt: at(50), endAt: at(60) });
    const light = await bookedByAlice({ startAt: at(50), endAt: at(60) });
    const body = selection({
      items: [item(camera.stock), item(light.stock)],
      startAt: at(50),
      endAt: at(60),
    });
    const { entry: joined } = (await expectStatus(join(bob, body), 201)).body;

    await expectStatus(
      vendor.post(`/vendor/reservations/${camera.reservationId}/reject`, { reason: 'Mistake' }),
      200,
    );
    await processEvents({ env: ctx.env });
    expect((await entry(joined.id)).status).toBe('waiting'); // light still booked

    await expectStatus(
      vendor.post(`/vendor/reservations/${light.reservationId}/reject`, { reason: 'Mistake' }),
      200,
    );
    await processEvents({ env: ctx.env });
    expect((await entry(joined.id)).status).toBe('notified');
  });

  it('an early return notifies only after a passed inspection, never while awaiting inspection', async () => {
    const { id, reservation, stock } = await checkedOutRental(vendor, alice, { hoursLeft: 30 });
    const start = new Date(Date.now() + 6 * HOUR);
    const body = selection({
      items: [item(stock)],
      startAt: start,
      endAt: new Date(start.getTime() + 4 * HOUR),
    });
    const { entry: joined } = (await expectStatus(join(bob, body), 201)).body;
    const unit = unitIdsOf(reservation)[0];

    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody([unit]), idem()),
      200,
    );
    await processEvents({ env: ctx.env });
    await evaluateWaitlist();
    expect((await entry(joined.id)).status).toBe('waiting'); // awaiting inspection

    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unit}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
      }),
      201,
    );
    await processEvents({ env: ctx.env });
    expect((await entry(joined.id)).status).toBe('notified');
    // Historical rental records are kept.
    const doc = await Reservation.findById(id).lean();
    expect(doc.allocations[0].state).toBe('inspected');
    expect(doc.items[0].units.map(String)).toEqual([unit]);
  });

  it('a failed inspection does not notify; restoring the unit from maintenance does', async () => {
    const { id, reservation, stock } = await checkedOutRental(vendor, alice, { hoursLeft: 30 });
    const start = new Date(Date.now() + 6 * HOUR);
    const body = selection({
      items: [item(stock)],
      startAt: start,
      endAt: new Date(start.getTime() + 4 * HOUR),
    });
    const { entry: joined } = (await expectStatus(join(bob, body), 201)).body;
    const unit = unitIdsOf(reservation)[0];
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody([unit]), idem()),
      200,
    );
    const failed = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unit}/inspection`, {
        result: 'fail',
        conditionGrade: 'fair',
        faultDescription: 'Shutter jams',
      }),
      201,
    );
    await processEvents({ env: ctx.env });
    await evaluateWaitlist();
    expect((await entry(joined.id)).status).toBe('waiting');

    await expectStatus(
      vendor.post(`/vendor/maintenance/${failed.body.inspection.maintenance}/complete`, {
        conditionVerified: true,
        conditionGrade: 'good',
        outcome: 'restore',
      }),
      200,
    );
    await processEvents({ env: ctx.env });
    expect((await entry(joined.id)).status).toBe('notified');
  });

  it('notifies in creation order: one freed unit notifies only the earliest entry', async () => {
    const { body, reservationId } = await bookedByAlice({ startAt: at(80), endAt: at(90) });
    const first = (await expectStatus(join(bob, body), 201)).body.entry;
    const second = (await expectStatus(join(carol, body), 201)).body.entry;
    await expectStatus(
      vendor.post(`/vendor/reservations/${reservationId}/reject`, { reason: 'Mistake' }),
      200,
    );
    await processEvents({ env: ctx.env });
    await evaluateWaitlist(); // a later run must not notify the next customer for the same unit
    expect((await entry(first.id)).status).toBe('notified');
    expect((await entry(second.id)).status).toBe('waiting');
  });

  it('applies a cooldown and a cap to repeat notifications', async () => {
    const { body, reservationId } = await bookedByAlice({ startAt: at(100), endAt: at(110) });
    const { entry: joined } = (await expectStatus(join(bob, body), 201)).body;
    await expectStatus(
      vendor.post(`/vendor/reservations/${reservationId}/reject`, { reason: 'Mistake' }),
      200,
    );
    await processEvents({ env: ctx.env });
    await evaluateWaitlist();
    await evaluateWaitlist();
    expect((await entry(joined.id)).notifyCount).toBe(1);
    for (let i = 0; i < 4; i += 1) {
      await WaitlistEntry.updateOne(
        { _id: joined.id },
        { $set: { notifiedAt: new Date(Date.now() - 13 * HOUR) } },
      );
      await evaluateWaitlist();
    }
    expect((await entry(joined.id)).notifyCount).toBe(3); // MAX_NOTIFICATIONS_PER_ENTRY
    expect(
      await BusinessEvent.countDocuments({
        type: 'waitlist.available',
        'entity.id': (await entry(joined.id))._id,
      }),
    ).toBe(3);
  });
});

describe('waitlist lifecycle', () => {
  it('becomes fulfilled when the customer reserves the matching selection', async () => {
    const { body, reservationId } = await bookedByAlice({ startAt: at(120), endAt: at(130) });
    const { entry: joined } = (await expectStatus(join(bob, body), 201)).body;
    await expectStatus(
      vendor.post(`/vendor/reservations/${reservationId}/reject`, { reason: 'Mistake' }),
      200,
    );
    await processEvents({ env: ctx.env });
    const booked = await expectStatus(book(bob, body), 201);
    const current = await entry(joined.id);
    expect(current).toMatchObject({
      status: 'fulfilled',
      fulfilledBy: booked.body.reservation.reference,
    });
  });

  it('expires entries whose requested start has passed', async () => {
    const { body } = await bookedByAlice({ startAt: at(140), endAt: at(150) });
    const { entry: joined } = (await expectStatus(join(bob, body), 201)).body;
    await WaitlistEntry.updateOne(
      { _id: joined.id },
      { $set: { startAt: new Date(Date.now() - 1000) } },
    );
    await evaluateWaitlist();
    expect((await entry(joined.id)).status).toBe('expired');
  });

  it('vendors can review waitlist entries; customers cannot use the vendor view', async () => {
    const list = await expectStatus(
      vendor.get('/vendor/automation/waitlist?status=all&limit=50'),
      200,
    );
    expect(list.body.items.length).toBeGreaterThan(0);
    expect(list.body.items[0].customer.fullName).toBeTruthy();
    await expectStatus(bob.get('/vendor/automation/waitlist'), 403);
    expect(iso(at(1))).toMatch(/Z$/);
  });
});
