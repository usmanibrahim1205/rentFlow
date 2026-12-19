import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BusinessEvent } from '../src/modules/automation/automation.models.js';
import { needsHandoff } from '../src/modules/automation/handoff.js';
import { planEvent } from '../src/modules/automation/planner.js';
import { createScriptedAiProvider } from '../src/modules/ai/providers.js';
import { EquipmentUnit } from '../src/modules/inventory/unit.model.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { ingestNayapayEmail } from '../src/modules/payments/emailIngestion.js';
import { IncomingPayment } from '../src/modules/payments/incomingPayment.model.js';
import { evaluatePair, graceEligibility } from '../src/modules/payments/matching.service.js';
import { PaymentIntent } from '../src/modules/payments/paymentIntent.model.js';
import { expireStaleHolds } from '../src/modules/reservations/expiry.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { paymentEmailPayload } from '../../integrations/n8n/phase2/gmail.mjs';
import { op } from '../src/utils/query.js';
import { createAiApp } from './aiHelpers.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

/*
 * Phase 5: deterministic matching and automatic confirmation. NayaPay emails use the
 * synthetic fixture (fixtures/nayapay); receipts are read by a scripted Gemini.
 */
const PAYEE = 'RentFlow Rentals';
const PREPAID = {
  BOOKING_CONFIRMATION_MODE: 'prepaid',
  NAYAPAY_PAYEE_TITLE: PAYEE,
  NAYAPAY_PAYEE_ACCOUNT: '03001234567',
  NAYAPAY_EMAIL_DOMAINS: 'nayapay.com',
  NAYAPAY_GMAIL_ADDRESS: 'payments-inbox@example.test',
  AI_RECEIPT_PER_MINUTE: '60',
  AI_RECEIPT_PER_DAY: '500',
};
const FIXTURE = JSON.parse(
  readFileSync(new URL('./fixtures/nayapay/incoming-raast.json', import.meta.url), 'utf8'),
);

let script = [];
const gemini = createScriptedAiProvider([
  (request) => (typeof script[0] === 'function' ? script[0](request) : script[0]),
]);
const submit = (args) => ({ calls: [{ id: 'r', name: 'submitReceiptFields', args }] });

let ctx;
let vendor;
let matcher;
let slot = 0;
let shade = 3;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAiApp({ env: PREPAID, vendorAiProviders: { text: gemini, image: gemini } });
  matcher = ctx.app.locals.paymentMatcher;
  vendor = await signedIn(ctx.app, 'vendor');
});
afterAll(async () => {
  await sleep(300); // background readings/matching settle before the database goes
  await dropTestDatabase();
  await ctx.cleanup();
});

