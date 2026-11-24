import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, makeCategory, signedIn } from './inventoryHelpers.js';
import { at, book, insertReservation, selection, stockedEquipment } from './reservationHelpers.js';

let app;
let cleanup;
let vendor;
let customer;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  customer = await signedIn(app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

async function bookedStock() {
  const stock = await stockedEquipment(vendor, { units: 1 });
  const res = await expectStatus(
    book(customer, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
    201,
  );
  const reservation = await Reservation.findOne({ reference: res.body.reservation.reference });
  return { stock, reservation };
}

describe('changes that would invalidate reservations are refused', () => {
  it('archiving equipment with upcoming reservations', async () => {
    const { stock, reservation } = await bookedStock();
    const res = await vendor.post(`/vendor/equipment/${stock.equipment.id}/archive`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EQUIPMENT_HAS_RESERVATIONS');
    expect(res.body.error.details).toEqual([
      expect.objectContaining({
        id: String(reservation._id),
        reference: reservation.reference,
        status: 'pending_confirmation',
      }),
    ]);

    await expectStatus(
      vendor.post(`/vendor/reservations/${reservation._id}/reject`, {
        reason: 'Retiring this model',
      }),
      200,
    );
    await expectStatus(vendor.post(`/vendor/equipment/${stock.equipment.id}/archive`), 200);
  });

  it('archiving a category whose equipment has upcoming reservations', async () => {
    const { stock, reservation } = await bookedStock();
    await vendor.post(`/vendor/reservations/${reservation._id}/confirm`, {});
    const res = await vendor.post(`/vendor/categories/${stock.category.id}/archive`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CATEGORY_HAS_RESERVATIONS');
    expect(res.body.error.details[0]).toMatchObject({
      reference: reservation.reference,
      status: 'confirmed',
    });
  });

  it.each(['maintenance', 'retired'])('moving an allocated unit to %s', async (status) => {
    const { stock, reservation } = await bookedStock();
    const res = await vendor.post(`/vendor/units/${stock.units[0].id}/status`, { status });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('UNIT_HAS_RESERVATIONS');
    expect(res.body.error.details[0].reference).toBe(reservation.reference);
  });
});

describe('changes that do not affect reservations are allowed', () => {
  it('past, cancelled and expired reservations do not block', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: new Date(Date.now() - 48 * 3600_000),
      endAt: new Date(Date.now() - 24 * 3600_000),
    });
    await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: at(0),
      endAt: at(5),
      status: 'cancelled',
    });
    await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: at(10),
      endAt: at(15),
      status: 'pending_confirmation',
      holdExpiresAt: new Date(Date.now() - 1000),
    });

    await expectStatus(
      vendor.post(`/vendor/units/${stock.units[0].id}/status`, { status: 'maintenance' }),
      200,
    );
    await expectStatus(
      vendor.post(`/vendor/units/${stock.units[0].id}/status`, { status: 'available' }),
      200,
    );
    await expectStatus(vendor.post(`/vendor/equipment/${stock.equipment.id}/archive`), 200);
  });

  it('returning a unit to service while it has reservations', async () => {
    const stock = await stockedEquipment(vendor, { units: 2 });
    await expectStatus(
      vendor.post(`/vendor/units/${stock.units[1].id}/status`, { status: 'maintenance' }),
      200,
    );
    await expectStatus(
      book(customer, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
      201,
    );
    await expectStatus(
      vendor.post(`/vendor/units/${stock.units[1].id}/status`, { status: 'available' }),
      200,
    );
  });

  it('moving booked equipment to another active category keeps the reservation valid', async () => {
    const { stock, reservation } = await bookedStock();
    const target = await makeCategory(vendor);
    await expectStatus(
      vendor.patch(`/vendor/equipment/${stock.equipment.id}`, { category: target.id }),
      200,
    );
    await expectStatus(vendor.post(`/vendor/reservations/${reservation._id}/confirm`, {}), 200);
  });
});
