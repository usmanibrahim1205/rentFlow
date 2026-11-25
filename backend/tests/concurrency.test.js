import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { expireStaleHolds } from '../src/modules/reservations/expiry.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { op } from '../src/utils/query.js';
import { isTransientTransactionError, runTransaction } from '../src/config/transactions.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  at,
  book,
  expectNoDoubleBooking,
  quote,
  selection,
  stockedEquipment,
} from './reservationHelpers.js';

let app;
let cleanup;
let vendor;
const customers = [];

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  for (let i = 0; i < 10; i += 1) customers.push(await signedIn(app, 'customer'));
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const item = (stock, quantity = 1) => ({ equipment: stock.equipment.slug, quantity });

/** Quotes for every customer first, then submits all at once (maximum overlap). */
async function submitSimultaneously(entries) {
  const prepared = [];
  for (const { customer, body } of entries) {
    const { quoteVersion } = (await expectStatus(quote(customer, body), 200)).body.quote;
    prepared.push({ customer, payload: { ...body, quoteVersion } });
  }
  return Promise.all(
    prepared.map(({ customer, payload }) =>
      customer.post('/customer/reservations', payload, { 'Idempotency-Key': randomUUID() }),
    ),
  );
}

const statuses = (responses) => responses.map((r) => r.status);
const count = (list, value) => list.filter((v) => v === value).length;

describe('simultaneous booking attempts', () => {
  it('two customers, one unit, same period: exactly one wins', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const body = selection({ items: [item(stock)] });
    const responses = await submitSimultaneously([
      { customer: customers[0], body },
      { customer: customers[1], body },
    ]);

    const codes = statuses(responses);
    expect(count(codes, 201)).toBe(1);
    expect(count(codes, 409)).toBe(1);
    const loser = responses.find((r) => r.status === 409);
    expect(loser.body.error.code).toBe('INSUFFICIENT_AVAILABILITY');
    expect(await Reservation.countDocuments({ 'items.equipment': stock.equipment.id })).toBe(1);
    await expectNoDoubleBooking();
  });

  it('ten customers, three units: exactly three bookings, no unit twice', async () => {
    const stock = await stockedEquipment(vendor, { units: 3 });
    const body = selection({ items: [item(stock)], startAt: at(50), endAt: at(60) });
    const responses = await submitSimultaneously(customers.map((customer) => ({ customer, body })));

    const codes = statuses(responses);
    expect(count(codes, 201)).toBe(3);
    expect(count(codes, 409)).toBe(7);

    const booked = await Reservation.find({ 'items.equipment': stock.equipment.id }).lean();
    const units = booked.flatMap((r) => r.allocatedUnits.map(String));
    expect(new Set(units).size).toBe(3);
    expect(units.sort()).toEqual(stock.units.map((u) => u.id).sort());
    await expectNoDoubleBooking();
  });

  it('overlapping but different periods still never share a unit', async () => {
    const stock = await stockedEquipment(vendor, { units: 2 });
    const periods = [
      [0, 10],
      [5, 15],
      [8, 12],
      [9, 30],
      [0, 30],
      [11, 14],
    ];
    const responses = await submitSimultaneously(
      periods.map(([start, end], index) => ({
        customer: customers[index],
        body: selection({ items: [item(stock)], startAt: at(100 + start), endAt: at(100 + end) }),
      })),
    );
    expect(responses.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    expect(count(statuses(responses), 201)).toBeGreaterThanOrEqual(2);
    await expectNoDoubleBooking();
  });

  it('multi-item reservations are all-or-nothing under contention', async () => {
    const a = await stockedEquipment(vendor, { units: 1 });
    const b = await stockedEquipment(vendor, { units: 1 });
    const period = { startAt: at(200), endAt: at(210) };
    const responses = await submitSimultaneously([
      { customer: customers[0], body: selection({ items: [item(a), item(b)], ...period }) },
      { customer: customers[1], body: selection({ items: [item(b), item(a)], ...period }) },
      { customer: customers[2], body: selection({ items: [item(a)], ...period }) },
      { customer: customers[3], body: selection({ items: [item(b)], ...period }) },
    ]);
    expect(responses.every((r) => r.status === 201 || r.status === 409)).toBe(true);

    const booked = await Reservation.find({
      'items.equipment': op({ $in: [a.equipment.id, b.equipment.id] }),
    }).lean();
    // Every reservation got every unit it asked for (no partial allocations).
    for (const reservation of booked) {
      const requested = reservation.items.reduce((sum, i) => sum + i.quantity, 0);
      expect(reservation.allocatedUnits).toHaveLength(requested);
    }
    const used = booked.flatMap((r) => r.allocatedUnits.map(String));
    expect(new Set(used).size).toBe(used.length);
    expect(used.length).toBeLessThanOrEqual(2);
    await expectNoDoubleBooking();
  });
});

