/**
 * Batch B — customer extension requests. The customer asks, the shop decides;
 * a request never changes the rental by itself. Approval reuses the existing
 * extension engine (pricing snapshot, overdue policy, buffer, ledger keys).
 */
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BusinessEvent } from '../src/modules/automation/automation.models.js';
import { suppressionReason } from '../src/modules/automation/worker.js';
import { ExtensionRequest } from '../src/modules/operations/extensionRequest.model.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  cloneBooking,
  HOUR,
  idem,
  key,
  MINUTE,
  returnBody,
  unitIdsOf,
} from './lifecycleHelpers.js';

const toId = (v) => new mongoose.Types.ObjectId(String(v));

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

const ref = (rental) => rental.reservation.reference;
const later = (rental, hours) =>
  new Date(
    Math.floor((new Date(rental.reservation.endAt).getTime() + hours * HOUR) / MINUTE) * MINUTE,
  );

async function quoteFor(api, reference, endAt) {
  const res = await expectStatus(
    api.post(`/customer/reservations/${reference}/extension-quote`, { endAt: endAt.toISOString() }),
    200,
  );
  return res.body.quote;
}

function submit(api, reference, endAt, quoteVersion, k = key(), note) {
  return api.post(
    `/customer/reservations/${reference}/extension-requests`,
    { endAt: endAt.toISOString(), quoteVersion, ...(note !== undefined && { note }) },
    idem(k),
  );
}

async function requested(rental, hours = 6) {
  const endAt = later(rental, hours);
  const q = await quoteFor(customer, ref(rental), endAt);
  const res = await expectStatus(submit(customer, ref(rental), endAt, q.quoteVersion), 201);
  return { endAt, quote: q, request: res.body.request };
}

const reservationOf = (id) => Reservation.findById(id).lean();
const charges = (id) =>
  LedgerEntry.find({ reservation: toId(id), type: 'extension_charge' }).lean();

