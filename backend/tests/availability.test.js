import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import '../src/modules/inventory/category.model.js';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import {
  busyUnitIds,
  checkAvailability,
  freeUnits,
} from '../src/modules/reservations/availability.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, makeUnit, signedIn } from './inventoryHelpers.js';
import { at, insertReservation, quote, selection, stockedEquipment } from './reservationHelpers.js';

let app;
let cleanup;
let vendor;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const loadEquipment = (id) => Equipment.findById(id).populate('category', 'name slug status');

describe('interval overlap — booked [10:00, 20:00) relative hours 10–20', () => {
  let stock;
  beforeAll(async () => {
    stock = await stockedEquipment(vendor, { units: 1 });
    await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: at(10),
      endAt: at(20),
    });
  });

  const isBusy = async (start, end) =>
    (
      await busyUnitIds({
        unitIds: stock.units.map((u) => u.id),
        startAt: at(start),
        endAt: at(end),
        now: new Date(),
      })
    ).size === 1;

  it.each([
    ['entirely before', 0, 5, false],
    ['entirely after', 25, 30, false],
    ['adjacent: ends when booking starts', 5, 10, false],
    ['adjacent: starts when booking ends', 20, 24, false],
    ['partial overlap at the start', 5, 11, true],
    ['partial overlap at the end', 19, 25, true],
    ['fully contained', 12, 18, true],
    ['fully containing', 5, 25, true],
    ['identical interval', 10, 20, true],
  ])('%s', async (_label, start, end, expected) => {
    expect(await isBusy(start, end)).toBe(expected);
  });
});

describe('physical units', () => {
  it('counts free units across several units', async () => {
    const stock = await stockedEquipment(vendor, { units: 3 });
    await insertReservation({
      units: [stock.units[0], stock.units[1]],
      equipment: stock.equipment,
      startAt: at(0),
      endAt: at(24),
    });

    const equipment = await loadEquipment(stock.equipment.id);
    const during = await checkAvailability({
      equipment,
      quantity: 2,
      startAt: at(2),
      endAt: at(4),
    });
    expect(during).toEqual({
      bookable: true,
      requestedQuantity: 2,
      availableQuantity: 1,
      available: false,
    });
    const free = await freeUnits({ equipmentId: equipment._id, startAt: at(2), endAt: at(4) });
    expect(free.map((u) => String(u._id))).toEqual([stock.units[2].id]);

    const later = await checkAvailability({
      equipment,
      quantity: 3,
      startAt: at(24),
      endAt: at(30),
    });
    expect(later.availableQuantity).toBe(3);
  });

  it('excludes units in maintenance and retired units', async () => {
    const stock = await stockedEquipment(vendor, { units: 3 });
    await expectStatus(
      vendor.post(`/vendor/units/${stock.units[0].id}/status`, { status: 'maintenance' }),
      200,
    );
    await expectStatus(
      vendor.post(`/vendor/units/${stock.units[1].id}/status`, { status: 'retired' }),
      200,
    );
    const equipment = await loadEquipment(stock.equipment.id);
    const result = await checkAvailability({
      equipment,
      quantity: 1,
      startAt: at(0),
      endAt: at(2),
    });
    expect(result.availableQuantity).toBe(1);
  });

  it('ignores cached unit counts', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    await Equipment.updateOne(
      { _id: stock.equipment.id },
      { $set: { 'unitCounts.available': 99 } },
    );
    const equipment = await loadEquipment(stock.equipment.id);
    const result = await checkAvailability({
      equipment,
      quantity: 2,
      startAt: at(0),
      endAt: at(2),
    });
    expect(result.availableQuantity).toBe(1);
  });

  it('treats a new unit as available immediately', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    await makeUnit(vendor, stock.equipment.id);
    const equipment = await loadEquipment(stock.equipment.id);
    const result = await checkAvailability({
      equipment,
      quantity: 2,
      startAt: at(0),
      endAt: at(2),
    });
    expect(result.available).toBe(true);
  });
});

describe('which reservations block', () => {
  let stock;
  beforeAll(async () => {
    stock = await stockedEquipment(vendor, { units: 1 });
  });
  const free = async () =>
    (await freeUnits({ equipmentId: stock.equipment.id, startAt: at(100), endAt: at(110) })).length;

  it.each([
    ['cancelled', { status: 'cancelled' }, 1],
    ['rejected', { status: 'rejected' }, 1],
    ['expired', { status: 'expired' }, 1],
    [
      'pending with an expired hold',
      { status: 'pending_confirmation', holdExpiresAt: new Date(Date.now() - 1000) },
      1,
    ],
  ])('%s does not block', async (_label, fields, expected) => {
    const doc = await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: at(100),
      endAt: at(110),
      ...fields,
    });
    expect(await free()).toBe(expected);
    await doc.deleteOne();
  });

  it.each([
    ['confirmed', { status: 'confirmed' }],
    [
      'pending with a live hold',
      { status: 'pending_confirmation', holdExpiresAt: new Date(Date.now() + 60_000) },
    ],
  ])('%s blocks', async (_label, fields) => {
    const doc = await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: at(100),
      endAt: at(110),
      ...fields,
    });
    expect(await free()).toBe(0);
    await doc.deleteOne();
  });

  it('stops blocking the moment a pending hold expires, before any cleanup', async () => {
    const holdEnds = new Date(Date.now() + 60_000);
    await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: at(100),
      endAt: at(110),
      status: 'pending_confirmation',
      holdExpiresAt: holdEnds,
    });
    const before = await freeUnits({
      equipmentId: stock.equipment.id,
      startAt: at(100),
      endAt: at(110),
      now: new Date(holdEnds.getTime() - 1),
    });
    const after = await freeUnits({
      equipmentId: stock.equipment.id,
      startAt: at(100),
      endAt: at(110),
      now: holdEnds,
    });
    expect([before.length, after.length]).toEqual([0, 1]);
  });
});

describe('archived equipment and categories', () => {
  it('are not bookable or quotable', async () => {
    const archivedItem = await stockedEquipment(vendor, { units: 1 });
    await expectStatus(vendor.post(`/vendor/equipment/${archivedItem.equipment.id}/archive`), 200);
    const inArchivedCategory = await stockedEquipment(vendor, { units: 1 });
    await expectStatus(
      vendor.post(`/vendor/categories/${inArchivedCategory.category.id}/archive`),
      200,
    );

    for (const stock of [archivedItem, inArchivedCategory]) {
      const equipment = await loadEquipment(stock.equipment.id);
      const result = await checkAvailability({
        equipment,
        quantity: 1,
        startAt: at(0),
        endAt: at(2),
      });
      expect(result).toMatchObject({ bookable: false, available: false, availableQuantity: 0 });

      const res = await quote(
        vendor,
        selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] }),
      );
      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('ITEMS_UNAVAILABLE');
    }
  });
});
