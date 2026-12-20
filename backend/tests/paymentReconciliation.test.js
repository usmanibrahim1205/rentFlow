import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BusinessEvent } from '../src/modules/automation/automation.models.js';
import { createScriptedAiProvider } from '../src/modules/ai/providers.js';
import { LedgerEntry } from '../src/modules/operations/ledger.model.js';
import { ingestNayapayEmail } from '../src/modules/payments/emailIngestion.js';
import { IncomingPayment } from '../src/modules/payments/incomingPayment.model.js';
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
 * Phase 6: vendor payment reconciliation. Money comes from the sanitised real NayaPay
 * layout (fixtures/nayapay); receipts are read by a SCRIPTED Gemini (no live calls).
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

// ---- helpers (same evidence shapes as the Phase 5 suite) ------------------------------------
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
    create: { width: 120, height: 160, channels: 3, background: { r: shade % 255, g: 90, b: 60 } },
  })
    .png()
    .toBuffer();
}

async function prepaidBooking(customer, { deposit = 20000, startHour } = {}) {
  const stock = await stockedEquipment(vendor, {
    pricing: { dailyRate: 2500, hourlyRate: null, securityDeposit: deposit },
  });
  slot += 1;
  const start = startHour ?? 3000 + slot * 30;
  const res = await expectStatus(
    book(
      customer,
      selection({
        items: [{ equipment: stock.equipment.slug, quantity: 1 }],
        startAt: at(start),
        endAt: at(start + 24),
      }),
    ),
    201,
  );
  const reservation = await Reservation.findOne({ reference: res.body.reservation.reference });
  const intent = reservation.payment?.intent
    ? await PaymentIntent.findById(reservation.payment.intent)
    : null;
  return {
    stock,
    start,
    reference: reservation.reference,
    reservation,
    intent,
    amount: intent?.expectedAmount,
  };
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

async function upload(api, path, field = 'receipt') {
  const csrf = (await api.agent.get('/api/v1/auth/csrf')).body.csrfToken;
  return api.agent
    .post(`/api/v1${path}`)
    .set('X-CSRF-Token', csrf)
    .attach(field, await png(), { filename: 'r.png', contentType: 'image/png' });
}

async function uploadReceipt(customer, reference, fields) {
  script = [submit(fields)];
  const res = await upload(customer, `/customer/reservations/${reference}/payment/receipts`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  for (let i = 0; i < 150; i += 1) {
    const view = (await customer.get(`/customer/reservations/${reference}/payment`)).body.payment;
    const status = view.receipts.items.at(-1)?.extraction.status;
    if (status && !['queued', 'pending'].includes(status)) return view;
    await sleep(25);
  }
  throw new Error('reading did not finish');
}

async function nayapayEmail(amount, paidAt, { sender = 'Ali Raza' } = {}) {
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
  html = `${parts[0]}-->${sender}<${parts[1]}-->${PAYEE}<${parts.slice(2).join('-->Ali Raza<')}`;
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
  expect(result.outcome).toBe('accepted');
  return result.incomingPaymentId;
}

/** A booking whose payment is in review because the receipt's sender name differs. */
async function reviewCase(customer, options) {
  const b = await prepaidBooking(customer, options);
  const paidAt = nextMinute();
  await uploadReceipt(
    customer,
    b.reference,
    receiptFields(b.amount, paidAt, { senderAccountTitle: 'Bilal Khan' }),
  );
  const caseId = await nayapayEmail(b.amount, paidAt);
  await matcher.matchIncoming(caseId);
  expect((await IncomingPayment.findById(caseId)).status).toBe('needs_review');
  return { ...b, caseId, paidAt };
}

const act = (caseId, action, body) => vendor.post(`/vendor/payments/${caseId}/${action}`, body);
const ledgerOf = (reservationId) => LedgerEntry.find({ reservation: reservationId }).lean();
const REASON = 'Checked the NayaPay statement and the customer by phone';

let customer;
beforeEach(async () => {
  customer = await signedIn(ctx.app, 'customer');
});

// ---- tests -----------------------------------------------------------------------------------

describe('authorization and private evidence', () => {
  it('is vendor-only, and receipts are served privately to vendors', async () => {
    const c = await reviewCase(customer);
    await expectStatus(customer.get('/vendor/payments'), 403);
    await expectStatus(customer.get(`/vendor/payments/${c.caseId}`), 403);
    await expectStatus(
      customer.post(`/vendor/payments/${c.caseId}/refund-due`, { reason: REASON }),
      403,
    );
    expect((await IncomingPayment.findById(c.caseId)).status).toBe('needs_review');
    const anonymous = (await import('supertest')).default(ctx.app);
    expect((await anonymous.get('/api/v1/vendor/payments/summary')).status).toBe(401);

    const detail = (await expectStatus(vendor.get(`/vendor/payments/${c.caseId}`), 200)).body;
    const receipt = detail.receipts[0];
    const file = await vendor.agent.get(receipt.fileUrl);
    expect(file.status).toBe(200);
    expect(file.headers['cache-control']).toContain('no-store');
    expect(file.headers['x-content-type-options']).toBe('nosniff');
    expect((await customer.agent.get(receipt.fileUrl)).status).toBe(403);
  });
});

describe('review views and evidence', () => {
  it('lists the case with readable reasons and keeps evidence sources apart', async () => {
    const c = await reviewCase(customer);
    await expectStatus(
      customer.patch(
        `/customer/reservations/${c.reference}/payment/receipts/${
          (await PaymentIntent.findById(c.intent._id)).receipts[0]._id
        }/details`,
        { senderAccountTitle: 'Ali Raza' },
      ),
      200,
    );
    const summary = (await vendor.get('/vendor/payments/summary')).body;
    expect(summary.review).toBeGreaterThan(0);

    const list = (await vendor.get(`/vendor/payments?view=review&search=${c.reference}`)).body;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: c.caseId,
      amount: c.amount,
      authenticated: true,
      booking: {
        reference: c.reference,
        paymentStatus: 'needs_review',
        paymentStage: 'needs_review',
      },
    });
    expect(list.items[0].reasons).toContainEqual({
      code: 'sender_title_mismatch',
      label: "The sender's name differs between the email and the receipt",
    });

    const detail = (await vendor.get(`/vendor/payments/${c.caseId}`)).body;
    expect(detail.payment.authentication.verified).toBe(true);
    const [receipt] = detail.receipts;
    // Gemini's reading, the customer's correction and the email are separate columns.
    expect(receipt.extraction.normalized.senderAccountTitle).toBe('Bilal Khan');
    expect(receipt.corrections).toMatchObject({
      values: { senderAccountTitle: 'Ali Raza' },
      verified: false,
    });
    const sender = receipt.comparison.find((r) => r.field === 'sender');
    expect(sender).toMatchObject({
      email: 'Ali Raza',
      receipt: 'Bilal Khan',
      correction: 'Ali Raza',
      verdict: 'mismatch', // corrections never change a verdict
    });
    expect(detail.actions).toMatchObject({ confirm: true, markRefundDue: true, replace: false });
    expect(detail.eligibility).toEqual([]);
  });
});

