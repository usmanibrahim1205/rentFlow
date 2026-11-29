/**
 * Phase 10B — future reservations of equipment that is currently OVERDUE.
 *
 * Approved policy (kept): a later booking of an overdue unit is accepted (the
 * unit is expected back), but nothing about it may assume the unit is
 * physically available: staff are alerted, the unit cannot be prepared or
 * handed over while it is still with the late customer, it must be inspected
 * after its return, and replacement candidates never include it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runOperationsSweep } from '../src/modules/operations/overdue.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  HOUR,
  idem,
  makeOverdue,
  returnBody,
  unitIdsOf,
} from './lifecycleHelpers.js';
import { book, selection } from './reservationHelpers.js';

let app;
let cleanup;
let vendor;
let late;
let next;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  late = await signedIn(app, 'customer');
  next = await signedIn(app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

describe('a later booking of an overdue unit', () => {
  it('is accepted, flagged for staff, and cannot be handed over until the unit is back and inspected', async () => {
    const rental = await checkedOutRental(vendor, late, { units: 1 });
    const [unit] = unitIdsOf(rental.reservation);
    await makeOverdue(rental.id, 90);
    const slug = (await Reservation.findById(rental.id).lean()).items[0].equipmentSlug;

    // Starting within now + buffer: refused (nobody knows when it will be back).
    const tooSoon = await book(
      next,
      selection({
        items: [{ equipment: slug, quantity: 1 }],
        startAt: new Date(Date.now() + 30 * 60_000),
        endAt: new Date(Date.now() + 5 * HOUR),
      }),
    );
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body.error.code).toBe('INSUFFICIENT_AVAILABILITY');

    // Starting later: accepted as a REQUEST (expected back), then confirmed.
    const startAt = new Date(Math.ceil((Date.now() + 3 * HOUR) / HOUR) * HOUR);
    const later = await expectStatus(
      book(
        next,
        selection({
          items: [{ equipment: slug, quantity: 1 }],
          startAt,
          endAt: new Date(startAt.getTime() + 4 * HOUR),
        }),
      ),
      201,
    );
    expect(later.body.reservation.status).toBe('pending_confirmation');
    const laterId = (await Reservation.findOne({ reference: later.body.reservation.reference }))
      ._id;
    await expectStatus(vendor.post(`/vendor/reservations/${laterId}/confirm`, {}), 200);

    // Staff are alerted that the overdue unit puts this booking at risk.
    await runOperationsSweep();
    const flagged = await Reservation.findById(laterId).lean();
    expect(
      flagged.attention.find((f) => f.type === 'late_return_risk' && !f.resolvedAt),
    ).toBeTruthy();

    // The unit cannot be prepared while the late customer still has it.
    await expectStatus(vendor.post(`/vendor/reservations/${laterId}/preparation/start`, {}), 200);
    const prepare = await vendor.post(`/vendor/reservations/${laterId}/units/${unit}/prepare`, {});
    expect(prepare.status).toBe(409);
    expect(prepare.body.error.code).toBe('UNIT_NOT_READY');

    // Replacement candidates never include a unit that is out or awaiting inspection.
    const candidates = await expectStatus(
      vendor.get(`/vendor/reservations/${laterId}/units/${unit}/replacements`),
      200,
    );
    expect(candidates.body.items.map((c) => c.id)).not.toContain(unit);

    // Returned but not yet inspected: still not ready.
    await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/returns`, returnBody([unit]), idem()),
      200,
    );
    const awaiting = await vendor.post(`/vendor/reservations/${laterId}/units/${unit}/prepare`, {});
    expect(awaiting.status).toBe(409);
    expect(awaiting.body.error.message).toMatch(/awaiting inspection/);
    // The late-return flag is resolved once the unit is back (the booking itself is untouched).
    const afterReturn = await Reservation.findById(laterId).lean();
    expect(
      afterReturn.attention.find((f) => f.type === 'late_return_risk').resolvedAt,
    ).toBeTruthy();
    expect(afterReturn.status).toBe('preparing');

    // After a passed inspection the unit can be prepared for the next customer.
    await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/units/${unit}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
      }),
      201,
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${laterId}/units/${unit}/prepare`, {}),
      200,
    );
  });

  it('the customer-facing availability answer for that period promises no physical availability', async () => {
    const rental = await checkedOutRental(vendor, late, { units: 1 });
    await makeOverdue(rental.id, 90);
    const slug = (await Reservation.findById(rental.id).lean()).items[0].equipmentSlug;
    const startAt = new Date(Math.ceil((Date.now() + 3 * HOUR) / HOUR) * HOUR);
    const res = await expectStatus(
      next.get(
        `/catalog/equipment/${slug}/availability?startAt=${encodeURIComponent(startAt.toISOString())}&endAt=${encodeURIComponent(new Date(startAt.getTime() + 4 * HOUR).toISOString())}`,
      ),
      200,
    );
    // Aggregate, date-specific answer only — no unit, custody or other customer data.
    expect(Object.keys(res.body.availability).sort()).toEqual(
      ['available', 'availableQuantity', 'endAt', 'requestedQuantity', 'startAt'].sort(),
    );
  });
});
