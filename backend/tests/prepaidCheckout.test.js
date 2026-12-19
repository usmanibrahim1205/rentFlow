import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { rentalTerms } from '../src/modules/ai/proposals.js';
import { PaymentIntent } from '../src/modules/payments/paymentIntent.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { expectStatus, signedIn, unique } from './inventoryHelpers.js';
import { at, book, quote, selection, stockedEquipment } from './reservationHelpers.js';

// Isolated prepaid configuration: the default (and every other suite) stays manual.
const PREPAID = {
  BOOKING_CONFIRMATION_MODE: 'prepaid',
  NAYAPAY_PAYEE_TITLE: 'RentFlow Rentals',
  NAYAPAY_PAYEE_ACCOUNT: '03001234567',
};

let app;
let uploadDir;
let vendor;
let customer;
let slot = 0;

beforeAll(async () => {
  await connectTestDatabase();
  uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-prepaid-'));
  app = createApp(testEnv({ ...PREPAID, UPLOAD_DIR: uploadDir }));
  vendor = await signedIn(app, 'vendor');
  customer = await signedIn(app, 'customer');
});
afterAll(async () => {
  await dropTestDatabase();
  await rm(uploadDir, { recursive: true, force: true });
});

const withDeposit = (securityDeposit) =>
  stockedEquipment(vendor, { pricing: { dailyRate: 3000, hourlyRate: null, securityDeposit } });

function period() {
  slot += 1;
  return { startAt: at(slot * 30), endAt: at(slot * 30 + 24) };
}

const bookOne = (who, stock, extra = {}) =>
  book(
    who,
    selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }], ...period(), ...extra }),
  );

const paymentOf = (who, reference) => who.get(`/customer/reservations/${reference}/payment`);

