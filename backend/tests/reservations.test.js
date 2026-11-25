import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { expireStaleHolds } from '../src/modules/reservations/expiry.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { client, createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  at,
  book,
  expectNoDoubleBooking,
  insertReservation,
  iso,
  quote,
  selection,
  stockedEquipment,
} from './reservationHelpers.js';

let app;
let cleanup;
let vendor;
let customer;
let otherCustomer;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  customer = await signedIn(app, 'customer');
  otherCustomer = await signedIn(app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const item = (stock, quantity = 1) => ({ equipment: stock.equipment.slug, quantity });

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

describe('quotation (public)', () => {
  it('prices a selection and reports aggregate availability without signing in', async () => {
    const stock = await stockedEquipment(vendor, { units: 2 });
    const anonymous = client(app);
    const res = await expectStatus(
      quote(anonymous, selection({ items: [item(stock, 2)], startAt: at(0), endAt: at(26) })),
      200,
    );
    const { quote: q } = res.body;
    expect(q.billableHours).toBe(26);
    expect(q.lines).toEqual([
      expect.objectContaining({
        equipment: expect.objectContaining({ slug: stock.equipment.slug }),
        quantity: 2,
        available: true,
        pricing: expect.objectContaining({
          days: 1,
          hours: 2,
          unitCharge: 6600,
          rentalCharge: 13200,
          deposit: 40000,
        }),
      }),
    ]);
    expect(q.pricing).toEqual({
      currency: 'PKR',
      billableHours: 26,
      rentalSubtotal: 13200,
      depositTotal: 40000,
      totalPayable: 53200,
    });
    expect(q.availability).toEqual([
      {
        equipment: { slug: stock.equipment.slug, name: stock.equipment.name },
        requestedQuantity: 2,
        availableQuantity: 2,
        available: true,
      },
    ]);
    expect(q.quoteVersion).toMatch(/^[a-f0-9]{64}$/);
    const keys = collectKeys(res.body);
    for (const forbidden of ['units', 'assetCode', 'id', '_id', 'customer', 'reference']) {
      expect(keys.has(forbidden), forbidden).toBe(false);
    }
  });

  it('validates periods and selections', async () => {
    const stock = await stockedEquipment(vendor);
    const cases = [
      [{ startAt: iso(new Date(Date.now() - 3600_000)), endAt: iso(at(2)) }, 'startAt'],
      [{ startAt: iso(at(5)), endAt: iso(at(5)) }, 'endAt'],
      [{ startAt: iso(at(5)), endAt: iso(at(4)) }, 'endAt'],
      [{ startAt: iso(at(0)), endAt: iso(at(24 * 91)) }, 'endAt'],
      [{ startAt: '2027-01-01 10:00', endAt: iso(at(5)) }, 'startAt'],
      [{ startAt: '2027-01-01T10:00:00', endAt: iso(at(5)) }, 'startAt'], // no offset
    ];
    for (const [period, path] of cases) {
      const res = await quote(client(app), { ...period, items: [item(stock)] });
      expect(res.status, JSON.stringify(period)).toBe(422);
      expect(res.body.error.details[0].path).toBe(path);
    }

    for (const body of [
      selection({}),
      selection({ items: [item(stock), item(stock)] }),
      selection({ items: [{ ...item(stock), quantity: 0 }] }),
      selection({ items: [{ ...item(stock), quantity: 1.5 }] }),
      { ...selection({ items: [item(stock)] }), totalPayable: 1 },
    ]) {
      expect((await quote(client(app), body)).status, JSON.stringify(body)).toBe(422);
    }

    const unknown = await quote(
      client(app),
      selection({ items: [{ equipment: 'no-such-thing', quantity: 1 }] }),
    );
    expect(unknown.status).toBe(409);
    expect(unknown.body.error.details[0]).toMatchObject({
      path: 'items.0.equipment',
      message: 'Equipment not found',
    });
  });

  it('exposes aggregate availability and a month calendar only', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: at(0),
      endAt: at(48),
    });

    const busy = await expectStatus(
      client(app).get(
        `/catalog/equipment/${stock.equipment.slug}/availability?startAt=${encodeURIComponent(iso(at(1)))}&endAt=${encodeURIComponent(iso(at(2)))}`,
      ),
      200,
    );
    expect(busy.body.availability).toMatchObject({
      requestedQuantity: 1,
      availableQuantity: 0,
      available: false,
    });

    const month = iso(at(24)).slice(0, 7);
    const calendar = await expectStatus(
      client(app).get(`/catalog/equipment/${stock.equipment.slug}/calendar?month=${month}`),
      200,
    );
    expect(calendar.body.timeZone).toBe('Asia/Karachi');
    expect(calendar.body.days.length).toBeGreaterThanOrEqual(28);
    const keys = collectKeys(calendar.body);
    for (const forbidden of ['reference', 'customer', 'units', 'startAt'])
      expect(keys.has(forbidden)).toBe(false);
    expect(new Set(calendar.body.days.map((d) => d.status))).not.toContain(undefined);
  });
});

