import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import {
  client,
  createInventoryApp,
  expectStatus,
  makeCategory,
  makeEquipment,
  signedIn,
  unique,
} from './inventoryHelpers.js';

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

describe('vendor categories', () => {
  it('creates a category with a generated slug', async () => {
    const res = await expectStatus(
      vendor.post('/vendor/categories', {
        name: '  Lighting   Kits ',
        description: 'Continuous lights and strobes',
      }),
      201,
    );
    expect(res.body.category).toMatchObject({
      name: 'Lighting Kits',
      slug: 'lighting-kits',
      description: 'Continuous lights and strobes',
      status: 'active',
      archivedAt: null,
      equipmentCount: 0,
    });
    expect(res.body.category.id).toMatch(/^[a-f0-9]{24}$/);
  });

  it('suffixes generated slugs that are taken', async () => {
    const name = unique('Drones');
    const first = await makeCategory(vendor, { name });
    const second = await makeCategory(vendor, { name });
    expect(second.slug).toBe(`${first.slug}-2`);
  });

  it('rejects duplicate and invalid explicit slugs', async () => {
    const slug = unique('audio').toLowerCase();
    await makeCategory(vendor, { slug });

    const duplicate = await vendor.post('/vendor/categories', { name: 'Audio', slug });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('SLUG_IN_USE');
    expect(duplicate.body.error.details[0].path).toBe('slug');

    for (const bad of ['Has Spaces', 'UPPER-ok?', '-leading', 'double--hyphen', 'a']) {
      const res = await vendor.post('/vendor/categories', { name: 'Audio', slug: bad });
      expect(res.status, bad).toBe(422);
    }
  });

  it('validates names and rejects unknown fields', async () => {
    expect((await vendor.post('/vendor/categories', { name: 'x' })).status).toBe(422);
    expect((await vendor.post('/vendor/categories', {})).status).toBe(422);
    const extra = await vendor.post('/vendor/categories', { name: 'Valid', status: 'archived' });
    expect(extra.status).toBe(422);
  });

  it('views and edits a category', async () => {
    const category = await makeCategory(vendor);
    const viewed = await expectStatus(vendor.get(`/vendor/categories/${category.id}`), 200);
    expect(viewed.body.category.name).toBe(category.name);

    const newSlug = unique('stage-lights').toLowerCase();
    const edited = await expectStatus(
      vendor.patch(`/vendor/categories/${category.id}`, { name: 'Stage Lights', slug: newSlug }),
      200,
    );
    expect(edited.body.category).toMatchObject({ name: 'Stage Lights', slug: newSlug });

    expect((await vendor.patch(`/vendor/categories/${category.id}`, {})).status).toBe(422);
  });

  it('lists categories by status', async () => {
    const active = await makeCategory(vendor);
    const archived = await makeCategory(vendor);
    await expectStatus(vendor.post(`/vendor/categories/${archived.id}/archive`), 200);

    const all = (await vendor.get('/vendor/categories')).body.items.map((c) => c.id);
    expect(all).toEqual(expect.arrayContaining([active.id, archived.id]));

    const onlyArchived = (await vendor.get('/vendor/categories?status=archived')).body.items;
    expect(onlyArchived.every((c) => c.status === 'archived')).toBe(true);
    expect(onlyArchived.map((c) => c.id)).toContain(archived.id);
  });

  it('archives without touching equipment, and restores', async () => {
    const category = await makeCategory(vendor);
    const equipment = await makeEquipment(vendor, category.id);

    const archived = await expectStatus(
      vendor.post(`/vendor/categories/${category.id}/archive`),
      200,
    );
    expect(archived.body.category.status).toBe('archived');
    expect(archived.body.category.archivedAt).not.toBeNull();
    expect(archived.body.category.equipmentCount).toBe(1);

    // Equipment is untouched and still manageable by the vendor.
    const stored = await Equipment.findById(equipment.id);
    expect(stored.status).toBe('active');
    const vendorView = await vendor.get(`/vendor/equipment/${equipment.id}`);
    expect(vendorView.body.equipment.category.status).toBe('archived');

    const again = await vendor.post(`/vendor/categories/${category.id}/archive`);
    expect(again.status).toBe(409);

    const restored = await expectStatus(
      vendor.post(`/vendor/categories/${category.id}/restore`),
      200,
    );
    expect(restored.body.category).toMatchObject({ status: 'active', archivedAt: null });
    expect((await vendor.post(`/vendor/categories/${category.id}/restore`)).status).toBe(409);
  });

  it('answers 404 for missing and 422 for malformed ids', async () => {
    const missing = await vendor.get('/vendor/categories/64b000000000000000000000');
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');

    const malformed = await vendor.get('/vendor/categories/not-an-id');
    expect(malformed.status).toBe(422);
    expect((await vendor.post('/vendor/categories/%24where/archive')).status).toBe(422);
  });
});

describe('inventory authorization', () => {
  it('requires a signed-in vendor for every inventory endpoint', async () => {
    const customer = await signedIn(app, 'customer');
    const anonymous = client(app);
    const category = await makeCategory(vendor);

    const attempts = [
      ['get', '/vendor/categories'],
      ['post', '/vendor/categories', { name: 'Sneaky' }],
      ['patch', `/vendor/categories/${category.id}`, { name: 'Sneaky' }],
      ['post', `/vendor/categories/${category.id}/archive`],
      ['get', '/vendor/equipment'],
      ['post', '/vendor/equipment', {}],
      ['get', '/vendor/inventory/summary'],
      ['get', '/vendor/units/64b000000000000000000000'],
    ];

    for (const [method, url, body] of attempts) {
      expect((await customer[method](url, body)).status, `customer ${method} ${url}`).toBe(403);
      expect((await anonymous[method](url, body)).status, `anon ${method} ${url}`).toBe(401);
    }
  });

  it('requires a CSRF token for vendor changes', async () => {
    const res = await vendor.agent.post('/api/v1/vendor/categories').send({ name: 'No Token' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });
});

describe('inventory summary', () => {
  it('reports counts for the overview', async () => {
    const res = await expectStatus(vendor.get('/vendor/inventory/summary'), 200);
    expect(res.body).toMatchObject({
      categories: { active: expect.any(Number), archived: expect.any(Number) },
      equipment: {
        active: expect.any(Number),
        archived: expect.any(Number),
        activeWithoutAvailableUnits: expect.any(Number),
      },
      units: {
        available: expect.any(Number),
        maintenance: expect.any(Number),
        retired: expect.any(Number),
      },
    });
    expect(res.body.categories.active).toBeGreaterThan(0);
  });
});