describe('prepaid checkout', () => {
  it('shows the advance in the quotation', async () => {
    const stock = await withDeposit(20000);
    const res = await expectStatus(
      quote(customer, selection({ items: [{ equipment: stock.equipment.slug, quantity: 1 }] })),
      200,
    );
    expect(res.body.quote.payment).toMatchObject({
      mode: 'prepaid',
      verification: 'automatic',
      minimumAdvance: 10000,
      maxTopUp: 99,
      holdMinutes: 40,
    });
  });

  it('creates the booking and its payment intent together, idempotently', async () => {
    const stock = await withDeposit(20000);
    const body = selection({
      items: [{ equipment: stock.equipment.slug, quantity: 1 }],
      ...period(),
    });
    const key = `k-${unique('prepaid')}`;
    const before = Date.now();
    const created = await expectStatus(book(customer, body, { key }), 201);
    const r = created.body.reservation;
    expect(r.status).toBe('pending_confirmation');
    expect(r.payment.mode).toBe('prepaid');
    expect(r.payment.advanceRequired).toBeGreaterThanOrEqual(10001);
    expect(r.payment.advanceRequired).toBeLessThanOrEqual(10099);
    const hold = new Date(r.holdExpiresAt).getTime() - before;
    expect(hold).toBeGreaterThan(39 * 60_000);
    expect(hold).toBeLessThanOrEqual(40 * 60_000 + 5_000);

    const replay = await expectStatus(book(customer, body, { key }), 200);
    expect(replay.body.reservation.reference).toBe(r.reference);
    const doc = await Reservation.findOne({ reference: r.reference });
    expect(await PaymentIntent.countDocuments({ reservation: doc._id })).toBe(1);

    const view = (await expectStatus(paymentOf(customer, r.reference), 200)).body.payment;
    expect(view).toMatchObject({
      state: 'awaiting_payment',
      payee: { title: 'RentFlow Rentals', account: '03001234567' },
      receiptUpload: { available: true, maxReceipts: 3 },
    });
    expect(view.amounts).toMatchObject({
      rentalCharges: 3000,
      depositRequired: 20000,
      minimumAdvance: 10000,
      payableNow: r.payment.advanceRequired,
      balanceAfterAdvance: 3000 + 20000 - r.payment.advanceRequired,
    });
    expect(new Date(view.deadline).getTime()).toBe(new Date(r.holdExpiresAt).getTime());
    expect(view.serverTime).toBeTruthy();
    const status = await expectStatus(
      customer.get(`/customer/reservations/${r.reference}/payment/status`),
      200,
    );
    expect(status.body.status.state).toBe('awaiting_payment');
  });

  it('enforces ownership and offers no client-side confirmation', async () => {
    const r = (await expectStatus(bookOne(customer, await withDeposit(5000)), 201)).body
      .reservation;
    const other = await signedIn(app, 'customer');
    expect((await paymentOf(other, r.reference)).status).toBe(404);
    expect(
      (await other.post(`/customer/reservations/${r.reference}/payment/cancel`, {})).status,
    ).toBe(404);
    const forged = await customer.post(`/customer/reservations/${r.reference}/payment/confirm`, {});
    expect(forged.status).toBe(404);
    // Vendor approval cannot bypass the payment either.
    const doc = await Reservation.findOne({ reference: r.reference });
    expect(
      (await vendor.post(`/vendor/reservations/${doc._id}/confirm`, { note: '' })).body.error.code,
    ).toBe('PAYMENT_REQUIRED');
  });

  it('applies to package bookings through the same flow', async () => {
    const stock = await withDeposit(8000);
    const pkg = (
      await expectStatus(
        vendor.post('/vendor/packages', {
          name: unique('Kit'),
          description: 'A test package',
          components: [{ equipment: stock.equipment.id, quantity: 1 }],
        }),
        201,
      )
    ).body.package;
    const res = await expectStatus(
      book(customer, selection({ packages: [{ package: pkg.slug, quantity: 1 }], ...period() })),
      201,
    );
    expect(res.body.reservation.payment.mode).toBe('prepaid');
    expect(res.body.reservation.payment.advanceRequired).toBeGreaterThan(4000);
  });

  it('confirms genuine zero-deposit bookings at once', async () => {
    const res = await expectStatus(bookOne(customer, await withDeposit(0)), 201);
    expect(res.body.reservation.status).toBe('confirmed');
    expect(res.body.reservation.payment.confirmedVia).toBe('zero_deposit');
    const view = (await paymentOf(customer, res.body.reservation.reference)).body.payment;
    expect(view.state).toBe('confirmed');
  });

  it('sends deposits too small for a unique amount to manual verification', async () => {
    const res = await expectStatus(bookOne(customer, await withDeposit(1)), 201);
    const r = res.body.reservation;
    expect(r).toMatchObject({ status: 'pending_confirmation', payment: { mode: 'manual' } });
    const view = (await paymentOf(customer, r.reference)).body.payment;
    expect(view).toMatchObject({ state: 'manual_verification', amounts: { payableNow: 1 } });
    expect(view.payee.account).toBe('03001234567');
    const doc = await Reservation.findOne({ reference: r.reference });
    // Phase 6: the shop's approval must record the advance it actually received.
    const refused = await vendor.post(`/vendor/reservations/${doc._id}/confirm`, { note: '' });
    expect(refused.body.error.code).toBe('ADVANCE_REQUIRED');
    const confirmed = await vendor.post(`/vendor/reservations/${doc._id}/confirm`, {
      note: '',
      advance: { amount: doc.payment.advanceRequired, method: 'cash', reference: '' },
    });
    expect(confirmed.body.reservation.status).toBe('confirmed');
  });

  it('refuses cleanly when unique amounts run out, leaving no reservation behind', async () => {
    // Deposit 2 → exactly one payable amount (Rs 2) exists.
    await expectStatus(bookOne(customer, await withDeposit(2)), 201);
    const second = await signedIn(app, 'customer');
    const stock = await withDeposit(2);
    const res = await bookOne(second, stock);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PAYMENT_AMOUNTS_EXHAUSTED');
    expect(await Reservation.countDocuments({ 'items.equipment': stock.equipment.id })).toBe(0);
  });

  it('lets the customer cancel an unpaid booking once', async () => {
    const r = (await expectStatus(bookOne(customer, await withDeposit(6000)), 201)).body
      .reservation;
    const cancel = () => customer.post(`/customer/reservations/${r.reference}/payment/cancel`, {});
    const done = await expectStatus(cancel(), 200);
    expect(done.body.payment.state).toBe('cancelled');
    expect(done.body.payment.payee).toBeNull();
    expect((await Reservation.findOne({ reference: r.reference })).status).toBe('cancelled');
    expect((await cancel()).body.error.code).toBe('PAYMENT_NOT_CANCELLABLE');
  });
});

describe('manual mode stays the default', () => {
  it('quotes and books exactly as before', async () => {
    const manual = createApp(testEnv({ UPLOAD_DIR: uploadDir }));
    const shopper = await signedIn(manual, 'customer');
    const stock = await withDeposit(5000);
    const body = selection({
      items: [{ equipment: stock.equipment.slug, quantity: 1 }],
      ...period(),
    });
    expect((await quote(shopper, body)).body.quote.payment).toEqual({ mode: 'manual' });
    const r = (await expectStatus(book(shopper, body), 201)).body.reservation;
    expect(r.payment).toBeNull();
    expect((await paymentOf(shopper, r.reference)).status).toBe(404);
  });
});

describe('Flo rental terms', () => {
  it('describe payment-based confirmation in prepaid mode', () => {
    const terms = rentalTerms({
      holdMinutes: 30,
      payment: { mode: 'prepaid', verification: 'automatic', holdMinutes: 40 },
    });
    expect(terms[0]).toMatch(/confirmed once your advance payment is verified/);
    expect(terms[0]).toMatch(/40 minutes/);
    expect(rentalTerms({ holdMinutes: 30 })[0]).toMatch(/shop reviews and confirms/);
  });
});
