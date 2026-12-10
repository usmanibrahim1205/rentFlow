import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { businessMidnight, nextDay } from '../src/modules/reservations/time.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { client, createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  insertReservation,
  iso,
  quote,
  selection,
  stockedEquipment,
} from './reservationHelpers.js';

/**
 * Batch A — customer availability calendar (equipment + packages). The calendar is the
 * existing engine's rules applied per business day: blocking reservations only, the
 * turnaround buffer (default 60 min), in-service units, and the requested quantity.
 */

let app;
let cleanup;
let vendor;
const HOUR = 60 * 60 * 1000;

const karachiMonth = (offset) => {
  const current = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' })
    .format(new Date())
    .slice(0, 7);
  const [y, m] = current.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + offset, 1)).toISOString().slice(0, 7);
};
const MONTH = karachiMonth(1); // always entirely in the future
const day = (n) => `${MONTH}-${String(n).padStart(2, '0')}`;
const midnight = (n) => businessMidnight(day(n));
const hoursInto = (n, h) => new Date(midnight(n).getTime() + h * HOUR);

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
});
afterAll(async () => {
  await cleanup();
  await dropTestDatabase();
});

async function equipmentCalendar(slug, { month = MONTH, quantity } = {}) {
  const query = new URLSearchParams({ month, ...(quantity && { quantity: String(quantity) }) });
  return client(app).get(`/catalog/equipment/${slug}/calendar?${query}`);
}
const statusOn = (res, n) => res.body.days.find((d) => d.date === day(n));

describe('equipment calendar', () => {
  it('reflects the requested quantity, partial days and the turnaround buffer', async () => {
    const { equipment, units } = await stockedEquipment(vendor, { units: 2 });
    const [a] = units;
    // Day 10: unit A booked all day. Day 12: A booked 10:00–14:00.
    // Day 13: A's booking ends at midnight → busy until 01:00 because of the buffer.
    await insertReservation({ units: [a], equipment, startAt: midnight(10), endAt: midnight(11) });
    await insertReservation({
      units: [a],
      equipment,
      startAt: hoursInto(12, 10),
      endAt: hoursInto(12, 14),
    });
    await insertReservation({
      units: [a],
      equipment,
      startAt: hoursInto(12, 20),
      endAt: midnight(13),
    });

    const one = await expectStatus(equipmentCalendar(equipment.slug), 200);
    expect(one.body).toMatchObject({ month: MONTH, quantity: 1, timeZone: 'Asia/Karachi' });
    expect(statusOn(one, 10)).toEqual({ date: day(10), status: 'available', availableUnits: 1 });
    expect(statusOn(one, 14)).toEqual({ date: day(14), status: 'available', availableUnits: 2 });

    const two = await expectStatus(equipmentCalendar(equipment.slug, { quantity: 2 }), 200);
    expect(statusOn(two, 10).status).toBe('unavailable');
    expect(statusOn(two, 12).status).toBe('limited');
    expect(statusOn(two, 13).status).toBe('limited'); // buffer reaches into day 13
    expect(statusOn(two, 14).status).toBe('available');

    const three = await expectStatus(equipmentCalendar(equipment.slug, { quantity: 3 }), 200);
    expect(new Set(three.body.days.map((d) => d.status))).toEqual(new Set(['unavailable']));
  });

  it('ignores expired holds and units out of service', async () => {
    const { equipment, units } = await stockedEquipment(vendor, { units: 2 });
    await insertReservation({
      units: [units[0]],
      equipment,
      startAt: midnight(5),
      endAt: midnight(6),
      status: 'pending_confirmation',
      holdExpiresAt: new Date(Date.now() - 60_000),
    });
    await EquipmentUnit.updateOne({ _id: units[1].id }, { $set: { status: 'maintenance' } });
    const res = await expectStatus(equipmentCalendar(equipment.slug), 200);
    expect(statusOn(res, 5)).toMatchObject({ status: 'available', availableUnits: 1 });
    const two = await equipmentCalendar(equipment.slug, { quantity: 2 });
    expect(statusOn(two, 5).status).toBe('unavailable');
  });

  it('agrees with the booking check for whole-day periods', async () => {
    const { equipment, units } = await stockedEquipment(vendor, { units: 2 });
    await insertReservation({
      units: [units[0]],
      equipment,
      startAt: midnight(8),
      endAt: midnight(9),
    });
    const two = await equipmentCalendar(equipment.slug, { quantity: 2 });
    for (const n of [8, 15]) {
      const q = await expectStatus(
        quote(
          client(app),
          selection({
            items: [{ equipment: equipment.slug, quantity: 2 }],
            startAt: midnight(n),
            endAt: midnight(n + 1),
          }),
        ),
        200,
      );
      expect(q.body.quote.availability[0].available, `day ${n}`).toBe(
        statusOn(two, n).status === 'available',
      );
    }
  });

  it('marks finished days as past and limits the month range', async () => {
    const { equipment } = await stockedEquipment(vendor);
    const current = await expectStatus(
      equipmentCalendar(equipment.slug, { month: karachiMonth(0) }),
      200,
    );
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
    for (const d of current.body.days) {
      if (d.date < today) expect(d.status, d.date).toBe('past');
      else expect(d.status, d.date).not.toBe('past');
    }
    await expectStatus(equipmentCalendar(equipment.slug, { month: karachiMonth(-1) }), 422);
    await expectStatus(equipmentCalendar(equipment.slug, { month: karachiMonth(13) }), 422);
    await expectStatus(equipmentCalendar(equipment.slug, { month: karachiMonth(12) }), 200);
    await expectStatus(equipmentCalendar(equipment.slug, { quantity: 51 }), 422);
  });

  it('never exposes bookings, units or customers', async () => {
    const { equipment, units } = await stockedEquipment(vendor);
    await insertReservation({ units, equipment, startAt: midnight(3), endAt: midnight(4) });
    const res = await expectStatus(equipmentCalendar(equipment.slug), 200);
    const text = JSON.stringify(res.body);
    for (const leak of ['reference', 'customer', 'startAt', 'assetCode', units[0].id]) {
      expect(text).not.toContain(leak);
    }
  });
});