describe('customer requests', () => {
  it('a request records the quoted terms and does not change the rental', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const before = await reservationOf(rental.id);
    const { request, quote, endAt } = await requested(rental);
    expect(request).toMatchObject({ status: 'pending', canWithdraw: true, canAccept: false });
    expect(request.quote.totalCharge).toBe(quote.totalCharge);
    expect(request.quote.depositAdjustment).toBe(0);
    expect(new Date(request.requestedEndAt).getTime()).toBe(endAt.getTime());
    const after = await reservationOf(rental.id);
    expect(after.endAt.getTime()).toBe(before.endAt.getTime());
    expect(after.extensions).toHaveLength(0);
    expect(await charges(rental.id)).toHaveLength(0);
    expect(
      await BusinessEvent.countDocuments({
        reservation: toId(rental.id),
        type: 'extension.requested',
      }),
    ).toBe(1);
    const list = await expectStatus(
      customer.get(`/customer/reservations/${ref(rental)}/extension-requests`),
      200,
    );
    expect(list.body.items.map((r) => r.id)).toEqual([request.id]);
    // The customer view never exposes staff ids.
    expect(JSON.stringify(list.body)).not.toMatch(/"actor"/);
  });

  it('the direct customer extension endpoint is retired', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const endAt = later(rental, 2);
    const q = await quoteFor(customer, ref(rental), endAt);
    const res = await expectStatus(
      customer.post(
        `/customer/reservations/${ref(rental)}/extend`,
        { endAt: endAt.toISOString(), quoteVersion: q.quoteVersion },
        idem(),
      ),
      410,
    );
    expect(res.body.error.code).toBe('EXTENSION_REQUEST_REQUIRED');
    expect((await reservationOf(rental.id)).extensions).toHaveLength(0);
  });

  it('rejects shorter or past periods, stale quotes and a second open request', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const endAt = later(rental, 3);
    const q = await quoteFor(customer, ref(rental), endAt);
    // Shorter than (or equal to) the current period.
    for (const bad of [later(rental, -1), later(rental, 0)]) {
      await expectStatus(submit(customer, ref(rental), bad, q.quoteVersion), 422);
    }
    // Terms other than the quoted ones.
    const changed = await submit(customer, ref(rental), later(rental, 4), q.quoteVersion);
    expect(changed.status).toBe(409);
    expect(changed.body.error.code).toBe('QUOTE_CHANGED');
    await expectStatus(submit(customer, ref(rental), endAt, q.quoteVersion), 201);
    const second = await submit(customer, ref(rental), endAt, q.quoteVersion);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('EXTENSION_REQUEST_OPEN');
  });

  it('replays the same submission key and refuses reusing it for other terms', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const endAt = later(rental, 3);
    const q = await quoteFor(customer, ref(rental), endAt);
    const k = key();
    const first = await expectStatus(submit(customer, ref(rental), endAt, q.quoteVersion, k), 201);
    const again = await expectStatus(submit(customer, ref(rental), endAt, q.quoteVersion, k), 200);
    expect(again.body).toMatchObject({ replayed: true, request: { id: first.body.request.id } });
    await expectStatus(submit(customer, ref(rental), later(rental, 5), q.quoteVersion, k), 422);
    expect(await ExtensionRequest.countDocuments({ reservation: toId(rental.id) })).toBe(1);
  });

  it('concurrent submissions with different keys create exactly one open request', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const endAt = later(rental, 3);
    const q = await quoteFor(customer, ref(rental), endAt);
    const results = await Promise.all(
      Array.from({ length: 6 }, () => submit(customer, ref(rental), endAt, q.quoteVersion)),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201)) {
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.error.code).toBe('EXTENSION_REQUEST_OPEN');
    }
    expect(
      await ExtensionRequest.countDocuments({ reservation: toId(rental.id), open: true }),
    ).toBe(1);
  });

  it('refuses a request when another booking needs the equipment', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const end = new Date(rental.reservation.endAt);
    await cloneBooking(rental.id, {
      customer: (await Reservation.findById(rental.id)).customer,
      startAt: new Date(end.getTime() + 2 * HOUR),
      endAt: new Date(end.getTime() + 26 * HOUR),
      allocatedUnits: unitIdsOf(rental.reservation).map(toId),
    });
    const endAt = later(rental, 5);
    const q = await quoteFor(customer, ref(rental), endAt);
    expect(q.available).toBe(false);
    const res = await submit(customer, ref(rental), endAt, q.quoteVersion);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EXTENSION_CONFLICT');
  });

  it('only the rental’s customer can see, request, withdraw or accept', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const { request, endAt, quote } = await requested(rental);
    await expectStatus(other.get(`/customer/reservations/${ref(rental)}/extension-requests`), 404);
    await expectStatus(submit(other, ref(rental), endAt, quote.quoteVersion), 404);
    await expectStatus(
      other.post(
        `/customer/reservations/${ref(rental)}/extension-requests/${request.id}/withdraw`,
        {},
      ),
      404,
    );
    // Customers cannot use the vendor decision endpoints, and vendors not the customer ones.
    await expectStatus(customer.post(`/vendor/extension-requests/${request.id}/approve`, {}), 403);
    await expectStatus(
      vendor.post(
        `/customer/reservations/${ref(rental)}/extension-requests/${request.id}/withdraw`,
        {},
      ),
      403,
    );
    expect((await ExtensionRequest.findById(request.id)).status).toBe('pending');
  });

  it('the customer can withdraw a pending request; it cannot be approved afterwards', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const { request } = await requested(rental);
    const res = await expectStatus(
      customer.post(
        `/customer/reservations/${ref(rental)}/extension-requests/${request.id}/withdraw`,
        {},
      ),
      200,
    );
    expect(res.body.request).toMatchObject({ status: 'withdrawn', canWithdraw: false });
    const approve = await vendor.post(`/vendor/extension-requests/${request.id}/approve`, {});
    expect(approve.status).toBe(409);
    expect((await reservationOf(rental.id)).extensions).toHaveLength(0);
    // A new request is possible again.
    await requested(rental, 2);
  });
});