describe('applying verified money to a balance (Phase 2)', () => {
  it('lists rentals that owe money and posts an unambiguous split once', async () => {
    // Its own staff member, so the per-user action limit is not shared with other tests.
    const staff = await signedIn(ctx.app, 'vendor');
    const act = (id, action, body) => staff.post(`/vendor/payments/${id}/${action}`, body);
    const c = await reviewCase(customer);
    await expectStatus(
      act(c.caseId, 'confirm', { reservationId: String(c.reservation._id), reason: REASON }),
      200,
    );
    // A second verified payment for the rental charge arrives without an open intent.
    const rentalDue = c.reservation.pricing.rentalSubtotal;
    const caseId = await nayapayEmail(rentalDue, nextMinute());
    await matcher.matchIncoming(caseId);
    expect((await IncomingPayment.findById(caseId)).status).toBe('needs_review');

    const listed = await expectStatus(
      staff.get(`/vendor/payments/${caseId}/candidates?purpose=balance&search=${c.reference}`),
      200,
    );
    const row = listed.body.items.find((i) => i.reference === c.reference);
    expect(row).toMatchObject({ eligible: true });
    expect(row.payable.charges).toBe(rentalDue);

    const res = await expectStatus(
      act(caseId, 'apply-to-balance', { reservationId: String(c.reservation._id), reason: REASON }),
      200,
    );
    expect(res.body.case.case.status).toBe('matched');
    const posted = await LedgerEntry.find({ incomingPayment: caseId }).lean();
    expect(posted.map((e) => [e.type, e.amount])).toEqual([['rental_payment', rentalDue]]);
    // Replays are safe; nothing is posted twice.
    await expectStatus(
      act(caseId, 'apply-to-balance', { reservationId: String(c.reservation._id), reason: REASON }),
      200,
    );
    expect(await LedgerEntry.countDocuments({ incomingPayment: caseId })).toBe(1);
  });
});

