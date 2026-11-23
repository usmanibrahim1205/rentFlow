import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import {
  createInventoryApp,
  equipmentInput,
  expectStatus,
  makeCategory,
  makeEquipment,
  makeUnit,
  signedIn,
  unique,
} from './inventoryHelpers.js';

let app;
let cleanup;
let vendor;
let category;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  category = await makeCategory(vendor);
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

describe('creating equipment', () => {
  it('stores all fields and returns the vendor view', async () => {
    const res = await expectStatus(
      vendor.post('/vendor/equipment', equipmentInput(category.id, { name: 'Canon EOS R6 II' })),
      201,
    );
    const { equipment } = res.body;
    expect(equipment).toMatchObject({
      name: 'Canon EOS R6 II',
      slug: 'sony-canon-eos-r6-ii',
      category: { id: category.id, name: category.name, slug: category.slug, status: 'active' },
      brand: 'Sony',
      model: 'ILCE-7M4',
      specifications: [
        { key: 'Sensor', value: '33 MP full-frame' },
        { key: 'Mount', value: 'Sony E' },
      ],
      includedAccessories: ['Battery', 'Charger'],
      pricing: { currency: 'PKR', dailyRate: 6500, hourlyRate: 1200, securityDeposit: 50000 },
      images: [],
      unitCounts: { available: 0, maintenance: 0, retired: 0 },
      status: 'active',
    });
  });

  it('allows an omitted hourly rate and empty optional fields', async () => {
    const res = await expectStatus(
      vendor.post('/vendor/equipment', {
        name: 'Basic Tripod',
        category: category.id,
        pricing: { dailyRate: 800, securityDeposit: 0 },
      }),
      201,
    );
    expect(res.body.equipment.pricing.hourlyRate).toBeNull();
    expect(res.body.equipment.specifications).toEqual([]);
  });

  it('rejects invalid pricing', async () => {
    const cases = [
      { dailyRate: -1, securityDeposit: 0 },
      { dailyRate: 0, securityDeposit: 0 },
      { dailyRate: 1500.5, securityDeposit: 0 },
      { dailyRate: '1500', securityDeposit: 0 },
      { dailyRate: 1500, securityDeposit: -100 },
      { dailyRate: 1500, securityDeposit: 0, hourlyRate: -5 },
      { dailyRate: 50_000_000, securityDeposit: 0 },
      { securityDeposit: 0 },
    ];
    for (const pricing of cases) {
      const res = await vendor.post('/vendor/equipment', equipmentInput(category.id, { pricing }));
      expect(res.status, JSON.stringify(pricing)).toBe(422);
      expect(res.body.error.details[0].path).toMatch(/^pricing/);
    }
  });

  it('validates specifications and accessories', async () => {
    const duplicateKeys = await vendor.post(
      '/vendor/equipment',
      equipmentInput(category.id, {
        specifications: [
          { key: 'Weight', value: '1 kg' },
          { key: 'weight', value: '2 kg' },
        ],
      }),
    );
    expect(duplicateKeys.status).toBe(422);
    expect(duplicateKeys.body.error.details[0].path).toBe('specifications.1');

    const tooMany = await vendor.post(
      '/vendor/equipment',
      equipmentInput(category.id, {
        specifications: Array.from({ length: 41 }, (_, i) => ({ key: `K${i}`, value: 'v' })),
      }),
    );
    expect(tooMany.status).toBe(422);

    const emptyValue = await vendor.post(
      '/vendor/equipment',
      equipmentInput(category.id, { specifications: [{ key: 'Lens', value: '  ' }] }),
    );
    expect(emptyValue.body.error.details[0].path).toBe('specifications.0.value');

    const dupAccessory = await vendor.post(
      '/vendor/equipment',
      equipmentInput(category.id, { includedAccessories: ['Strap', 'strap'] }),
    );
    expect(dupAccessory.status).toBe(422);
  });

  it('rejects missing, archived and malformed category references', async () => {
    const missing = await vendor.post(
      '/vendor/equipment',
      equipmentInput('64b000000000000000000000'),
    );
    expect(missing.status).toBe(422);
    expect(missing.body.error.details).toEqual([
      { location: 'body', path: 'category', message: 'Category not found' },
    ]);

    const archivedCategory = await makeCategory(vendor);
    await vendor.post(`/vendor/categories/${archivedCategory.id}/archive`);
    const archived = await vendor.post('/vendor/equipment', equipmentInput(archivedCategory.id));
    expect(archived.body.error.details[0].message).toBe('Category is archived');

    const malformed = await vendor.post('/vendor/equipment', equipmentInput({ $ne: null }));
    expect(malformed.status).toBe(422);
  });

  it('rejects client-controlled internal fields', async () => {
    for (const extra of [
      { status: 'archived' },
      { unitCounts: { available: 99 } },
      { images: [] },
    ]) {
      const res = await vendor.post('/vendor/equipment', equipmentInput(category.id, extra));
      expect(res.status).toBe(422);
    }
  });

  it('rejects a duplicate explicit slug', async () => {
    const slug = unique('gimbal').toLowerCase();
    await makeEquipment(vendor, category.id, { slug });
    const res = await vendor.post('/vendor/equipment', equipmentInput(category.id, { slug }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SLUG_IN_USE');
  });
});

describe('editing equipment', () => {
  it('updates fields and keeps the slug when the name changes', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const other = await makeCategory(vendor);

    const res = await expectStatus(
      vendor.patch(`/vendor/equipment/${equipment.id}`, {
        name: 'Renamed Camera Body',
        category: other.id,
        pricing: { dailyRate: 7000 },
        specifications: [{ key: 'Weight', value: '658 g' }],
        includedAccessories: [],
      }),
      200,
    );

    expect(res.body.equipment).toMatchObject({
      name: 'Renamed Camera Body',
      slug: equipment.slug,
      category: { id: other.id },
      pricing: { dailyRate: 7000, hourlyRate: 1200, securityDeposit: 50000 },
      specifications: [{ key: 'Weight', value: '658 g' }],
      includedAccessories: [],
    });
  });

  it('can clear the hourly rate and refuses slug changes', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const cleared = await vendor.patch(`/vendor/equipment/${equipment.id}`, {
      pricing: { hourlyRate: null },
    });
    expect(cleared.body.equipment.pricing.hourlyRate).toBeNull();

    const slugChange = await vendor.patch(`/vendor/equipment/${equipment.id}`, { slug: 'new' });
    expect(slugChange.status).toBe(422);
  });

  it('refuses to move equipment into an archived or missing category', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const archived = await makeCategory(vendor);
    await vendor.post(`/vendor/categories/${archived.id}/archive`);

    const res = await vendor.patch(`/vendor/equipment/${equipment.id}`, { category: archived.id });
    expect(res.status).toBe(422);
    const missing = await vendor.patch(`/vendor/equipment/${equipment.id}`, {
      category: '64b000000000000000000000',
    });
    expect(missing.status).toBe(422);
  });

  it('rejects invalid updates and missing equipment', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    expect((await vendor.patch(`/vendor/equipment/${equipment.id}`, {})).status).toBe(422);
    expect(
      (await vendor.patch(`/vendor/equipment/${equipment.id}`, { pricing: { dailyRate: -3 } }))
        .status,
    ).toBe(422);
    expect(
      (await vendor.patch('/vendor/equipment/64b000000000000000000000', { name: 'Ghost' })).status,
    ).toBe(404);
  });
});