// ---- helpers ------------------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');
const MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const pk = (d) => new Date(d.getTime() + 5 * 3600_000); // wall clock in Pakistan
/** As NayaPay prints it: "19 Dec 2026, 12:47 AM". */
const nayapayTime = (d) => {
  const t = pk(d);
  const h = t.getUTCHours() % 12 || 12;
  return `${t.getUTCDate()} ${MON[t.getUTCMonth()]} ${t.getUTCFullYear()}, ${h}:${pad(t.getUTCMinutes())} ${t.getUTCHours() < 12 ? 'AM' : 'PM'}`;
};
/** As a wallet receipt prints it: "12/12/2026 15:45". */
const receiptTime = (d) => {
  const t = pk(d);
  return `${pad(t.getUTCDate())}/${pad(t.getUTCMonth() + 1)}/${t.getUTCFullYear()} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
};
const nextMinute = (d = new Date()) => new Date(Math.ceil(d.getTime() / 60_000) * 60_000 + 60_000);

async function png() {
  shade += 11;
  return sharp({
    create: { width: 120, height: 160, channels: 3, background: { r: shade % 255, g: 60, b: 90 } },
  })
    .png()
    .toBuffer();
}

async function prepaidBooking(customer, { units = 1 } = {}) {
  const stock = await stockedEquipment(vendor, {
    units,
    pricing: { dailyRate: 2500, hourlyRate: null, securityDeposit: 20000 },
  });
  slot += 1;
  const res = await expectStatus(
    book(
      customer,
      selection({
        items: [{ equipment: stock.equipment.slug, quantity: 1 }],
        startAt: at(2000 + slot * 30),
        endAt: at(2000 + slot * 30 + 24),
      }),
    ),
    201,
  );
  const reservation = await Reservation.findOne({ reference: res.body.reservation.reference });
  const intent = await PaymentIntent.findById(reservation.payment.intent);
  return { reference: reservation.reference, reservation, intent, amount: intent.expectedAmount };
}

const receiptFields = (amount, paidAt, overrides = {}) => ({
  documentKind: 'payment_receipt',
  senderAccountTitle: 'ALI RAZA',
  amount: `Rs. ${amount.toLocaleString('en-US')}`,
  currency: 'PKR',
  sourceInstitution: 'JazzCash',
  senderTxnId: `JC${randomBytes(5).toString('hex')}`,
  transactionAt: receiptTime(paidAt),
  receiverAccountTitle: PAYEE,
  receiverAccount: '',
  transactionStatus: 'Successful',
  reference: '',
  ...overrides,
});

async function uploadReceipt(customer, reference, fields) {
  script = [submit(fields)];
  const csrf = (await customer.agent.get('/api/v1/auth/csrf')).body.csrfToken;
  const res = await customer.agent
    .post(`/api/v1/customer/reservations/${reference}/payment/receipts`)
    .set('X-CSRF-Token', csrf)
    .attach('receipt', await png(), { filename: 'r.png', contentType: 'image/png' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  for (let i = 0; i < 150; i += 1) {
    const view = (await customer.get(`/customer/reservations/${reference}/payment`)).body.payment;
    const status = view.receipts.items.at(-1)?.extraction.status;
    if (status && !['queued', 'pending'].includes(status)) return view;
    await sleep(25);
  }
  throw new Error('reading did not finish');
}

/** A genuine-layout NayaPay email for `amount`, paid at `paidAt`, handed over like workflow 05. */
async function nayapayEmail(
  amount,
  paidAt,
  { sender = 'Ali Raza', payee = PAYEE, time = true, txn } = {},
) {
  const shown = amount.toLocaleString('en-US');
  let html = FIXTURE.html
    .replaceAll('Rs. 1<', `Rs. ${shown}<`)
    .replaceAll(' Rs. 1 ', ` Rs. ${shown} `)
    .replace(
      '30000000000000000000001234',
      txn ?? `3${Date.now()}${randomBytes(4).readUInt32BE()}`.slice(0, 26),
    )
    .replace('19 Dec 2026, 12:47 AM', time ? nayapayTime(paidAt) : '');
  const parts = html.split('-->Ali Raza<');
  html = `${parts[0]}-->${sender}<${parts[1]}-->${payee}<${parts.slice(2).join('-->Ali Raza<')}`;
  const headers = FIXTURE.headers.map((h) =>
    h.name === 'Subject' ? { ...h, value: `You got Rs. ${shown} from ${sender} 🎉` } : h,
  );
  const payload = paymentEmailPayload(
    {
      id: randomBytes(8).toString('hex'),
      threadId: randomBytes(8).toString('hex'),
      internalDate: String(Date.now()),
      payload: {
        mimeType: 'text/html',
        headers,
        body: { data: Buffer.from(html).toString('base64url') },
      },
    },
    {},
  );
  const result = await ingestNayapayEmail(payload, { env: ctx.env });
  expect(result.outcome, JSON.stringify(result)).toMatch(/accepted|duplicate|needs_review/);
  return result;
}

const state = async (booking) => ({
  reservation: await Reservation.findById(booking.reservation._id).lean(),
  intent: await PaymentIntent.findById(booking.intent._id).lean(),
  ledger: await LedgerEntry.find({ reservation: booking.reservation._id }).lean(),
  verified: await BusinessEvent.countDocuments({
    type: 'payment.verified',
    reservation: booking.reservation._id,
  }),
  confirmedEvents: await BusinessEvent.countDocuments({
    type: 'reservation.confirmed',
    reservation: booking.reservation._id,
  }),
});

function expectConfirmed(s, amount) {
  expect(s.reservation.status).toBe('confirmed');
  expect(s.reservation.payment.confirmedVia).toBe('payment');
  expect(s.intent.status).toBe('confirmed');
  expect(s.ledger).toHaveLength(1);
  expect(s.ledger[0]).toMatchObject({ type: 'deposit_collected', amount, method: 'nayapay' });
  expect(String(s.intent.ledgerEntry)).toBe(String(s.ledger[0]._id));
  expect(s.verified).toBe(1);
  expect(s.confirmedEvents).toBe(1);
}

function expectUnconfirmed(s) {
  expect(s.reservation.status).not.toBe('confirmed');
  expect(s.ledger).toHaveLength(0);
  expect(s.verified).toBe(0);
}

let customer;
beforeEach(async () => {
  customer = await signedIn(ctx.app, 'customer');
});

// ---- tests ----------------------------------------------------------------------------------

describe('exact matches in either order', () => {
  it('receipt first, then the NayaPay email → confirmed atomically', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    const email = await nayapayEmail(b.amount, paidAt);
    expect(await matcher.matchIncoming(email.incomingPaymentId)).toMatchObject({
      result: 'confirmed',
    });
    const s = await state(b);
    expectConfirmed(s, b.amount);
    const incoming = await IncomingPayment.findById(email.incomingPaymentId).lean();
    expect(incoming).toMatchObject({ status: 'matched', matchDecision: { action: 'confirm' } });
    expect(String(incoming.intent)).toBe(String(b.intent._id));
    // The checkout shows success only now that it is committed.
    const view = (await customer.get(`/customer/reservations/${b.reference}/payment`)).body.payment;
    expect(view.state).toBe('confirmed');
  });

  it('email first waits for the receipt, then confirms when the reading completes', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    const email = await nayapayEmail(b.amount, paidAt);
    expect(await matcher.matchIncoming(email.incomingPaymentId)).toMatchObject({
      result: 'wait',
      reasons: ['waiting_for_receipt'],
    });
    expectUnconfirmed(await state(b));
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    await matcher.matchIntent(b.intent._id); // also triggered by the finished reading
    expectConfirmed(await state(b), b.amount);
  });
});

describe('duplicates and concurrency', () => {
  it('simultaneous matchers, retries and a resent email confirm exactly once', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    const txn = `39${Date.now()}`.padEnd(26, '7');
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    const email = await nayapayEmail(b.amount, paidAt, { txn });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => matcher.matchIncoming(email.incomingPaymentId)),
    );
    expect(results.filter((r) => r.result === 'confirmed')).toHaveLength(1);
    await matcher.matchIntent(b.intent._id);
    await matcher.sweep();
    expect((await nayapayEmail(b.amount, paidAt, { txn })).outcome).toBe('duplicate');
    expectConfirmed(await state(b), b.amount);
  });

  it('a second payment for an already paid booking is kept for refund review', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    await matcher.matchIncoming((await nayapayEmail(b.amount, paidAt)).incomingPaymentId);
    const again = await nayapayEmail(b.amount, paidAt);
    expect(await matcher.matchIncoming(again.incomingPaymentId)).toMatchObject({
      result: 'review',
      reasons: ['booking_already_paid'],
    });
    expect((await IncomingPayment.findById(again.incomingPaymentId)).status).toBe('needs_review');
    expectConfirmed(await state(b), b.amount);
  });

  it('two unmatched payments of the same amount in one window go to review', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    const first = await nayapayEmail(b.amount, paidAt);
    const second = await nayapayEmail(b.amount, paidAt);
    expect(first.incomingPaymentId).not.toEqual(second.incomingPaymentId);
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    // A completed reading can be visible while its background match is still running.
    await matcher.matchIntent(b.intent._id);
    const both = await IncomingPayment.find({ candidateIntent: b.intent._id }).lean();
    expect(both.map((p) => p.status)).toEqual(['needs_review', 'needs_review']);
    expect(both.flatMap((p) => p.matchDecision.reasons)).toContain('multiple_payments');
    expect((await PaymentIntent.findById(b.intent._id)).reviewReasons).toContain(
      'multiple_payments',
    );
    expectUnconfirmed(await state(b));
  });

  it('pauses automatic confirmation while retaining the incoming payment and booking', async () => {
    const paused = await createAiApp({
      env: { ...PREPAID, PAYMENT_AUTO_CONFIRM_PAUSED: 'true' },
      vendorAiProviders: { text: gemini, image: gemini },
    });
    try {
      const pausedCustomer = await signedIn(paused.app, 'customer');
      const b = await prepaidBooking(pausedCustomer);
      const paidAt = nextMinute();
      await uploadReceipt(pausedCustomer, b.reference, receiptFields(b.amount, paidAt));
      const email = await nayapayEmail(b.amount, paidAt);

      expect(
        await paused.app.locals.paymentMatcher.matchIncoming(email.incomingPaymentId),
      ).toMatchObject({ result: 'wait', reasons: ['automatic_confirmation_paused'] });
      expectUnconfirmed(await state(b));
      expect((await IncomingPayment.findById(email.incomingPaymentId)).status).toBe('received');
    } finally {
      await paused.cleanup();
    }
  });
});

describe('mismatches and missing evidence → manual review', () => {
  it.each([
    ['sender_title_mismatch', { senderAccountTitle: 'Bilal Khan' }],
    ['institution_mismatch', { sourceInstitution: 'Meezan Bank' }],
    ['receipt_amount_mismatch', { amount: 'Rs. 99' }],
    ['receipt_time_missing', { transactionAt: '' }],
    ['receipt_time_mismatch', { transactionAt: '01/01/2026 10:00' }],
    ['receipt_payee_mismatch', { receiverAccountTitle: 'Someone Else' }],
  ])('%s', async (reason, override) => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt, override));
    const email = await nayapayEmail(b.amount, paidAt);
    const r = await matcher.matchIncoming(email.incomingPaymentId);
    expect(r.result).toBe('review');
    expect(r.reasons).toContain(reason);
    const s = await state(b);
    expectUnconfirmed(s);
    expect(s.intent).toMatchObject({ status: 'needs_review' });
    expect(s.intent.reviewReasons).toContain(reason);
    expect(s.reservation.status).toBe('pending_confirmation'); // the shop decides later
  });

  it('never trusts customer corrections over the receipt reading', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    const view = await uploadReceipt(
      customer,
      b.reference,
      receiptFields(b.amount, paidAt, { senderAccountTitle: 'Bilal Khan' }),
    );
    await expectStatus(
      customer.patch(
        `/customer/reservations/${b.reference}/payment/receipts/${view.receipts.items[0].id}/details`,
        { senderAccountTitle: 'Ali Raza' },
      ),
      200,
    );
    const r = await matcher.matchIncoming((await nayapayEmail(b.amount, paidAt)).incomingPaymentId);
    expect(r.reasons).toContain('sender_title_mismatch');
    expectUnconfirmed(await state(b));
  });

  it('refuses a payment without a reliable transaction time, or to another payee', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    const untimed = await nayapayEmail(b.amount, paidAt, { time: false });
    expect(await matcher.matchIncoming(untimed.incomingPaymentId)).toMatchObject({
      result: 'review',
      reasons: ['transaction_time_missing'],
    });
    const elsewhere = await nayapayEmail(b.amount, paidAt, { payee: 'Other Shop' });
    const r = await matcher.matchIncoming(elsewhere.incomingPaymentId);
    expect(r.reasons).toContain('payee_mismatch');
    expectUnconfirmed(await state(b));
  });

  it('a payment for an unknown amount is preserved for reconciliation', async () => {
    const email = await nayapayEmail(987_654, nextMinute());
    expect(await matcher.matchIncoming(email.incomingPaymentId)).toMatchObject({
      result: 'review',
      reasons: ['no_matching_booking'],
    });
  });

  it('decides timing from the NayaPay transaction time, to the minute', () => {
    const intent = {
      status: 'verifying',
      expectedAmount: 10_037,
      windowOpenedAt: new Date('2026-12-19T10:00:30Z'),
      expiresAt: new Date('2026-12-19T10:40:30Z'),
      payee: { title: PAYEE },
      receipts: [],
    };
    const incoming = (t) => ({
      _id: 'x',
      status: 'received',
      amount: 10_037,
      currency: 'PKR',
      authentication: { verified: true },
      transactionAt: new Date(t),
      destinationAccountTitle: PAYEE,
    });
    const now = new Date('2026-12-19T10:30:00Z');
    expect(
      evaluatePair({ incoming: incoming('2026-12-19T10:00:00Z'), intent, now }).reasons,
    ).toEqual(['payment_opening_minute_ambiguous']);
    expect(evaluatePair({ incoming: incoming('2026-12-19T10:01:00Z'), intent, now }).action).toBe(
      'wait',
    );
    expect(
      evaluatePair({ incoming: incoming('2026-12-19T09:59:00Z'), intent, now }).reasons,
    ).toEqual(['paid_before_window']);
    expect(
      evaluatePair({ incoming: incoming('2026-12-19T10:40:00Z'), intent, now }).reasons,
    ).toEqual(['payment_time_ambiguous']);
    expect(
      evaluatePair({ incoming: incoming('2026-12-19T10:41:00Z'), intent, now }).reasons,
    ).toEqual(['paid_after_window']);
  });
});

describe('expiry, grace and late payments', () => {
  it('a late payment never revives an expired booking', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    await expireStaleHolds({ now: new Date(Date.now() + 3 * 3600_000) });
    const email = await nayapayEmail(b.amount, paidAt);
    const r = await matcher.matchIncoming(email.incomingPaymentId);
    expect(r).toMatchObject({ result: 'review', reasons: ['booking_closed'] });
    const s = await state(b);
    expect(s.reservation.status).toBe('expired');
    expectUnconfirmed(s);
  });

  it('matching and expiry racing at the hold boundary never both win', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    const email = await nayapayEmail(b.amount, paidAt);
    const late = new Date(Date.now() + 3 * 3600_000);
    await Promise.allSettled([
      matcher.matchIncoming(email.incomingPaymentId),
      expireStaleHolds({ now: late }),
    ]);
    const s = await state(b);
    if (s.reservation.status === 'confirmed') expectConfirmed(s, b.amount);
    else {
      expect(s.reservation.status).toBe('expired');
      expectUnconfirmed(s);
    }
  });

  it('grants the one-time grace only for genuinely pending verification', async () => {
    const b = await prepaidBooking(customer);
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, nextMinute()));
    const soon = new Date(Date.now() + 2 * 60_000);
    await PaymentIntent.updateOne({ _id: b.intent._id }, { $set: { expiresAt: soon } });
    await Reservation.updateOne({ _id: b.reservation._id }, { $set: { holdExpiresAt: soon } });
    expect(await matcher.grantDueGrace()).toBe(1);
    expect(await matcher.grantDueGrace()).toBe(0); // once only
    const s = await state(b);
    expect(s.intent.graceUntil.getTime() - soon.getTime()).toBe(15 * 60_000);
    expect(s.reservation.holdExpiresAt.getTime()).toBe(s.intent.graceUntil.getTime());

    const mismatch = await prepaidBooking(customer);
    await uploadReceipt(
      customer,
      mismatch.reference,
      receiptFields(mismatch.amount, nextMinute(), { amount: 'Rs. 5' }),
    );
    const intent = await PaymentIntent.findById(mismatch.intent._id);
    intent.expiresAt = soon;
    expect(graceEligibility(intent, new Date())).toMatchObject({
      eligible: false,
      reason: 'amount_mismatch',
    });
  });
});

describe('rollback and recovery', () => {
  it('rolls everything back when the booking cannot be confirmed', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    const email = await nayapayEmail(b.amount, paidAt);
    await EquipmentUnit.updateMany(
      { _id: op({ $in: b.reservation.allocatedUnits }) },
      { $set: { status: 'maintenance' } },
    );
    await expect(matcher.matchIncoming(email.incomingPaymentId)).rejects.toMatchObject({
      code: 'ALLOCATION_INVALID',
    });
    const s = await state(b);
    expectUnconfirmed(s);
    expect(s.intent.status).toBe('verifying');
    expect((await IncomingPayment.findById(email.incomingPaymentId)).status).toBe('received');
    await EquipmentUnit.updateMany(
      { _id: op({ $in: b.reservation.allocatedUnits }) },
      { $set: { status: 'available' } },
    );
    // Recovery picks it up once the cause is gone.
    await matcher.sweep();
    expectConfirmed(await state(b), b.amount);
  });

  it('the recovery sweep completes interrupted readings and matching after a restart', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    // Simulate a crash mid-reading: the stored reading is stuck in `pending`.
    await PaymentIntent.updateOne(
      { _id: b.intent._id },
      {
        $set: {
          'receipts.0.extraction': {
            status: 'pending',
            startedAt: new Date(Date.now() - 10 * 60_000),
            attempts: 1,
          },
        },
      },
    );
    const email = await nayapayEmail(b.amount, paidAt); // and the trigger never ran
    script = [submit(receiptFields(b.amount, paidAt))];
    const report = await matcher.sweep();
    expect(report.readings).toBe(1);
    await matcher.sweep();
    expect((await IncomingPayment.findById(email.incomingPaymentId)).status).toBe('matched');
    expectConfirmed(await state(b), b.amount);
  });
});

describe('notifications and legacy bookings', () => {
  it('a zero-deposit booking sends one customer message, not two', async () => {
    const stock = await stockedEquipment(vendor, {
      pricing: { dailyRate: 2000, hourlyRate: null, securityDeposit: 0 },
    });
    const res = await expectStatus(
      book(
        customer,
        selection({
          items: [{ equipment: stock.equipment.slug, quantity: 1 }],
          startAt: at(4000),
          endAt: at(4024),
        }),
      ),
      201,
    );
    const doc = await Reservation.findOne({ reference: res.body.reservation.reference });
    expect(doc.payment.confirmedVia).toBe('zero_deposit');
    const confirmed = await BusinessEvent.findOne({
      type: 'reservation.confirmed',
      reservation: doc._id,
    }).lean();
    expect(confirmed.data.notifyCustomer).toBe(false);
    expect(needsHandoff(confirmed)).toBe(false);
    expect((await planEvent(confirmed, { env: ctx.env })).notifications).toBe(0);
  });

  it('a verified payment notifies the shop once and is a deposit, not revenue', async () => {
    const b = await prepaidBooking(customer);
    const paidAt = nextMinute();
    await uploadReceipt(customer, b.reference, receiptFields(b.amount, paidAt));
    await matcher.matchIncoming((await nayapayEmail(b.amount, paidAt)).incomingPaymentId);
    const event = await BusinessEvent.findOne({
      type: 'payment.verified',
      reservation: b.reservation._id,
    }).lean();
    const planned = await planEvent(event, { env: ctx.env });
    expect(planned.notifications).toBeGreaterThan(0);
    const s = await state(b);
    expect(s.ledger.map((e) => e.type)).toEqual(['deposit_collected']);
  });
});