describe('manual confirmation with verified money', () => {
  it('confirms atomically once, with a reason, as a refundable deposit', async () => {
    const c = await reviewCase(customer);
    await expectStatus(
      act(c.caseId, 'confirm', { reservationId: String(c.reservation._id), reason: '' }),
      422,
    );
    const res = await expectStatus(
      act(c.caseId, 'confirm', { reservationId: String(c.reservation._id), reason: REASON }),
      200,
    );
    expect(res.body.case.case.status).toBe('matched');
    const again = await expectStatus(
      act(c.caseId, 'confirm', { reservationId: String(c.reservation._id), reason: REASON }),
      200,
    );
    expect(again.body.result.replayed).toBe(true);

    const reservation = await Reservation.findById(c.reservation._id).lean();
    expect(reservation).toMatchObject({
      status: 'confirmed',
      payment: { confirmedVia: 'payment' },
    });
    expect(String(reservation.payment.confirmedBy)).toBeTruthy();
    const ledger = await ledgerOf(c.reservation._id);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      type: 'deposit_collected',
      amount: c.amount,
      actorType: 'vendor',
    });
    expect((await PaymentIntent.findById(c.intent._id)).status).toBe('confirmed');
    expect(
      await BusinessEvent.countDocuments({
        type: 'payment.verified',
        reservation: c.reservation._id,
      }),
    ).toBe(1);
    const history = (await IncomingPayment.findById(c.caseId)).history.at(-1);
    expect(history).toMatchObject({ to: 'matched', actorType: 'vendor', reason: REASON });
  });

  it('never confirms from receipt evidence alone (unverified money)', async () => {
    const b = await prepaidBooking(customer);
    const [unverified] = await IncomingPayment.create([
      {
        providerTxnId: `X${Date.now()}`,
        amount: b.amount,
        receivedAt: new Date(),
        transactionAt: new Date(),
        authentication: { verified: false, from: 'someone@example.test' },
        status: 'needs_review',
        statusReason: 'authentication_fail',
      },
    ]);
    const res = await expectStatus(
      act(unverified._id, 'confirm', { reservationId: String(b.reservation._id), reason: REASON }),
      409,
    );
    expect(res.body.error.code).toBe('PAYMENT_UNVERIFIED');
    expect(await ledgerOf(b.reservation._id)).toHaveLength(0);
  });

  it('refuses a second payment for an already paid booking (no double credit)', async () => {
    const c = await reviewCase(customer);
    await expectStatus(
      act(c.caseId, 'confirm', { reservationId: String(c.reservation._id), reason: REASON }),
      200,
    );
    const second = await nayapayEmail(c.amount, c.paidAt);
    await IncomingPayment.updateOne({ _id: second }, { $set: { status: 'needs_review' } });
    const res = await expectStatus(
      act(second, 'confirm', { reservationId: String(c.reservation._id), reason: REASON }),
      409,
    );
    expect(res.body.error.code).toBe('BOOKING_NOT_ELIGIBLE');
    expect(await ledgerOf(c.reservation._id)).toHaveLength(1);
  });

  it('concurrent reconciliation actions produce exactly one outcome', async () => {
    const c = await reviewCase(customer);
    const other = await nayapayEmail(c.amount, c.paidAt);
    await IncomingPayment.updateOne({ _id: other }, { $set: { status: 'needs_review' } });
    const body = { reservationId: String(c.reservation._id), reason: REASON };
    const results = await Promise.all([
      act(c.caseId, 'confirm', body),
      act(c.caseId, 'confirm', body),
      act(other, 'confirm', body),
      act(c.caseId, 'refund-due', { reason: REASON }),
    ]);
    const ok = results.filter((r) => r.status === 200 && r.body.result?.replayed === false);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    const ledger = await ledgerOf(c.reservation._id);
    expect(ledger.length).toBeLessThanOrEqual(1);
    const statuses = (
      await IncomingPayment.find({ _id: op({ $in: [c.caseId, other] }) }).lean()
    ).map((p) => p.status);
    expect(statuses.filter((s) => s === 'matched')).toHaveLength(ledger.length);
    const reservation = await Reservation.findById(c.reservation._id).lean();
    expect(reservation.status === 'confirmed').toBe(ledger.length === 1);
  });
});

