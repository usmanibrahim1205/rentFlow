import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { client, createInventoryApp, expectStatus, signedIn, unique } from './inventoryHelpers.js';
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

async function makePackage(components, overrides = {}) {
  const res = await expectStatus(
    vendor.post('/vendor/packages', {
      name: unique('Wedding Kit'),
      description: 'Everything for a wedding shoot',
      components,
      ...overrides,
    }),
    201,
  );
  return res.body.package;
}

describe('package management', () => {
  it('creates a package from existing equipment', async () => {
    const camera = await stockedEquipment(vendor, { units: 2 });
    const light = await stockedEquipment(vendor, {
      units: 2,
      pricing: { dailyRate: 1500, hourlyRate: null, securityDeposit: 5000 },
    });
    const pkg = await makePackage(
      [
        { equipment: camera.equipment.id, quantity: 1 },
        { equipment: light.equipment.id, quantity: 2 },
      ],
      { name: 'Event Starter Kit' },
    );

    expect(pkg).toMatchObject({
      name: 'Event Starter Kit',
      slug: 'event-starter-kit',
      status: 'active',
      bookable: true,
      components: [
        {
          equipment: expect.objectContaining({ id: camera.equipment.id, bookable: true }),
          quantity: 1,
        },
        { equipment: expect.objectContaining({ id: light.equipment.id }), quantity: 2 },
      ],
    });
  });

  it('rejects invalid components', async () => {
    const camera = await stockedEquipment(vendor);
    const archived = await stockedEquipment(vendor);
    await expectStatus(vendor.post(`/vendor/equipment/${archived.equipment.id}/archive`), 200);

    const cases = [
      [[], 'components'],
      [
        [
          { equipment: camera.equipment.id, quantity: 1 },
          { equipment: camera.equipment.id, quantity: 2 },
        ],
        'components.1.equipment',
      ],
      [[{ equipment: '64b000000000000000000000', quantity: 1 }], 'components.0.equipment'],
      [[{ equipment: archived.equipment.id, quantity: 1 }], 'components.0.equipment'],
      [[{ equipment: camera.equipment.id, quantity: 0 }], 'components.0.quantity'],
      [[{ equipment: 'nope', quantity: 1 }], 'components.0.equipment'],
    ];
    for (const [components, path] of cases) {
      const res = await vendor.post('/vendor/packages', { name: 'Broken kit', components });
      expect(res.status, JSON.stringify(components)).toBe(422);
      expect(res.body.error.details[0].path).toBe(path);
    }
  });

  it('is vendor-only', async () => {
    expect((await customer.get('/vendor/packages')).status).toBe(403);
    expect((await customer.post('/vendor/packages', { name: 'x', components: [] })).status).toBe(
      403,
    );
    expect((await client(app).get('/vendor/packages')).status).toBe(401);
  });

  it('edits, archives and restores; archived packages leave the catalogue', async () => {
    const camera = await stockedEquipment(vendor);
    const pkg = await makePackage([{ equipment: camera.equipment.id, quantity: 1 }]);
    const edited = await expectStatus(
      vendor.patch(`/vendor/packages/${pkg.id}`, { name: 'Renamed Kit' }),
      200,
    );
    expect(edited.body.package).toMatchObject({ name: 'Renamed Kit', slug: pkg.slug });

    const publicList = async () =>
      (await client(app).get('/catalog/packages')).body.items.map((p) => p.slug);
    expect(await publicList()).toContain(pkg.slug);

    await expectStatus(vendor.post(`/vendor/packages/${pkg.id}/archive`), 200);
    expect(await publicList()).not.toContain(pkg.slug);
    expect((await client(app).get(`/catalog/packages/${pkg.slug}`)).status).toBe(404);
    expect(
      (await quote(customer, selection({ packages: [{ package: pkg.slug, quantity: 1 }] }))).status,
    ).toBe(409);

    await expectStatus(vendor.post(`/vendor/packages/${pkg.id}/restore`), 200);
    expect(await publicList()).toContain(pkg.slug);
  });

  it('hides packages whose components are no longer bookable', async () => {
    const camera = await stockedEquipment(vendor);
    const pkg = await makePackage([{ equipment: camera.equipment.id, quantity: 1 }]);
    await expectStatus(vendor.post(`/vendor/equipment/${camera.equipment.id}/archive`), 200);
    expect((await client(app).get(`/catalog/packages/${pkg.slug}`)).status).toBe(404);
  });

  it('shows public package details without internal fields', async () => {
    const camera = await stockedEquipment(vendor);
    const pkg = await makePackage([{ equipment: camera.equipment.id, quantity: 2 }]);
    const res = await expectStatus(client(app).get(`/catalog/packages/${pkg.slug}`), 200);
    expect(res.body.package).toEqual({
      slug: pkg.slug,
      name: pkg.name,
      description: 'Everything for a wedding shoot',
      components: [
        {
          equipment: {
            slug: camera.equipment.slug,
            name: camera.equipment.name,
            brand: 'Sony',
            model: 'ILCE-7M4',
            category: { name: expect.any(String), slug: expect.any(String) },
            primaryImage: null,
          },
          quantity: 2,
        },
      ],
      pricing: { currency: 'PKR', dailyRateTotal: 10000, securityDepositTotal: 40000 },
    });
  });
});

