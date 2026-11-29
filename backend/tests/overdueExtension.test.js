/**
 * Phase 10B — approved overdue-extension policy (docs/LIFECYCLE.md, "Extensions").
 *
 * Before the deadline nothing changes. When the deadline has passed at the
 * authoritative approval time, the elapsed overdue interval is charged ONLY by
 * the deductible-grace late-fee policy, and extension rent starts at approval:
 *   rent = price(start → deadline + (newEnd − approval)) − price(start → deadline)
 *
 * Pricing used here makes double charging visible: Rs 800 per hour, a daily
 * rate (Rs 50 000) that never becomes cheaper within these periods, grace
 * 30 min, late fee Rs 100 per started hour per unit (demonstration defaults).
 */
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkoutBody,
  cloneBooking,
  confirmedRental,
  HOUR,
  idem,
  key,
  MINUTE,
  prepareAll,
  returnBody,
  shiftPeriod,
  unitIdsOf,
} from './lifecycleHelpers.js';

const PRICING = { dailyRate: 50_000, hourlyRate: 800, securityDeposit: 0 };
const toId = (v) => new mongoose.Types.ObjectId(String(v));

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

/** A 4-hour rental (Rs 3 200 per unit), checked out, ending `minutesFromNow` from now. */
async function rental({ units = 1, minutesFromNow = 120 } = {}) {
  const booking = await confirmedRental(vendor, customer, { units, pricing: PRICING });
  const endAt = new Date(Date.now() + minutesFromNow * MINUTE);
  await shiftPeriod(booking.id, { startAt: new Date(endAt.getTime() - 4 * HOUR), endAt });
  if (minutesFromNow <= 0) {
    // Hand over while the period is still running, then move the deadline into the past.
    await shiftPeriod(booking.id, {
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + 3 * HOUR),
    });
  }
  const ready = await prepareAll(vendor, booking.id);
  const out = await expectStatus(
    vendor.post(`/vendor/reservations/${booking.id}/checkout`, checkoutBody(ready), idem()),
    200,
  );
  if (minutesFromNow <= 0)
    await shiftPeriod(booking.id, { startAt: new Date(endAt.getTime() - 4 * HOUR), endAt });
  return { id: booking.id, reservation: out.body.reservation };
}

/** A 4-hour period that ended `minutes` ago, from ONE clock read (exactly 4 hours). */
function overduePeriod(minutes) {
  const endAt = Date.now() - minutes * MINUTE;
  return { startAt: new Date(endAt - 4 * HOUR), endAt: new Date(endAt) };
}

const quote = (id, endAt) =>
  expectStatus(
    vendor.post(`/vendor/reservations/${id}/extension-quote`, { endAt: endAt.toISOString() }),
    200,
  ).then((res) => res.body.quote);
const extend = (id, endAt, quoteVersion, k = key()) =>
  vendor.post(
    `/vendor/reservations/${id}/extend`,
    { endAt: endAt.toISOString(), quoteVersion },
    { 'Idempotency-Key': k },
  );
const entries = (id, type) =>
  LedgerEntry.find({ reservation: toId(id), ...(type && { type }) })
    .sort({ createdAt: 1, _id: 1 })
    .lean();
// Just under six hours ahead (rounded down to the minute) → 6 started hours of rent.
const sixHoursFromNow = () => new Date(Math.floor((Date.now() + 6 * HOUR) / MINUTE) * MINUTE);

describe('extension pricing before and at the deadline (unchanged behaviour)', () => {
  it('before the deadline: rent starts at the old end, no late fee', async () => {
    const { id, reservation } = await rental({ minutesFromNow: 120 });
    const newEnd = new Date(new Date(reservation.endAt).getTime() + 6 * HOUR);
    const q = await quote(id, newEnd);
    expect(q.overdue).toBe(false);
    expect(new Date(q.rentFrom).getTime()).toBe(new Date(reservation.endAt).getTime());
    expect(q.additionalHours).toBe(6);
    expect(q.totalCharge).toBe(6 * 800);
    expect(q.lateFees.total).toBe(0);
    expect(q.totalDue).toBe(4800);
    await expectStatus(extend(id, newEnd, q.quoteVersion), 200);
    expect((await entries(id, 'extension_charge')).map((e) => e.amount)).toEqual([4800]);
    expect(await entries(id, 'late_fee')).toHaveLength(0);
  });

  it('exactly at the deadline: continuous with the pre-deadline price, no late fee', async () => {
    const { id } = await rental({ minutesFromNow: 0 });
    const doc = await Reservation.findById(id).lean();
    const newEnd = new Date(doc.endAt.getTime() + 6 * HOUR);
    const q = await quote(id, newEnd);
    expect(q.lateFees.total).toBe(0);
    expect(q.totalCharge).toBe(6 * 800);
    const res = await expectStatus(extend(id, newEnd, q.quoteVersion), 200);
    expect(res.body.reservation.extensions[0].lateFeesPosted).toBe(0);
    expect(await entries(id, 'late_fee')).toHaveLength(0);
  });
});

