import { createHash, randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EnvValidationError } from '../src/config/env.js';
import { runTransaction } from '../src/config/transactions.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { financialSummary } from '../src/modules/operations/common.js';
import { IncomingPayment } from '../src/modules/payments/incomingPayment.model.js';
import {
  attachReceipt,
  createPaymentIntent,
  grantGrace,
  postVerifiedDeposit,
  recordIncomingPayment,
  transitionIncoming,
  transitionIntent,
} from '../src/modules/payments/intents.service.js';
import { advanceTerms, paymentSettings } from '../src/modules/payments/payment.config.js';
import { PaymentIntent } from '../src/modules/payments/paymentIntent.model.js';
import { expireStaleHolds } from '../src/modules/reservations/expiry.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import {
  confirmBookingInSession,
  createReservationService,
} from '../src/modules/reservations/reservations.service.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { createInventoryApp, signedIn } from './inventoryHelpers.js';
import { at, insertReservation, stockedEquipment } from './reservationHelpers.js';

const MINUTE = 60 * 1000;
const settings = paymentSettings(
  testEnv({
    NAYAPAY_PAYEE_TITLE: 'RentFlow Rentals',
    NAYAPAY_PAYEE_ACCOUNT: '03001234567',
    PAYMENT_AMOUNT_COOLDOWN_MINUTES: '0',
  }),
);

let app;
let cleanup;
let vendor;
let slot = 0;

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
});
afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

/** A live pending booking with real units and the given refundable deposit. */
async function pendingBooking(depositTotal, { holdMinutes = 30 } = {}) {
  const stock = await stockedEquipment(vendor, { units: 1 });
  slot += 1;
  const doc = await insertReservation({
    units: stock.units,
    equipment: stock.equipment,
    startAt: at(slot * 30),
    endAt: at(slot * 30 + 24),
    status: 'pending_confirmation',
    holdExpiresAt: new Date(Date.now() + holdMinutes * MINUTE),
  });
  await Reservation.updateOne(
    { _id: doc._id },
    { $set: { 'pricing.depositTotal': depositTotal, 'pricing.totalPayable': depositTotal } },
  );
  return doc;
}

const openIntent = (reservation, now = new Date()) =>
  runTransaction((s) => createPaymentIntent(s, reservation._id, { settings, now }));

const receipt = (overrides = {}) => ({
  storageKey: `receipts/${randomUUID()}.png`,
  contentType: 'image/png',
  size: 1000,
  sha256: createHash('sha256').update(randomUUID()).digest('hex'),
  sourceInstitution: 'JazzCash',
  senderTxnId: `JC${randomUUID().slice(0, 10)}`,
  ...overrides,
});

const code = (promise) =>
  promise.then(
    () => 'ok',
    (error) => error.code,
  );

describe('configuration', () => {
  it('defaults to manual mode with a 40 min window and 15 min grace', () => {
    const s = paymentSettings(testEnv());
    expect(s).toMatchObject({
      mode: 'manual',
      advancePercent: 50,
      holdMinutes: 40,
      graceMinutes: 15,
    });
  });

  it('refuses prepaid mode without payee details, and grace above 15 min', () => {
    expect(() => testEnv({ BOOKING_CONFIRMATION_MODE: 'prepaid' })).toThrow(EnvValidationError);
    expect(() => testEnv({ PAYMENT_GRACE_MINUTES: '16' })).toThrow(EnvValidationError);
    expect(() => testEnv({ PAYMENT_ADVANCE_PERCENT: '40' })).toThrow(EnvValidationError);
  });
});

describe('advance terms (50% of the refundable deposit)', () => {
  it.each([
    [20000, 10000, 99, 99],
    [150, 75, 75, 75],
    [1, 1, 0, 0],
  ])('deposit %i → base %i, max top-up %i, capacity %i', (deposit, base, max, capacity) => {
    expect(advanceTerms(deposit, settings)).toMatchObject({
      baseAdvance: base,
      topUpMax: max,
      capacity,
      advanceRequired: true,
    });
  });

  it('needs no advance for a zero deposit', () => {
    expect(advanceTerms(0, settings).advanceRequired).toBe(false);
  });
});

