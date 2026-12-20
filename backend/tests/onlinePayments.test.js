import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import mongoose from 'mongoose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createScriptedAiProvider } from '../src/modules/ai/providers.js';
import { executeTool } from '../src/modules/ai/tools.js';
import { runExtensionAutomation } from '../src/modules/autopilot/extensions.js';
import { financeTools } from '../src/modules/businessAi/tools/finance.js';
import { ExtensionRequest } from '../src/modules/operations/extensionRequest.model.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { ingestNayapayEmail } from '../src/modules/payments/emailIngestion.js';
import { chooseAmount } from '../src/modules/payments/online.service.js';
import { PaymentIntent } from '../src/modules/payments/paymentIntent.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { paymentEmailPayload } from '../../integrations/n8n/phase2/gmail.mjs';
import { createAiApp, toolContext } from './aiHelpers.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, signedIn } from './inventoryHelpers.js';
import { checkoutBody, HOUR, idem, MINUTE, shiftPeriod } from './lifecycleHelpers.js';
import { at, book, selection, stockedEquipment } from './reservationHelpers.js';

/*
 * Phase 2/5: purpose-specific online payments (remaining deposit, charges, extensions)
 * through the same NayaPay email + Gemini receipt + deterministic matcher as advances.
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
let customer;
let slot = 0;
let shade = 7;

beforeAll(async () => {
  await connectTestDatabase();
  ctx = await createAiApp({ env: PREPAID, vendorAiProviders: { text: gemini, image: gemini } });
  matcher = ctx.app.locals.paymentMatcher;
  vendor = await signedIn(ctx.app, 'vendor');
});
afterAll(async () => {
  await sleep(300);
  await dropTestDatabase();
  await ctx.cleanup();
});
beforeEach(async () => {
  customer = await signedIn(ctx.app, 'customer');
});

const pad = (n) => String(n).padStart(2, '0');
const MON = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const pk = (d) => new Date(d.getTime() + 5 * 3600_000);
const nayapayTime = (d) => {
  const t = pk(d);
  const h = t.getUTCHours() % 12 || 12;
  return `${t.getUTCDate()} ${MON[t.getUTCMonth()]} ${t.getUTCFullYear()}, ${h}:${pad(t.getUTCMinutes())} ${t.getUTCHours() < 12 ? 'AM' : 'PM'}`;
};
const receiptTime = (d) => {
  const t = pk(d);
  return `${pad(t.getUTCDate())}/${pad(t.getUTCMonth() + 1)}/${t.getUTCFullYear()} ${pad(t.getUTCHours())}:${pad(t.getUTCMinutes())}`;
};
const nextMinute = (d = new Date()) => new Date(Math.ceil(d.getTime() / 60_000) * 60_000 + 60_000);

async function png() {
  shade += 13;
  return sharp({
    create: { width: 120, height: 160, channels: 3, background: { r: shade % 255, g: 90, b: 40 } },
  })
    .png()
    .toBuffer();
}

const receiptFields = (amount, paidAt) => ({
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
});

async function upload(path, viewPath, amount, paidAt) {
  script = [submit(receiptFields(amount, paidAt))];
  const csrf = (await customer.agent.get('/api/v1/auth/csrf')).body.csrfToken;
  const res = await customer.agent
    .post(`/api/v1${path}`)
    .set('X-CSRF-Token', csrf)
    .attach('receipt', await png(), { filename: 'r.png', contentType: 'image/png' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  for (let i = 0; i < 150; i += 1) {
    const intent = await PaymentIntent.findOne({}).sort({ updatedAt: -1 }).lean();
    const status = intent?.receipts?.at(-1)?.extraction?.status;
    if (status && !['queued', 'pending'].includes(status)) return viewPath;
    await sleep(25);
  }
  throw new Error('reading did not finish');
}

async function nayapayEmail(amount, paidAt) {
  const shown = amount.toLocaleString('en-US');
  let html = FIXTURE.html
    .replaceAll('Rs. 1<', `Rs. ${shown}<`)
    .replaceAll(' Rs. 1 ', ` Rs. ${shown} `)
    .replace(
      '30000000000000000000001234',
      `3${Date.now()}${randomBytes(4).readUInt32BE()}`.slice(0, 26),
    )
    .replace('19 Dec 2026, 12:47 AM', nayapayTime(paidAt));
  const parts = html.split('-->Ali Raza<');
  html = `${parts[0]}-->Ali Raza<${parts[1]}-->${PAYEE}<${parts.slice(2).join('-->Ali Raza<')}`;
  const headers = FIXTURE.headers.map((h) =>
    h.name === 'Subject' ? { ...h, value: `You got Rs. ${shown} from Ali Raza 🎉` } : h,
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
  expect(result.outcome, JSON.stringify(result)).toMatch(/accepted|duplicate/);
  return result;
}

/** A prepaid booking confirmed by its advance (the existing flow). */
async function paidBooking({ startAt, endAt } = {}) {
  const stock = await stockedEquipment(vendor, {
    units: 1,
    pricing: { dailyRate: 2500, hourlyRate: 200, securityDeposit: 20000 },
  });
  slot += 1;
  const res = await expectStatus(
    book(
      customer,
      selection({
        items: [{ equipment: stock.equipment.slug, quantity: 1 }],
        startAt: startAt ?? at(3000 + slot * 30),
        endAt: endAt ?? at(3000 + slot * 30 + 24),
      }),
    ),
    201,
  );
  const reference = res.body.reservation.reference;
  const reservation = await Reservation.findOne({ reference });
  const intent = await PaymentIntent.findById(reservation.payment.intent);
  const paidAt = nextMinute();
  await upload(
    `/customer/reservations/${reference}/payment/receipts`,
    null,
    intent.expectedAmount,
    paidAt,
  );
  const email = await nayapayEmail(intent.expectedAmount, paidAt);
  expect(await matcher.matchIncoming(email.incomingPaymentId)).toMatchObject({
    result: 'confirmed',
  });
  return { reference, id: String(reservation._id), advance: intent.expectedAmount };
}

