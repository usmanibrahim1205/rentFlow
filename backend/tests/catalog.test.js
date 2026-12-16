import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Category } from '../src/modules/inventory/category.model.js';
import { Review } from '../src/modules/reviews/review.model.js';
import mongoose from 'mongoose';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import {
  createInventoryApp,
  expectStatus,
  makeCategory,
  makeEquipment,
  makeUnit,
  PNG,
  signedIn,
  unique,
} from './inventoryHelpers.js';

let app;
let cleanup;
let vendor;
let cameras;
let hiddenCategory;
const items = {};

// Field names that must never reach the public API.
const FORBIDDEN_KEYS = [
  'internalNotes',
  'serialNumber',
  'acquiredOn',
  'conditionNotes',
  'conditionGrade',
  'assetCode',
  'unitCounts',
  'maintenance',
  'retired',
  'status',
  'archivedAt',
  // ('key' is not listed: it is the public specification name field. Image
  // objects are asserted to be exactly { url, isPrimary } below.)
  '_id',
  '__v',
  'id',
  'createdAt',
  'updatedAt',
];

function collectKeys(value, keys = new Set()) {
  if (Array.isArray(value)) value.forEach((v) => collectKeys(v, keys));
  else if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) {
      keys.add(key);
      collectKeys(inner, keys);
    }
  }
  return keys;
}

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');

  cameras = await makeCategory(vendor, { name: 'Catalogue Cameras' });
  hiddenCategory = await makeCategory(vendor, { name: 'Hidden Category' });

  items.inStock = await makeEquipment(vendor, cameras.id, {
    name: 'Nikon Z6 III',
    brand: 'Nikon',
    pricing: { dailyRate: 5000, hourlyRate: null, securityDeposit: 40000 },
  });
  const unit = await makeUnit(vendor, items.inStock.id, {
    serialNumber: 'SECRET-SERIAL-1',
    internalNotes: 'SECRET internal note',
    conditionNotes: 'SECRET condition note',
    acquiredOn: '2024-01-15',
  });
  await makeUnit(vendor, items.inStock.id);
  await vendor.upload(`/vendor/equipment/${items.inStock.id}/images`, PNG);
  items.unit = unit;

  items.maintenanceOnly = await makeEquipment(vendor, cameras.id, {
    name: 'Canon R5 Maintenance',
    brand: 'Canon',
    pricing: { dailyRate: 9000, securityDeposit: 80000 },
  });
  const serviced = await makeUnit(vendor, items.maintenanceOnly.id);
  await vendor.post(`/vendor/units/${serviced.id}/status`, { status: 'maintenance' });

  items.noUnits = await makeEquipment(vendor, cameras.id, {
    name: 'Fuji X-T5 No Units',
    brand: 'Fujifilm',
    pricing: { dailyRate: 3000, securityDeposit: 30000 },
  });

  items.archived = await makeEquipment(vendor, cameras.id, { name: 'Archived Leica' });
  await vendor.post(`/vendor/equipment/${items.archived.id}/archive`);

  items.inHiddenCategory = await makeEquipment(vendor, hiddenCategory.id, {
    name: 'Hidden Category Gimbal',
  });
  await makeUnit(vendor, items.inHiddenCategory.id);
  await vendor.post(`/vendor/categories/${hiddenCategory.id}/archive`);
});

afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const list = (query = '') => request(app).get(`/api/v1/catalog/equipment?${query}`);

