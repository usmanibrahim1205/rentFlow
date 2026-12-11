import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecentView, WishlistEntry } from '../src/modules/browsing/browsing.models.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { client, createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import { stockedEquipment } from './reservationHelpers.js';

/** Batch A — wishlist and recently viewed (account-scoped, current catalogue data). */

let app;
let cleanup;
let vendor;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
});
afterAll(async () => {
  await cleanup();
  await dropTestDatabase();
});

async function kit(equipment, quantity = 1) {
  const res = await expectStatus(
    vendor.post('/vendor/packages', {
      name: `Kit ${equipment.slug}`,
      components: [{ equipment: equipment.id, quantity }],
    }),
    201,
  );
  return res.body.package;
}

describe('wishlist', () => {
  it('saves equipment and packages with current catalogue data, without duplicates', async () => {
    const customer = await signedIn(app, 'customer');
    const { equipment } = await stockedEquipment(vendor, { units: 2 });
    const pkg = await kit(equipment);

    await expectStatus(customer.put(`/customer/wishlist/equipment/${equipment.slug}`), 201);
    await expectStatus(customer.put(`/customer/wishlist/equipment/${equipment.slug}`), 200);
    await expectStatus(customer.put(`/customer/wishlist/package/${pkg.slug}`), 201);

    const list = await expectStatus(customer.get('/customer/wishlist'), 200);
    expect(list.body.items).toHaveLength(2);
    expect(list.body.items[0]).toMatchObject({ kind: 'package', state: 'available' });
    expect(list.body.items[1].listing).toMatchObject({
      slug: equipment.slug,
      pricing: { dailyRate: 5000 },
      availability: { inStock: true, availableUnits: 2 },
    });
    // Public allowlist only: no ids, units, notes or vendor data.
    const text = JSON.stringify(list.body);
    for (const leak of ['internalNotes', 'assetCode', 'unitCounts', '"id":"' + equipment.id]) {
      expect(text).not.toContain(leak);
    }

    // Prices are never snapshotted: a vendor price change shows immediately.
    await expectStatus(
      vendor.patch(`/vendor/equipment/${equipment.id}`, {
        pricing: { dailyRate: 7000, hourlyRate: 800, securityDeposit: 20000 },
      }),
      200,
    );
    const after = await customer.get('/customer/wishlist');
    expect(after.body.items[1].listing.pricing.dailyRate).toBe(7000);

    await expectStatus(customer.delete(`/customer/wishlist/equipment/${equipment.slug}`), 204);
    await expectStatus(customer.delete(`/customer/wishlist/equipment/${equipment.slug}`), 204);
    expect((await customer.get('/customer/wishlist')).body.items).toHaveLength(1);
  });

  it('refuses unpublished listings and degrades gracefully when one is archived', async () => {
    const customer = await signedIn(app, 'customer');
    const { equipment } = await stockedEquipment(vendor);
    await expectStatus(customer.put(`/customer/wishlist/equipment/${equipment.slug}`), 201);
    await expectStatus(vendor.post(`/vendor/equipment/${equipment.id}/archive`), 200);

    const list = await customer.get('/customer/wishlist');
    expect(list.body.items[0]).toEqual({
      id: expect.any(String),
      kind: 'equipment',
      savedAt: expect.any(String),
      state: 'unavailable',
      name: equipment.name,
    });
    await expectStatus(customer.put(`/customer/wishlist/equipment/${equipment.slug}`), 404);
    await expectStatus(customer.put('/customer/wishlist/equipment/no-such-thing'), 404);
    await expectStatus(customer.put('/customer/wishlist/vendor/anything'), 422);

    // A removed entry is deleted by its id.
    await expectStatus(customer.delete(`/customer/wishlist/entries/${list.body.items[0].id}`), 204);
    expect((await customer.get('/customer/wishlist')).body.items).toEqual([]);
  });

  it('is private to its account and to customers', async () => {
    const alice = await signedIn(app, 'customer');
    const bob = await signedIn(app, 'customer');
    const { equipment } = await stockedEquipment(vendor);
    await expectStatus(alice.put(`/customer/wishlist/equipment/${equipment.slug}`), 201);
    const entryId = (await alice.get('/customer/wishlist')).body.items[0].id;

    expect((await bob.get('/customer/wishlist')).body.items).toEqual([]);
    // Bob cannot delete Alice's entry by guessing its id.
    await expectStatus(bob.delete(`/customer/wishlist/entries/${entryId}`), 204);
    expect((await alice.get('/customer/wishlist')).body.items).toHaveLength(1);

    await expectStatus(client(app).get('/customer/wishlist'), 401);
    await expectStatus(vendor.get('/customer/wishlist'), 403);
  });

  it('handles concurrent saves of the same listing as one entry', async () => {
    const customer = await signedIn(app, 'customer');
    const { equipment } = await stockedEquipment(vendor);
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        customer.put(`/customer/wishlist/equipment/${equipment.slug}`),
      ),
    );
    expect(results.every((r) => [200, 201].includes(r.status))).toBe(true);
    expect(await WishlistEntry.countDocuments({ target: equipment.id })).toBe(1);
  });

  it('imports the old device-only list only when asked, skipping unknown items', async () => {
    const customer = await signedIn(app, 'customer');
    const { equipment } = await stockedEquipment(vendor);
    const res = await expectStatus(
      customer.post('/customer/wishlist/import', {
        items: [
          { kind: 'equipment', slug: equipment.slug },
          { kind: 'equipment', slug: 'gone-forever' },
        ],
      }),
      200,
    );
    expect(res.body).toMatchObject({ added: 1, skipped: 1 });
    expect(res.body.items).toHaveLength(1);
  });
});