describe('expired bookings and late payments', () => {
  it('never revives an expired booking; a replacement re-checks availability atomically', async () => {
    const c = await reviewCase(customer);
    await expireStaleHolds({ now: new Date(Date.now() + 3 * 3600_000) });
    expect((await Reservation.findById(c.reservation._id)).status).toBe('expired');
    const refused = await expectStatus(
      act(c.caseId, 'confirm', { reservationId: String(c.reservation._id), reason: REASON }),
      409,
    );
    expect(refused.body.error.code).toBe('BOOKING_NOT_ELIGIBLE');

    // Someone else books the only unit for that period: the replacement must fail cleanly.
    const rival = await signedIn(ctx.app, 'customer');
    await expectStatus(
      book(
        rival,
        selection({
          items: [{ equipment: c.stock.equipment.slug, quantity: 1 }],
          startAt: at(c.start),
          endAt: at(c.start + 24),
        }),
      ),
      201,
    );
    const taken = await expectStatus(act(c.caseId, 'replacement', { reason: REASON }), 409);
    expect(taken.body.error.code).toBe('INSUFFICIENT_AVAILABILITY');
    expect((await IncomingPayment.findById(c.caseId)).status).toBe('needs_review');
    expect(await Reservation.countDocuments({ 'payment.replacementOf': c.reservation._id })).toBe(
      0,
    );

    const moved = await expectStatus(
      act(c.caseId, 'replacement', {
        startAt: at(c.start + 48).toISOString(),
        endAt: at(c.start + 72).toISOString(),
        reason: REASON,
      }),
      200,
    );
    const replacement = await Reservation.findOne({
      'payment.replacementOf': c.reservation._id,
    }).lean();
    expect(replacement).toMatchObject({
      status: 'confirmed',
      payment: { confirmedVia: 'payment' },
    });
    expect(moved.body.case.replacement.reference).toBe(replacement.reference);
    expect((await Reservation.findById(c.reservation._id)).status).toBe('expired');
    expect(await ledgerOf(c.reservation._id)).toHaveLength(0);
    expect(await ledgerOf(replacement._id)).toMatchObject([
      { type: 'deposit_collected', amount: c.amount },
    ]);
    expect((await PaymentIntent.findById(c.intent._id)).status).toBe('closed');
    const replay = await expectStatus(act(c.caseId, 'replacement', { reason: REASON }), 200);
    expect(replay.body.result.replayed).toBe(true);
    expect(await Reservation.countDocuments({ 'payment.replacementOf': c.reservation._id })).toBe(
      1,
    );
  });
});