describe('overdue extensions: the elapsed interval is never charged twice', () => {
  it('within the grace period: no late fee, rent only from approval', async () => {
    const { id } = await rental({ minutesFromNow: -20 });
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    expect(q.overdue).toBe(true);
    expect(q.lateFees).toMatchObject({ perUnit: 0, total: 0, withinGrace: true, graceMinutes: 30 });
    // 6 prospective hours. The old formula charged 4h + 20 min + 6 h → 7 extra hours (Rs 5 600).
    expect(q.additionalHours).toBe(6);
    expect(q.totalCharge).toBe(4800);
    const res = await expectStatus(extend(id, newEnd, q.quoteVersion), 200);
    const ext = res.body.reservation.extensions[0];
    expect(new Date(ext.rentFrom).getTime()).toBeGreaterThan(new Date(ext.fromEndAt).getTime());
    expect((await entries(id, 'extension_charge')).map((e) => e.amount)).toEqual([4800]);
    expect(await entries(id, 'late_fee')).toHaveLength(0);
  });

  it('beyond the grace period: late fee for elapsed time + rent for the future only', async () => {
    const { id } = await rental({ minutesFromNow: -110 });
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    // 110 min late − 30 min grace = 80 min → 2 started hours × Rs 100.
    expect(q.lateFees).toMatchObject({ perUnit: 200, units: 1, total: 200, billableHours: 2 });
    expect(q.totalCharge).toBe(4800); // old formula: 8 extra hours = Rs 6 400 + Rs 200
    expect(q.totalDue).toBe(5000);
    await expectStatus(extend(id, newEnd, q.quoteVersion), 200);
    expect((await entries(id, 'late_fee')).map((e) => e.amount)).toEqual([200]);
    expect((await entries(id, 'extension_charge')).map((e) => e.amount)).toEqual([4800]);
    const doc = await Reservation.findById(id).lean();
    expect(doc.status).toBe('active');
    expect(doc.endAt.getTime()).toBe(newEnd.getTime());
  });

  it('several outstanding units: per-unit late fees and rent', async () => {
    const { id } = await rental({ units: 2, minutesFromNow: -110 });
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    expect(q.lateFees).toMatchObject({ perUnit: 200, units: 2, total: 400 });
    expect(q.totalCharge).toBe(2 * 4800);
    await expectStatus(extend(id, newEnd, q.quoteVersion), 200);
    expect((await entries(id, 'late_fee')).map((e) => e.amount)).toEqual([200, 200]);
    expect((await entries(id, 'extension_charge')).map((e) => e.amount)).toEqual([9600]);
  });

  it('partial return: only units still out are charged late fees and rent', async () => {
    const { id, reservation } = await rental({ units: 2, minutesFromNow: 60 });
    const [first] = unitIdsOf(reservation);
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody([first]), idem()),
      200,
    );
    const doc = await Reservation.findById(id).lean();
    await shiftPeriod(id, overduePeriod(110));
    expect(doc.allocations.filter((a) => a.state === 'checked_out')).toHaveLength(1);
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    expect(q.lateFees).toMatchObject({ units: 1, total: 200 });
    expect(q.lines).toHaveLength(1);
    expect(q.lines[0].quantity).toBe(1);
    expect(q.totalCharge).toBe(4800);
    await expectStatus(extend(id, newEnd, q.quoteVersion), 200);
    const fees = await entries(id, 'late_fee');
    expect(fees).toHaveLength(1);
    expect(String(fees[0].allocation)).toBe(
      String(reservation.allocations.find((a) => a.unit.id !== first).id),
    );
  });
});

