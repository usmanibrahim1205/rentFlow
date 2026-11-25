/**
 * Deterministic vendor analytics (Phase 8). Records are inserted with exact
 * timestamps (raw inserts; the ledger's append-only hooks stay intact) so
 * period boundaries, money flows and interval arithmetic can be checked to the
 * rupee and the hour. Period under test: October 2026 in Pakistan time.
 */
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  demandAnalytics,
  financialAnalytics,
  mergeIntervals,
  rentalAnalytics,
  utilizationAnalytics,
} from '../src/modules/analytics/analytics.service.js';
import { change, percent, resolvePeriod, PeriodError } from '../src/modules/analytics/period.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createAiApp, signInAs } from './aiHelpers.js';
import { expectStatus } from './inventoryHelpers.js';

const oid = () => new mongoose.Types.ObjectId();
const pkt = (s) => new Date(`${s}+05:00`); // Karachi wall time → instant
const HOUR = 3_600_000;
const db = () => mongoose.connection.db;
const OCT = resolvePeriod({ preset: 'custom', from: '2026-10-01', to: '2026-10-31' });

let ctx;
let vendor;
let customer;
const ids = {};

async function ledger(reservation, type, amount, at) {
  await db()
    .collection('ledgerentries')
    .insertOne({
      reservation,
      type,
      amount,
      method: type === 'rental_payment' ? 'cash' : null,
      reference: '',
      reason: '',
      actorType: 'vendor',
      actor: null,
      idempotencyKey: `t-${oid()}`,
      createdAt: at,
    });
}

