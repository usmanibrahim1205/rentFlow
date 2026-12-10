/**
 * Phase 10B — lifecycle notifications through genuine application operations.
 *
 * Each implemented customer-facing event is produced by the real API (or the
 * real scheduler), planned by the outbox planner and delivered through the
 * CAPTURE provider (nothing is sent). The rendered content is checked for the
 * right recipient, reference, wording and the absence of private data.
 */
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BusinessEvent,
  CapturedMessage,
  Notification,
  NotificationJob,
} from '../src/modules/automation/automation.models.js';
import { markOverdueRentals } from '../src/modules/operations/overdue.js';
import { expireStaleHolds } from '../src/modules/reservations/expiry.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { createAutomationApp, drain } from './automationHelpers.js';
import { confirmTestPhone, connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  checkoutBody,
  confirmedRental,
  HOUR,
  idem,
  MINUTE,
  prepareAll,
  returnBody,
  shiftPeriod,
  unitIdsOf,
} from './lifecycleHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

let ctx;
let vendor;
let customer;
let customerUser;
const toId = (v) => new mongoose.Types.ObjectId(String(v));

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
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
  await dropTestDatabase();
  await ctx.cleanup();
});

/** Drains the outbox and returns what each channel received for `template` on `reservationId`. */
async function received(reservationId, template) {
  await drain(ctx);
  const jobs = await NotificationJob.find({ reservation: toId(reservationId), template }).lean();
  const captured = await CapturedMessage.find({
    job: mongoose.trusted({ $in: jobs.map((j) => j._id) }),
  }).lean();
  const inApp = await Notification.find({
    recipient: customerUser._id,
    type: template,
    'entity.id': toId(reservationId),
  }).lean();
  return { jobs, captured, inApp };
}