describe('vendor decisions', () => {
  it('lists open requests and shows a review with fresh terms', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const { request } = await requested(rental);
    const list = await expectStatus(vendor.get('/vendor/extension-requests'), 200);
    const row = list.body.items.find((r) => r.id === request.id);
    expect(row.reservation).toMatchObject({ reference: ref(rental), id: rental.id });
    const review = await expectStatus(vendor.get(`/vendor/extension-requests/${request.id}`), 200);
    expect(review.body).toMatchObject({ termsChanged: false, conflicts: [], inapplicable: null });
    expect(review.body.current.totalCharge).toBe(request.quote.totalCharge);
    const forRental = await expectStatus(
      vendor.get(`/vendor/reservations/${rental.id}/extension-requests`),
      200,
    );
    expect(forRental.body.items).toHaveLength(1);
  });

  it('approval applies the extension atomically with one charge, even when repeated', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const { request, endAt } = await requested(rental);
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        vendor.post(`/vendor/extension-requests/${request.id}/approve`, {}),
      ),
    );
    for (const r of results) expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(results.filter((r) => !r.body.replayed)).toHaveLength(1);
    const doc = await reservationOf(rental.id);
    expect(doc.endAt.getTime()).toBe(endAt.getTime());
    expect(doc.extensions).toHaveLength(1);
    expect(String(doc.extensions[0].request)).toBe(request.id);
    // History: the original period is kept.
    expect(doc.originalEndAt.getTime()).toBe(new Date(rental.reservation.endAt).getTime());
    const posted = await charges(rental.id);
    expect(posted.map((e) => e.amount)).toEqual([request.quote.totalCharge]);
    const stored = await ExtensionRequest.findById(request.id);
    expect(stored).toMatchObject({ status: 'approved', open: false });
    expect(String(stored.extension)).toBe(String(doc.extensions[0]._id));
    expect(
      await BusinessEvent.countDocuments({ reservation: toId(rental.id), type: 'rental.extended' }),
    ).toBe(1);
  });

  it('an approved extension holds the equipment for the new period', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const { request, endAt } = await requested(rental);
    const slug = rental.stock.equipment.slug;
    const probe = () =>
      vendor.get(
        `/catalog/equipment/${slug}/availability?startAt=${new Date(endAt.getTime() - 2 * HOUR).toISOString()}&endAt=${endAt.toISOString()}&quantity=1`,
      );
    expect((await expectStatus(probe(), 200)).body.availability.available).toBe(true);
    await expectStatus(vendor.post(`/vendor/extension-requests/${request.id}/approve`, {}), 200);
    expect((await expectStatus(probe(), 200)).body.availability.available).toBe(false);
  });

  it('obsolete return reminders are suppressed after approval', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const oldEnd = rental.reservation.endAt;
    const { request } = await requested(rental);
    const job = {
      template: 'return_reminder',
      reservation: toId(rental.id),
      vars: { endAt: oldEnd },
    };
    expect(await suppressionReason(job)).toBeNull();
    await expectStatus(vendor.post(`/vendor/extension-requests/${request.id}/approve`, {}), 200);
    expect(await suppressionReason(job)).toBe('Return time changed (extension)');
  });

  it('rejection needs a reason, notifies through an event and leaves the rental unchanged', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const { request } = await requested(rental);
    await expectStatus(vendor.post(`/vendor/extension-requests/${request.id}/reject`, {}), 422);
    const res = await expectStatus(
      vendor.post(`/vendor/extension-requests/${request.id}/reject`, {
        reason: 'The camera is needed for a wedding shoot',
      }),
      200,
    );
    expect(res.body.request).toMatchObject({ status: 'rejected' });
    const mine = await expectStatus(
      customer.get(`/customer/reservations/${ref(rental)}/extension-requests`),
      200,
    );
    expect(mine.body.items[0]).toMatchObject({
      status: 'rejected',
      reason: 'The camera is needed for a wedding shoot',
    });
    expect((await reservationOf(rental.id)).extensions).toHaveLength(0);
    const event = await BusinessEvent.findOne({
      reservation: toId(rental.id),
      type: 'extension.rejected',
    }).lean();
    expect(event.data.reason).toBe('The camera is needed for a wedding shoot');
    await expectStatus(vendor.post(`/vendor/extension-requests/${request.id}/approve`, {}), 409);
  });

  it('cannot approve when a booking made after the request now conflicts', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const { request } = await requested(rental);
    const end = new Date(rental.reservation.endAt);
    const next = await cloneBooking(rental.id, {
      customer: (await Reservation.findById(rental.id)).customer,
      startAt: new Date(end.getTime() + 3 * HOUR),
      endAt: new Date(end.getTime() + 20 * HOUR),
      allocatedUnits: unitIdsOf(rental.reservation).map(toId),
    });
    const review = await expectStatus(vendor.get(`/vendor/extension-requests/${request.id}`), 200);
    expect(review.body.conflicts.map((c) => c.reference)).toEqual([next.reference]);
    const res = await vendor.post(`/vendor/extension-requests/${request.id}/approve`, {});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EXTENSION_CONFLICT');
    expect((await ExtensionRequest.findById(request.id)).status).toBe('pending');
    expect((await reservationOf(rental.id)).extensions).toHaveLength(0);
    expect(await charges(rental.id)).toHaveLength(0);
  });

  it('changed terms need the customer’s acceptance before anything is applied', async () => {
    const rental = await checkedOutRental(vendor, customer, { units: 2 });
    const { request } = await requested(rental);
    // One unit comes back: only the other one is extended and charged now.
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${rental.id}/returns`,
        returnBody([unitIdsOf(rental.reservation)[0]]),
        idem(),
      ),
      200,
    );
    const approved = await expectStatus(
      vendor.post(`/vendor/extension-requests/${request.id}/approve`, {}),
      200,
    );
    expect(approved.body.outcome).toBe('revised');
    expect(approved.body.request.status).toBe('awaiting_customer');
    const revised = approved.body.request.revisedQuote;
    expect(revised.totalCharge).toBe(request.quote.totalCharge / 2);
    expect((await reservationOf(rental.id)).extensions).toHaveLength(0);
    expect(await charges(rental.id)).toHaveLength(0);
    expect(
      await BusinessEvent.countDocuments({
        reservation: toId(rental.id),
        type: 'extension.revised',
      }),
    ).toBe(1);

    const acceptUrl = `/customer/reservations/${ref(rental)}/extension-requests/${request.id}/accept`;
    // The original terms are no longer acceptable.
    const stale = await customer.post(acceptUrl, { quoteVersion: request.quote.quoteVersion });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('QUOTE_CHANGED');
    // Another customer cannot accept.
    await expectStatus(other.post(acceptUrl, { quoteVersion: revised.quoteVersion }), 404);

    const accepted = await expectStatus(
      customer.post(acceptUrl, { quoteVersion: revised.quoteVersion }),
      200,
    );
    expect(accepted.body).toMatchObject({ outcome: 'applied', request: { status: 'approved' } });
    expect((await charges(rental.id)).map((e) => e.amount)).toEqual([revised.totalCharge]);
    const again = await expectStatus(
      customer.post(acceptUrl, { quoteVersion: revised.quoteVersion }),
      200,
    );
    expect(again.body.replayed).toBe(true);
    expect(await charges(rental.id)).toHaveLength(1);
  });

  it('a request that is no longer possible expires instead of being applied', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const { request } = await requested(rental);
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${rental.id}/returns`,
        returnBody(unitIdsOf(rental.reservation)),
        idem(),
      ),
      200,
    );
    const res = await vendor.post(`/vendor/extension-requests/${request.id}/approve`, {});
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REQUEST_EXPIRED');
    const stored = await ExtensionRequest.findById(request.id);
    expect(stored).toMatchObject({ status: 'expired', open: false });
    expect((await reservationOf(rental.id)).extensions).toHaveLength(0);
  });
});
