/**
 * Phase 10B — waitlist triggers and reminder eligibility not covered by the
 * Phase 6 suites: pending-hold expiry, package selections, changed pickup
 * times, settled balances, completed rentals, and the guarantee that the
 * scheduler never changes business records.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  Notification,
  NotificationJob,
  WaitlistEntry,
} from '../src/modules/automation/automation.models.js';
import { runReminders } from '../src/modules/automation/reminders.js';
import { evaluateWaitlist } from '../src/modules/automation/waitlist.js';
import { processEvents, suppressionReason } from '../src/modules/automation/worker.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { expireStaleHolds } from '../src/modules/reservations/expiry.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { createAutomationApp } from './automationHelpers.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn, unique } from './inventoryHelpers.js';
import { confirmedRental, HOUR, shiftPeriod } from './lifecycleHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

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

const entry = (id) => WaitlistEntry.findById(id).lean();

describe('waitlist triggers', () => {
  it('an expired pending hold frees the unit and notifies the waiting customer (no hold for them)', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const body = selection({
      items: [{ equipment: stock.equipment.slug, quantity: 1 }],
      startAt: at(50),
      endAt: at(60),
    });
    const held = await expectStatus(book(alice, body), 201);
    const waiting = (await expectStatus(bob.post('/customer/waitlist', body), 201)).body.entry;
    await Reservation.updateOne(
      { reference: held.body.reservation.reference },
      { $set: { holdExpiresAt: new Date(Date.now() - 1000) } },
    );
    await expireStaleHolds();
    await processEvents({ env: ctx.env }); // reservation.expired → waitlist evaluation
    const doc = await entry(waiting.id);
    expect(doc.status).toBe('notified');
    // Notifying creates no reservation and holds nothing for Bob.
    expect(
      await Reservation.countDocuments({
        'customerSnapshot.email': /bob|customer/i,
        startAt: at(50),
      }),
    ).toBe(1);
    const quote = await expectStatus(bob.post('/catalog/quotes', body), 200);
    expect(quote.body.quote.available).toBe(true);
  });

  it('a package request is notified only when every component is available', async () => {
    const a = await stockedEquipment(vendor, { units: 1 });
    const b = await stockedEquipment(vendor, { units: 1 });
    const pkg = (
      await expectStatus(
        vendor.post('/vendor/packages', {
          name: unique('Kit'),
          components: [
            { equipment: a.equipment.id, quantity: 1 },
            { equipment: b.equipment.id, quantity: 1 },
          ],
        }),
        201,
      )
    ).body.package;
    const period = { startAt: at(80), endAt: at(90) };
    const resA = await expectStatus(
      book(alice, selection({ items: [{ equipment: a.equipment.slug, quantity: 1 }], ...period })),
      201,
    );
    const resB = await expectStatus(
      book(alice, selection({ items: [{ equipment: b.equipment.slug, quantity: 1 }], ...period })),
      201,
    );
    const waiting = (
      await expectStatus(
        bob.post(
          '/customer/waitlist',
          selection({ packages: [{ package: pkg.slug, quantity: 1 }], ...period }),
        ),
        201,
      )
    ).body.entry;
    // Only ONE component frees up: still not notified.
    await expectStatus(
      alice.post(`/customer/reservations/${resA.body.reservation.reference}/cancel`, {
        reason: 'x',
      }),
      200,
    );
    await processEvents({ env: ctx.env });
    await evaluateWaitlist();
    expect((await entry(waiting.id)).status).toBe('waiting');
    // The second component frees up: the whole package is available → notified once.
    await expectStatus(
      alice.post(`/customer/reservations/${resB.body.reservation.reference}/cancel`, {
        reason: 'x',
      }),
      200,
    );
    await processEvents({ env: ctx.env });
    await evaluateWaitlist();
    await evaluateWaitlist();
    const doc = await entry(waiting.id);
    expect(doc.status).toBe('notified');
    expect(doc.notifyCount).toBe(1);
  });
});

describe('reminder eligibility at delivery time', () => {
  it('a pickup reminder is suppressed when the pickup time changed after it was planned', async () => {
    const booking = await confirmedRental(vendor, alice, { startAt: at(5), endAt: at(15) });
    const job = {
      template: 'pickup_reminder',
      reservation: booking.id,
      vars: { startAt: at(5) },
    };
    expect(await suppressionReason(job)).toBeNull();
    await shiftPeriod(booking.id, { startAt: at(7), endAt: at(15) });
    expect(await suppressionReason(job)).toBe('Pickup time changed');
  });

  it('balance reminders stop once settled, and completed rentals get no rental reminders', async () => {
    const booking = await confirmedRental(vendor, alice);
    await Reservation.updateOne({ _id: booking.id }, { $set: { status: 'completed' } });
    expect(
      await suppressionReason({ template: 'payment_reminder', reservation: booking.id, vars: {} }),
    ).toBe('Nothing is owed any more');
    for (const template of ['pickup_reminder', 'return_reminder', 'overdue_reminder']) {
      const reason = await suppressionReason({
        template,
        reservation: booking.id,
        vars: { startAt: booking.reservation.startAt, endAt: booking.reservation.endAt },
      });
      expect(reason, template).toMatch(/completed/);
    }
  });
});

describe('the scheduler never changes business records', () => {
  it('repeated reminder runs over mixed rentals create no charges, cancellations or status changes', async () => {
    // A booking due for pickup soon, one overdue-looking, one completed with a balance.
    const soon = await confirmedRental(vendor, alice, {
      startAt: new Date(Date.now() + 2 * HOUR),
      endAt: new Date(Date.now() + 8 * HOUR),
    });
    void soon;
    const snapshot = async () => ({
      ledger: await LedgerEntry.countDocuments(),
      statuses: (await Reservation.find({}, { status: 1, endAt: 1 }).sort({ _id: 1 }).lean()).map(
        (r) => `${r._id}:${r.status}:${r.endAt.toISOString()}`,
      ),
    });
    const before = await snapshot();
    for (let i = 0; i < 3; i += 1) await runReminders({ now: new Date(Date.now() + i * 60_000) });
    await processEvents({ env: ctx.env });
    expect(await snapshot()).toEqual(before);
    // Repeated runs planned each reminder once.
    const keys = (
      await NotificationJob.find({ template: 'pickup_reminder' }, { jobKey: 1 }).lean()
    ).map((j) => j.jobKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(await Notification.countDocuments({ type: 'pickup_reminder' })).toBeLessThanOrEqual(
      keys.length,
    );
  });
});
