import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { summarizeLedger } from '../src/modules/operations/lifecycle.js';
import { markOverdueRentals, runOperationsSweep } from '../src/modules/operations/overdue.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  checkoutBody,
  cloneBooking,
  confirmedRental,
  HOUR,
  idem,
  ledger,
  makeOverdue,
  prepareAll,
  returnBody,
  shiftPeriod,
  unitIdsOf,
} from './lifecycleHelpers.js';
import {
  at,
  book,
  expectNoDoubleBooking,
  selection,
  stockedEquipment,
} from './reservationHelpers.js';

let app;
let cleanup;
let vendor;
let customer;
let rival;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  customer = await signedIn(app, 'customer');
  rival = await signedIn(app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const statuses = (results) => results.map((r) => r.status).sort();
const entriesOf = (id) => LedgerEntry.find({ reservation: id }).lean();

describe('lifecycle concurrency', () => {
  it('checkout vs checkout: units are handed over exactly once', async () => {
    const { id } = await confirmedRental(vendor, customer, { units: 2 });
    await shiftPeriod(id, {
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + 4 * HOUR),
    });
    const ready = await prepareAll(vendor, id);
    const body = checkoutBody(ready, { payment: { amount: 1000, method: 'cash' } });
    const results = await Promise.all([
      vendor.post(`/vendor/reservations/${id}/checkout`, body, idem()),
      vendor.post(`/vendor/reservations/${id}/checkout`, body, idem()),
    ]);
    expect(statuses(results)).toEqual([200, 409]);
    const entries = await entriesOf(id);
    expect(entries.filter((e) => e.type === 'rental_charge')).toHaveLength(1);
    expect(entries.filter((e) => e.type === 'rental_payment')).toHaveLength(1);
    const doc = await Reservation.findById(id).lean();
    expect(doc.statusHistory.filter((h) => h.to === 'active')).toHaveLength(1);
    for (const unit of unitIdsOf(ready)) {
      expect((await EquipmentUnit.findById(unit).lean()).physicalState).toBe('checked_out');
    }
  });

  it('return vs duplicate return: one return, one set of late fees', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer, { units: 2 });
    await makeOverdue(id, 100);
    const body = returnBody(unitIdsOf(reservation));
    const results = await Promise.all([
      vendor.post(`/vendor/reservations/${id}/returns`, body, idem()),
      vendor.post(`/vendor/reservations/${id}/returns`, body, idem()),
      vendor.post(`/vendor/reservations/${id}/returns`, body, idem()),
    ]);
    expect(statuses(results)).toEqual([200, 409, 409]);
    const fees = (await entriesOf(id)).filter((e) => e.type === 'late_fee');
    expect(fees.map((e) => e.amount)).toEqual([200, 200]);
    const doc = await Reservation.findById(id).lean();
    expect(doc.status).toBe('awaiting_inspection');
  });

  it('extension vs new booking of the same unit: never both', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { reservation, stock } = await checkedOutRental(vendor, customer, { hoursLeft: 3 });
      const end = new Date(reservation.endAt).getTime();
      const extendTo = new Date(end + 4 * HOUR).toISOString();
      const quoted = await expectStatus(
        customer.post(`/customer/reservations/${reservation.reference}/extension-quote`, {
          endAt: extendTo,
        }),
        200,
      );
      // The rival books the same (only) unit from 2 h after the current end.
      const rivalBody = selection({
        items: [{ equipment: stock.equipment.slug, quantity: 1 }],
        startAt: new Date(end + 2 * HOUR),
        endAt: new Date(end + 8 * HOUR),
      });
      // Batch B: the customer's request is submitted first; the shop's approval races the booking.
      const requested = await expectStatus(
        customer.post(
          `/customer/reservations/${reservation.reference}/extension-requests`,
          { endAt: extendTo, quoteVersion: quoted.body.quote.quoteVersion },
          idem(),
        ),
        201,
      );
      const [extended, booked] = await Promise.all([
        vendor.post(`/vendor/extension-requests/${requested.body.request.id}/approve`, {}),
        book(rival, rivalBody),
      ]);
      const outcomes = [extended.status, booked.status];
      expect(outcomes.filter((s) => s === 200 || s === 201)).toHaveLength(1);
      if (extended.status !== 200) expect(extended.body.error.code).toBe('EXTENSION_CONFLICT');
      if (booked.status !== 201) expect(booked.status).toBe(409);
      await expectNoDoubleBooking();
    }
  });

  it('maintenance hold vs booking: the unit is never both booked and taken out of service', async () => {
    for (let round = 0; round < 3; round += 1) {
      // A unit with no bookings yet: the booking and the maintenance race for it.
      const stock = await stockedEquipment(vendor, { units: 1 });
      const unit = stock.units[0];
      const [maintenance, booked] = await Promise.all([
        vendor.post('/vendor/maintenance', { unit: unit.id, fault: 'Overheats' }),
        book(
          rival,
          selection({
            items: [{ equipment: stock.equipment.slug, quantity: 1 }],
            startAt: at(520),
            endAt: at(530),
          }),
        ),
      ]);
      const unitNow = await EquipmentUnit.findById(unit.id).lean();
      const holding = await Reservation.countDocuments({
        allocatedUnits: unitNow._id,
        status: 'pending_confirmation',
        startAt: at(520),
      });
      if (maintenance.status === 201) {
        expect(unitNow.status).toBe('maintenance');
        expect(booked.status).toBe(409);
        expect(holding).toBe(0);
      } else {
        expect(maintenance.body.error.code).toBe('UNIT_HAS_RESERVATIONS');
        expect(booked.status).toBe(201);
        expect(unitNow.status).toBe('available');
      }
    }
  });

  it('replacement vs booking: the replacement unit goes to exactly one of them', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { id, reservation, stock } = await confirmedRental(vendor, customer, {
        startAt: at(600 + round * 50),
        endAt: at(620 + round * 50),
      });
      const spare = await expectStatus(
        vendor.post(`/vendor/equipment/${stock.equipment.id}/units`, {
          assetCode: `SP-${Date.now()}-${round}`,
        }),
        201,
      );
      const [reassigned, booked] = await Promise.all([
        vendor.post(
          `/vendor/reservations/${id}/units/${reservation.allocations[0].unit.id}/reassign`,
          {
            unit: spare.body.unit.id,
            reason: 'Swap for a newer body',
          },
        ),
        book(
          rival,
          selection({
            items: [{ equipment: stock.equipment.slug, quantity: 1 }],
            startAt: at(600 + round * 50),
            endAt: at(620 + round * 50),
          }),
        ),
      ]);
      expect(reassigned.status === 200 || booked.status === 201).toBe(true);
      if (reassigned.status === 200 && booked.status === 201) {
        // Both can succeed only if the booking got the original unit back.
        const rivalDoc = await Reservation.findOne({
          reference: booked.body.reservation.reference,
        }).lean();
        expect(rivalDoc.allocatedUnits.map(String)).toEqual([reservation.allocations[0].unit.id]);
      }
      await expectNoDoubleBooking();
    }
  });

  it('concurrent deposit refunds never refund more than is held', async () => {
    const { id } = await checkedOutRental(vendor, customer, {
      checkout: { deposit: { amount: 20000, method: 'cash' } },
    });
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        ledger(vendor, id, { type: 'deposit_refund', amount: 15000, method: 'cash' }),
      ),
    );
    expect(statuses(results)).toEqual([201, 422, 422, 422]);
    const doc = await Reservation.findById(id).lean();
    const summary = summarizeLedger(await entriesOf(id), doc);
    expect(summary.depositHeld).toBe(5000);
  });

  it('concurrent payments never exceed what is owed', async () => {
    const { id } = await checkedOutRental(vendor, customer);
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        ledger(vendor, id, { type: 'rental_payment', amount: 3000, method: 'cash' }),
      ),
    );
    expect(statuses(results)).toEqual([201, 422, 422, 422]);
  });

  it('concurrent completion completes once', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer, {
      checkout: { payment: { amount: 5000, method: 'cash' } },
    });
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
    const results = await Promise.all([
      vendor.post(`/vendor/reservations/${id}/complete`, {}),
      vendor.post(`/vendor/reservations/${id}/complete`, {}),
      vendor.post(`/vendor/reservations/${id}/complete`, {}),
    ]);
    expect(statuses(results)).toEqual([200, 409, 409]);
    const doc = await Reservation.findById(id).lean();
    expect(doc.statusHistory.filter((h) => h.to === 'completed')).toHaveLength(1);
  });

  it('completion vs late payment: the ledger never changes after completion', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer, {
      checkout: { payment: { amount: 4000, method: 'cash' } },
    });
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
    const [completed, paid] = await Promise.all([
      vendor.post(`/vendor/reservations/${id}/complete`, {
        acknowledgeOutstanding: true,
        note: 'Owes 1000',
      }),
      ledger(vendor, id, { type: 'rental_payment', amount: 1000, method: 'cash' }),
    ]);
    const doc = await Reservation.findById(id).lean();
    const summary = summarizeLedger(await entriesOf(id), doc);
    if (completed.status === 200 && paid.status === 201) {
      // Payment first, then completion saw a zero balance.
      expect(doc.completion.financialStatus).toBe('settled');
    } else {
      expect(completed.status).toBe(200);
      expect(paid.status).toBe(409);
      expect(doc.completion.financialStatus).toBe('outstanding');
      expect(summary.balance).toBe(1000);
    }
  });
});