describe('payment intents', () => {
  it('opens a 40 min window with a unique amount inside the deposit, and replays', async () => {
    const booking = await pendingBooking(20000);
    const now = new Date();
    const { intent } = await openIntent(booking, now);
    expect(intent.expectedAmount).toBeGreaterThanOrEqual(10001);
    expect(intent.expectedAmount).toBeLessThanOrEqual(10099);
    expect(intent.status).toBe('awaiting_payment');

    const fresh = await Reservation.findById(booking._id);
    expect(fresh.payment).toMatchObject({
      mode: 'prepaid',
      advanceRequired: intent.expectedAmount,
    });
    expect(fresh.holdExpiresAt.getTime()).toBe(now.getTime() + 40 * MINUTE);

    const again = await openIntent(booking);
    expect(again.replayed).toBe(true);
    expect(String(again.intent._id)).toBe(String(intent._id));
  });

  it('never hands one amount to two concurrent bookings; exhaustion is a clean 409', async () => {
    // Deposit 2 → base 1, only one possible payable amount (2).
    const [a, b] = [await pendingBooking(2), await pendingBooking(2)];
    const results = await Promise.all([code(openIntent(a)), code(openIntent(b))]);
    expect([...results].sort()).toEqual(['PAYMENT_AMOUNTS_EXHAUSTED', 'ok']);
    expect(await PaymentIntent.countDocuments({ amountLock: 2 })).toBe(1);
    const loser = results[0] === 'ok' ? b : a;
    expect((await Reservation.findById(loser._id)).payment).toBeNull();
  });

  it('releases an amount only after its intent closed and the cooldown ended', async () => {
    const holder = await Reservation.findOne({ 'payment.advanceRequired': 2 });
    const intent = await PaymentIntent.findById(holder.payment.intent);
    await runTransaction((s) =>
      transitionIntent(s, intent._id, { to: 'cancelled', actorType: 'system' }, settings),
    );
    const next = await pendingBooking(2);
    const { intent: reused } = await openIntent(next);
    expect(reused.expectedAmount).toBe(2);
    const old = await PaymentIntent.findById(intent._id);
    expect(old.amountLock).toBeUndefined();
    expect(old.bookingClosed).toBe(true);
  });

  it('refuses intents for zero-deposit and closed bookings', async () => {
    expect(await code(openIntent(await pendingBooking(0)))).toBe('NO_ADVANCE_REQUIRED');
    expect(await code(openIntent(await pendingBooking(500, { holdMinutes: -1 })))).toBe(
      'BOOKING_NOT_PAYABLE',
    );
  });
});

describe('receipts and duplicate evidence', () => {
  let intentA;
  let intentB;
  beforeAll(async () => {
    ({ intent: intentA } = await openIntent(await pendingBooking(3000)));
    ({ intent: intentB } = await openIntent(await pendingBooking(3000)));
  });
  const attach = (intent, r) =>
    runTransaction((s) => attachReceipt(s, intent._id, { receipt: r, actor: intent.customer }));

  it('moves the intent to verifying and replays the same image', async () => {
    const r = receipt();
    const first = await attach(intentA, r);
    expect(first.intent.status).toBe('verifying');
    expect(first.intent.receiptSubmittedAt).toBeInstanceOf(Date);
    expect((await attach(intentA, r)).replayed).toBe(true);
  });

  it('refuses the same image, a re-encoded copy (same sender TID) and a reused NayaPay id', async () => {
    const used = (await PaymentIntent.findById(intentA._id)).receipts[0];
    expect(await code(attach(intentB, receipt({ sha256: used.sha256 })))).toBe('DUPLICATE_RECEIPT');
    expect(
      await code(attach(intentB, receipt({ senderTxnId: used.senderTxnId.toLowerCase() }))),
    ).toBe('DUPLICATE_RECEIPT');
    await attach(intentA, receipt({ providerTxnId: 'NP-778899' }));
    expect(await code(attach(intentB, receipt({ providerTxnId: 'np778899' })))).toBe(
      'DUPLICATE_RECEIPT',
    );
  });

  it('refuses receipts from another customer or after the window', async () => {
    const other = new mongoose.Types.ObjectId();
    expect(
      await code(
        runTransaction((s) => attachReceipt(s, intentB._id, { receipt: receipt(), actor: other })),
      ),
    ).toBe('NOT_FOUND');
    const late = new Date(intentB.expiresAt.getTime() + MINUTE);
    expect(
      await code(
        runTransaction((s) =>
          attachReceipt(s, intentB._id, { receipt: receipt(), actor: intentB.customer, now: late }),
        ),
      ),
    ).toBe('PAYMENT_WINDOW_CLOSED');
  });
});