const ledgerOf = (id) => LedgerEntry.find({ reservation: id }).lean();

describe('unique online amounts', () => {
  it('uses the exact amount when free, otherwise a transparent shortfall that never adds a charge', () => {
    const none = new Set();
    expect(
      chooseAmount({
        depositPart: 5000,
        chargesPart: 2500,
        depositHeldAfter: 0,
        taken: none,
        allowShortfall: true,
      }),
    ).toMatchObject({ amount: 7500, shortfall: 0 });
    const exactTaken = new Set([7500]);
    const withDeposit = chooseAmount({
      depositPart: 5000,
      chargesPart: 2500,
      depositHeldAfter: 0,
      taken: exactTaken,
      allowShortfall: true,
    });
    expect(withDeposit.amount).toBeLessThan(7500);
    expect(withDeposit.amount).toBeGreaterThanOrEqual(7401);
    expect(withDeposit.from).toBe('deposit');
    // Charges only, no deposit to cover a shortfall: no online amount at all.
    expect(
      chooseAmount({
        depositPart: 0,
        chargesPart: 2500,
        depositHeldAfter: 0,
        taken: new Set([2500]),
        allowShortfall: true,
      }),
    ).toBeNull();
    // A held deposit covers at most what it holds.
    const covered = chooseAmount({
      depositPart: 0,
      chargesPart: 2500,
      depositHeldAfter: 3,
      taken: new Set([2500]),
      allowShortfall: true,
    });
    expect(covered.shortfall).toBeLessThanOrEqual(3);
    expect(covered.from).toBe('charges');
  });
});