describe('package calendar', () => {
  it('needs every component, scaled by the requested quantity', async () => {
    const { equipment: camera } = await stockedEquipment(vendor, { units: 3 });
    const { equipment: light, units: lights } = await stockedEquipment(vendor, { units: 2 });
    const pkg = (
      await expectStatus(
        vendor.post('/vendor/packages', {
          name: `Shoot kit ${camera.slug}`,
          components: [
            { equipment: camera.id, quantity: 1 },
            { equipment: light.id, quantity: 2 },
          ],
        }),
        201,
      )
    ).body.package;
    // One light booked on day 10: the package (2 lights) cannot go out that day.
    await insertReservation({
      units: [lights[0]],
      equipment: light,
      startAt: midnight(10),
      endAt: midnight(11),
    });

    const res = await expectStatus(
      client(app).get(`/catalog/packages/${pkg.slug}/calendar?month=${MONTH}`),
      200,
    );
    expect(res.body.package).toEqual({ slug: pkg.slug, name: pkg.name });
    expect(statusOn(res, 10)).toEqual({
      date: day(10),
      status: 'unavailable',
      availablePackages: 0,
    });
    // Day 11: the light is back at midnight but in turnaround until 01:00.
    expect(statusOn(res, 11)).toEqual({ date: day(11), status: 'limited', availablePackages: 0 });
    expect(statusOn(res, 12)).toEqual({ date: day(12), status: 'available', availablePackages: 1 });

    const two = await client(app).get(
      `/catalog/packages/${pkg.slug}/calendar?month=${MONTH}&quantity=2`,
    );
    expect(statusOn(two, 12).status).toBe('unavailable'); // 4 lights needed, 2 exist

    await expectStatus(vendor.post(`/vendor/packages/${pkg.id}/archive`), 200);
    await expectStatus(
      client(app).get(`/catalog/packages/${pkg.slug}/calendar?month=${MONTH}`),
      404,
    );
  });
});