describe('single grace extension', () => {
  it('extends intent and hold once, only while verification is pending', async () => {
    const { intent } = await openIntent(await pendingBooking(4000));
    const grace = () => runTransaction((s) => grantGrace(s, intent._id, { settings }));
    expect(await code(grace())).toBe('GRACE_NOT_ALLOWED'); // no receipt yet

    await runTransaction((s) =>
      attachReceipt(s, intent._id, { receipt: receipt(), actor: intent.customer }),
    );
    const { intent: extended, reservation } = await grace();
    const until = intent.expiresAt.getTime() + 15 * MINUTE;
    expect(extended.graceUntil.getTime()).toBe(until);
    expect(reservation.holdExpiresAt.getTime()).toBe(until);
    expect(await code(grace())).toBe('GRACE_NOT_ALLOWED'); // never twice
  });
});

describe('incoming payments', () => {
  it('stores one email / transaction once', async () => {
    const input = {
      gmailMessageId: `gm-${randomUUID()}`,
      providerTxnId: `NP${randomUUID().slice(0, 8)}`,
      amount: 1234,
      receivedAt: new Date(),
      senderAccountTitle: 'Test Sender',
      sourceInstitution: 'JazzCash',
      authentication: { verified: true, from: 'service@nayapay.com', dkim: 'pass' },
    };
    const first = await runTransaction((s) => recordIncomingPayment(s, input));
    const byMessage = await runTransaction((s) => recordIncomingPayment(s, input));
    const byTxn = await runTransaction((s) =>
      recordIncomingPayment(s, { ...input, gmailMessageId: `gm-${randomUUID()}` }),
    );
    expect(first.replayed).toBe(false);
    expect(byMessage.replayed && byTxn.replayed).toBe(true);
    expect(await IncomingPayment.countDocuments({ amount: 1234 })).toBe(1);
  });
});