describe('inventory changes racing with bookings', () => {
  it('a unit cannot be sent to maintenance while it is being booked', async () => {
    for (let round = 0; round < 5; round += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const body = selection({ items: [item(stock)], startAt: at(300), endAt: at(310) });
      const { quoteVersion } = (await quote(customers[0], body)).body.quote;

      const [booking, statusChange] = await Promise.all([
        customers[0].post(
          '/customer/reservations',
          { ...body, quoteVersion },
          { 'Idempotency-Key': randomUUID() },
        ),
        vendor.post(`/vendor/units/${stock.units[0].id}/status`, { status: 'maintenance' }),
      ]);

      const unit = await EquipmentUnit.findById(stock.units[0].id).lean();
      const reservations = await Reservation.countDocuments({
        'items.equipment': stock.equipment.id,
      });
      // Exactly one side wins; never a booking on a unit that went to maintenance.
      if (booking.status === 201) {
        expect(statusChange.status).toBe(409);
        expect(statusChange.body.error.code).toBe('UNIT_HAS_RESERVATIONS');
        expect(unit.status).toBe('available');
        expect(reservations).toBe(1);
      } else {
        expect(statusChange.status).toBe(200);
        expect(booking.status).toBe(409);
        expect(unit.status).toBe('maintenance');
        expect(reservations).toBe(0);
      }
    }
  });

  it('equipment cannot be archived while it is being booked', async () => {
    for (let round = 0; round < 5; round += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const body = selection({ items: [item(stock)], startAt: at(320), endAt: at(330) });
      const { quoteVersion } = (await quote(customers[1], body)).body.quote;

      const [booking, archive] = await Promise.all([
        customers[1].post(
          '/customer/reservations',
          { ...body, quoteVersion },
          { 'Idempotency-Key': randomUUID() },
        ),
        vendor.post(`/vendor/equipment/${stock.equipment.id}/archive`),
      ]);
      const equipment = await Equipment.findById(stock.equipment.id).lean();
      if (booking.status === 201) {
        expect(archive.status).toBe(409);
        expect(equipment.status).toBe('active');
      } else {
        expect(archive.status).toBe(200);
        expect(booking.status).toBe(409);
        expect(equipment.status).toBe('archived');
      }
    }
  });

  it('a category cannot be archived while its equipment is being booked', async () => {
    for (let round = 0; round < 3; round += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const body = selection({ items: [item(stock)], startAt: at(340), endAt: at(350) });
      const { quoteVersion } = (await quote(customers[2], body)).body.quote;

      const [booking, archive] = await Promise.all([
        customers[2].post(
          '/customer/reservations',
          { ...body, quoteVersion },
          { 'Idempotency-Key': randomUUID() },
        ),
        vendor.post(`/vendor/categories/${stock.category.id}/archive`),
      ]);
      if (booking.status === 201) {
        expect(archive.status).toBe(409);
        expect(archive.body.error.code).toBe('CATEGORY_HAS_RESERVATIONS');
      } else {
        expect(archive.status).toBe(200);
        expect(booking.status).toBe(409);
      }
    }
  });
});