describe('booking packages', () => {
  it('expands into component lines priced as the sum of their charges', async () => {
    const camera = await stockedEquipment(vendor, { units: 2 });
    const light = await stockedEquipment(vendor, {
      units: 4,
      pricing: { dailyRate: 1500, hourlyRate: null, securityDeposit: 5000 },
    });
    const pkg = await makePackage([
      { equipment: camera.equipment.id, quantity: 1 },
      { equipment: light.equipment.id, quantity: 2 },
    ]);
    const body = selection({
      packages: [{ package: pkg.slug, quantity: 2 }],
      startAt: at(0),
      endAt: at(24),
    });
    const q = (await expectStatus(quote(customer, body), 200)).body.quote;
    expect(
      q.lines.map((l) => [l.equipment.slug, l.quantity, l.package.slug, l.pricing.rentalCharge]),
    ).toEqual([
      [camera.equipment.slug, 2, pkg.slug, 10000],
      [light.equipment.slug, 4, pkg.slug, 6000],
    ]);
    expect(q.pricing).toMatchObject({ rentalSubtotal: 16000, depositTotal: 40000 + 20000 });

    const res = await expectStatus(book(customer, body), 201);
    expect(res.body.reservation.packages).toEqual([
      { name: pkg.name, slug: pkg.slug, quantity: 2 },
    ]);
    const stored = await Reservation.findOne({ reference: res.body.reservation.reference });
    expect(stored.allocatedUnits).toHaveLength(6);
  });

  it('reports insufficient component stock and allocates nothing', async () => {
    const camera = await stockedEquipment(vendor, { units: 3 });
    const light = await stockedEquipment(vendor, { units: 1 });
    const pkg = await makePackage([
      { equipment: camera.equipment.id, quantity: 1 },
      { equipment: light.equipment.id, quantity: 2 },
    ]);
    const body = selection({ packages: [{ package: pkg.slug, quantity: 1 }] });

    const q = (await quote(customer, body)).body.quote;
    expect(q.available).toBe(false);
    expect(q.availability.find((a) => a.equipment.slug === light.equipment.slug)).toMatchObject({
      requestedQuantity: 2,
      availableQuantity: 1,
    });

    const revisions = async () =>
      (await EquipmentUnit.find({ equipment: camera.equipment.id }).lean()).map(
        (u) => u.allocationRevision,
      );
    const before = await revisions();
    const res = await book(customer, body);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_AVAILABILITY');
    expect(await revisions()).toEqual(before);
    expect(await Reservation.countDocuments({ 'items.equipment': camera.equipment.id })).toBe(0);
  });

  it('counts package and direct lines for the same equipment together', async () => {
    const camera = await stockedEquipment(vendor, { units: 2 });
    const pkg = await makePackage([{ equipment: camera.equipment.id, quantity: 2 }]);
    const body = selection({
      items: [{ equipment: camera.equipment.slug, quantity: 1 }],
      packages: [{ package: pkg.slug, quantity: 1 }],
    });
    const q = (await quote(customer, body)).body.quote;
    expect(q.availability).toEqual([
      expect.objectContaining({ requestedQuantity: 3, availableQuantity: 2, available: false }),
    ]);
    expect((await book(customer, body)).status).toBe(409);
    await expectNoDoubleBooking();
  });

  it('keeps package details in historical reservations after edits and archiving', async () => {
    const camera = await stockedEquipment(vendor);
    const pkg = await makePackage([{ equipment: camera.equipment.id, quantity: 1 }], {
      name: 'Original Kit Name',
    });
    const { reference } = (
      await expectStatus(
        book(customer, selection({ packages: [{ package: pkg.slug, quantity: 1 }] })),
        201,
      )
    ).body.reservation;

    await expectStatus(vendor.patch(`/vendor/packages/${pkg.id}`, { name: 'New Kit Name' }), 200);
    await expectStatus(vendor.post(`/vendor/packages/${pkg.id}/archive`), 200);

    const history = (await customer.get(`/customer/reservations/${reference}`)).body.reservation;
    expect(history.packages).toEqual([{ name: 'Original Kit Name', slug: pkg.slug, quantity: 1 }]);
    expect(history.items[0].package.name).toBe('Original Kit Name');
  });
});
