import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BusinessEvent,
  Notification,
  NotificationJob,
} from '../src/modules/automation/automation.models.js';
import { runReminders } from '../src/modules/automation/reminders.js';
import { processEvents, suppressionReason } from '../src/modules/automation/worker.js';
import { markOverdueRentals, runOperationsSweep } from '../src/modules/operations/overdue.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { createAutomationApp } from './automationHelpers.js';
import {
  checkedOutRental,
  confirmedRental,
  HOUR,
  idem,
  MINUTE,
  returnBody,
  unitIdsOf,
} from './lifecycleHelpers.js';

let ctx;
let vendor;
let customer;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAutomationApp();
  vendor = await signedIn(ctx.app, 'vendor');
  customer = await signedIn(ctx.app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

const eventsOf = (id, type) => BusinessEvent.find({ reservation: id, type }).lean();
const DAY = 24 * HOUR;

/** Moves the booked period and pretends it was confirmed `confirmedAgoMs` ago. */
async function setTimes(id, { startAt, endAt, confirmedAgoMs = 3 * DAY }) {
  await Reservation.updateOne(
    { _id: id },
    {
      $set: {
        startAt,
        endAt,
        originalEndAt: endAt,
        'statusHistory.$[c].at': new Date(Date.now() - confirmedAgoMs),
      },
    },
    { arrayFilters: [{ 'c.to': 'confirmed' }] },
  );
}

describe('pickup reminders', () => {
  it('sends one reminder 24 h before pickup, even with concurrent schedulers', async () => {
    const { id } = await confirmedRental(vendor, customer);
    await setTimes(id, {
      startAt: new Date(Date.now() + 23 * HOUR),
      endAt: new Date(Date.now() + 47 * HOUR),
    });
    await Promise.all([runReminders(), runReminders(), runReminders()]);
    await runReminders(); // restart
    const events = await eventsOf(id, 'reminder.pickup');
    expect(events).toHaveLength(1);
    expect(events[0].data.needsPreparation).toBe(true);
    await processEvents({ env: ctx.env });
    const notes = await Notification.find({ 'entity.id': events[0].reservation }).lean();
    expect(notes.map((n) => n.type)).toEqual(
      expect.arrayContaining(['pickup_reminder', 'vendor_preparation_due']),
    );
  });

  it('does not remind when the booking was confirmed inside the window, or after long downtime', async () => {
    const inside = await confirmedRental(vendor, customer);
    await setTimes(inside.id, {
      startAt: new Date(Date.now() + 10 * HOUR),
      endAt: new Date(Date.now() + 30 * HOUR),
      confirmedAgoMs: 60_000, // confirmed 1 minute ago — confirmation stated the pickup time
    });
    const stale = await confirmedRental(vendor, customer);
    // Reminder moment (start − 24 h) was 5 h ago: beyond the 180-minute stale limit.
    await setTimes(stale.id, {
      startAt: new Date(Date.now() + 19 * HOUR),
      endAt: new Date(Date.now() + 40 * HOUR),
    });
    await runReminders();
    expect(await eventsOf(inside.id, 'reminder.pickup')).toHaveLength(0);
    expect(await eventsOf(stale.id, 'reminder.pickup')).toHaveLength(0);
  });

  it('a planned pickup reminder is suppressed after checkout', async () => {
    const { id } = await checkedOutRental(vendor, customer);
    const doc = await Reservation.findById(id).lean();
    const reason = await suppressionReason({
      template: 'pickup_reminder',
      reservation: doc._id,
      vars: { startAt: doc.startAt },
    });
    expect(reason).toMatch(/active/);
  });
});

describe('held WhatsApp lifecycle updates', () => {
  it('does not send a held "received" or "confirmed" WhatsApp once the rental has moved on', async () => {
    const { id } = await confirmedRental(vendor, customer);
    const doc = await Reservation.findById(id).lean();
    const job = (template, channel) => ({ template, channel, reservation: doc._id, vars: {} });
    // Confirmed: the request-received update is superseded, the confirmation is still current.
    expect(await suppressionReason(job('reservation_received', 'whatsapp'))).toMatch(
      /Superseded: reservation is confirmed/,
    );
    expect(await suppressionReason(job('reservation_confirmed', 'whatsapp'))).toBeNull();
    // E-mail is sent at once and keeps its behaviour.
    expect(await suppressionReason(job('reservation_received', 'email'))).toBeNull();

    // Ready for pickup: the confirmation is superseded too (the ready update follows).
    await Reservation.updateOne({ _id: doc._id }, { $set: { status: 'ready_for_pickup' } });
    expect(await suppressionReason(job('reservation_confirmed', 'whatsapp'))).toMatch(
      /Superseded: reservation is ready_for_pickup/,
    );
    expect(
      await suppressionReason({
        ...job('ready_for_pickup', 'whatsapp'),
        vars: { startAt: doc.startAt },
      }),
    ).toBeNull();
  });
});

describe('return reminders', () => {
  it('re-plans the return reminder when the rental is extended', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer, { hoursLeft: 23 });
    await Reservation.updateOne(
      { _id: id },
      { $set: { 'checkout.at': new Date(Date.now() - 3 * DAY) } },
    );
    await runReminders();
    const first = await eventsOf(id, 'reminder.return');
    expect(first).toHaveLength(1);
    await processEvents({ env: ctx.env });
    const job = await NotificationJob.findOne({
      reservation: id,
      template: 'return_reminder',
    }).lean();
    expect(job).toBeTruthy();

    // Customer extends by two days: the planned reminder no longer applies…
    const endAt = new Date(new Date(reservation.endAt).getTime() + 2 * DAY).toISOString();
    const quote = await expectStatus(
      customer.post(`/customer/reservations/${reservation.reference}/extension-quote`, { endAt }),
      200,
    );
    // Batch B: requested by the customer, approved by the shop.
    const requested = await expectStatus(
      customer.post(
        `/customer/reservations/${reservation.reference}/extension-requests`,
        { endAt, quoteVersion: quote.body.quote.quoteVersion },
        idem(),
      ),
      201,
    );
    await expectStatus(
      vendor.post(`/vendor/extension-requests/${requested.body.request.id}/approve`, {}),
      200,
    );
    expect(await suppressionReason(job)).toMatch(/extension/);
    // …and a new one is planned for the new end time when its moment comes.
    await Reservation.updateOne(
      { _id: id },
      {
        $set: {
          endAt: new Date(Date.now() + 23 * HOUR),
          'extensions.0.at': new Date(Date.now() - 3 * DAY),
        },
      },
    );
    await runReminders();
    const all = await eventsOf(id, 'reminder.return');
    expect(all).toHaveLength(2);
    expect(new Set(all.map((e) => e.dedupeKey)).size).toBe(2);
  });

  it('is suppressed once everything is returned', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    const doc = await Reservation.findById(id).lean();
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody(unitIdsOf(reservation)), idem()),
      200,
    );
    const reason = await suppressionReason({
      template: 'return_reminder',
      reservation: doc._id,
      vars: { endAt: doc.endAt },
    });
    expect(reason).toMatch(/awaiting_inspection/);
  });
});

