import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executeTool } from '../src/modules/ai/tools.js';
import { createScriptedAiProvider } from '../src/modules/ai/providers.js';
import { financialFrom } from '../src/modules/analytics/analytics.service.js';
import { FinancialDocument } from '../src/modules/billing/document.model.js';
import { BusinessEvent, Notification } from '../src/modules/automation/automation.models.js';
import { processEvents } from '../src/modules/automation/worker.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { ingestNayapayEmail } from '../src/modules/payments/emailIngestion.js';
import { IncomingPayment } from '../src/modules/payments/incomingPayment.model.js';
import { PaymentIntent } from '../src/modules/payments/paymentIntent.model.js';
import { expireStaleHolds } from '../src/modules/reservations/expiry.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { paymentEmailPayload } from '../../integrations/n8n/phase2/gmail.mjs';
import { answerOf, ask, createAiApp, seedCatalog, signInAs, toolContext } from './aiHelpers.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { expectStatus, unique } from './inventoryHelpers.js';
import { at, book, iso, selection, stockedEquipment } from './reservationHelpers.js';

/*
 * Phase 7: the whole prepaid lifecycle across every way a booking is made (equipment,
 * package, Flo, event planner) and every surface that shows its payment (booking page,
 * account list, checkout, Flo, notifications, vendor portal). Money comes from the
 * sanitised real NayaPay layout; receipts are read by a SCRIPTED Gemini. Nothing live.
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

let ctx; // prepaid server A
let ctxB; // a second prepaid server on the same database (multi-instance)
let manualCtx; // the same database after the flag returns to manual (rollback)
let vendor;
let catalog;
let hour = 6000;
let shade = 3;

beforeAll(async () => {
  await connectTestDatabase();
  const providers = { vendorAiProviders: { text: gemini, image: gemini } };
  ctx = await createAiApp({ env: PREPAID, ...providers });
  ctxB = await createAiApp({ env: PREPAID, ...providers });
  manualCtx = await createAiApp({
    env: { ...PREPAID, BOOKING_CONFIRMATION_MODE: 'manual' },
    ...providers,
  });
  vendor = await signInAs(ctx.app, 'vendor');
  catalog = await seedCatalog(vendor.api, { units: 2 });
});
afterAll(async () => {
  await sleep(300);
  await dropTestDatabase();
  for (const c of [ctx, ctxB, manualCtx]) await c.cleanup();
});

// ---- evidence helpers (same shapes as the Phase 5/6 suites) ---------------------------------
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
const nextMinute = () => new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 60_000);
/** A fresh booking window: Dates for selection(), ISO text for Flo (`isoPeriod`). */
const period = (hours = 24) => {
  hour += hours + 48;
  return { startAt: at(hour), endAt: at(hour + hours) };
};
const isoPeriod = (hours) => {
  const p = period(hours);
  return { startAt: iso(p.startAt), endAt: iso(p.endAt) };
};