describe('public catalogue listing', () => {
  it('is available without signing in', async () => {
    await expectStatus(request(app).get('/api/v1/catalog/categories'), 200);
    await expectStatus(list(), 200);
  });

  it('shows only active equipment in active categories', async () => {
    const res = await list('limit=48');
    const names = res.body.items.map((e) => e.name);
    expect(names).toEqual(
      expect.arrayContaining(['Nikon Z6 III', 'Canon R5 Maintenance', 'Fuji X-T5 No Units']),
    );
    expect(names).not.toContain('Archived Leica');
    expect(names).not.toContain('Hidden Category Gimbal');
  });

  it('lists only active categories with public equipment counts', async () => {
    const res = await request(app).get('/api/v1/catalog/categories');
    const slugs = res.body.items.map((c) => c.slug);
    expect(slugs).toContain(cameras.slug);
    expect(slugs).not.toContain(hiddenCategory.slug);
    const entry = res.body.items.find((c) => c.slug === cameras.slug);
    expect(entry).toEqual({
      name: 'Catalogue Cameras',
      slug: cameras.slug,
      description: '',
      coverImage: null,
      equipmentCount: 3,
    });
  });

  it('serves a stored category cover through image storage (keys never exposed)', async () => {
    const key = '0b7e6d2a-1c3f-4e5a-9b8c-7d6e5f4a3b2c.webp';
    const thumbKey = '1c8f7e3b-2d4a-4f6b-8c9d-8e7f6a5b4c3d.webp';
    await Category.updateOne(
      { slug: cameras.slug },
      { $set: { coverImage: { key, thumbKey, width: 1200, height: 1200, thumbWidth: 640 } } },
    );
    try {
      const res = await request(app).get('/api/v1/catalog/categories');
      const entry = res.body.items.find((c) => c.slug === cameras.slug);
      expect(entry.coverImage).toEqual({
        url: `/uploads/equipment/${key}`,
        width: 1200,
        height: 1200,
        thumbUrl: `/uploads/equipment/${thumbKey}`,
        thumbWidth: 640,
      });
      expect(JSON.stringify(entry)).not.toContain('"key"');
    } finally {
      await Category.updateOne({ slug: cameras.slug }, { $set: { coverImage: null } });
    }
  });

  it('reflects maintenance and missing units in availability', async () => {
    const res = await list(`category=${cameras.slug}`);
    const byName = Object.fromEntries(res.body.items.map((e) => [e.name, e.availability]));
    expect(byName['Nikon Z6 III']).toEqual({ inStock: true, availableUnits: 2 });
    expect(byName['Canon R5 Maintenance']).toEqual({ inStock: false, availableUnits: 0 });
    expect(byName['Fuji X-T5 No Units']).toEqual({ inStock: false, availableUnits: 0 });
  });

  it('filters by category, search and stock, sorts, and paginates', async () => {
    const byCategory = await list(`category=${cameras.slug}`);
    expect(byCategory.body.category).toEqual({
      name: 'Catalogue Cameras',
      slug: cameras.slug,
      description: '',
      coverImage: null,
    });
    expect(byCategory.body.pagination.total).toBe(3);

    const search = await list('search=nikon');
    expect(search.body.items.map((e) => e.name)).toEqual(['Nikon Z6 III']);

    const inStock = await list(`category=${cameras.slug}&stock=available`);
    expect(inStock.body.items.map((e) => e.name)).toEqual(['Nikon Z6 III']);

    const cheapest = await list(`category=${cameras.slug}&sort=price-asc`);
    expect(cheapest.body.items.map((e) => e.pricing.dailyRate)).toEqual([3000, 5000, 9000]);

    const paged = await list(`category=${cameras.slug}&limit=2&page=2`);
    expect(paged.body.items).toHaveLength(1);
    expect(paged.body.pagination).toEqual({ page: 2, limit: 2, total: 3, totalPages: 2 });
  });

  it('answers 404 for unknown or archived categories and 422 for bad parameters', async () => {
    expect((await list('category=no-such-category')).status).toBe(404);
    expect((await list(`category=${hiddenCategory.slug}`)).status).toBe(404);
    expect((await list('limit=1000')).status).toBe(422);
    expect((await list('sort=unitCounts')).status).toBe(422);
    expect((await list('minPrice=5000&maxPrice=4500')).status).toBe(422);
  });

  it('returns real filter bounds, combines filters, and sorts by published reviews before pagination', async () => {
    const filters = await expectStatus(
      request(app).get('/api/v1/catalog/categories?facets=1'),
      200,
    );
    expect(filters.body.facets).toMatchObject({
      minPrice: 3000,
      maxPrice: 9000,
      availableCount: 1,
      brands: expect.arrayContaining([{ name: 'Nikon', count: 1 }]),
    });
    const other = await makeCategory(vendor, { name: 'Catalogue Lights' });
    const light = await makeEquipment(vendor, other.id, {
      brand: 'Nikon',
      pricing: { dailyRate: 4500, securityDeposit: 30000 },
    });
    const category = `category=${cameras.slug},${other.slug}`;
    const combined = await expectStatus(
      list(`${category}&brand=Nikon&minPrice=4500&maxPrice=5000&sort=price-asc`),
      200,
    );
    expect(combined.body.items.map(({ slug }) => slug)).toEqual([light.slug, items.inStock.slug]);
    expect(combined.body.pagination.total).toBe(2);

    await Review.create(
      [
        [light.id, 3, 'published'],
        [light.id, 4, 'published'],
        [light.id, 1, 'hidden'],
        [items.inStock.id, 5, 'published'],
      ].map(([target, rating, status]) => ({
        targetType: 'equipment',
        target,
        rating,
        status,
        customer: new mongoose.Types.ObjectId(),
        reservation: new mongoose.Types.ObjectId(),
        reservationReference: 'TEST',
        displayName: 'Test Reviewer',
        publishedAt: new Date(),
      })),
    );
    const popular = await expectStatus(list(`${category}&sort=popular&limit=1`), 200);
    expect(popular.body.items).toMatchObject([
      { slug: light.slug, rating: { average: 3.5, count: 2 } },
    ]);
    const topRated = await expectStatus(list(`${category}&sort=rating&limit=1`), 200);
    expect(topRated.body.items).toMatchObject([
      { slug: items.inStock.slug, rating: { average: 5, count: 1 } },
    ]);
  });
});