describe('quantity (Batch A close-out)', () => {
  it('package quantity agrees with the authoritative quote', async () => {
    const { equipment: camera, units: cameras } = await stockedEquipment(vendor, { units: 2 });
    const { equipment: light } = await stockedEquipment(vendor, { units: 4 });
    const pkg = (
      await expectStatus(
        vendor.post('/vendor/packages', {
          name: `Duo kit ${camera.slug}`,
          components: [
            { equipment: camera.id, quantity: 1 },
            { equipment: light.id, quantity: 2 },
          ],
        }),
        201,
      )
    ).body.package;
    // Day 8: one of the two cameras is booked → one package fits, two do not.
    await insertReservation({
      units: [cameras[0]],
      equipment: camera,
      startAt: midnight(8),
      endAt: midnight(9),
    });
    const calendar = async (quantity) =>
      (
        await expectStatus(
          client(app).get(
            `/catalog/packages/${pkg.slug}/calendar?month=${MONTH}&quantity=${quantity}`,
          ),
          200,
        )
      ).body;
    const one = await calendar(1);
    const two = await calendar(2);
    expect(statusOn({ body: one }, 8)).toMatchObject({ status: 'available', availablePackages: 1 });
    expect(statusOn({ body: two }, 8)).toMatchObject({
      status: 'unavailable',
      availablePackages: 1,
    });
    expect(statusOn({ body: two }, 15)).toMatchObject({
      status: 'available',
      availablePackages: 2,
    });

    for (const [n, quantity, cal] of [
      [8, 1, one],
      [8, 2, two],
      [15, 2, two],
    ]) {
      const q = await expectStatus(
        quote(
          client(app),
          selection({
            packages: [{ package: pkg.slug, quantity }],
            startAt: midnight(n),
            endAt: midnight(n + 1),
          }),
        ),
        200,
      );
      expect(q.body.quote.available, `day ${n} × ${quantity}`).toBe(
        statusOn({ body: cal }, n).status === 'available',
      );
    }
  });

  it('validates the quantity', async () => {
    const { equipment } = await stockedEquipment(vendor);
    for (const bad of ['0', '-1', '51', '1.5', 'two']) {
      const res = await client(app).get(
        `/catalog/equipment/${equipment.slug}/calendar?month=${MONTH}&quantity=${bad}`,
      );
      expect(res.status, bad).toBe(422);
    }
    const max = await equipmentCalendar(equipment.slug, { quantity: 50 });
    expect(max.status).toBe(200);
    expect(new Set(max.body.days.map((d) => d.status))).toEqual(new Set(['unavailable']));
  });
});

describe('date boundaries', () => {
  it('uses Pakistan business days (UTC+05:00), not UTC days', async () => {
    const { equipment, units } = await stockedEquipment(vendor);
    // 19:00–23:59 UTC on the 19th is 00:00–04:59 PKT on the 20th.
    const start = new Date(`${day(19)}T19:00:00Z`);
    await insertReservation({
      units,
      equipment,
      startAt: start,
      endAt: new Date(start.getTime() + 4 * HOUR),
    });
    const res = await equipmentCalendar(equipment.slug);
    expect(statusOn(res, 19).status).toBe('limited'); // buffer reaches back to 23:00 PKT
    expect(statusOn(res, 20).status).toBe('limited');
    expect(statusOn(res, 21).status).toBe('available');
    expect(iso(midnight(20))).toBe(`${day(19)}T19:00:00.000Z`);
    expect(nextDay(day(20))).toBe(day(21));
  });
});