describe('balance payments', () => {
  it('pays the remaining deposit and rental online, credited exactly once and split correctly', async () => {
    const b = await paidBooking();
    let view = (
      await expectStatus(customer.get(`/customer/reservations/${b.reference}/payments`), 200)
    ).body;
    expect(view.available).toBe(true);
    expect(view.payable.deposit).toBe(20000 - b.advance);
    expect(view.payable.charges).toBe(2500);

    view = (
      await expectStatus(customer.post(`/customer/reservations/${b.reference}/payments`, {}), 201)
    ).body;
    const { intent } = view;
    expect(intent).toMatchObject({ purpose: 'balance', state: 'awaiting_payment' });
    expect(intent.amount).toBe(intent.deposit + intent.charges);
    expect(intent.amount).toBeLessThanOrEqual(view.payable.total);
    // Replays return the same open payment.
    const again = (
      await expectStatus(customer.post(`/customer/reservations/${b.reference}/payments`, {}), 200)
    ).body;
    expect(again.intent.id).toBe(intent.id);

    const paidAt = nextMinute();
    await upload(
      `/customer/reservations/${b.reference}/payments/receipts`,
      null,
      intent.amount,
      paidAt,
    );
    const email = await nayapayEmail(intent.amount, paidAt);
    expect(await matcher.matchIncoming(email.incomingPaymentId)).toMatchObject({
      result: 'confirmed',
    });
    expect(await matcher.matchIncoming(email.incomingPaymentId)).not.toMatchObject({
      result: 'confirmed',
    });

    const entries = await ledgerOf(b.id);
    const online = entries.filter(
      (e) => String(e.incomingPayment) === String(email.incomingPaymentId),
    );
    expect(online.map((e) => [e.type, e.amount]).sort()).toEqual(
      [
        ['deposit_collected', intent.deposit],
        ['rental_payment', intent.charges],
      ]
        .filter(([, a]) => a > 0)
        .sort(),
    );
    view = (await customer.get(`/customer/reservations/${b.reference}/payments`)).body;
    expect(view.intent.state).toBe('confirmed');
    // Only the disclosed identification shortfall (if any) remains, on the deposit.
    expect(view.payable.charges).toBe(0);
    expect(view.payable.deposit).toBe(intent.identificationShortfall);

    const booking = await Reservation.findById(b.id).lean();
    const details = await executeTool(
      { name: 'getMyRentalDetails', args: { reference: b.reference } },
      toolContext(ctx.app, { _id: booking.customer, role: 'customer' }, ctx.env),
    );
    expect(details).toMatchObject({ ok: true, data: { balance: 0, paymentStatus: 'settled' } });
    const financials = financeTools.find(({ name }) => name === 'rentalFinancials');
    const vendorDetails = await financials.run(
      { reference: b.reference },
      { remember() {}, blocks: { add() {} } },
    );
    expect(vendorDetails).toMatchObject({
      ok: true,
      data: { balance: 0, rentalChargePosted: false, paymentsReceived: intent.charges },
    });
  });
});