describe('submitting a reservation', () => {
  it('requires a signed-in customer, CSRF and an idempotency key', async () => {
    const stock = await stockedEquipment(vendor);
    const body = selection({ items: [item(stock)] });
    const { quoteVersion } = (await quote(client(app), body)).body.quote;
    const full = { ...body, quoteVersion };

    expect(
      (await client(app).post('/customer/reservations', full, { 'Idempotency-Key': randomUUID() }))
        .status,
    ).toBe(401);
    expect(
      (await vendor.post('/customer/reservations', full, { 'Idempotency-Key': randomUUID() }))
        .status,
    ).toBe(403);
    expect((await customer.agent.post('/api/v1/customer/reservations').send(full)).status).toBe(
      403,
    ); // no CSRF

    const noKey = await customer.post('/customer/reservations', full);
    expect(noKey.status).toBe(422);
    expect(noKey.body.error.details[0].path).toBe('Idempotency-Key');
    expect(await Reservation.countDocuments({ 'items.equipment': stock.equipment.id })).toBe(0);
  });

  it('creates a pending reservation with a 30-minute hold and price snapshots', async () => {
    const stock = await stockedEquipment(vendor, { units: 2 });
    const before = Date.now();
    const res = await expectStatus(
      book(customer, selection({ items: [item(stock, 2)], startAt: at(0), endAt: at(48) }), {
        notes: 'Need early pickup',
      }),
      201,
    );
    const { reservation } = res.body;
    expect(res.body.replayed).toBe(false);
    expect(reservation).toMatchObject({
      reference: expect.stringMatching(/^RF-[A-Z0-9]{6}$/),
      status: 'pending_confirmation',
      customerNotes: 'Need early pickup',
      canCancel: true,
      pricing: { rentalSubtotal: 20000, depositTotal: 40000, totalPayable: 60000 },
    });
    const holdMs = new Date(reservation.holdExpiresAt).getTime() - before;
    expect(holdMs).toBeGreaterThan(29 * 60_000);
    expect(holdMs).toBeLessThan(31 * 60_000);
    expect(reservation.statusHistory).toEqual([
      expect.objectContaining({ from: null, to: 'pending_confirmation', by: 'customer' }),
    ]);
    const keys = collectKeys(res.body);
    for (const forbidden of ['units', 'unitAssetCodes', 'vendorNotes', 'allocatedUnits', 'actor']) {
      expect(keys.has(forbidden), forbidden).toBe(false);
    }

    const stored = await Reservation.findOne({ reference: reservation.reference });
    expect(stored.allocatedUnits.map(String).sort()).toEqual(stock.units.map((u) => u.id).sort());
    expect(stored.items[0].pricing.dailyRate).toBe(5000);
  });

  it('never trusts client-supplied customer, status, units or totals', async () => {
    const stock = await stockedEquipment(vendor);
    const body = selection({ items: [item(stock)] });
    const { quoteVersion } = (await quote(customer, body)).body.quote;
    for (const extra of [
      { status: 'confirmed' },
      { customer: '64b000000000000000000001' },
      { allocatedUnits: [stock.units[0].id] },
      { pricing: { totalPayable: 1 } },
      { holdExpiresAt: iso(at(1000)) },
    ]) {
      const res = await customer.post(
        '/customer/reservations',
        { ...body, quoteVersion, ...extra },
        { 'Idempotency-Key': randomUUID() },
      );
      expect(res.status, JSON.stringify(extra)).toBe(422);
    }
    const forged = await customer.post(
      '/customer/reservations',
      { ...body, quoteVersion: 'a'.repeat(64) },
      { 'Idempotency-Key': randomUUID() },
    );
    expect(forged.status).toBe(409);
    expect(forged.body.error.code).toBe('QUOTE_CHANGED');
  });

  it('requires a fresh review when prices change after the quotation', async () => {
    const stock = await stockedEquipment(vendor);
    const body = selection({ items: [item(stock)], startAt: at(0), endAt: at(24) });
    const first = (await quote(customer, body)).body.quote;
    await expectStatus(
      vendor.patch(`/vendor/equipment/${stock.equipment.id}`, { pricing: { dailyRate: 9000 } }),
      200,
    );

    const res = await customer.post(
      '/customer/reservations',
      { ...body, quoteVersion: first.quoteVersion },
      { 'Idempotency-Key': randomUUID() },
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('QUOTE_CHANGED');
    expect(res.body.error.details.quote.pricing.rentalSubtotal).toBe(9000);
    expect(res.body.error.details.quote.quoteVersion).not.toBe(first.quoteVersion);
    expect(await Reservation.countDocuments({ 'items.equipment': stock.equipment.id })).toBe(0);
  });

  it('keeps historical prices after the equipment price changes', async () => {
    const stock = await stockedEquipment(vendor);
    const booked = (await expectStatus(book(customer, selection({ items: [item(stock)] })), 201))
      .body.reservation;
    await expectStatus(
      vendor.patch(`/vendor/equipment/${stock.equipment.id}`, {
        name: 'Renamed Body',
        pricing: { dailyRate: 12000 },
      }),
      200,
    );

    const again = await customer.get(`/customer/reservations/${booked.reference}`);
    expect(again.body.reservation.items[0].pricing.dailyRate).toBe(5000);
    expect(again.body.reservation.items[0].equipment.name).toBe(stock.equipment.name);
    expect(again.body.reservation.pricing.totalPayable).toBe(booked.pricing.totalPayable);
  });

  it('reports insufficient availability without creating anything', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    await expectStatus(
      book(customer, selection({ items: [item(stock)], startAt: at(0), endAt: at(10) })),
      201,
    );
    const res = await book(
      otherCustomer,
      selection({ items: [item(stock)], startAt: at(5), endAt: at(15) }),
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INSUFFICIENT_AVAILABILITY');
    expect(res.body.error.details[0]).toMatchObject({
      equipment: stock.equipment.slug,
      requested: 1,
      available: 0,
    });

    // Phase 5: back-to-back is refused because of the 60-minute turnaround
    // buffer; leaving the full buffer free is fine.
    await expectStatus(
      book(otherCustomer, selection({ items: [item(stock)], startAt: at(10), endAt: at(15) })),
      409,
    );
    await expectStatus(
      book(otherCustomer, selection({ items: [item(stock)], startAt: at(11), endAt: at(15) })),
      201,
    );
    await expectNoDoubleBooking();
  });
});

describe('idempotency', () => {
  it('replays the same reservation for a repeated key', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const body = selection({ items: [item(stock)] });
    const key = randomUUID();
    const first = await expectStatus(book(customer, body, { key }), 201);
    const second = await expectStatus(book(customer, body, { key }), 200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.reservation.reference).toBe(first.body.reservation.reference);
    expect(await Reservation.countDocuments({ 'items.equipment': stock.equipment.id })).toBe(1);
  });

  it('rejects a key reused for a different request', async () => {
    const stock = await stockedEquipment(vendor, { units: 2 });
    const key = randomUUID();
    await expectStatus(book(customer, selection({ items: [item(stock)] }), { key }), 201);
    const res = await book(customer, selection({ items: [item(stock, 2)] }), { key });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('scopes keys to the customer', async () => {
    const stock = await stockedEquipment(vendor, { units: 2 });
    const key = randomUUID();
    const body = selection({ items: [item(stock)] });
    const mine = await expectStatus(book(customer, body, { key }), 201);
    const theirs = await expectStatus(book(otherCustomer, body, { key }), 201);
    expect(theirs.body.reservation.reference).not.toBe(mine.body.reservation.reference);
  });

  it('collapses simultaneous double submissions into one reservation', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const body = selection({ items: [item(stock)] });
    const { quoteVersion } = (await quote(customer, body)).body.quote;
    const key = randomUUID();
    const responses = await Promise.all(
      Array.from({ length: 5 }, () =>
        customer.post(
          '/customer/reservations',
          { ...body, quoteVersion },
          { 'Idempotency-Key': key },
        ),
      ),
    );
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.every((s) => s === 201 || s === 200)).toBe(true);
    expect(new Set(responses.map((r) => r.body.reservation.reference)).size).toBe(1);
    expect(await Reservation.countDocuments({ 'items.equipment': stock.equipment.id })).toBe(1);
  });
});