async function png() {
  shade += 17;
  return sharp({
    create: { width: 120, height: 160, channels: 3, background: { r: shade % 255, g: 80, b: 50 } },
  })
    .png()
    .toBuffer();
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

async function uploadReceipt(api, reference, fields) {
  script = [submit(fields)];
  const csrf = (await api.agent.get('/api/v1/auth/csrf')).body.csrfToken;
  const res = await api.agent
    .post(`/api/v1/customer/reservations/${reference}/payment/receipts`)
    .set('X-CSRF-Token', csrf)
    .attach('receipt', await png(), { filename: 'r.png', contentType: 'image/png' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  for (let i = 0; i < 150; i += 1) {
    const view = (await api.get(`/customer/reservations/${reference}/payment`)).body.payment;
    const status = view.receipts.items.at(-1)?.extraction.status;
    if (status && !['queued', 'pending'].includes(status)) return view;
    await sleep(25);
  }
  throw new Error('reading did not finish');
}

async function nayapayEmail(amount, paidAt, env = ctx.env) {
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
  const result = await ingestNayapayEmail(payload, { env });
  expect(result.outcome).toBe('accepted');
  return result.incomingPaymentId;
}

const intentOf = async (reference) => {
  const r = await Reservation.findOne({ reference }).lean();
  return {
    reservation: r,
    intent: r.payment?.intent ? await PaymentIntent.findById(r.payment.intent).lean() : null,
  };
};

/** Every surface's view of one booking's payment, in one object. */
async function surfaces(customer, reference) {
  const detail = (await customer.api.get(`/customer/reservations/${reference}`)).body.reservation;
  const list = (await customer.api.get('/customer/reservations?status=all')).body.items.find(
    (r) => r.reference === reference,
  );
  const checkout = (await customer.api.get(`/customer/reservations/${reference}/payment`)).body
    .payment;
  const flo = await executeTool(
    { name: 'getMyRentalDetails', args: { reference } },
    toolContext(ctx.app, customer.user, ctx.env),
  );
  const r = await Reservation.findOne({ reference }).lean();
  const vendorDetail = (await vendor.api.get(`/vendor/reservations/${r._id}`)).body.reservation;
  return {
    status: detail.status,
    customer: detail.payment?.stage ?? null,
    list: list?.payment?.stage ?? null,
    checkout: checkout.state,
    flo: flo.data?.advancePayment?.stage ?? null,
    vendor: vendorDetail.payment?.stage ?? null,
    approvable: Boolean(vendorDetail.allowedActions?.confirm),
  };
}

const depositEntries = (incomingId) =>
  LedgerEntry.find({ incomingPayment: incomingId, type: 'deposit_collected' }).lean();

let customer;
beforeEach(async () => {
  customer = await signInAs(ctx.app, 'customer');
});

// ---- 1. equipment booking: one consistent state everywhere ---------------------------------

describe('equipment booking, end to end', () => {
  it('shows the same payment stage on every surface from booking to verified payment', async () => {
    const res = await expectStatus(
      book(
        customer.api,
        selection({ items: [{ equipment: catalog.items.camera.slug, quantity: 1 }], ...period() }),
      ),
      201,
    );
    const { reference } = res.body.reservation;
    const { intent } = await intentOf(reference);

    expect(await surfaces(customer, reference)).toEqual({
      status: 'pending_confirmation',
      customer: 'awaiting_payment',
      list: 'awaiting_payment',
      checkout: 'awaiting_payment',
      flo: 'awaiting_payment',
      vendor: 'awaiting_payment',
      approvable: false, // never in the approval queue
    });

    // The "received" message tells the customer to pay, never that the shop will approve.
    await processEvents({ env: ctx.env });
    const received = await Notification.findOne({
      recipient: customer.user._id,
      type: 'reservation_received',
      'entity.reference': reference,
    }).lean();
    expect(received.message).toMatch(/confirmed automatically once the payment is verified/);
    expect(received.message).not.toMatch(/rental team/);

    const paidAt = nextMinute();
    await uploadReceipt(customer.api, reference, receiptFields(intent.expectedAmount, paidAt));
    expect(await surfaces(customer, reference)).toMatchObject({
      customer: 'verifying',
      list: 'verifying',
      checkout: 'verifying',
      flo: 'verifying',
      vendor: 'verifying',
      approvable: false,
    });

    const incomingId = await nayapayEmail(intent.expectedAmount, paidAt);
    await ctx.app.locals.paymentMatcher.matchIncoming(incomingId);
    expect(await surfaces(customer, reference)).toEqual({
      status: 'confirmed',
      customer: 'paid',
      list: 'paid',
      checkout: 'confirmed',
      flo: 'paid',
      vendor: 'paid',
      approvable: false,
    });

    await processEvents({ env: ctx.env });
    const confirmed = await Notification.findOne({
      recipient: customer.user._id,
      type: 'reservation_confirmed',
      'entity.reference': reference,
    }).lean();
    expect(confirmed.message).toContain(
      `We received your advance of Rs ${intent.expectedAmount.toLocaleString('en-PK')}`,
    );

    // The advance is a refundable deposit: never a rental payment or revenue.
    const ledger = await LedgerEntry.find({ incomingPayment: incomingId }).lean();
    expect(ledger.map((e) => [e.type, e.amount])).toEqual([
      ['deposit_collected', intent.expectedAmount],
    ]);
    const totals = Object.fromEntries(ledger.map((e) => [e.type, e.amount]));
    const money = financialFrom(totals);
    expect(money.collections.paymentsReceived).toBe(0);
    expect(money.chargesAssessed.net).toBe(0);
    expect(money.deposits.collected).toBe(intent.expectedAmount);
  });
});

// ---- 2. package, Flo and event-planner bookings use the same payment path -----------------

describe('every booking channel creates a payment-confirmed booking', () => {
  async function payAndConfirm(reference) {
    const { intent } = await intentOf(reference);
    expect(intent, reference).toBeTruthy();
    const paidAt = nextMinute();
    await uploadReceipt(customer.api, reference, receiptFields(intent.expectedAmount, paidAt));
    const incomingId = await nayapayEmail(intent.expectedAmount, paidAt);
    await ctx.app.locals.paymentMatcher.matchIncoming(incomingId);
    const after = await Reservation.findOne({ reference }).lean();
    expect(after.status).toBe('confirmed');
    expect(after.payment.confirmedVia).toBe('payment');
    expect(await depositEntries(incomingId)).toHaveLength(1);
  }

  it('package booking', async () => {
    const stock = await stockedEquipment(vendor.api, {
      pricing: { dailyRate: 2000, hourlyRate: null, securityDeposit: 12000 },
    });
    const pkg = (
      await expectStatus(
        vendor.api.post('/vendor/packages', {
          name: unique('Kit'),
          description: 'Lifecycle package',
          components: [{ equipment: stock.equipment.id, quantity: 1 }],
        }),
        201,
      )
    ).body.package;
    const res = await expectStatus(
      book(
        customer.api,
        selection({ packages: [{ package: pkg.slug, quantity: 1 }], ...period() }),
      ),
      201,
    );
    expect(res.body.reservation.payment).toMatchObject({
      mode: 'prepaid',
      stage: 'awaiting_payment',
    });
    await payAndConfirm(res.body.reservation.reference);
  });

  it('Flo-assisted booking: proposal terms explain payment, the confirm click holds for payment', async () => {
    const p = isoPeriod();
    const answer = answerOf(
      await ask(
        customer.api,
        `Please book ${catalog.items.light.name} from ${p.startAt} to ${p.endAt}`,
      ),
    );
    const proposal = answer.structured.rentalProposal;
    expect(proposal, JSON.stringify(answer).slice(0, 600)).toBeTruthy();
    expect(proposal.terms.join(' ')).toMatch(/confirmed once your advance payment is verified/);
    expect(proposal.terms.join(' ')).not.toMatch(/shop reviews|shop approves/);
    const confirmed = await expectStatus(
      customer.api.post(`/customer/ai/proposals/${proposal.id}/confirm`, {
        quoteVersion: proposal.quoteVersion,
      }),
      201,
    );
    expect(confirmed.body.reservation.status).toBe('pending_confirmation');
    await payAndConfirm(confirmed.body.reservation.reference);
  });

  it('event-planner booking', async () => {
    const p = isoPeriod(48);
    const answer = answerOf(
      await ask(customer.api, `Plan a party starting ${p.startAt} for 2 days with lights`),
    );
    const plan = answer.structured.eventPlan;
    expect(plan, JSON.stringify(answer).slice(0, 600)).toBeTruthy();
    const proposed = await expectStatus(
      customer.api.post(`/customer/ai/event-plans/${plan.id}/propose`, {
        planVersion: plan.planVersion,
      }),
      201,
    );
    const confirmed = await expectStatus(
      customer.api.post(`/customer/ai/proposals/${proposed.body.proposal.id}/confirm`, {
        quoteVersion: proposed.body.proposal.quoteVersion,
      }),
      201,
    );
    await payAndConfirm(confirmed.body.reservation.reference);
  });
});

// ---- 3. several servers: matching and expiry sweeps at the same time ------------------------

describe('multiple server instances', () => {
  it('two servers matching and sweeping together confirm once, post once and notify once', async () => {
    const res = await expectStatus(
      book(
        customer.api,
        selection({ items: [{ equipment: catalog.items.tripod.slug, quantity: 1 }], ...period() }),
      ),
      201,
    );
    const { reference } = res.body.reservation;
    const { reservation, intent } = await intentOf(reference);
    const paidAt = nextMinute();
    await uploadReceipt(customer.api, reference, receiptFields(intent.expectedAmount, paidAt));
    const incomingId = await nayapayEmail(intent.expectedAmount, paidAt);

    const a = ctx.app.locals.paymentMatcher;
    const b = ctxB.app.locals.paymentMatcher;
    await Promise.all([
      a.matchIncoming(incomingId),
      b.matchIncoming(incomingId),
      a.sweep(),
      b.sweep(),
      expireStaleHolds(),
      expireStaleHolds(),
      a.matchIntent(intent._id),
      b.matchIntent(intent._id),
    ]);

    expect((await Reservation.findById(reservation._id)).status).toBe('confirmed');
    expect(await depositEntries(incomingId)).toHaveLength(1);
    expect(
      await BusinessEvent.countDocuments({
        type: 'reservation.confirmed',
        reservation: reservation._id,
      }),
    ).toBe(1);
    expect(
      await BusinessEvent.countDocuments({
        type: 'payment.verified',
        reservation: reservation._id,
      }),
    ).toBe(1);
    // Both servers' event workers together still produce one customer message.
    await Promise.all([processEvents({ env: ctx.env }), processEvents({ env: ctxB.env })]);
    await Promise.all([processEvents({ env: ctx.env }), processEvents({ env: ctxB.env })]);
    // Each financial document type is issued at most once for the booking.
    const docs = await FinancialDocument.find({ reservation: reservation._id }).lean();
    const types = docs.map((d) => d.type);
    expect(new Set(types).size).toBe(types.length);
    expect(
      await Notification.countDocuments({
        recipient: customer.user._id,
        type: 'reservation_confirmed',
        'entity.reference': reference,
      }),
    ).toBe(1);
  });
});

// ---- 4. replacement and refund can never count money twice ---------------------------------

describe('replacement bookings and refunds', () => {
  it('a payment moved to a replacement cannot also be refunded, and is counted once', async () => {
    const res = await expectStatus(
      book(
        customer.api,
        selection({
          items: [{ equipment: catalog.items.microphone.slug, quantity: 1 }],
          ...period(),
        }),
      ),
      201,
    );
    const { reference } = res.body.reservation;
    const { reservation, intent } = await intentOf(reference);
    // The hold ends before the money arrives: the email lands late.
    await Reservation.updateOne(
      { _id: reservation._id },
      { $set: { holdExpiresAt: new Date(Date.now() - 1000) } },
    );
    await PaymentIntent.updateOne(
      { _id: intent._id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    await expireStaleHolds();
    expect((await Reservation.findById(reservation._id)).status).toBe('expired');
    const caseId = await nayapayEmail(intent.expectedAmount, new Date());
    await ctx.app.locals.paymentMatcher.matchIncoming(caseId);
    expect((await IncomingPayment.findById(caseId)).status).toBe('needs_review');

    const before = (await vendor.api.get('/vendor/payments/summary')).body.verified.amount;
    const replaced = await expectStatus(
      vendor.api.post(`/vendor/payments/${caseId}/replacement`, {
        reason: 'Customer paid a few minutes late; same dates still free',
      }),
      200,
    );
    const newId = replaced.body.case.booking.id;
    expect(newId).not.toBe(String(reservation._id));
    expect((await Reservation.findById(reservation._id)).status).toBe('expired'); // not revived

    // The same money can be neither refunded nor posted again.
    await expectStatus(
      vendor.api.post(`/vendor/payments/${caseId}/refund-due`, { reason: 'Try to refund it too' }),
      409,
    );
    await expectStatus(
      vendor.api.post(`/vendor/payments/${caseId}/replacement`, {
        reason: 'Customer paid a few minutes late; same dates still free',
      }),
      200,
    ); // replay: same result, nothing new
    const entries = await depositEntries(caseId);
    expect(entries.map((e) => [String(e.reservation), e.amount])).toEqual([
      [newId, intent.expectedAmount],
    ]);
    const after = (await vendor.api.get('/vendor/payments/summary')).body.verified.amount;
    expect(after - before).toBe(intent.expectedAmount);
  });
});

// ---- 5. rollback: the flag returns to manual -------------------------------------------------

describe('returning the flag to manual', () => {
  it('keeps existing prepaid bookings payable and confirmable only by verified money', async () => {
    const res = await expectStatus(
      book(
        customer.api,
        selection({
          items: [{ equipment: catalog.items.budgetCamera.slug, quantity: 1 }],
          ...period(),
        }),
      ),
      201,
    );
    const { reference } = res.body.reservation;
    const { reservation, intent } = await intentOf(reference);

    // The same database, now served in manual mode.
    const shopkeeper = await signInAs(manualCtx.app, 'vendor');
    await expectStatus(
      shopkeeper.api.post(`/vendor/reservations/${reservation._id}/confirm`, { note: '' }),
      409,
    ); // still never approvable without its payment
    const paidAt = nextMinute();
    await uploadReceipt(customer.api, reference, receiptFields(intent.expectedAmount, paidAt));
    const incomingId = await nayapayEmail(intent.expectedAmount, paidAt, manualCtx.env);
    await manualCtx.app.locals.paymentMatcher.matchIncoming(incomingId);
    expect((await Reservation.findById(reservation._id)).status).toBe('confirmed');
    expect(await depositEntries(incomingId)).toHaveLength(1);

    // New bookings are legacy manual requests again: approvable, no payment terms.
    const manualCustomer = await signInAs(manualCtx.app, 'customer');
    const legacy = await expectStatus(
      book(
        manualCustomer.api,
        selection({ items: [{ equipment: catalog.items.camera.slug, quantity: 1 }], ...period() }),
      ),
      201,
    );
    expect(legacy.body.reservation.payment ?? null).toBeNull();
    const legacyDoc = await Reservation.findOne({ reference: legacy.body.reservation.reference });
    const confirmed = await expectStatus(
      shopkeeper.api.post(`/vendor/reservations/${legacyDoc._id}/confirm`, { note: '' }),
      200,
    );
    expect(confirmed.body.reservation.status).toBe('confirmed');
  });
});

// ---- 6. receipt reading failures never leave verified money unseen ---------------------------

describe('receipt reading failures', () => {
  async function failedReadingBooking() {
    const res = await expectStatus(
      book(
        customer.api,
        selection({ items: [{ equipment: catalog.items.light.slug, quantity: 1 }], ...period() }),
      ),
      201,
    );
    const { reference } = res.body.reservation;
    const { reservation, intent } = await intentOf(reference);
    const paidAt = nextMinute();
    // Gemini is unavailable for the customer's upload.
    const view = await uploadReceiptWith(customer.api, reference, new Error('Gemini unavailable'));
    expect(view.receipts.items.at(-1).extraction).toMatchObject({
      status: 'failed',
      retryable: true,
    });
    const incomingId = await nayapayEmail(intent.expectedAmount, paidAt);
    await ctx.app.locals.paymentMatcher.matchIncoming(incomingId);
    expect((await IncomingPayment.findById(incomingId)).status).toBe('received'); // brief wait
    return { reservation, intent, incomingId, paidAt };
  }

  it('the sweep reads a failed receipt again and confirms once Gemini answers', async () => {
    const { reservation, intent, incomingId, paidAt } = await failedReadingBooking();
    script = [submit(receiptFields(intent.expectedAmount, paidAt))];
    await ctx.app.locals.paymentMatcher.sweep({ now: new Date(Date.now() + 2 * 60_000) });
    await waitFor(async () => (await Reservation.findById(reservation._id)).status === 'confirmed');
    expect(await depositEntries(incomingId)).toHaveLength(1);
  });

  it('a reading that keeps failing sends the payment to the shop instead of waiting', async () => {
    const { incomingId } = await failedReadingBooking();
    script = [new Error('Gemini unavailable')];
    const matcher = ctx.app.locals.paymentMatcher;
    for (let i = 1; i <= 4; i += 1) {
      await matcher.sweep({ now: new Date(Date.now() + i * 2 * 60_000) });
      await sleep(150);
    }
    await matcher.sweep({ now: new Date(Date.now() + 20 * 60_000) });
    const incoming = await IncomingPayment.findById(incomingId).lean();
    expect(incoming.status).toBe('needs_review');
    expect(JSON.stringify(incoming)).toMatch(/receipt_unreadable/);
  });
});

async function uploadReceiptWith(api, reference, step) {
  script = [step];
  const csrf = (await api.agent.get('/api/v1/auth/csrf')).body.csrfToken;
  const res = await api.agent
    .post(`/api/v1/customer/reservations/${reference}/payment/receipts`)
    .set('X-CSRF-Token', csrf)
    .attach('receipt', await png(), { filename: 'r.png', contentType: 'image/png' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  let view;
  await waitFor(async () => {
    view = (await api.get(`/customer/reservations/${reference}/payment`)).body.payment;
    const s = view.receipts.items.at(-1)?.extraction.status;
    return s && !['queued', 'pending'].includes(s);
  });
  return view;
}

async function waitFor(check, tries = 200) {
  for (let i = 0; i < tries; i += 1) {
    if (await check()) return;
    await sleep(25);
  }
  throw new Error('condition not met');
}