describe('extensions', () => {
  it('holds the extra time while the customer pays, then approves automatically', async () => {
    const now = Date.now();
    const b = await paidBooking({
      startAt: at(4000 + slot * 30),
      endAt: at(4000 + slot * 30 + 24),
    });
    await shiftPeriod(b.id, {
      startAt: new Date(now + 20 * MINUTE),
      endAt: new Date(now + 6 * HOUR),
    });
    let r = await expectStatus(
      vendor.post(`/vendor/reservations/${b.id}/preparation/start`, {}),
      200,
    );
    for (const a of r.body.reservation.allocations) {
      r = await expectStatus(
        vendor.post(`/vendor/reservations/${b.id}/units/${a.unit.id}/prepare`, {
          accessoriesVerified: ['Battery', 'Charger'],
        }),
        200,
      );
    }
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${b.id}/checkout`,
        checkoutBody(r.body.reservation),
        idem(),
      ),
      200,
    );

    const endAt = new Date((await Reservation.findById(b.id)).endAt.getTime() + 3 * HOUR);
    const quote = (
      await expectStatus(
        customer.post(`/customer/reservations/${b.reference}/extension-quote`, { endAt }),
        200,
      )
    ).body.quote;
    const created = await expectStatus(
      customer.post(
        `/customer/reservations/${b.reference}/extension-requests`,
        { endAt, quoteVersion: quote.quoteVersion },
        idem(),
      ),
      201,
    );
    expect(created.body.request.status).toBe('pending');
    expect(created.body.request.payment.amount).toBeGreaterThan(0);
    const request = await ExtensionRequest.findById(created.body.request.id).lean();
    expect(request.hold.until.getTime()).toBeGreaterThan(Date.now());

    const intent = await PaymentIntent.findById(request.payment.intent).lean();
    expect(intent.purpose).toBe('extension');
    const paidAt = nextMinute();
    await upload(
      `/customer/reservations/${b.reference}/payments/receipts`,
      null,
      intent.expectedAmount,
      paidAt,
    );
    const email = await nayapayEmail(intent.expectedAmount, paidAt);
    expect(await matcher.matchIncoming(email.incomingPaymentId)).toMatchObject({
      result: 'confirmed',
    });

    const after = await Reservation.findById(b.id).lean();
    expect(after.endAt.getTime()).toBe(endAt.getTime());
    const approved = await ExtensionRequest.findById(request._id).lean();
    expect(approved.status).toBe('approved');
    expect(approved.hold.until).toBeNull();
    const entries = await ledgerOf(b.id);
    expect(entries.filter((e) => e.type === 'extension_charge')).toHaveLength(1);
    expect(
      entries.find(
        (e) =>
          e.type === 'rental_payment' &&
          String(e.incomingPayment) === String(email.incomingPaymentId),
      ).amount,
    ).toBe(intent.settlement.postCharges);
  });

  it('an unpaid extension expires and releases its hold', async () => {
    const now = Date.now();
    const b = await paidBooking({
      startAt: at(5000 + slot * 30),
      endAt: at(5000 + slot * 30 + 24),
    });
    await shiftPeriod(b.id, {
      startAt: new Date(now + 20 * MINUTE),
      endAt: new Date(now + 6 * HOUR),
    });
    let r = await expectStatus(
      vendor.post(`/vendor/reservations/${b.id}/preparation/start`, {}),
      200,
    );
    for (const a of r.body.reservation.allocations) {
      r = await expectStatus(
        vendor.post(`/vendor/reservations/${b.id}/units/${a.unit.id}/prepare`, {
          accessoriesVerified: ['Battery', 'Charger'],
        }),
        200,
      );
    }
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${b.id}/checkout`,
        checkoutBody(r.body.reservation),
        idem(),
      ),
      200,
    );
    const endAt = new Date((await Reservation.findById(b.id)).endAt.getTime() + 2 * HOUR);
    const quote = (
      await customer.post(`/customer/reservations/${b.reference}/extension-quote`, { endAt })
    ).body.quote;
    const created = await expectStatus(
      customer.post(
        `/customer/reservations/${b.reference}/extension-requests`,
        { endAt, quoteVersion: quote.quoteVersion },
        idem(),
      ),
      201,
    );
    const id = created.body.request.id;
    const later = new Date(Date.now() + 3 * HOUR);
    await matcher.sweep({ now: later });
    await runExtensionAutomation({ settings: ctx.app.locals.paymentSettings, now: later });
    const expired = await ExtensionRequest.findById(id).lean();
    expect(expired.status).toBe('expired');
    expect(expired.hold.until).toBeNull();
    const original = await Reservation.findById(b.id).lean();
    expect(original.extensions).toHaveLength(0);
  });
});

// ---- production-readiness: residuals, concurrency, late money ---------------------------

/** Reserves `amount` as if another customer's open payment were using it. */
const occupy = (amount) =>
  PaymentIntent.collection.insertOne({
    reservation: new mongoose.Types.ObjectId(),
    customer: new mongoose.Types.ObjectId(),
    purpose: 'balance',
    status: 'awaiting_payment',
    expectedAmount: amount,
    amountLock: amount,
    windowOpenedAt: new Date(0), // outside every matching window
    expiresAt: new Date(Date.now() + HOUR),
    receipts: [],
    history: [],
  });
const release = (amount) =>
  PaymentIntent.collection.deleteMany({
    amountLock: amount,
    status: 'awaiting_payment',
    receipts: [],
    history: [],
  });