describe('atomic payment confirmation primitives', () => {
  it('confirms the booking and posts a refundable deposit once', async () => {
    const booking = await pendingBooking(6000);
    const { intent } = await openIntent(booking);
    await runTransaction((s) =>
      attachReceipt(s, intent._id, { receipt: receipt(), actor: intent.customer }),
    );
    const { incoming } = await runTransaction((s) =>
      recordIncomingPayment(s, {
        gmailMessageId: `gm-${randomUUID()}`,
        providerTxnId: `NP${randomUUID().slice(0, 8)}`,
        amount: intent.expectedAmount,
        receivedAt: new Date(),
        authentication: { verified: true },
      }),
    );

    const confirmed = await runTransaction(async (s) => {
      const matched = await transitionIncoming(s, incoming._id, {
        to: 'matched',
        actorType: 'system',
        set: { intent: intent._id, reservation: booking._id },
      });
      const doc = await confirmBookingInSession(s, booking._id, {
        via: 'payment',
        intentId: intent._id,
      });
      const entry = await postVerifiedDeposit(s, doc, { intent, incoming: matched });
      await transitionIntent(
        s,
        intent._id,
        {
          to: 'confirmed',
          actorType: 'system',
          set: { incomingPayment: matched._id, ledgerEntry: entry._id },
        },
        settings,
      );
      return doc;
    });

    expect(confirmed.status).toBe('confirmed');
    expect(confirmed.payment.confirmedVia).toBe('payment');
    const entries = await LedgerEntry.find({ reservation: booking._id }).lean();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      type: 'deposit_collected',
      method: 'nayapay',
      amount: intent.expectedAmount,
      actorType: 'system',
    });
    const summary = await financialSummary(confirmed);
    expect(summary).toMatchObject({ charges: 0, depositHeld: intent.expectedAmount });

    // The same incoming money can never be credited again.
    const matched = await IncomingPayment.findById(incoming._id);
    expect(
      await code(
        runTransaction(async (s) =>
          postVerifiedDeposit(s, await Reservation.findById(booking._id).session(s), {
            intent,
            incoming: matched,
          }),
        ),
      ),
    ).toBe('PAYMENT_ALREADY_POSTED');
  });

  it('confirms zero-deposit prepaid bookings without an intent', async () => {
    const booking = await pendingBooking(0);
    await Reservation.updateOne({ _id: booking._id }, { $set: { payment: { mode: 'prepaid' } } });
    const doc = await runTransaction((s) =>
      confirmBookingInSession(s, booking._id, { via: 'zero_deposit' }),
    );
    expect(doc.payment.confirmedVia).toBe('zero_deposit');
  });

  it('refuses the wrong intent, and payment confirmation of legacy bookings', async () => {
    const booking = await pendingBooking(5000);
    await openIntent(booking);
    const wrong = new mongoose.Types.ObjectId();
    expect(
      await code(
        runTransaction((s) =>
          confirmBookingInSession(s, booking._id, { via: 'payment', intentId: wrong }),
        ),
      ),
    ).toBe('PAYMENT_MISMATCH');
    const legacy = await pendingBooking(5000);
    expect(
      await code(
        runTransaction((s) => confirmBookingInSession(s, legacy._id, { via: 'zero_deposit' })),
      ),
    ).toBe('NOT_PREPAID');
  });
});

describe('vendor approval and expiry', () => {
  const reservations = createReservationService({ holdMinutes: 30 });
  const actor = { _id: new mongoose.Types.ObjectId() };

  it('keeps vendor approval for legacy bookings but refuses it for prepaid ones', async () => {
    const legacy = await pendingBooking(5000);
    expect((await reservations.confirm(legacy._id, actor, { note: '' })).status).toBe('confirmed');
    const prepaid = await pendingBooking(5000);
    await openIntent(prepaid);
    expect(await code(reservations.confirm(prepaid._id, actor, { note: '' }))).toBe(
      'PAYMENT_REQUIRED',
    );
  });

  it('expires the intent with its booking and never confirms it afterwards', async () => {
    const booking = await pendingBooking(7000);
    const { intent } = await openIntent(booking);
    const later = new Date(intent.expiresAt.getTime() + MINUTE);
    await expireStaleHolds({ now: later });
    const expired = await PaymentIntent.findById(intent._id);
    expect(expired).toMatchObject({ status: 'expired', bookingClosed: true });

    // A late payment may enter review, but review can never confirm the booking.
    await runTransaction((s) =>
      transitionIntent(s, intent._id, { to: 'needs_review', actorType: 'system' }, settings),
    );
    expect(
      await code(
        runTransaction((s) =>
          transitionIntent(s, intent._id, { to: 'confirmed', actorType: 'vendor' }, settings),
        ),
      ),
    ).toBe('BOOKING_CLOSED');
  });

  it('cancels the open intent when the booking is cancelled', async () => {
    const booking = await pendingBooking(8000);
    const { intent } = await openIntent(booking);
    await reservations.cancelByVendor(booking._id, actor, { reason: 'Customer asked' });
    expect((await PaymentIntent.findById(intent._id)).status).toBe('cancelled');
  });
});