describe('ownership', () => {
  it('lets customers see and cancel only their own reservations', async () => {
    const stock = await stockedEquipment(vendor);
    const { reference } = (
      await expectStatus(book(customer, selection({ items: [item(stock)] })), 201)
    ).body.reservation;

    expect((await customer.get(`/customer/reservations/${reference}`)).status).toBe(200);
    const peek = await otherCustomer.get(`/customer/reservations/${reference}`);
    expect(peek.status).toBe(404);
    expect(
      (await otherCustomer.post(`/customer/reservations/${reference}/cancel`, {})).status,
    ).toBe(404);
    const theirList = await otherCustomer.get('/customer/reservations?limit=50');
    expect(theirList.body.items.map((r) => r.reference)).not.toContain(reference);
    expect((await client(app).get(`/customer/reservations/${reference}`)).status).toBe(401);
    expect((await vendor.get(`/customer/reservations/${reference}`)).status).toBe(403);
    expect((await customer.get('/customer/reservations/not-a-ref')).status).toBe(422);
  });
});

describe('status transitions', () => {
  async function pending(units = 1) {
    const stock = await stockedEquipment(vendor, { units });
    const { reservation } = (
      await expectStatus(book(customer, selection({ items: [item(stock)] })), 201)
    ).body;
    const stored = await Reservation.findOne({ reference: reservation.reference });
    return { stock, reference: reservation.reference, id: String(stored._id) };
  }

  it('lets the vendor confirm; customers cannot', async () => {
    const { reference, id } = await pending();
    expect((await customer.post(`/vendor/reservations/${id}/confirm`, {})).status).toBe(403);

    const confirmed = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/confirm`, { note: 'Looks good' }),
      200,
    );
    expect(confirmed.body.reservation).toMatchObject({ status: 'confirmed', holdExpiresAt: null });
    expect(confirmed.body.reservation.statusHistory.at(-1)).toMatchObject({
      from: 'pending_confirmation',
      to: 'confirmed',
      actorType: 'vendor',
      actor: expect.stringMatching(/^[a-f0-9]{24}$/),
      reason: 'Looks good',
    });
    const mine = await customer.get(`/customer/reservations/${reference}`);
    expect(mine.body.reservation.status).toBe('confirmed');
  });

  it('rejects with a reason and releases the units', async () => {
    const { stock, id } = await pending();
    expect((await vendor.post(`/vendor/reservations/${id}/reject`, {})).status).toBe(422);
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/reject`, { reason: 'Unit booked offline' }),
      200,
    );
    const again = await quote(customer, selection({ items: [item(stock)] }));
    expect(again.body.quote.available).toBe(true);
  });

  it('lets customers cancel before the start and restores availability', async () => {
    const { stock, reference } = await pending();
    expect(
      (await quote(otherCustomer, selection({ items: [item(stock)] }))).body.quote.available,
    ).toBe(false);
    const res = await expectStatus(
      customer.post(`/customer/reservations/${reference}/cancel`, { reason: 'Plans changed' }),
      200,
    );
    expect(res.body.reservation).toMatchObject({
      status: 'cancelled',
      canCancel: false,
      statusReason: 'Plans changed',
    });
    expect(
      (await quote(otherCustomer, selection({ items: [item(stock)] }))).body.quote.available,
    ).toBe(true);
  });

  it('closes customer cancellation once the rental has started', async () => {
    const stock = await stockedEquipment(vendor);
    const me = await Reservation.findOne({ 'customerSnapshot.email': /customer/ }).lean();
    const started = await insertReservation({
      units: stock.units,
      equipment: stock.equipment,
      startAt: new Date(Date.now() - 3600_000),
      endAt: at(5),
      customer: me?.customer,
    });
    const res = await customer.post(`/customer/reservations/${started.reference}/cancel`, {});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CANCELLATION_WINDOW_CLOSED');
  });

  it('lets the vendor cancel a confirmed reservation with a reason', async () => {
    const { id } = await pending();
    await expectStatus(vendor.post(`/vendor/reservations/${id}/confirm`, {}), 200);
    expect((await vendor.post(`/vendor/reservations/${id}/cancel`, { reason: '' })).status).toBe(
      422,
    );
    const res = await expectStatus(
      vendor.post(`/vendor/reservations/${id}/cancel`, { reason: 'Customer called' }),
      200,
    );
    expect(res.body.reservation.status).toBe('cancelled');
  });

  it('never reopens terminal reservations', async () => {
    const { id } = await pending();
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/reject`, { reason: 'Not available' }),
      200,
    );
    for (const action of ['confirm', 'reject', 'cancel']) {
      const body = action === 'confirm' ? {} : { reason: 'again' };
      const res = await vendor.post(`/vendor/reservations/${id}/${action}`, body);
      expect(res.status, action).toBe(409);
      expect(res.body.error.code).toBe('INVALID_STATUS_TRANSITION');
    }
    const confirmed = await pending();
    await expectStatus(vendor.post(`/vendor/reservations/${confirmed.id}/confirm`, {}), 200);
    expect(
      (await vendor.post(`/vendor/reservations/${confirmed.id}/reject`, { reason: 'late' })).status,
    ).toBe(409);
  });

  it('records every change in the status history', async () => {
    const { id } = await pending();
    await vendor.post(`/vendor/reservations/${id}/confirm`, {});
    await vendor.post(`/vendor/reservations/${id}/cancel`, { reason: 'Storm warning' });
    const res = await vendor.get(`/vendor/reservations/${id}`);
    expect(res.body.reservation.statusHistory.map((h) => [h.from, h.to, h.actorType])).toEqual([
      [null, 'pending_confirmation', 'customer'],
      ['pending_confirmation', 'confirmed', 'vendor'],
      ['confirmed', 'cancelled', 'vendor'],
    ]);
  });
});

describe('pending hold expiry', () => {
  it('cannot be confirmed after the hold, and the sweep records it once', async () => {
    const stock = await stockedEquipment(vendor);
    const { reservation } = (
      await expectStatus(book(customer, selection({ items: [item(stock)] })), 201)
    ).body;
    await Reservation.updateOne(
      { reference: reservation.reference },
      { holdExpiresAt: new Date(Date.now() - 1000) },
    );
    const stored = await Reservation.findOne({ reference: reservation.reference });

    // Effective status is expired before any cleanup runs.
    expect(
      (await customer.get(`/customer/reservations/${reservation.reference}`)).body.reservation
        .status,
    ).toBe('expired');
    const confirm = await vendor.post(`/vendor/reservations/${stored._id}/confirm`, {});
    expect(confirm.status).toBe(409);
    expect(confirm.body.error.code).toBe('HOLD_EXPIRED');
    expect(
      (await quote(otherCustomer, selection({ items: [item(stock)] }))).body.quote.available,
    ).toBe(true);

    expect(await expireStaleHolds()).toBeGreaterThanOrEqual(1);
    expect(await expireStaleHolds()).toBe(0); // idempotent
    const after = await Reservation.findById(stored._id);
    expect(after.status).toBe('expired');
    expect(after.statusHistory.at(-1)).toMatchObject({
      from: 'pending_confirmation',
      to: 'expired',
      actorType: 'system',
    });
  });
});

describe('vendor views', () => {
  it('shows units, customer details and private notes to vendors only', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    const { reference } = (
      await expectStatus(book(customer, selection({ items: [item(stock)] })), 201)
    ).body.reservation;
    const id = String((await Reservation.findOne({ reference }))._id);

    await expectStatus(
      vendor.patch(`/vendor/reservations/${id}/notes`, {
        vendorNotes: 'VIP, double-check batteries',
      }),
      200,
    );
    const detail = (await vendor.get(`/vendor/reservations/${id}`)).body.reservation;
    expect(detail.customer).toMatchObject({
      fullName: 'Test customer',
      email: expect.stringContaining('@example.test'),
    });
    expect(detail.items[0].units).toEqual([
      { id: stock.units[0].id, assetCode: stock.units[0].assetCode },
    ]);
    expect(detail.vendorNotes).toBe('VIP, double-check batteries');
    expect(detail.allowedActions).toMatchObject({
      confirm: true,
      reject: true,
      cancel: true,
      // Phase 5 lifecycle actions are not available before confirmation.
      startPreparation: false,
      checkout: false,
      recordReturn: false,
      complete: false,
    });

    const customerView = JSON.stringify(
      (await customer.get(`/customer/reservations/${reference}`)).body,
    );
    expect(customerView).not.toContain('VIP');
    expect(customerView).not.toContain(stock.units[0].assetCode);
    expect((await customer.get(`/vendor/reservations/${id}`)).status).toBe(403);
  });

  it('filters, searches and paginates on the server', async () => {
    const stock = await stockedEquipment(vendor, { units: 3 });
    const refs = [];
    for (const [start, end] of [
      [300, 302],
      [348, 350],
      [396, 398],
    ]) {
      refs.push(
        (
          await expectStatus(
            book(customer, selection({ items: [item(stock)], startAt: at(start), endAt: at(end) })),
            201,
          )
        ).body.reservation.reference,
      );
    }
    const firstId = String((await Reservation.findOne({ reference: refs[0] }))._id);
    await vendor.post(`/vendor/reservations/${firstId}/confirm`, {});

    const byRef = await vendor.get(`/vendor/reservations?search=${refs[1]}`);
    expect(byRef.body.items.map((r) => r.reference)).toEqual([refs[1]]);

    const confirmed = await vendor.get('/vendor/reservations?status=confirmed&limit=100');
    expect(confirmed.body.items.map((r) => r.reference)).toContain(refs[0]);
    expect(confirmed.body.items.every((r) => r.status === 'confirmed')).toBe(true);

    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(at(349));
    const dated = await vendor.get(`/vendor/reservations?from=${day}&to=${day}&limit=100`);
    expect(dated.body.items.map((r) => r.reference)).toContain(refs[1]);
    expect(dated.body.items.map((r) => r.reference)).not.toContain(refs[2]);

    const paged = await vendor.get('/vendor/reservations?limit=1&page=2');
    expect(paged.body.pagination).toMatchObject({ page: 2, limit: 1 });
    expect(paged.body.items).toHaveLength(1);

    for (const bad of ['status=bogus', 'from=2027-13-40', 'limit=0', 'page=-1']) {
      expect((await vendor.get(`/vendor/reservations?${bad}`)).status, bad).toBe(422);
    }

    const summary = await expectStatus(vendor.get('/vendor/reservations/summary'), 200);
    expect(summary.body).toMatchObject({
      pending: expect.any(Number),
      upcomingConfirmed: expect.any(Number),
      startingToday: expect.any(Number),
    });
  });

  it('returns a unit schedule for the calendar', async () => {
    const stock = await stockedEquipment(vendor, { units: 2 });
    const { reference } = (
      await expectStatus(
        book(customer, selection({ items: [item(stock)], startAt: at(0), endAt: at(30) })),
        201,
      )
    ).body.reservation;
    const from = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(at(0));
    const res = await expectStatus(
      vendor.get(`/vendor/calendar?equipment=${stock.equipment.id}&from=${from}&days=7`),
      200,
    );
    expect(res.body.units).toHaveLength(2);
    const booked = res.body.units.find((u) => u.bookings.length > 0);
    expect(booked.bookings[0]).toMatchObject({ reference, status: 'pending_confirmation' });
    expect(
      (await customer.get(`/vendor/calendar?equipment=${stock.equipment.id}&from=${from}`)).status,
    ).toBe(403);
    expect(
      (await vendor.get(`/vendor/calendar?equipment=${stock.equipment.id}&from=${from}&days=100`))
        .status,
    ).toBe(422);
  });
});

describe('cached counts are not used for allocation', () => {
  it('allocates from real units even when unitCounts is wrong', async () => {
    const stock = await stockedEquipment(vendor, { units: 1 });
    await EquipmentUnit.updateOne({ _id: stock.units[0].id }, { status: 'maintenance' });
    const res = await book(customer, selection({ items: [item(stock)] }));
    expect(res.status).toBe(409);
  });
});