describe('quotation acceptance, concurrency and conflicts', () => {
  it('acceptance a moment later with unchanged terms succeeds', async () => {
    const { id } = await rental({ minutesFromNow: -45 }); // 15 billable minutes → 1 h fee
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await expectStatus(extend(id, newEnd, q.quoteVersion), 200);
  });

  it('a changed charge (more overdue time) requires review: 409 QUOTE_CHANGED, nothing posted', async () => {
    const { id } = await rental({ minutesFromNow: -40 });
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    expect(q.lateFees.total).toBe(100);
    // Time passes before acceptance: the rental is now 110 minutes late.
    await shiftPeriod(id, overduePeriod(110));
    const res = await extend(id, newEnd, q.quoteVersion);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('QUOTE_CHANGED');
    expect(res.body.error.details.quote.lateFees.total).toBe(200);
    expect(await entries(id, 'late_fee')).toHaveLength(0);
    expect(await entries(id, 'extension_charge')).toHaveLength(0);
    // Accepting the reviewed quotation works.
    await expectStatus(extend(id, newEnd, res.body.error.details.quote.quoteVersion), 200);
    expect((await entries(id, 'late_fee')).map((e) => e.amount)).toEqual([200]);
  });

  it('repeated acceptance (same Idempotency-Key) posts nothing twice', async () => {
    const { id } = await rental({ minutesFromNow: -110 });
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    const k = key();
    await expectStatus(extend(id, newEnd, q.quoteVersion, k), 200);
    const replay = await expectStatus(extend(id, newEnd, q.quoteVersion, k), 200);
    expect(replay.body.replayed).toBe(true);
    expect(await entries(id, 'late_fee')).toHaveLength(1);
    expect(await entries(id, 'extension_charge')).toHaveLength(1);
  });

  it('concurrent extension requests: one extension, late fees finalised once', async () => {
    const { id } = await rental({ units: 2, minutesFromNow: -110 });
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    const results = await Promise.all([1, 2, 3].map(() => extend(id, newEnd, q.quoteVersion)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results) expect([200, 409, 422, 503]).toContain(r.status);
    const doc = await Reservation.findById(id).lean();
    expect(doc.extensions).toHaveLength(1);
    expect((await entries(id, 'late_fee')).map((e) => e.amount)).toEqual([200, 200]);
    expect(await entries(id, 'extension_charge')).toHaveLength(1);
  });

  it('a booking that needs the unit after approval blocks the extension; nothing is posted', async () => {
    const { id } = await rental({ minutesFromNow: -110 });
    const next = Date.now() + 3 * HOUR;
    await cloneBooking(id, { startAt: new Date(next), endAt: new Date(next + 4 * HOUR) });
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    expect(q.available).toBe(false);
    const res = await extend(id, newEnd, q.quoteVersion);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EXTENSION_CONFLICT');
    expect(await entries(id, 'late_fee')).toHaveLength(0);
    expect(await entries(id, 'extension_charge')).toHaveLength(0);
  });

  it('a booking that lay entirely in the elapsed overdue time does not block it', async () => {
    const { id } = await rental({ minutesFromNow: -300 });
    const doc = await Reservation.findById(id).lean();
    // Ended 4 h ago — before approval minus the 60-minute turnaround buffer.
    await cloneBooking(id, {
      startAt: new Date(doc.endAt.getTime() + 10 * MINUTE),
      endAt: new Date(doc.endAt.getTime() + 60 * MINUTE),
    });
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    expect(q.available).toBe(true);
    await expectStatus(extend(id, newEnd, q.quoteVersion), 200);
  });

  it('customers still cannot extend an overdue rental online', async () => {
    const { id, reservation } = await rental({ minutesFromNow: -20 });
    void id;
    const res = await customer.post(
      `/customer/reservations/${reservation.reference}/extension-quote`,
      {
        endAt: sixHoursFromNow().toISOString(),
      },
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('RENTAL_OVERDUE');
  });
});

describe('after an overdue extension', () => {
  it('a later overdue return is charged from the NEW deadline; earlier fees are kept', async () => {
    const { id, reservation } = await rental({ minutesFromNow: -110 });
    const newEnd = sixHoursFromNow();
    const q = await quote(id, newEnd);
    await expectStatus(extend(id, newEnd, q.quoteVersion), 200);
    const before = await entries(id);
    // The new deadline passes too: the unit comes back 110 minutes after it.
    await Reservation.updateOne(
      { _id: toId(id) },
      { $set: { endAt: new Date(Date.now() - 110 * MINUTE) } },
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${id}/returns`, returnBody(unitIdsOf(reservation)), idem()),
      200,
    );
    const after = await entries(id);
    // Every entry that existed before is still there, unchanged (append-only).
    for (const entry of before) {
      const same = after.find((e) => String(e._id) === String(entry._id));
      expect(same).toMatchObject({ type: entry.type, amount: entry.amount });
    }
    const fees = after.filter((e) => e.type === 'late_fee');
    expect(fees.map((e) => [e.amount, e.idempotencyKey.split(':').at(-1)])).toEqual([
      [200, 'ext1'],
      [200, 'return'],
    ]);
  });

  it('extensions recorded before this policy keep their history (rentFrom shown as the old end)', async () => {
    const { id } = await rental({ minutesFromNow: 120 });
    const doc = await Reservation.findById(id).lean();
    await Reservation.collection.updateOne(
      { _id: toId(id) },
      {
        $push: {
          extensions: {
            _id: new mongoose.Types.ObjectId(),
            fromEndAt: doc.endAt,
            toEndAt: new Date(doc.endAt.getTime() + HOUR),
            units: [],
            lines: [],
            totalCharge: 0,
            lateFeesPosted: 0,
            actorType: 'vendor',
            actor: doc.customer,
            idempotencyKey: 'legacy-extension',
            at: new Date(),
          },
        },
      },
    );
    const view = await expectStatus(vendor.get(`/vendor/reservations/${id}`), 200);
    const legacy = view.body.reservation.extensions.find((e) => e.totalCharge === 0);
    expect(new Date(legacy.rentFrom).getTime()).toBe(doc.endAt.getTime());
  });
});