describe('overdue sweep', () => {
  it('marks overdue once, even when run concurrently, and records when each unit became overdue', async () => {
    const { id } = await checkedOutRental(vendor, customer, { units: 2 });
    await makeOverdue(id, 45);
    const counts = await Promise.all([
      markOverdueRentals(),
      markOverdueRentals(),
      markOverdueRentals(),
    ]);
    expect(counts.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(1);
    const doc = await Reservation.findById(id).lean();
    expect(doc.status).toBe('overdue');
    expect(doc.statusHistory.filter((h) => h.to === 'overdue')).toHaveLength(1);
    expect(doc.statusHistory.at(-1)).toMatchObject({ actorType: 'system', from: 'active' });
    expect(doc.allocations.every((a) => a.overdueSince?.getTime() === doc.endAt.getTime())).toBe(
      true,
    );
    expect(await markOverdueRentals()).toBe(0);
  });

  it('never overrides a rental extended or returned just before', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody(unitIdsOf(reservation)), idem()),
      200,
    );
    await makeOverdue(id, 30);
    await markOverdueRentals();
    expect((await Reservation.findById(id).lean()).status).toBe('awaiting_inspection');
  });

  it('flags upcoming bookings of an overdue unit and resolves the flag on return', async () => {
    const { id, reservation } = await checkedOutRental(vendor, customer);
    await makeOverdue(id, 60);
    const next = await cloneBooking(id, {
      startAt: new Date(Date.now() + 3 * HOUR),
      endAt: new Date(Date.now() + 9 * HOUR),
      allocatedUnits: unitIdsOf(reservation),
    });
    await runOperationsSweep();
    await runOperationsSweep(); // idempotent
    let flagged = await Reservation.findById(next._id).lean();
    expect(flagged.attention.filter((f) => f.type === 'late_return_risk')).toHaveLength(1);
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody(unitIdsOf(reservation)), idem()),
      200,
    );
    flagged = await Reservation.findById(next._id).lean();
    expect(flagged.attention[0].resolvedAt).not.toBeNull();
  });

  it('flags legacy back-to-back bookings as turnaround risks without invalidating them', async () => {
    const { id, reservation } = await confirmedRental(vendor, customer, {
      startAt: at(700),
      endAt: at(710),
    });
    const following = await cloneBooking(id, {
      startAt: at(710), // Phase 4 allowed exactly adjacent bookings
      endAt: at(720),
      allocatedUnits: unitIdsOf(reservation),
    });
    await runOperationsSweep({ now: new Date(at(700).getTime() - 24 * HOUR) });
    const flagged = await Reservation.findById(following._id).lean();
    expect(flagged.status).toBe('confirmed');
    expect(flagged.attention.filter((f) => f.type === 'turnaround_risk')).toHaveLength(1);
  });
});