describe('simultaneous status changes', () => {
  async function pendingReservation(customer, stock, hours) {
    const res = await expectStatus(
      book(customer, selection({ items: [item(stock)], startAt: at(hours), endAt: at(hours + 5) })),
      201,
    );
    return Reservation.findOne({ reference: res.body.reservation.reference });
  }

  it('confirm vs cancel: never two transitions from the same state', async () => {
    for (let round = 0; round < 5; round += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const reservation = await pendingReservation(customers[3], stock, 400);

      const [confirm, cancel] = await Promise.all([
        vendor.post(`/vendor/reservations/${reservation._id}/confirm`, {}),
        customers[3].post(`/customer/reservations/${reservation.reference}/cancel`, {}),
      ]);
      const stored = await Reservation.findById(reservation._id).lean();
      const history = stored.statusHistory;

      // The history is a consistent chain: each change starts where the last ended,
      // so no two transitions were applied from the same state.
      for (let i = 1; i < history.length; i += 1) {
        expect(history[i].from).toBe(history[i - 1].to);
      }
      expect(stored.status).toBe(history.at(-1).to);

      if (confirm.status === 200 && cancel.status === 200) {
        // Legal serial order: confirmed first, then the customer cancelled the
        // confirmed reservation.
        expect(history.map((h) => h.to)).toEqual([
          'pending_confirmation',
          'confirmed',
          'cancelled',
        ]);
      } else {
        expect([confirm.status, cancel.status].sort()).toEqual([200, 409]);
        expect(history).toHaveLength(2);
        expect(stored.status).toBe(confirm.status === 200 ? 'confirmed' : 'cancelled');
      }
    }
  });

  it('expiry sweep vs confirmation on an elapsed hold: the hold wins', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const reservation = await pendingReservation(customers[4], stock, 420);
    await Reservation.updateOne(
      { _id: reservation._id },
      { holdExpiresAt: new Date(Date.now() - 1) },
    );

    const [confirm] = await Promise.all([
      vendor.post(`/vendor/reservations/${reservation._id}/confirm`, {}),
      expireStaleHolds(),
    ]);
    expect(confirm.status).toBe(409);
    expect((await Reservation.findById(reservation._id)).status).toBe('expired');
  });

  it('expiry sweep vs confirmation on a live hold: confirmation wins, sweep is a no-op', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const reservation = await pendingReservation(customers[5], stock, 440);
    const [confirm, expired] = await Promise.all([
      vendor.post(`/vendor/reservations/${reservation._id}/confirm`, {}),
      expireStaleHolds(),
    ]);
    expect(confirm.status).toBe(200);
    expect(expired).toBe(0);
    expect((await Reservation.findById(reservation._id)).status).toBe('confirmed');
  });

  it('a new booking and a late confirmation of an expired hold never both hold the unit', async () => {
    for (let round = 0; round < 3; round += 1) {
      const stock = await stockedEquipment(vendor, { units: 1 });
      const reservation = await pendingReservation(customers[6], stock, 460);
      await Reservation.updateOne(
        { _id: reservation._id },
        { holdExpiresAt: new Date(Date.now() - 1) },
      );

      const body = selection({ items: [item(stock)], startAt: at(460), endAt: at(465) });
      const { quoteVersion } = (await quote(customers[7], body)).body.quote;
      const [confirm, booking] = await Promise.all([
        vendor.post(`/vendor/reservations/${reservation._id}/confirm`, {}),
        customers[7].post(
          '/customer/reservations',
          { ...body, quoteVersion },
          { 'Idempotency-Key': randomUUID() },
        ),
      ]);
      expect(confirm.status).toBe(409);
      expect(booking.status).toBe(201);
      await expectNoDoubleBooking();
    }
  });
});

describe('transactions', () => {
  it('roll back completely when any line of a multi-item reservation fails', async () => {
    const plenty = await stockedEquipment(vendor, { units: 2 });
    const scarce = await stockedEquipment(vendor, { units: 1 });
    await expectStatus(
      book(customers[8], selection({ items: [item(scarce)], startAt: at(500), endAt: at(510) })),
      201,
    );
    const revisionsBefore = (
      await EquipmentUnit.find({ equipment: plenty.equipment.id }).lean()
    ).map((u) => u.allocationRevision);

    const res = await book(
      customers[9],
      selection({ items: [item(plenty, 2), item(scarce)], startAt: at(500), endAt: at(510) }),
    );
    expect(res.status).toBe(409);
    expect(res.body.error.details.map((d) => d.equipment)).toEqual([scarce.equipment.slug]);

    expect(await Reservation.countDocuments({ 'items.equipment': plenty.equipment.id })).toBe(0);
    const revisionsAfter = (
      await EquipmentUnit.find({ equipment: plenty.equipment.id }).lean()
    ).map((u) => u.allocationRevision);
    expect(revisionsAfter).toEqual(revisionsBefore);
  });

  it('roll back writes made before an error inside the transaction', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    await expect(
      runTransaction(async (session) => {
        await EquipmentUnit.updateOne(
          { _id: stock.units[0].id },
          { $inc: { allocationRevision: 100 } },
          { session },
        );
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    const unit = await EquipmentUnit.findById(stock.units[0].id).lean();
    expect(unit.allocationRevision).toBeLessThan(100);
  });

  it('retry transient conflicts a bounded number of times', async () => {
    const transient = () => Object.assign(new Error('WriteConflict'), { code: 112 });
    expect(isTransientTransactionError(transient())).toBe(true);

    let attempts = 0;
    const retries = [];
    await expect(
      runTransaction(
        async () => {
          attempts += 1;
          throw transient();
        },
        { maxAttempts: 4, onRetry: (n) => retries.push(n) },
      ),
    ).rejects.toMatchObject({ statusCode: 503, code: 'TRY_AGAIN' });
    expect(attempts).toBe(4);
    expect(retries).toEqual([1, 2, 3]);

    let tries = 0;
    const result = await runTransaction(async () => {
      tries += 1;
      if (tries < 3) throw transient();
      return 'done';
    });
    expect([result, tries]).toEqual(['done', 3]);
  });

  it('do not retry ordinary errors', async () => {
    let attempts = 0;
    await expect(
      runTransaction(async () => {
        attempts += 1;
        throw new Error('not transient');
      }),
    ).rejects.toThrow('not transient');
    expect(attempts).toBe(1);
  });
});