describe('overdue reminders', () => {
  it('notifies at detection, then at most once per 24 h while overdue', async () => {
    const { id } = await checkedOutRental(vendor, customer);
    const setOverdue = (minutes) =>
      Reservation.updateOne(
        { _id: id },
        {
          $set: {
            endAt: new Date(Date.now() - minutes * MINUTE),
            startAt: new Date(Date.now() - minutes * MINUTE - 5 * HOUR),
          },
        },
      );
    await setOverdue(30);
    await markOverdueRentals();
    await runReminders();
    expect(await eventsOf(id, 'rental.overdue')).toHaveLength(1);
    expect(await eventsOf(id, 'reminder.overdue')).toHaveLength(0);

    const endAt = new Date(Date.now() - 25 * HOUR);
    await Reservation.updateOne(
      { _id: id },
      { $set: { endAt, startAt: new Date(endAt - 5 * HOUR) } },
    );
    await runReminders();
    await runReminders();
    expect(await eventsOf(id, 'reminder.overdue')).toHaveLength(1);
    // Next day:
    await runReminders({ now: new Date(endAt.getTime() + 48 * HOUR + 10 * MINUTE) });
    await runReminders({ now: new Date(endAt.getTime() + 48 * HOUR + 20 * MINUTE) });
    expect(await eventsOf(id, 'reminder.overdue')).toHaveLength(2);
  });
});

// Automation Phase 1: missed pickups are business state, flagged by RentFlow's
// operations sweep — not by the reminder scheduler that n8n will drive.
describe('missed pickups', () => {
  it('flags the reservation and alerts vendors without cancelling anything', async () => {
    const { id } = await confirmedRental(vendor, customer);
    await setTimes(id, {
      startAt: new Date(Date.now() - 70 * MINUTE),
      endAt: new Date(Date.now() + 10 * HOUR),
    });
    await Promise.all([runOperationsSweep(), runOperationsSweep()]);
    // The reminder scheduler no longer flags missed pickups.
    expect(await runReminders()).not.toHaveProperty('missedPickup');
    const doc = await Reservation.findById(id).lean();
    expect(doc.status).toBe('confirmed');
    expect(doc.attention.filter((f) => f.type === 'missed_pickup' && !f.resolvedAt)).toHaveLength(
      1,
    );
    expect(await eventsOf(id, 'rental.missed_pickup')).toHaveLength(1);
    await processEvents({ env: ctx.env });
    expect(
      await Notification.countDocuments({ 'entity.id': doc._id, type: 'vendor_missed_pickup' }),
    ).toBeGreaterThan(0);
    const list = await expectStatus(vendor.get('/vendor/automation/missed-pickups'), 200);
    expect(list.body.items.map((r) => r.id)).toContain(id);

    // Not yet 60 minutes late → nothing.
    const early = await confirmedRental(vendor, customer);
    await setTimes(early.id, {
      startAt: new Date(Date.now() - 30 * MINUTE),
      endAt: new Date(Date.now() + 10 * HOUR),
    });
    await runOperationsSweep();
    expect(await eventsOf(early.id, 'rental.missed_pickup')).toHaveLength(0);
  });
});

describe('settlement reminders', () => {
  it('reminds about an outstanding balance at most once per period', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    const unit = unitIdsOf(reservation)[0];
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody([unit]), idem()),
      200,
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/units/${unit}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
      }),
      201,
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/complete`, {
        acknowledgeOutstanding: true,
        note: 'Pays next week',
      }),
      200,
    );
    await Reservation.updateOne(
      { _id: id },
      { $set: { 'completion.at': new Date(Date.now() - 25 * HOUR) } },
    );
    await runReminders();
    await runReminders();
    const events = await eventsOf(id, 'reminder.settlement');
    expect(events).toHaveLength(1);
    expect(events[0].data.balance).toBe(5000);
  });
});