describe('refund tracking', () => {
  it('marks refund due, records only an actual refund once, keeps history', async () => {
    const amount = 70_000 + Math.floor(Math.random() * 9000);
    const caseId = await nayapayEmail(amount, nextMinute());
    await matcher.matchIncoming(caseId);
    const unmatched = (await vendor.get('/vendor/payments?view=unmatched')).body.items;
    expect(unmatched.map((i) => i.id)).toContain(caseId);

    await expectStatus(
      act(caseId, 'refund', {
        amount,
        method: 'nayapay',
        reference: 'RF12345',
        refundedAt: new Date().toISOString(),
        reason: REASON,
      }),
      409,
    );
    await expectStatus(act(caseId, 'refund-due', { reason: REASON }), 200);
    const due = (await vendor.get('/vendor/payments/summary')).body.refundsDue;
    expect(due.count).toBeGreaterThan(0);

    const ref = `RF${randomBytes(4).toString('hex').toUpperCase()}`;
    const body = {
      amount,
      method: 'nayapay',
      reference: ref,
      refundedAt: new Date().toISOString(),
      reason: REASON,
    };
    await expectStatus(act(caseId, 'refund', { ...body, amount: amount - 1 }), 422);
    await expectStatus(act(caseId, 'refund', { ...body, reference: '' }), 422);
    await expectStatus(act(caseId, 'refund', body), 200);
    expect((await expectStatus(act(caseId, 'refund', body), 200)).body.result.replayed).toBe(true);

    // The same refund reference cannot close a second payment.
    const other = await nayapayEmail(amount + 1, nextMinute());
    await matcher.matchIncoming(other);
    await expectStatus(act(other, 'refund-due', { reason: REASON }), 200);
    const dup = await expectStatus(act(other, 'refund', { ...body, amount: amount + 1 }), 409);
    expect(dup.body.error.code).toBe('DUPLICATE_REFUND_REFERENCE');

    const evidence = await upload(vendor, `/vendor/payments/${caseId}/refund/evidence`);
    expect(evidence.status).toBe(201);
    expect((await upload(vendor, `/vendor/payments/${caseId}/refund/evidence`)).status).toBe(409);

    const stored = await IncomingPayment.findById(caseId).lean();
    expect(stored).toMatchObject({ status: 'refunded', refund: { amount, reference: ref } });
    expect(stored.history.map((h) => h.to)).toEqual(
      expect.arrayContaining(['needs_review', 'refund_due', 'refunded']),
    );
    // Not posted to any reservation ledger (the money never became a deposit).
    expect(await LedgerEntry.countDocuments({ incomingPayment: stored._id })).toBe(0);
  });

  it('sets a duplicate aside and reopens it without deleting anything', async () => {
    const caseId = await nayapayEmail(60_000 + Math.floor(Math.random() * 9000), nextMinute());
    await matcher.matchIncoming(caseId);
    await expectStatus(act(caseId, 'set-aside', { kind: 'nonsense', reason: REASON }), 422);
    await expectStatus(act(caseId, 'set-aside', { kind: 'duplicate', reason: REASON }), 200);
    const dupes = (await vendor.get('/vendor/payments?view=duplicate')).body.items;
    expect(dupes.map((i) => i.id)).toContain(caseId);
    await expectStatus(act(caseId, 'reopen', { reason: REASON }), 200);
    const stored = await IncomingPayment.findById(caseId).lean();
    expect(stored.status).toBe('needs_review');
    expect(stored.history.map((h) => h.to)).toEqual([
      'received',
      'needs_review',
      'ignored',
      'needs_review',
    ]);
  });
});