describe('archiving equipment', () => {
  it('archives and restores', async () => {
    const equipment = await makeEquipment(vendor, category.id);
    const archived = await expectStatus(
      vendor.post(`/vendor/equipment/${equipment.id}/archive`),
      200,
    );
    expect(archived.body.equipment.status).toBe('archived');
    expect((await vendor.post(`/vendor/equipment/${equipment.id}/archive`)).status).toBe(409);

    const restored = await expectStatus(
      vendor.post(`/vendor/equipment/${equipment.id}/restore`),
      200,
    );
    expect(restored.body.equipment.status).toBe('active');
    expect(await Equipment.countDocuments({ _id: equipment.id })).toBe(1);
  });

  it('will not restore equipment while its category is archived', async () => {
    const own = await makeCategory(vendor);
    const equipment = await makeEquipment(vendor, own.id);
    await vendor.post(`/vendor/equipment/${equipment.id}/archive`);
    await vendor.post(`/vendor/categories/${own.id}/archive`);

    const res = await vendor.post(`/vendor/equipment/${equipment.id}/restore`);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CATEGORY_ARCHIVED');
  });
});

describe('listing equipment', () => {
  let listCategory;
  beforeAll(async () => {
    listCategory = await makeCategory(vendor);
    const names = ['Alpha Lens', 'Bravo Light', 'Charlie Mic', 'Delta Lens', 'Echo Drone'];
    for (const [index, name] of names.entries()) {
      const item = await makeEquipment(vendor, listCategory.id, {
        name,
        brand: index % 2 ? 'Godox' : 'Sigma',
        pricing: { dailyRate: 1000 * (index + 1), securityDeposit: 0 },
      });
      if (index < 2) await makeUnit(vendor, item.id);
      if (name === 'Echo Drone') await vendor.post(`/vendor/equipment/${item.id}/archive`);
    }
  });

  const list = (query) => vendor.get(`/vendor/equipment?category=${listCategory.id}&${query}`);

  it('paginates with totals', async () => {
    const page1 = await expectStatus(list('limit=2&page=1'), 200);
    expect(page1.body.items.map((e) => e.name)).toEqual(['Alpha Lens', 'Bravo Light']);
    expect(page1.body.pagination).toEqual({ page: 1, limit: 2, total: 4, totalPages: 2 });

    const page2 = await list('limit=2&page=2');
    expect(page2.body.items.map((e) => e.name)).toEqual(['Charlie Mic', 'Delta Lens']);
  });

  it('searches name, brand and model case-insensitively', async () => {
    const byName = await list('search=lens');
    expect(byName.body.items.map((e) => e.name)).toEqual(['Alpha Lens', 'Delta Lens']);

    const byBrand = await list('search=GODOX');
    expect(byBrand.body.items.map((e) => e.name)).toEqual(['Bravo Light', 'Delta Lens']);

    // Regex metacharacters are treated literally.
    expect((await list('search=.*')).body.items).toEqual([]);
  });

  it('filters by status and stock and sorts by price', async () => {
    const archived = await list('status=archived');
    expect(archived.body.items.map((e) => e.name)).toEqual(['Echo Drone']);

    const all = await list('status=all');
    expect(all.body.pagination.total).toBe(5);

    const inStock = await list('stock=available');
    expect(inStock.body.items.map((e) => e.name)).toEqual(['Alpha Lens', 'Bravo Light']);

    const priceDesc = await list('sort=price-desc');
    expect(priceDesc.body.items.map((e) => e.pricing.dailyRate)).toEqual([4000, 3000, 2000, 1000]);
  });

  it('validates list parameters', async () => {
    for (const query of [
      'limit=0',
      'limit=500',
      'page=0',
      'sort=hacked',
      'category=nope',
      'status=x',
    ]) {
      expect((await list(query)).status, query).toBe(422);
    }
  });
});