describe('residual balances never cycle', () => {
  it('never reduces an amount of Rs 99 or less', () => {
    expect(
      chooseAmount({
        depositPart: 37,
        chargesPart: 0,
        depositHeldAfter: 0,
        taken: new Set([37]),
        allowShortfall: true,
      }),
    ).toBeNull();
    expect(
      chooseAmount({
        depositPart: 0,
        chargesPart: 99,
        depositHeldAfter: 5000,
        taken: new Set([99]),
        allowShortfall: true,
      }),
    ).toBeNull();
    expect(
      chooseAmount({
        depositPart: 37,
        chargesPart: 0,
        depositHeldAfter: 0,
        taken: new Set(),
        allowShortfall: true,
      }),
    ).toMatchObject({ amount: 37, shortfall: 0 });
  });

  it('a reduced payment leaves a disclosed residual that is then payable exactly, or at the shop', async () => {
    const b = await paidBooking();
    let view = (await customer.get(`/customer/reservations/${b.reference}/payments`)).body;
    const total = view.payable.total;
    await occupy(total); // force a reduction
    view = (
      await expectStatus(customer.post(`/customer/reservations/${b.reference}/payments`, {}), 201)
    ).body;
    await release(total);
    const first = view.intent;
    expect(first.identificationShortfall).toBeGreaterThan(0);
    expect(first.shortfallFrom).toBe('deposit');
    expect(first.amount + first.identificationShortfall).toBe(total);

    const paidAt = nextMinute();
    await upload(
      `/customer/reservations/${b.reference}/payments/receipts`,
      null,
      first.amount,
      paidAt,
    );
    const email = await nayapayEmail(first.amount, paidAt);
    expect(await matcher.matchIncoming(email.incomingPaymentId)).toMatchObject({
      result: 'confirmed',
    });

    view = (await customer.get(`/customer/reservations/${b.reference}/payments`)).body;
    const residual = first.identificationShortfall;
    expect(view.payable).toMatchObject({ deposit: residual, charges: 0, total: residual });
    // The residual is never reduced again: exact amount, or a clear "pay at the shop".
    await occupy(residual);
    const busy = await customer.post(`/customer/reservations/${b.reference}/payments`, {});
    expect(busy.status).toBe(409);
    expect(busy.body.error.message).toMatch(/must be paid exactly.*pay it at the shop/);
    await release(residual);
    view = (
      await expectStatus(customer.post(`/customer/reservations/${b.reference}/payments`, {}), 201)
    ).body;
    expect(view.intent).toMatchObject({ amount: residual, identificationShortfall: 0 });
    // Nothing was waived: the deposit still due is exactly the residual until paid.
    const entries = await ledgerOf(b.id);
    const collected = entries
      .filter((e) => e.type === 'deposit_collected')
      .reduce((s, e) => s + e.amount, 0);
    expect(collected).toBe(20000 - residual);
    expect(entries.some((e) => e.type === 'rental_payment' && e.amount > 2500)).toBe(false);
  });
});

describe('concurrency and late money', () => {
  it('concurrent payment requests open one payment with one unique amount', async () => {
    const b = await paidBooking();
    const [x, y] = await Promise.all([
      customer.post(`/customer/reservations/${b.reference}/payments`, {}),
      customer.post(`/customer/reservations/${b.reference}/payments`, {}),
    ]);
    expect([x.status, y.status].sort()).toEqual([200, 201]);
    expect(x.body.intent.id).toBe(y.body.intent.id);
    const open = await PaymentIntent.countDocuments({
      reservation: b.id,
      purpose: 'balance',
      status: 'awaiting_payment',
    });
    expect(open).toBe(1);
  });

  it('money arriving after the payment expired goes to review and posts nothing', async () => {
    const b = await paidBooking();
    const { intent } = (
      await expectStatus(customer.post(`/customer/reservations/${b.reference}/payments`, {}), 201)
    ).body;
    await PaymentIntent.updateOne(
      { _id: intent.id },
      {
        $set: {
          expiresAt: new Date(Date.now() - MINUTE),
          windowOpenedAt: new Date(Date.now() - HOUR),
        },
      },
    );
    await matcher.sweep();
    expect((await PaymentIntent.findById(intent.id)).status).toBe('expired');
    const before = (await ledgerOf(b.id)).length;
    const email = await nayapayEmail(intent.amount, new Date());
    const result = await matcher.matchIncoming(email.incomingPaymentId);
    expect(result.result).not.toBe('confirmed');
    expect((await ledgerOf(b.id)).length).toBe(before);
    const { IncomingPayment } = await import('../src/modules/payments/incomingPayment.model.js');
    expect((await IncomingPayment.findById(email.incomingPaymentId)).status).toMatch(
      /needs_review|received/,
    );
  });
});