describe('correction requests', () => {
  it('asks the customer through the notification outbox and reopens receipt upload', async () => {
    const c = await reviewCase(customer);
    await expectStatus(
      act(c.caseId, 'correction-request', { message: 'short', reason: REASON }),
      422,
    );
    await expectStatus(
      act(c.caseId, 'correction-request', {
        message: 'Please upload the receipt that shows your own name as the sender.',
        reason: REASON,
      }),
      200,
    );
    const intent = await PaymentIntent.findById(c.intent._id);
    expect(intent.status).toBe('verifying');
    expect(intent.correctionRequests).toHaveLength(1);
    expect(
      await BusinessEvent.countDocuments({
        type: 'payment.correction_requested',
        reservation: c.reservation._id,
      }),
    ).toBe(1);
    // A corrected receipt is evidence only: the booking stays unconfirmed.
    await uploadReceipt(customer, c.reference, receiptFields(c.amount, c.paidAt));
    expect((await Reservation.findById(c.reservation._id)).status).toBe('pending_confirmation');
  });
});

describe('approval queue', () => {
  it('keeps prepaid bookings out of manual approval', async () => {
    const b = await prepaidBooking(customer);
    const view = (await vendor.get(`/vendor/reservations/${b.reservation._id}`)).body.reservation;
    expect(view.allowedActions).toMatchObject({ confirm: false, reject: false });
    expect(view.payment).toMatchObject({ stage: 'awaiting_payment', mode: 'prepaid' });
    expect(
      (await vendor.post(`/vendor/reservations/${b.reservation._id}/confirm`, {})).body.error.code,
    ).toBe('PAYMENT_REQUIRED');
    expect(
      (
        await vendor.post(`/vendor/reservations/${b.reservation._id}/reject`, {
          reason: 'No stock',
        })
      ).body.error.code,
    ).toBe('PAYMENT_BOOKING');

    const approval = (await vendor.get('/vendor/reservations?payment=approval&status=all&limit=50'))
      .body.items;
    expect(approval.map((r) => r.reference)).not.toContain(b.reference);
    const awaiting = (
      await vendor.get('/vendor/reservations?payment=awaiting_payment&status=all&limit=50')
    ).body.items;
    expect(awaiting.map((r) => r.reference)).toContain(b.reference);
    const dashboard = (await vendor.get('/vendor/dashboard')).body;
    expect(dashboard.counts.awaitingPayment).toBeGreaterThan(0);
  });

  it('the small-deposit manual path cannot be approved without recording the advance', async () => {
    const b = await prepaidBooking(customer, { deposit: 1 });
    expect(b.reservation.payment).toMatchObject({ mode: 'manual', advanceRequired: 1 });
    const view = (await vendor.get(`/vendor/reservations/${b.reservation._id}`)).body.reservation;
    expect(view.allowedActions).toMatchObject({ confirm: true, confirmNeedsAdvance: true });
    const refused = await vendor.post(`/vendor/reservations/${b.reservation._id}/confirm`, {});
    expect(refused.body.error.code).toBe('ADVANCE_REQUIRED');
    await expectStatus(
      vendor.post(`/vendor/reservations/${b.reservation._id}/confirm`, {
        advance: { amount: 1, method: 'bank_transfer', reference: '' },
      }),
      422,
    );
    await expectStatus(
      vendor.post(`/vendor/reservations/${b.reservation._id}/confirm`, {
        advance: { amount: 1, method: 'bank_transfer', reference: 'IBFT-778812' },
      }),
      200,
    );
    const ledger = await ledgerOf(b.reservation._id);
    expect(ledger).toMatchObject([
      { type: 'deposit_collected', amount: 1, method: 'bank_transfer' },
    ]);
    expect((await Reservation.findById(b.reservation._id)).payment.confirmedVia).toBe('vendor');
  });
});
