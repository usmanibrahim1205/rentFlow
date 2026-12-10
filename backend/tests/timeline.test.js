/**
 * Batch B — rental timeline. A read-only projection over the rental's own
 * records: chronological, deduplicated by source id, nothing fabricated for
 * legacy rentals, upcoming steps kept apart from recorded ones, and a
 * customer projection without staff identities or internal details.
 */
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTimeline } from '../src/modules/operations/timeline.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  checkoutBody,
  confirmedRental,
  HOUR,
  idem,
  MINUTE,
  prepareAll,
  returnBody,
  shiftPeriod,
  unitIdsOf,
} from './lifecycleHelpers.js';

let app;
let cleanup;
let vendor;
let customer;
let other;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  customer = await signedIn(app, 'customer');
  other = await signedIn(app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

const customerTimeline = async (reference, api = customer) =>
  (await expectStatus(api.get(`/customer/reservations/${reference}/timeline`), 200)).body.timeline;
const vendorTimeline = async (id) =>
  (await expectStatus(vendor.get(`/vendor/reservations/${id}/timeline`), 200)).body.timeline;
const kinds = (timeline) => timeline.events.map((e) => e.kind);

async function extendViaRequest(rental, hours = 4) {
  const endAt = new Date(
    Math.floor((new Date(rental.reservation.endAt).getTime() + hours * HOUR) / MINUTE) * MINUTE,
  );
  const reference = rental.reservation.reference;
  const quote = await expectStatus(
    customer.post(`/customer/reservations/${reference}/extension-quote`, {
      endAt: endAt.toISOString(),
    }),
    200,
  );
  const request = await expectStatus(
    customer.post(
      `/customer/reservations/${reference}/extension-requests`,
      { endAt: endAt.toISOString(), quoteVersion: quote.body.quote.quoteVersion },
      idem(),
    ),
    201,
  );
  await expectStatus(
    vendor.post(`/vendor/extension-requests/${request.body.request.id}/approve`, {}),
    200,
  );
  return request.body.request;
}

describe('rental timeline', () => {
  it('records the lifecycle in order, with pickup, money and extension events', async () => {
    const booking = await confirmedRental(vendor, customer);
    const now = Date.now();
    await shiftPeriod(booking.id, {
      startAt: new Date(now - HOUR),
      endAt: new Date(now + 4 * HOUR),
    });
    const ready = await prepareAll(vendor, booking.id);
    const out = await expectStatus(
      vendor.post(
        `/vendor/reservations/${booking.id}/checkout`,
        checkoutBody(ready, {
          payment: { amount: 1000, method: 'cash' },
          deposit: { amount: 20000, method: 'cash' },
        }),
        idem(),
      ),
      200,
    );
    const rental = { ...booking, reservation: out.body.reservation };
    await extendViaRequest(rental);
    const reference = rental.reservation.reference;

    // Documents are issued by the automation worker or on first listing.
    await expectStatus(customer.get(`/customer/reservations/${reference}/documents`), 200);
    const timeline = await customerTimeline(reference);
    expect(timeline.historyIncomplete).toBe(false);
    const k = kinds(timeline);
    for (const expected of [
      'request_submitted',
      'approved',
      'preparation_started',
      'ready_for_pickup',
      'picked_up',
      'payment_recorded',
      'deposit_received',
      'extension_requested',
      'extension_approved',
    ]) {
      expect(k).toContain(expected);
    }
    expect(k.indexOf('request_submitted')).toBeLessThan(k.indexOf('approved'));
    expect(k.indexOf('ready_for_pickup')).toBeLessThan(k.indexOf('picked_up'));
    expect(k.indexOf('extension_requested')).toBeLessThan(k.indexOf('extension_approved'));
    // Chronological and every event is recorded with a real timestamp.
    const times = timeline.events.map((e) => new Date(e.at).getTime());
    expect([...times].sort((a, b) => a - b)).toEqual(times);
    expect(timeline.events.every((e) => e.recorded === true && e.at)).toBe(true);
    // Documents issued for the rental show up too.
    expect(k).toContain('document_issued');
    // Upcoming steps are separate and never marked recorded.
    expect(timeline.upcoming.map((u) => u.kind)).toEqual(
      expect.arrayContaining(['return_due', 'settlement']),
    );
    expect(timeline.upcoming.every((u) => u.recorded === false && u.scheduled === true)).toBe(true);
    const due = timeline.upcoming.find((u) => u.kind === 'return_due');
    expect(new Date(due.at).getTime()).toBe(
      (await Reservation.findById(rental.id).lean()).endAt.getTime(),
    );
  });

  it('repeated reads are stable and never duplicate an event', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const first = await customerTimeline(rental.reservation.reference);
    const second = await customerTimeline(rental.reservation.reference);
    expect(second.events.map((e) => e.id)).toEqual(first.events.map((e) => e.id));
    const ids = first.events.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('groups each return operation into one event and shows partial returns', async () => {
    const rental = await checkedOutRental(vendor, customer, { units: 2 });
    const [a, b] = unitIdsOf(rental.reservation);
    await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/returns`, returnBody([a]), idem()),
      200,
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/returns`, returnBody([b]), idem()),
      200,
    );
    const timeline = await customerTimeline(rental.reservation.reference);
    const returns = timeline.events.filter((e) =>
      ['partially_returned', 'returned'].includes(e.kind),
    );
    expect(returns.map((e) => e.kind)).toEqual(['partially_returned', 'returned']);
    expect(returns[0].detail).toMatch(/1 of 2 items/);
    expect(returns[1].detail).toMatch(/2 of 2 items/);
    expect(timeline.upcoming.map((u) => u.kind)).not.toContain('return_due');
  });

  it('the customer projection hides staff identities and internal details', async () => {
    const rental = await checkedOutRental(vendor, customer, {
      checkout: { notes: 'INTERNAL-NOTE-XYZ' },
    });
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${rental.id}/returns`,
        returnBody(unitIdsOf(rental.reservation)),
        idem(),
      ),
      200,
    );
    const asCustomer = await customerTimeline(rental.reservation.reference);
    const raw = JSON.stringify(asCustomer);
    expect(raw).not.toMatch(/"actor"/);
    expect(raw).not.toMatch(/"internal"/);
    expect(raw).not.toContain('INTERNAL-NOTE-XYZ');
    expect(raw).not.toContain(rental.reservation.allocations[0].unit.id);
    expect(raw).not.toContain(rental.reservation.allocations[0].assetCode ?? '@@none@@');
    expect(kinds(asCustomer)).not.toContain('inspected');

    const asVendor = await vendorTimeline(rental.id);
    const pickup = asVendor.events.find((e) => e.kind === 'picked_up');
    expect(pickup.actor).toMatchObject({ type: 'vendor' });
    expect(pickup.internal.notes).toBe('INTERNAL-NOTE-XYZ');
    const returned = asVendor.events.find((e) => e.kind === 'returned');
    expect(returned.internal.units).toHaveLength(1);
  });

  it('another customer cannot read the timeline', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const res = await other.get(`/customer/reservations/${rental.reservation.reference}/timeline`);
    expect(res.status).toBe(404);
    await expectStatus(customer.get(`/vendor/reservations/${rental.id}/timeline`), 403);
  });

  it('a legacy rental without recorded history is flagged, not reconstructed', async () => {
    const booking = await confirmedRental(vendor, customer);
    await Reservation.updateOne(
      { _id: new mongoose.Types.ObjectId(booking.id) },
      { $set: { statusHistory: [] } },
    );
    const timeline = await customerTimeline(booking.reservation.reference);
    expect(timeline.historyIncomplete).toBe(true);
    expect(timeline.events).toEqual([]);
    expect(timeline.upcoming.map((u) => u.kind)).toEqual(['pickup_scheduled', 'return_due']);
  });

  it('shows a rejected extension request with its reason to the customer', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const reference = rental.reservation.reference;
    const endAt = new Date(
      Math.floor((new Date(rental.reservation.endAt).getTime() + 3 * HOUR) / MINUTE) * MINUTE,
    );
    const quote = await expectStatus(
      customer.post(`/customer/reservations/${reference}/extension-quote`, {
        endAt: endAt.toISOString(),
      }),
      200,
    );
    const request = await expectStatus(
      customer.post(
        `/customer/reservations/${reference}/extension-requests`,
        { endAt: endAt.toISOString(), quoteVersion: quote.body.quote.quoteVersion },
        idem(),
      ),
      201,
    );
    let timeline = await customerTimeline(reference);
    expect(timeline.upcoming.map((u) => u.kind)).toContain('extension_decision');
    await expectStatus(
      vendor.post(`/vendor/extension-requests/${request.body.request.id}/reject`, {
        reason: 'Booked by another customer that evening',
      }),
      200,
    );
    timeline = await customerTimeline(reference);
    const rejected = timeline.events.find((e) => e.kind === 'extension_rejected');
    expect(rejected.detail).toBe('Booked by another customer that evening');
    expect(timeline.upcoming.map((u) => u.kind)).not.toContain('extension_decision');
  });
});

describe('buildTimeline (pure)', () => {
  const base = {
    reference: 'RF-PURE01',
    status: 'confirmed',
    startAt: new Date('2027-01-02T10:00:00Z'),
    endAt: new Date('2027-01-03T10:00:00Z'),
    items: [{ quantity: 1 }],
    allocations: [],
    extensions: [],
  };
  const empty = { entries: [], requests: [], credentials: [], documents: [], inspections: [] };
  const now = new Date('2027-01-01T00:00:00Z');

  it('orders same-instant events by their natural sequence, deterministically', () => {
    const at = new Date('2026-12-31T09:00:00Z');
    const doc = {
      ...base,
      statusHistory: [
        { from: null, to: 'pending_confirmation', at, actorType: 'customer' },
        { from: 'pending_confirmation', to: 'confirmed', at, actorType: 'vendor' },
      ],
    };
    const docs = {
      ...empty,
      documents: [{ number: 'INV-2026-000001', type: 'invoice', issuedAt: at }],
    };
    const result = buildTimeline(doc, docs, { audience: 'customer', now });
    expect(result.events.map((e) => e.kind)).toEqual([
      'request_submitted',
      'approved',
      'document_issued',
    ]);
    expect(result.events.some((e) => 'rank' in e)).toBe(false);
  });

  it('skips records without a timestamp instead of inventing one', () => {
    const doc = {
      ...base,
      statusHistory: [{ from: null, to: 'pending_confirmation', at: null }],
    };
    const result = buildTimeline(doc, empty, { audience: 'vendor', now });
    expect(result.events).toEqual([]);
  });
});