function reservation(over = {}) {
  return {
    _id: oid(),
    reference: `RF-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
    customer: over.customer ?? oid(),
    customerSnapshot: { fullName: 'Analytics Customer', email: 'a@example.test' },
    status: 'completed',
    startAt: pkt('2026-10-05T10:00:00'),
    endAt: pkt('2026-10-07T10:00:00'),
    items: [
      {
        equipment: ids.eq1,
        equipmentName: 'Analytics Camera',
        equipmentSlug: 'analytics-camera',
        quantity: 1,
        units: [],
        unitAssetCodes: [],
        pricing: {},
      },
    ],
    allocatedUnits: [],
    allocations: [],
    statusHistory: [],
    extensions: [],
    attention: [],
    pricing: { billableHours: 48, rentalSubtotal: 10000, depositTotal: 20000, totalPayable: 30000 },
    createdAt: pkt('2026-10-02T09:00:00'),
    updatedAt: new Date(),
    ...over,
  };
}

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAiApp();
  vendor = await signInAs(ctx.app, 'vendor');
  customer = await signInAs(ctx.app, 'customer');

  ids.cat = oid();
  ids.eq1 = oid();
  ids.eq2 = oid();
  await db().collection('categories').insertOne({
    _id: ids.cat,
    name: 'Analytics Cameras',
    slug: 'analytics-cameras',
    status: 'active',
    description: '',
  });
  await db()
    .collection('equipment')
    .insertMany([
      {
        _id: ids.eq1,
        name: 'Analytics Camera',
        slug: 'analytics-camera',
        category: ids.cat,
        status: 'active',
        pricing: { dailyRate: 5000, securityDeposit: 20000 },
      },
      {
        _id: ids.eq2,
        name: 'Analytics Light',
        slug: 'analytics-light',
        category: ids.cat,
        status: 'active',
        pricing: { dailyRate: 1000, securityDeposit: 5000 },
      },
    ]);
  ids.u1 = oid(); // in service all October
  ids.u2 = oid(); // added mid-period (16 Oct)
  ids.u3 = oid(); // retired 11 Oct
  ids.u4 = oid(); // light, never rented
  await db()
    .collection('equipmentunits')
    .insertMany([
      {
        _id: ids.u1,
        equipment: ids.eq1,
        assetCode: 'AN-1',
        status: 'available',
        createdAt: pkt('2026-09-01T00:00:00'),
        retiredAt: null,
      },
      {
        _id: ids.u2,
        equipment: ids.eq1,
        assetCode: 'AN-2',
        status: 'available',
        createdAt: pkt('2026-10-16T00:00:00'),
        retiredAt: null,
      },
      {
        _id: ids.u3,
        equipment: ids.eq1,
        assetCode: 'AN-3',
        status: 'retired',
        createdAt: pkt('2026-09-01T00:00:00'),
        retiredAt: pkt('2026-10-11T00:00:00'),
      },
      {
        _id: ids.u4,
        equipment: ids.eq2,
        assetCode: 'AN-4',
        status: 'available',
        createdAt: pkt('2026-09-01T00:00:00'),
        retiredAt: null,
      },
    ]);

  const repeatCustomer = oid();
  // A: created 2 Oct, confirmed, checked out 5 Oct (U1, 48 h), extended, completed 10 Oct.
  const a = reservation({
    customer: repeatCustomer,
    allocations: [
      {
        _id: oid(),
        unit: ids.u1,
        equipment: ids.eq1,
        itemIndex: 0,
        state: 'inspected',
        checkedOutAt: pkt('2026-10-05T10:00:00'),
        returnedAt: pkt('2026-10-07T10:00:00'),
      },
    ],
    statusHistory: [
      {
        from: null,
        to: 'pending_confirmation',
        at: pkt('2026-10-02T09:00:00'),
        actorType: 'customer',
      },
      {
        from: 'pending_confirmation',
        to: 'confirmed',
        at: pkt('2026-10-02T12:00:00'),
        actorType: 'vendor',
      },
    ],
    checkout: { at: pkt('2026-10-05T10:00:00') },
    extensions: [
      {
        _id: oid(),
        fromEndAt: pkt('2026-10-06T10:00:00'),
        toEndAt: pkt('2026-10-07T10:00:00'),
        totalCharge: 2000,
        at: pkt('2026-10-06T08:00:00'),
        actorType: 'customer',
      },
    ],
    completion: { at: pkt('2026-10-10T12:00:00'), financialStatus: 'outstanding' },
  });
  // A second booking of U1 overlapping A's interval (6–8 Oct): overlap must not double count.
  const overlap = reservation({
    status: 'completed',
    createdAt: pkt('2026-09-20T10:00:00'),
    allocations: [
      {
        _id: oid(),
        unit: ids.u1,
        equipment: ids.eq1,
        itemIndex: 0,
        state: 'inspected',
        checkedOutAt: pkt('2026-10-06T10:00:00'),
        returnedAt: pkt('2026-10-08T10:00:00'),
      },
    ],
    statusHistory: [],
  });
  // B: created 3 Oct, cancelled 4 Oct by the customer (no money).
  const b = reservation({
    status: 'cancelled',
    createdAt: pkt('2026-10-03T09:00:00'),
    statusHistory: [
      {
        from: 'pending_confirmation',
        to: 'confirmed',
        at: pkt('2026-10-03T10:00:00'),
        actorType: 'vendor',
      },
      { from: 'confirmed', to: 'cancelled', at: pkt('2026-10-04T10:00:00'), actorType: 'customer' },
    ],
  });
  // D: created 4 Oct, rejected; plus a missed pickup flag on 4 Oct.
  const d = reservation({
    customer: repeatCustomer,
    status: 'rejected',
    createdAt: pkt('2026-10-04T09:00:00'),
    statusHistory: [
      {
        from: 'pending_confirmation',
        to: 'rejected',
        at: pkt('2026-10-04T11:00:00'),
        actorType: 'vendor',
      },
    ],
    attention: [
      {
        _id: oid(),
        type: 'missed_pickup',
        message: 'x',
        detectedAt: pkt('2026-10-04T12:00:00'),
        resolvedAt: null,
      },
    ],
  });
  // P: partial return — two units: U2 returned, U1 still out (overdue) since 25 Oct.
  const p = reservation({
    status: 'overdue',
    createdAt: pkt('2026-09-25T09:00:00'),
    startAt: pkt('2026-10-25T00:00:00'),
    endAt: pkt('2026-10-26T00:00:00'),
    allocations: [
      {
        _id: oid(),
        unit: ids.u1,
        equipment: ids.eq1,
        itemIndex: 0,
        state: 'checked_out',
        checkedOutAt: pkt('2026-10-25T00:00:00'),
        returnedAt: null,
      },
      {
        _id: oid(),
        unit: ids.u2,
        equipment: ids.eq1,
        itemIndex: 0,
        state: 'returned',
        checkedOutAt: pkt('2026-10-25T00:00:00'),
        returnedAt: pkt('2026-10-26T00:00:00'),
      },
    ],
  });
  // Previous-period customer reservation (makes repeatCustomer a returning renter).
  const old = reservation({
    customer: repeatCustomer,
    createdAt: pkt('2026-09-10T09:00:00'),
    status: 'completed',
  });
  await db().collection('reservations').insertMany([a, overlap, b, d, p, old]);
  ids.a = a._id;

  // Money (all within October unless stated).
  await ledger(a._id, 'rental_charge', 10000, pkt('2026-10-05T10:00:00'));
  await ledger(a._id, 'deposit_collected', 20000, pkt('2026-10-05T10:01:00'));
  await ledger(a._id, 'rental_payment', 6000, pkt('2026-10-05T10:02:00')); // partial payment
  await ledger(a._id, 'extension_charge', 2000, pkt('2026-10-06T08:00:00'));
  await ledger(a._id, 'late_fee', 500, pkt('2026-10-07T10:00:00'));
  await ledger(a._id, 'damage_charge', 1500, pkt('2026-10-08T10:00:00'));
  await ledger(a._id, 'deposit_deduction', 2000, pkt('2026-10-08T10:05:00')); // deposit applied to charges
  await ledger(a._id, 'deposit_refund', 18000, pkt('2026-10-10T12:00:00'));
  // C: overpaid, then refunded.
  const c = oid();
  await ledger(c, 'rental_charge', 1000, pkt('2026-10-12T10:00:00'));
  await ledger(c, 'rental_payment', 1500, pkt('2026-10-12T10:00:00'));
  await ledger(c, 'refund', 500, pkt('2026-10-13T10:00:00'));
  // Boundaries: 1 Oct 00:30 PKT is IN October; 30 Sep 23:59 PKT is in the previous period.
  const e = oid();
  await ledger(e, 'adjustment_charge', 300, pkt('2026-10-01T00:30:00'));
  await ledger(e, 'rental_charge', 3000, pkt('2026-09-30T23:59:00'));
  await ledger(e, 'rental_payment', 3300, pkt('2026-10-31T23:59:00'));
  // A November entry must not count.
  await ledger(e, 'late_fee', 999, pkt('2026-11-01T00:00:00'));

  // Maintenance on U1: 20 Oct 00:00 → 22 Oct 00:00 (48 h).
  await db()
    .collection('maintenancerecords')
    .insertOne({
      unit: ids.u1,
      equipment: ids.eq1,
      source: { type: 'manual' },
      fault: 'Sensor cleaning',
      status: 'completed',
      openedAt: pkt('2026-10-20T00:00:00'),
      completedAt: pkt('2026-10-22T00:00:00'),
      openedBy: oid(),
      notes: [],
    });

  // Waitlist: one fulfilled, one expired, one still waiting.
  const w = (status, created, history) => ({
    customer: oid(),
    status,
    createdAt: created,
    startAt: pkt('2026-12-01T00:00:00'),
    endAt: pkt('2026-12-02T00:00:00'),
    selectionKey: String(oid()),
    notifyCount: status === 'waiting' ? 0 : 1,
    demand: [{ equipment: ids.eq1, name: 'Analytics Camera', quantity: 1 }],
    history,
  });
  await db()
    .collection('waitlistentries')
    .insertMany([
      w('fulfilled', pkt('2026-10-05T00:00:00'), [
        { status: 'fulfilled', at: pkt('2026-10-06T00:00:00') },
      ]),
      w('expired', pkt('2026-10-05T00:00:00'), [
        { status: 'expired', at: pkt('2026-10-20T00:00:00') },
      ]),
      w('waiting', pkt('2026-10-07T00:00:00'), []),
    ]);
  await db()
    .collection('users')
    .insertOne({
      email: 'new@example.test',
      fullName: 'New',
      role: 'customer',
      status: 'active',
      passwordHash: 'x',
      createdAt: pkt('2026-10-15T00:00:00'),
    });
});
afterAll(async () => {
  await dropTestDatabase();
  await ctx.cleanup();
});

describe('reporting periods (Asia/Karachi business dates, UTC storage)', () => {
  it('converts business dates to UTC instants and derives the previous period', () => {
    expect(OCT.start.toISOString()).toBe('2026-09-30T19:00:00.000Z');
    expect(OCT.end.toISOString()).toBe('2026-10-31T19:00:00.000Z');
    expect(OCT.days).toBe(31);
    expect(OCT.previous).toMatchObject({ from: '2026-08-31', to: '2026-09-30' });
    const week = resolvePeriod({ preset: '7d' }, new Date('2026-11-26T20:00:00Z')); // 27 Nov in Karachi
    expect(week).toMatchObject({ from: '2026-11-21', to: '2026-11-27', days: 7 });
    expect(resolvePeriod({ preset: 'month' }, new Date('2026-11-26T05:00:00Z'))).toMatchObject({
      from: '2026-11-01',
      to: '2026-11-26',
    });
  });

  it('rejects invalid and excessive ranges', () => {
    expect(() => resolvePeriod({ preset: 'custom', from: '2026-10-10', to: '2026-10-01' })).toThrow(
      PeriodError,
    );
    expect(() => resolvePeriod({ preset: 'custom', from: '2024-01-01', to: '2026-01-01' })).toThrow(
      /at most 366/,
    );
    expect(() => resolvePeriod({ preset: 'custom', from: '2026-10-01' })).toThrow(PeriodError);
  });

  it('handles zero denominators and zero previous values', () => {
    expect(percent(5, 0)).toBeNull();
    expect(change(10, 0)).toEqual({ previous: 0, delta: 10, percent: null });
    expect(change(15, 10)).toEqual({ previous: 10, delta: 5, percent: 50 });
  });
});

describe('financial analytics', () => {
  it('separates charges, cash, deposits and outstanding balances to the rupee', async () => {
    const f = await financialAnalytics(OCT);
    // Charges: 10,000 + 1,000 rental, 2,000 extension, 500 late, 1,500 damage, 300 adjustment.
    expect(f.chargesAssessed).toEqual({
      rental: 11000,
      extensions: 2000,
      lateFees: 500,
      damage: 1500,
      missingAccessories: 0,
      adjustmentCharges: 300,
      adjustmentCredits: 0,
      net: 15300,
    });
    // Payments 6,000 + 1,500 + 3,300; refund 500. The deposit application is NOT cash and NOT a charge.
    expect(f.collections).toEqual({
      paymentsReceived: 10800,
      refundsPaid: 500,
      netCashCollected: 10300,
      settledFromDeposits: 2000,
    });
    // Deposits are reported separately and never counted as revenue.
    expect(f.deposits).toEqual({ collected: 20000, refunded: 18000, appliedToCharges: 2000 });
    // Snapshot at period end (all history up to 1 Nov 00:00 PKT):
    //   A: 14,000 charges − (6,000 paid + 2,000 from deposit) = 6,000 outstanding; deposit held 0
    //   C: 1,000 − (1,500 − 500) = 0;  E: 3,300 − 3,300 = 0.
    expect(f.snapshotAtPeriodEnd).toEqual({
      outstandingReceivables: 6000,
      reservationsWithBalance: 1,
      customerCreditBalances: 0,
      depositsHeld: 0,
    });
    expect(f.comparison.netChargesAssessed).toEqual({ previous: 3000, delta: 12300, percent: 410 });
    // Daily trend sums back to the totals; the boundary entry is on 1 October.
    expect(f.trend).toHaveLength(31);
    expect(f.trend.reduce((s, d) => s + d.chargesAssessed, 0)).toBe(15300);
    expect(f.trend[0]).toMatchObject({ date: '2026-10-01', chargesAssessed: 300 });
  });

  it('an empty period has zero money and null growth', async () => {
    const empty = resolvePeriod({ preset: 'custom', from: '2025-01-01', to: '2025-01-31' });
    const f = await financialAnalytics(empty);
    expect(f.chargesAssessed.net).toBe(0);
    expect(f.comparison.netCashCollected).toEqual({ previous: 0, delta: 0, percent: null });
  });
});

describe('rental activity', () => {
  it('counts period activity once per reservation, with an exclusive status breakdown', async () => {
    const r = await rentalAnalytics(OCT);
    expect(r.activity).toMatchObject({
      created: 3, // A, B, D (the overlap/P/old bookings were created earlier)
      confirmed: 2, // A and B, each once
      cancelled: 1,
      cancelledBy: { customer: 1 },
      rejected: 1,
      checkedOut: 1,
      completed: 1,
      missedPickups: 1,
      extensions: 1,
      reservationsExtended: 1,
      averageBookedHours: 48,
      averageActualHours: 48,
      averageRentalChargeAtCheckout: 10000,
    });
    expect(r.rates.cancellationRate).toBe(33.3);
    const breakdown = r.createdStatusBreakdown;
    expect(Object.values(breakdown).reduce((s, n) => s + n, 0)).toBe(3);
    expect(breakdown).toEqual({ completed: 1, cancelled: 1, rejected: 1 });
    expect(r.trend.find((t) => t.date === '2026-10-02').created).toBe(1);
  });
});

describe('equipment utilization', () => {
  it('merges overlaps, clips to the period and subtracts maintenance downtime', async () => {
    const u = await utilizationAnalytics(OCT, {}, new Date('2026-11-26T00:00:00Z'));
    const camera = u.byEquipment.find((e) => e.equipment.name === 'Analytics Camera');
    // Capacity: U1 31 d (744 h), U2 from 16 Oct (16 d = 384 h), U3 until 11 Oct (10 d = 240 h).
    expect(camera.capacityHours).toBe(744 + 384 + 240);
    // Maintenance on U1: 48 h.
    expect(camera.maintenanceDowntimeHours).toBe(48);
    expect(camera.availableServiceHours).toBe(744 + 384 + 240 - 48);
    // Checked out: U1 5 Oct 10:00 → 8 Oct 10:00 merged = 72 h (two overlapping bookings),
    // plus U1 overdue since 25 Oct, still out → clipped at period end = 7 d = 168 h;
    // U2 25 → 26 Oct = 24 h.
    expect(camera.checkedOutHours).toBe(72 + 168 + 24);
    expect(camera.utilizationPercent).toBe(
      Math.round(((72 + 168 + 24) / (744 + 384 + 240 - 48)) * 1000) / 10,
    );
    expect(camera.checkouts).toBe(4);
    const light = u.byEquipment.find((e) => e.equipment.name === 'Analytics Light');
    expect(light).toMatchObject({ checkedOutHours: 0, utilizationPercent: 0 });
    expect(u.underutilized.map((e) => e.equipment.name)).toContain('Analytics Light');
    expect(u.byCategory[0]).toMatchObject({ category: { slug: 'analytics-cameras' }, units: 4 });
    expect(u.capacityIsEstimate).toBe(true);
  });

  it('separates scheduled future occupancy from actual use', async () => {
    const future = oid();
    const start = new Date(Date.now() + 2 * 24 * HOUR);
    await db()
      .collection('reservations')
      .insertOne(
        reservation({
          _id: future,
          status: 'confirmed',
          createdAt: new Date(),
          startAt: start,
          endAt: new Date(start.getTime() + 24 * HOUR),
          allocatedUnits: [ids.u4],
          allocations: [],
          statusHistory: [],
        }),
      );
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
    const ahead = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(
      new Date(Date.now() + 6 * 24 * HOUR),
    );
    const p = resolvePeriod({ preset: 'custom', from: today, to: ahead });
    const u = await utilizationAnalytics(p);
    const light = u.byEquipment.find((e) => e.equipment.name === 'Analytics Light');
    expect(light.scheduledFutureHours).toBe(24);
    expect(light.checkedOutHours).toBe(0);
    await db().collection('reservations').deleteOne({ _id: future });
  });

  it('mergeIntervals never double counts', () => {
    expect(
      mergeIntervals([
        [0, 10],
        [5, 15],
        [20, 30],
        [29, 31],
        [40, 40],
      ]),
    ).toEqual([
      [0, 15],
      [20, 31],
    ]);
  });
});

describe('demand and customers', () => {
  it('reports waitlist outcomes and renters without identities', async () => {
    const d = await demandAnalytics(OCT);
    expect(d.waitlist).toMatchObject({
      entriesCreated: 3,
      fulfilled: 1,
      expired: 1,
      fulfilmentRate: 50,
    });
    expect(d.waitlist.byEquipment[0]).toMatchObject({
      entries: 3,
      unfulfilledEntries: 2,
      notificationsSent: 2,
    });
    expect(d.mostRequested[0]).toMatchObject({
      equipment: { slug: 'analytics-camera' },
      reservations: 3,
    });
    // Renters in October: A's customer (also booked in September → returning, 2 bookings), B's customer (first time).
    expect(d.customers).toMatchObject({
      newAccounts: 1,
      rentingCustomers: 2,
      returningRenters: 1,
      firstTimeRenters: 1,
      customersWithRepeatBookings: 1,
    });
    expect(JSON.stringify(d)).not.toMatch(/@example\.test|Analytics Customer/);
  });
});

describe('analytics API', () => {
  it('is vendor-only, validated and bounded', async () => {
    const q = '?preset=custom&from=2026-10-01&to=2026-10-31';
    const overview = await expectStatus(vendor.api.get(`/vendor/analytics/overview${q}`), 200);
    expect(overview.body.kpis.netChargesAssessed.value).toBe(15300);
    expect(overview.body.kpis.depositsHeld.value).toBe(0);
    await expectStatus(vendor.api.get(`/vendor/analytics/financial${q}`), 200);
    await expectStatus(vendor.api.get(`/vendor/analytics/rentals${q}`), 200);
    await expectStatus(
      vendor.api.get(`/vendor/analytics/utilization${q}&category=analytics-cameras`),
      200,
    );
    await expectStatus(vendor.api.get(`/vendor/analytics/demand${q}`), 200);
    await expectStatus(
      vendor.api.get('/vendor/analytics/overview?preset=custom&from=2020-01-01&to=2026-10-01'),
      422,
    );
    await expectStatus(vendor.api.get('/vendor/analytics/overview?preset=year'), 422);
    await expectStatus(customer.api.get(`/vendor/analytics/overview${q}`), 403);
  });
});