describe('public equipment detail', () => {
  it('returns customer-facing details', async () => {
    const res = await expectStatus(
      request(app).get(`/api/v1/catalog/equipment/${items.inStock.slug}`),
      200,
    );
    expect(res.body.equipment).toMatchObject({
      slug: items.inStock.slug,
      name: 'Nikon Z6 III',
      brand: 'Nikon',
      category: { name: 'Catalogue Cameras', slug: cameras.slug },
      pricing: { currency: 'PKR', dailyRate: 5000, hourlyRate: null, securityDeposit: 40000 },
      specifications: items.inStock.specifications,
      includedAccessories: items.inStock.includedAccessories,
      availability: { inStock: true, availableUnits: 2 },
    });
    expect(res.body.equipment.images).toEqual([
      { url: expect.stringMatching(/^\/uploads\/equipment\//), isPrimary: true },
    ]);
    expect(res.body.equipment.primaryImage.url).toBe(res.body.equipment.images[0].url);
  });

  it('never exposes internal or unit-level fields', async () => {
    const responses = [
      await list('limit=48'),
      await request(app).get('/api/v1/catalog/categories'),
      await request(app).get(`/api/v1/catalog/equipment/${items.inStock.slug}`),
    ];
    for (const res of responses) {
      const keys = collectKeys(res.body);
      for (const forbidden of FORBIDDEN_KEYS) {
        expect(keys.has(forbidden), `public response contains "${forbidden}"`).toBe(false);
      }
      expect(JSON.stringify(res.body)).not.toMatch(/SECRET|SN-|2024-01-15/);
    }
  });

  it('hides archived equipment and equipment in archived categories', async () => {
    for (const slug of [items.archived.slug, items.inHiddenCategory.slug, unique('missing')]) {
      const res = await request(app).get(`/api/v1/catalog/equipment/${slug}`);
      expect(res.status, slug).toBe(404);
    }
  });

  it('reappears once its category is restored', async () => {
    await vendor.post(`/vendor/categories/${hiddenCategory.id}/restore`);
    await expectStatus(
      request(app).get(`/api/v1/catalog/equipment/${items.inHiddenCategory.slug}`),
      200,
    );
    await vendor.post(`/vendor/categories/${hiddenCategory.id}/archive`);
  });

  it('is read-only', async () => {
    const agent = request(app);
    for (const method of ['post', 'patch', 'delete']) {
      const res = await agent[method](`/api/v1/catalog/equipment/${items.inStock.slug}`);
      expect([403, 404]).toContain(res.status); // CSRF guard or no such route
    }
  });
});