function expectSafe(message, doc) {
  const text = `${message.subject ?? ''}\n${message.text}\n${message.html ?? ''}`;
  expect(text).toContain(doc.reference);
  for (const code of doc.items.flatMap((i) => i.unitAssetCodes ?? [])) {
    if (code) expect(text).not.toContain(code);
  }
  expect(text).not.toMatch(/vendorNotes|internal|evidence|\.jpg|\.png|passwordHash/i);
  // Links point only into the configured app.
  for (const url of text.match(/https?:\/\/[^\s"<]+/g) ?? []) {
    expect(url.startsWith(ctx.env.APP_BASE_URL)).toBe(true);
  }
}

async function expectDelivered(reservationId, template, wording) {
  const doc = await Reservation.findById(reservationId).lean();
  const { jobs, captured, inApp } = await received(reservationId, template);
  expect(jobs.map((j) => j.channel).sort(), template).toEqual(['email', 'whatsapp']);
  for (const j of jobs) {
    expect(String(j.recipient)).toBe(String(customerUser._id));
    expect(j.status).toBe('delivered');
  }
  expect(inApp, template).toHaveLength(1);
  expect(captured).toHaveLength(2);
  for (const message of captured) {
    expectSafe(message, doc);
    for (const phrase of wording) expect(message.text, `${template}: ${phrase}`).toContain(phrase);
  }
  return captured;
}

describe('reservation events', () => {
  it('request received: says it is a request, held only until the hold expires', async () => {
    const stock = await stockedEquipment(vendor);
    const res = await expectStatus(
      book(
        customer,
        selection({
          items: [{ equipment: stock.equipment.slug, quantity: 1 }],
          startAt: at(10),
          endAt: at(20),
        }),
      ),
      201,
    );
    const doc = await Reservation.findOne({ reference: res.body.reservation.reference });
    const [message] = await expectDelivered(doc._id, 'reservation_received', [
      'reservation request',
      'not yet a confirmed booking',
      'held until',
    ]);
    expect(message.text).not.toMatch(/is confirmed/);
    // The vendor gets an in-app notice only (never external).
    expect(
      await Notification.countDocuments({ type: 'vendor_new_reservation', 'entity.id': doc._id }),
    ).toBeGreaterThan(0);
    expect(await NotificationJob.countDocuments({ template: 'vendor_new_reservation' })).toBe(0);
  });

  it('confirmed, rejected, cancelled and expired each notify the customer correctly', async () => {
    const confirmed = await confirmedRental(vendor, customer);
    await expectDelivered(confirmed.id, 'reservation_confirmed', ['is confirmed', 'Pickup:']);

    const stock = await stockedEquipment(vendor, { units: 3 });
    const item = [{ equipment: stock.equipment.slug, quantity: 1 }];
    const ids = [];
    for (const hours of [30, 60, 90]) {
      const res = await expectStatus(
        book(customer, selection({ items: item, startAt: at(hours), endAt: at(hours + 5) })),
        201,
      );
      ids.push((await Reservation.findOne({ reference: res.body.reservation.reference }))._id);
    }
    await expectStatus(
      vendor.post(`/vendor/reservations/${ids[0]}/reject`, { reason: 'Lens under service' }),
      200,
    );
    await expectDelivered(ids[0], 'reservation_rejected', [
      'could not accept',
      'Lens under service',
    ]);

    const ref = (await Reservation.findById(ids[1])).reference;
    await expectStatus(
      customer.post(`/customer/reservations/${ref}/cancel`, { reason: 'Plans changed' }),
      200,
    );
    await expectDelivered(ids[1], 'reservation_cancelled', ['has been cancelled']);

    await Reservation.updateOne(
      { _id: ids[2] },
      { $set: { holdExpiresAt: new Date(Date.now() - 1000) } },
    );
    await expireStaleHolds();
    await expectDelivered(ids[2], 'hold_expired', ['not confirmed in time', 'released']);
  });
});

describe('rental lifecycle events', () => {
  it('ready, checkout, extension (overdue), overdue, return and completion', async () => {
    const booking = await confirmedRental(vendor, customer, {
      pricing: { dailyRate: 50_000, hourlyRate: 800, securityDeposit: 1000 },
    });
    await shiftPeriod(booking.id, {
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + 3 * HOUR),
    });
    const ready = await prepareAll(vendor, booking.id);
    await expectDelivered(booking.id, 'ready_for_pickup', ['ready from']);

    await expectStatus(
      vendor.post(
        `/vendor/reservations/${booking.id}/checkout`,
        checkoutBody(ready, { deposit: { amount: 1000, method: 'cash' } }),
        idem(),
      ),
      200,
    );
    await expectDelivered(booking.id, 'checkout_confirmation', [
      'You picked up',
      'return everything by',
    ]);

    // The rental becomes overdue; the sweep records it and the customer is told.
    // One instant for both ends: an exactly 4-hour period (two clock reads would add milliseconds,
    // and a started hour is billed).
    const overdueEnd = Date.now() - 110 * MINUTE;
    await shiftPeriod(booking.id, {
      startAt: new Date(overdueEnd - 4 * HOUR),
      endAt: new Date(overdueEnd),
    });
    expect(await markOverdueRentals()).toBe(1);
    await expectDelivered(booking.id, 'overdue_reminder', [
      'was due back',
      'late fees apply after the grace period',
    ]);
    expect(
      await Notification.countDocuments({ type: 'vendor_overdue', 'entity.id': toId(booking.id) }),
    ).toBeGreaterThan(0);

    // Overdue extension: rent and late fees stated separately (Phase 10B policy).
    const newEnd = new Date(Math.floor((Date.now() + 6 * HOUR) / MINUTE) * MINUTE);
    const quote = await expectStatus(
      vendor.post(`/vendor/reservations/${booking.id}/extension-quote`, {
        endAt: newEnd.toISOString(),
      }),
      200,
    );
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${booking.id}/extend`,
        { endAt: newEnd.toISOString(), quoteVersion: quote.body.quote.quoteVersion },
        idem(),
      ),
      200,
    );
    await expectDelivered(booking.id, 'extension_confirmation', [
      'Additional charge: Rs 4,800',
      'Late fees for the time it was overdue: Rs 200',
    ]);

    const reservation = (await expectStatus(vendor.get(`/vendor/reservations/${booking.id}`), 200))
      .body.reservation;
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${booking.id}/returns`,
        returnBody(unitIdsOf(reservation)),
        idem(),
      ),
      200,
    );
    await expectDelivered(booking.id, 'return_acknowledgement', [
      'everything for',
      'settle any deposit',
    ]);

    for (const unit of unitIdsOf(reservation)) {
      await expectStatus(
        vendor.post(`/vendor/reservations/${booking.id}/units/${unit}/inspection`, {
          result: 'pass',
          conditionGrade: 'good',
        }),
        201,
      );
    }
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${booking.id}/ledger`,
        { type: 'deposit_refund', amount: 1000, method: 'cash' },
        idem(),
      ),
      201,
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${booking.id}/complete`, {
        note: 'Pays next week',
        acknowledgeOutstanding: true,
      }),
      200,
    );
    // Completion is not settlement: the message says what is still owed.
    await expectDelivered(booking.id, 'rental_completed', ['is closed with', 'still owed']);
  });

  it('a unit failing inspection flags an upcoming booking for the vendor (in-app only)', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    const unit = unitIdsOf(reservation)[0];
    // Another customer's upcoming booking of the same unit.
    const upcoming = await Reservation.create({
      ...(await Reservation.findById(id).lean()),
      _id: undefined,
      reference: 'RF-UPCOM2',
      status: 'confirmed',
      startAt: at(400),
      endAt: at(410),
      statusHistory: [],
      checkout: {},
      extensions: [],
      attention: [],
      allocations: undefined,
      idempotencyKey: undefined,
      requestHash: undefined,
    });
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody([unit]), idem()),
      200,
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unit}/inspection`, {
        result: 'fail',
        conditionGrade: 'poor',
        faultDescription: 'Shutter jams',
      }),
      201,
    );
    await drain(ctx);
    expect(
      await Notification.countDocuments({
        type: 'vendor_affected_reservation',
        'entity.id': upcoming._id,
      }),
    ).toBeGreaterThan(0);
    // Staff-only matters never become customer messages.
    expect(await NotificationJob.countDocuments({ template: /^vendor_/ })).toBe(0);
  });
});

describe('transactional integrity of notifications', () => {
  it('an operation that fails inside its transaction leaves no event and no notification', async () => {
    const booking = await confirmedRental(vendor, customer);
    await shiftPeriod(booking.id, {
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + 3 * HOUR),
    });
    const ready = await prepareAll(vendor, booking.id);
    await drain(ctx);
    const events = await BusinessEvent.countDocuments({ reservation: toId(booking.id) });
    const jobs = await NotificationJob.countDocuments({ reservation: toId(booking.id) });
    // Payment larger than what is owed: refused AFTER the checkout writes began.
    const res = await vendor.post(
      `/vendor/reservations/${booking.id}/checkout`,
      checkoutBody(ready, { payment: { amount: 99_999_999, method: 'cash' } }),
      idem(),
    );
    expect(res.status).toBe(422);
    await drain(ctx);
    expect(await BusinessEvent.countDocuments({ reservation: toId(booking.id) })).toBe(events);
    expect(await NotificationJob.countDocuments({ reservation: toId(booking.id) })).toBe(jobs);
    expect(
      await BusinessEvent.countDocuments({
        reservation: toId(booking.id),
        type: 'rental.checked_out',
      }),
    ).toBe(0);
    expect((await Reservation.findById(booking.id).lean()).status).toBe('ready_for_pickup');
  });
});
