/**
 * AI tools against the REAL services: every tool must agree with the normal
 * API (catalogue, quotation, availability, finance, extension quotes,
 * waitlist), enforce ownership and expose only allowlisted fields.
 */
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeTool } from '../src/modules/ai/tools.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus } from './inventoryHelpers.js';
import { checkedOutRental } from './lifecycleHelpers.js';
import { at, book, iso, selection } from './reservationHelpers.js';
import { createAiApp, seedCatalog, signInAs, toolContext } from './aiHelpers.js';

let ctx;
let vendor;
let alice;
let bob;
let catalog;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAiApp();
  vendor = await signInAs(ctx.app, 'vendor');
  alice = await signInAs(ctx.app, 'customer', 'Alice Customer');
  bob = await signInAs(ctx.app, 'customer', 'Bob Customer');
  catalog = await seedCatalog(vendor.api);
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

const run = (name, args, user = alice.user) =>
  executeTool({ name, args }, toolContext(ctx.app, user, ctx.env));
const FORBIDDEN_FIELDS =
  /assetCode|internalNotes|vendorNotes|passwordHash|"units"|allocatedUnits|@example\.test/;

describe('catalogue tools', () => {
  it('searchEquipment returns real active items with allowlisted fields, within budget', async () => {
    const res = await run('searchEquipment', { query: 'mirrorless camera' });
    expect(res.ok).toBe(true);
    const slugs = res.data.results.map((r) => r.equipment);
    expect(slugs).toEqual(
      expect.arrayContaining([catalog.items.camera.slug, catalog.items.budgetCamera.slug]),
    );
    expect(res.data.notice).toMatch(/DATA/);
    const camera = res.data.results.find((r) => r.equipment === catalog.items.camera.slug);
    expect(camera).toMatchObject({
      name: catalog.items.camera.name,
      pricing: { dailyRate: 6500, securityDeposit: 50000, currency: 'PKR' },
      includedAccessories: ['Battery', 'Charger', 'Strap'],
      inStockNow: true,
    });
    expect(JSON.stringify(res)).not.toMatch(FORBIDDEN_FIELDS);

    const cheap = await run('searchEquipment', {
      maxDailyRate: 4000,
      query: 'camera',
    });
    const cheapSlugs = cheap.data.results.map((r) => r.equipment);
    expect(cheapSlugs).toContain(catalog.items.budgetCamera.slug);
    expect(cheapSlugs).not.toContain(catalog.items.camera.slug);
    expect(cheap.data.results.every((r) => r.pricing.dailyRate <= 4000)).toBe(true);
  });

  it('never returns archived equipment', async () => {
    const archived = await expectStatus(
      vendor.api.post('/vendor/equipment', {
        name: `Archived Zebracam ${catalog.tag}`,
        category: catalog.categories.cameras.id,
        pricing: { dailyRate: 100, securityDeposit: 0 },
      }),
      201,
    );
    await expectStatus(
      vendor.api.post(`/vendor/equipment/${archived.body.equipment.id}/archive`, {}),
      200,
    );
    const res = await run('searchEquipment', { query: 'zebracam' });
    expect(res.data.results).toEqual([]);
    const details = await run('getEquipmentDetails', { equipment: archived.body.equipment.slug });
    expect(details).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('getEquipmentDetails and listCategories use public data', async () => {
    const res = await run('getEquipmentDetails', { equipment: catalog.items.microphone.slug });
    expect(res.data.equipment).toMatchObject({
      equipment: catalog.items.microphone.slug,
      specifications: [{ key: 'Range', value: '200 m' }],
    });
    const categories = await run('listCategories', {});
    expect(categories.data.categories.map((c) => c.slug)).toContain(catalog.categories.audio.slug);
  });

  it('checkAvailability and calculateQuote match the public quotation API exactly', async () => {
    const body = selection({
      items: [
        { equipment: catalog.items.camera.slug, quantity: 1 },
        { equipment: catalog.items.tripod.slug, quantity: 1 },
      ],
      startAt: at(10),
      endAt: at(40),
    });
    const api = await expectStatus(alice.api.post('/catalog/quotes', body), 200);
    const quote = await run('calculateQuote', body);
    expect(quote.ok).toBe(true);
    expect(quote.data.quote.totals).toEqual({
      currency: 'PKR',
      rentalSubtotal: api.body.quote.pricing.rentalSubtotal,
      depositTotal: api.body.quote.pricing.depositTotal,
      totalPayable: api.body.quote.pricing.totalPayable,
    });
    expect(quote.data.quote.quoteVersion).toBe(api.body.quote.quoteVersion);

    // Book the only camera unit: availability for the same period turns false.
    await expectStatus(
      book(
        bob.api,
        selection({
          items: [{ equipment: catalog.items.camera.slug, quantity: 1 }],
          startAt: at(10),
          endAt: at(40),
        }),
      ),
      201,
    );
    const availability = await run('checkAvailability', {
      items: [{ equipment: catalog.items.camera.slug, quantity: 1 }],
      startAt: iso(at(10)),
      endAt: iso(at(40)),
    });
    expect(availability.data).toMatchObject({
      allAvailable: false,
      items: [{ available: false, availableQuantity: 0 }],
    });
    expect(JSON.stringify(availability)).not.toMatch(/RF-|Bob/); // no other customers' bookings

    const past = await run('checkAvailability', {
      items: [{ equipment: catalog.items.camera.slug, quantity: 1 }],
      startAt: new Date(Date.now() - 3_600_000).toISOString(),
      endAt: iso(at(1)),
    });
    expect(past).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });

  it('searchPackages returns active vendor packages', async () => {
    await expectStatus(
      vendor.api.post('/vendor/packages', {
        name: `Interview Kit ${catalog.tag}`,
        description: 'Camera and microphone for interviews.',
        components: [
          { equipment: catalog.items.budgetCamera.id, quantity: 1 },
          { equipment: catalog.items.microphone.id, quantity: 1 },
        ],
      }),
      201,
    );
    const res = await run('searchPackages', { query: 'interview' });
    const pkg = res.data.packages.find((p) => p.name.includes(catalog.tag));
    expect(pkg).toMatchObject({ indicativeDailyRateTotal: 5000, securityDepositTotal: 30000 });
  });
});

describe('customer tools: ownership and authoritative data', () => {
  let rental;
  beforeAll(async () => {
    rental = await checkedOutRental(vendor.api, alice.api, { hoursLeft: 20 });
  });

  it("getMyReservations returns only the signed-in customer's reservations", async () => {
    const mine = await run('getMyReservations', {});
    expect(mine.data.reservations.map((r) => r.reference)).toContain(rental.reservation.reference);
    const theirs = await run('getMyReservations', {}, bob.user);
    expect(theirs.data.reservations.map((r) => r.reference)).not.toContain(
      rental.reservation.reference,
    );
  });

  it("getMyRentalDetails matches the charges API and hides other customers' rentals", async () => {
    const ref = rental.reservation.reference;
    const res = await run('getMyRentalDetails', { reference: ref });
    const api = await expectStatus(alice.api.get(`/customer/reservations/${ref}/charges`), 200);
    expect(res.data).toMatchObject({
      reference: ref,
      status: 'active',
      balance: api.body.summary.balance,
      deposit: api.body.summary.deposit,
      charges: api.body.summary.charges,
      permittedActions: { requestExtension: true },
    });
    expect(JSON.stringify(res)).not.toMatch(FORBIDDEN_FIELDS);
    const other = await run('getMyRentalDetails', { reference: ref }, bob.user);
    expect(other).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
  });

  it('getExtensionQuote quotes like the API and changes nothing', async () => {
    const ref = rental.reservation.reference;
    const before = await Reservation.findOne({ reference: ref }).lean();
    const endAt = new Date(before.endAt.getTime() + 5 * 3_600_000).toISOString();
    const res = await run('getExtensionQuote', { reference: ref, endAt });
    const api = await expectStatus(
      alice.api.post(`/customer/reservations/${ref}/extension-quote`, { endAt }),
      200,
    );
    expect(res.data.totalCharge).toBe(api.body.quote.totalCharge);
    expect(res.data.note).toMatch(/quotation only/);
    const after = await Reservation.findOne({ reference: ref }).lean();
    expect(after.endAt.getTime()).toBe(before.endAt.getTime());
    expect(after.extensions).toHaveLength(0);
    expect(await run('getExtensionQuote', { reference: ref, endAt }, bob.user)).toMatchObject({
      ok: false,
      error: { code: 'NOT_FOUND' },
    });
  });

  it('getMyWaitlist returns only own entries; getRentalPolicies returns the settings in force', async () => {
    await expectStatus(
      bob.api.post(
        '/customer/waitlist',
        selection({
          items: [{ equipment: catalog.items.camera.slug, quantity: 1 }],
          startAt: at(10),
          endAt: at(40),
        }),
      ),
      201,
    );
    expect((await run('getMyWaitlist', {}, bob.user)).data.entries).toHaveLength(1);
    expect((await run('getMyWaitlist', {})).data.entries).toHaveLength(0);
    const policies = await run('getRentalPolicies', {});
    expect(policies.data).toMatchObject({
      lateFee: { graceMinutes: 30, hourlyFeePerUnit: 100 },
      turnaroundMinutes: 60,
    });
  });
});

describe('tool authorization and validation (independent of the model)', () => {
  it('refuses unknown tools, smuggled fields and invalid identifiers', async () => {
    expect(await run('createReservation', { items: [] })).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_TOOL' },
    });
    expect(await run('getMyReservations', { customer: String(bob.user._id) })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENTS' },
    });
    expect(await run('getMyRentalDetails', { reference: { $ne: null } })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENTS' },
    });
    expect(await run('searchEquipment', { query: 'x', limit: 500 })).toMatchObject({ ok: false });
    expect(
      await run('calculateQuote', {
        items: [{ equipment: 'x', quantity: 1, price: 1 }],
        startAt: iso(at(1)),
        endAt: iso(at(2)),
      }),
    ).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENTS' },
    });
  });

  it('customer-only tools refuse non-customers', async () => {
    const res = await run('getMyReservations', {}, vendor.user);
    expect(res).toMatchObject({ ok: false, error: { code: 'FORBIDDEN' } });
    const fake = { _id: new mongoose.Types.ObjectId(), role: 'vendor' };
    expect(await run('getMyWaitlist', {}, fake)).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
  });
});