describe('recently viewed', () => {
  it('records views newest first, without duplicates, and only for published listings', async () => {
    const customer = await signedIn(app, 'customer');
    const { equipment: a } = await stockedEquipment(vendor);
    const { equipment: b } = await stockedEquipment(vendor);
    const pkg = await kit(a);

    await expectStatus(
      customer.post('/customer/recently-viewed', { kind: 'equipment', slug: a.slug }),
      204,
    );
    await expectStatus(
      customer.post('/customer/recently-viewed', { kind: 'package', slug: pkg.slug }),
      204,
    );
    await expectStatus(
      customer.post('/customer/recently-viewed', { kind: 'equipment', slug: b.slug }),
      204,
    );
    await expectStatus(
      customer.post('/customer/recently-viewed', { kind: 'equipment', slug: a.slug }),
      204,
    );

    const list = await expectStatus(customer.get('/customer/recently-viewed'), 200);
    expect(list.body.items.map((i) => i.listing.slug)).toEqual([a.slug, b.slug, pkg.slug]);
    expect(list.body).toMatchObject({ limit: 20, retentionDays: 90 });

    await expectStatus(vendor.post(`/vendor/equipment/${b.id}/archive`), 200);
    const filtered = await customer.get('/customer/recently-viewed');
    // b is archived; the package (built on a) stays.
    expect(filtered.body.items.map((i) => i.listing.slug)).toEqual([a.slug, pkg.slug]);
    await expectStatus(
      customer.post('/customer/recently-viewed', { kind: 'equipment', slug: b.slug }),
      404,
    );
  });

  it('keeps a bounded history', async () => {
    const customer = await signedIn(app, 'customer');
    const { equipment } = await stockedEquipment(vendor);
    const me = (await customer.get('/auth/me')).body.user.id;
    // 25 views of distinct (fake) targets, then one real view trims to 20.
    const base = Date.now() - 60_000;
    await RecentView.insertMany(
      Array.from({ length: 25 }, (_, i) => ({
        customer: me,
        kind: 'equipment',
        target: `65a${String(i).padStart(21, '0')}`,
        viewedAt: new Date(base + i),
      })),
    );
    await expectStatus(
      customer.post('/customer/recently-viewed', { kind: 'equipment', slug: equipment.slug }),
      204,
    );
    expect(await RecentView.countDocuments({ customer: me })).toBe(20);
  });

  it('merges guest history after sign-in without moving entries backwards', async () => {
    const customer = await signedIn(app, 'customer');
    const { equipment: a } = await stockedEquipment(vendor);
    const { equipment: b } = await stockedEquipment(vendor);
    await customer.post('/customer/recently-viewed', { kind: 'equipment', slug: a.slug });
    const res = await expectStatus(
      customer.post('/customer/recently-viewed/merge', {
        items: [
          {
            kind: 'equipment',
            slug: a.slug,
            viewedAt: new Date(Date.now() - 3_600_000).toISOString(),
          },
          {
            kind: 'equipment',
            slug: b.slug,
            viewedAt: new Date(Date.now() - 60_000).toISOString(),
          },
          { kind: 'equipment', slug: 'missing-item', viewedAt: new Date().toISOString() },
          // Far future timestamps are clamped; ancient ones ignored.
          { kind: 'equipment', slug: b.slug, viewedAt: '2099-01-01T00:00:00+00:00' },
          { kind: 'equipment', slug: a.slug, viewedAt: '2000-01-01T00:00:00+00:00' },
        ],
      }),
      200,
    );
    expect(res.body.merged).toBe(3);
    const list = await customer.get('/customer/recently-viewed');
    expect(list.body.items.map((i) => i.listing.slug)).toEqual([b.slug, a.slug]);
    expect(new Date(list.body.items[0].viewedAt).getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('is isolated per account and can be cleared', async () => {
    const alice = await signedIn(app, 'customer');
    const bob = await signedIn(app, 'customer');
    const { equipment } = await stockedEquipment(vendor);
    await alice.post('/customer/recently-viewed', { kind: 'equipment', slug: equipment.slug });
    expect((await bob.get('/customer/recently-viewed')).body.items).toEqual([]);
    await expectStatus(bob.delete('/customer/recently-viewed'), 204);
    expect((await alice.get('/customer/recently-viewed')).body.items).toHaveLength(1);
    await expectStatus(alice.delete('/customer/recently-viewed'), 204);
    expect((await alice.get('/customer/recently-viewed')).body.items).toEqual([]);
    await expectStatus(
      client(app).post('/customer/recently-viewed', { kind: 'equipment', slug: equipment.slug }),
      401,
    );
  });
});
