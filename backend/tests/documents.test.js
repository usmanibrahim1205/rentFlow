/**
 * Batch B — invoices and receipts. Documents follow the append-only ledger,
 * are immutable snapshots, are numbered uniquely under concurrency, are
 * issued once, and are only visible to the rental's customer and the shop.
 */
import { createRequire } from 'node:module';
import { openSync } from 'fontkit';
import mongoose from 'mongoose';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BusinessEvent } from '../src/modules/automation/automation.models.js';
import { FinancialDocument } from '../src/modules/billing/document.model.js';
import { fontFor, renderDocumentPdf } from '../src/modules/billing/pdf.js';
import { Equipment } from '../src/modules/inventory/equipment.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { connectTestDatabase, dropTestDatabase } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  checkedOutRental,
  confirmedRental,
  HOUR,
  idem,
  ledger,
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

const list = async (api, reference) =>
  (await expectStatus(api.get(`/customer/reservations/${reference}/documents`), 200)).body.items;
const vendorList = async (id) =>
  (await expectStatus(vendor.get(`/vendor/reservations/${id}/documents`), 200)).body.items;

/** Downloads a PDF (binary) through the API. */
function download(api, url) {
  return api.agent
    .get(`/api/v1${url}`)
    .buffer(true)
    .parse((res, done) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => done(null, Buffer.concat(chunks)));
    });
}

async function pdfText(buffer) {
  const pdf = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: false }).promise;
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i += 1) {
    const content = await (await pdf.getPage(i)).getTextContent();
    pages.push(content.items.map((item) => item.str).join(' '));
  }
  return { pages: pdf.numPages, text: pages.join('\n') };
}

const payment = (amount, extra = {}) => ({
  type: 'rental_payment',
  amount,
  method: 'cash',
  reference: 'R-1001',
  reason: '',
  ...extra,
});

describe('issuance rules', () => {
  it('no invoice before the rental charge is posted; a payment before pickup gets a receipt', async () => {
    const booking = await confirmedRental(vendor, customer);
    expect(await list(customer, booking.reservation.reference)).toEqual([]);
    await expectStatus(ledger(vendor, booking.id, payment(1000)), 201);
    const docs = await list(customer, booking.reservation.reference);
    expect(docs.map((d) => d.type)).toEqual(['receipt']);
    expect(docs[0]).toMatchObject({ total: 1000, relatedInvoice: null });
    expect(docs[0].number).toMatch(/^RCT-\d{4}-\d{6}$/);
  });

  it('checkout issues the invoice (rental + separate deposit) and receipts for money received', async () => {
    const rental = await checkedOutRental(vendor, customer, {
      checkout: {
        payment: { amount: 4000, method: 'bank_transfer', reference: 'TRX-77' },
        deposit: { amount: 20000, method: 'cash', reference: '' },
      },
    });
    const docs = await list(customer, rental.reservation.reference);
    expect(docs.map((d) => d.type).sort()).toEqual(['invoice', 'receipt', 'receipt']);
    const invoice = docs.find((d) => d.type === 'invoice');
    const stored = await FinancialDocument.findOne({ number: invoice.number }).lean();
    const { pricing } = await Reservation.findById(rental.id).lean();
    expect(stored.snapshot.totals).toEqual([
      { label: 'Rental charges', amount: pricing.rentalSubtotal },
      { label: 'Refundable security deposit', amount: pricing.depositTotal },
      {
        label: 'Total payable',
        amount: pricing.rentalSubtotal + pricing.depositTotal,
        strong: true,
      },
    ]);
    const receipts = await FinancialDocument.find({
      reservation: toId(rental.id),
      type: 'receipt',
    }).lean();
    expect(receipts.map((r) => r.snapshot.payment.kind).sort()).toEqual(['deposit', 'payment']);
    expect(receipts.every((r) => r.snapshot.relatedInvoice === invoice.number)).toBe(true);
    // The vendor sees the same documents; repeated listing never issues again.
    expect((await vendorList(rental.id)).map((d) => d.number).sort()).toEqual(
      docs.map((d) => d.number).sort(),
    );
    expect(await FinancialDocument.countDocuments({ reservation: toId(rental.id) })).toBe(3);
    // Invoices are announced by message; receipts accompany the existing payment message.
    const events = await BusinessEvent.find({
      reservation: toId(rental.id),
      type: 'document.issued',
    }).lean();
    expect(events.map((e) => e.data.documentType)).toEqual(['invoice']);
  });

  it('concurrent requests issue each document once, with unique numbers', async () => {
    const rental = await checkedOutRental(vendor, customer);
    await expectStatus(ledger(vendor, rental.id, payment(500)), 201);
    await expectStatus(ledger(vendor, rental.id, payment(700)), 201);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        i % 2
          ? vendor.get(`/vendor/reservations/${rental.id}/documents`)
          : customer.get(`/customer/reservations/${rental.reservation.reference}/documents`),
      ),
    );
    for (const r of results) expect(r.status, JSON.stringify(r.body)).toBe(200);
    const docs = await FinancialDocument.find({ reservation: toId(rental.id) }).lean();
    expect(docs.map((d) => d.type).sort()).toEqual(['invoice', 'receipt', 'receipt']);
    const all = await FinancialDocument.find({}, { number: 1 }).lean();
    expect(new Set(all.map((d) => d.number)).size).toBe(all.length);
  });

  it('a later catalogue price change never alters issued or newly issued documents', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const before = (await list(customer, rental.reservation.reference)).find(
      (d) => d.type === 'invoice',
    );
    const reservation = await Reservation.findById(rental.id).lean();
    await Equipment.updateOne(
      { _id: reservation.items[0].equipment },
      { $set: { 'pricing.dailyRate': 99_999 } },
    );
    await expectStatus(ledger(vendor, rental.id, payment(100)), 201);
    const after = await list(customer, rental.reservation.reference);
    expect(after.find((d) => d.type === 'invoice')).toEqual(before);
    const stored = await FinancialDocument.findOne({ number: before.number }).lean();
    expect(stored.snapshot.lines[0].rate).not.toContain('99,999');
    expect(stored.snapshot.lines[0].amount).toBe(reservation.items[0].pricing.rentalCharge);
  });

  it('an extension gets a supplementary invoice linked to the rental invoice', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const endAt = new Date(new Date(rental.reservation.endAt).getTime() + 3 * HOUR).toISOString();
    const quote = await expectStatus(
      vendor.post(`/vendor/reservations/${rental.id}/extension-quote`, { endAt }),
      200,
    );
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${rental.id}/extend`,
        { endAt, quoteVersion: quote.body.quote.quoteVersion },
        idem(),
      ),
      200,
    );
    const docs = await list(customer, rental.reservation.reference);
    const invoice = docs.find((d) => d.type === 'invoice');
    const supplement = docs.find((d) => d.type === 'extension_invoice');
    expect(supplement).toMatchObject({
      total: quote.body.quote.totalCharge,
      relatedInvoice: invoice.number,
    });
    expect(supplement.number).toMatch(/^SUP-/);
    // The original invoice is unchanged.
    const original = await FinancialDocument.findOne({ number: invoice.number }).lean();
    expect(original.snapshot.totals[0].amount).toBe(
      (await Reservation.findById(rental.id).lean()).pricing.rentalSubtotal,
    );
  });

  it('a deposit refund receipt exists only for an actual recorded refund', async () => {
    const rental = await checkedOutRental(vendor, customer, {
      checkout: { deposit: { amount: 20000, method: 'cash', reference: '' } },
    });
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${rental.id}/returns`,
        returnBody(unitIdsOf(rental.reservation)),
        idem(),
      ),
      200,
    );
    // Returned, but nothing refunded yet: no refund receipt.
    let docs = await list(customer, rental.reservation.reference);
    expect(docs.some((d) => d.type === 'deposit_refund_receipt')).toBe(false);
    await expectStatus(
      ledger(vendor, rental.id, {
        type: 'deposit_refund',
        amount: 20000,
        method: 'bank_transfer',
        reference: 'REF-9',
        reason: '',
      }),
      201,
    );
    docs = await list(customer, rental.reservation.reference);
    const refund = docs.find((d) => d.type === 'deposit_refund_receipt');
    expect(refund).toMatchObject({ total: 20000 });
    expect(refund.number).toMatch(/^DRF-/);
  });

  it('late return fees become one billing adjustment per return', async () => {
    const rental = await checkedOutRental(vendor, customer, { units: 2 });
    await Reservation.updateOne(
      { _id: toId(rental.id) },
      { $set: { endAt: new Date(Date.now() - 3 * HOUR) } },
    );
    await expectStatus(
      vendor.post(
        `/vendor/reservations/${rental.id}/returns`,
        returnBody(unitIdsOf(rental.reservation)),
        idem(),
      ),
      200,
    );
    const docs = await list(customer, rental.reservation.reference);
    const adjustments = docs.filter((d) => d.type === 'billing_adjustment');
    expect(adjustments).toHaveLength(1);
    const stored = await FinancialDocument.findOne({ number: adjustments[0].number }).lean();
    expect(stored.snapshot.lines).toHaveLength(2);
    expect(stored.snapshot.lines.every((l) => l.description === 'Late return fee')).toBe(true);
  });
});

describe('access and integrity', () => {
  it('only the rental’s customer and the shop can list or download its documents', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const [invoice] = await list(customer, rental.reservation.reference);
    const ref = rental.reservation.reference;
    await expectStatus(other.get(`/customer/reservations/${ref}/documents`), 404);
    expect(
      (await download(other, `/customer/reservations/${ref}/documents/${invoice.number}/pdf`))
        .status,
    ).toBe(404);
    // The right number with another (own) rental's reference is still refused.
    const mine = await checkedOutRental(vendor, other);
    expect(
      (
        await download(
          other,
          `/customer/reservations/${mine.reservation.reference}/documents/${invoice.number}/pdf`,
        )
      ).status,
    ).toBe(404);
    // Roles: customers cannot use the vendor download, vendors not the customer one.
    expect((await download(customer, `/vendor/documents/${invoice.number}/pdf`)).status).toBe(403);
    expect(
      (await download(vendor, `/customer/reservations/${ref}/documents/${invoice.number}/pdf`))
        .status,
    ).toBe(403);
    expect((await download(vendor, `/vendor/documents/${invoice.number}/pdf`)).status).toBe(200);
    // Unknown and malformed numbers.
    expect((await download(vendor, '/vendor/documents/INV-2026-999999/pdf')).status).toBe(404);
    expect((await download(vendor, '/vendor/documents/..%2Fetc/pdf')).status).toBe(422);
  });

  it('serves a real, selectable PDF with the rental, money and parties', async () => {
    await User.updateOne(
      { email: (await User.findOne({ role: 'customer' }).sort({ _id: -1 })).email },
      {},
    );
    const special = await signedIn(app, 'customer');
    const user = await User.findOne({ role: 'customer' }).sort({ _id: -1 });
    await User.updateOne({ _id: user._id }, { $set: { fullName: 'Zoë Łukasz Дмитрий‮gnp.exe' } });
    const rental = await checkedOutRental(vendor, special, {
      checkout: { deposit: { amount: 20000, method: 'cash', reference: '' } },
    });
    const invoice = (await list(special, rental.reservation.reference)).find(
      (d) => d.type === 'invoice',
    );
    const res = await download(
      special,
      `/customer/reservations/${rental.reservation.reference}/documents/${invoice.number}/pdf`,
    );
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="${invoice.number}.pdf"`);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
    const { text } = await pdfText(res.body);
    for (const expected of [
      'RentFlow',
      invoice.number,
      rental.reservation.reference,
      'Zoë Łukasz Дмитрийgnp.exe', // bidi override removed, letters kept
      'Refundable security deposit',
      'Total payable',
      'not a tax invoice',
    ]) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain('‮');
  });

  it('long documents continue on further pages with selectable text', async () => {
    const lines = Array.from({ length: 70 }, (_, i) => ({
      description: `Item ${i + 1} ${'with a very long description that wraps '.repeat(3)}`,
      detail: 'Brand Model',
      period: '2 days',
      rate: 'Rs 5,000/day',
      quantity: 1,
      unitAmount: 100,
      amount: 100,
    }));
    const buffer = await renderDocumentPdf({
      type: 'invoice',
      title: 'Rental invoice',
      number: 'INV-2026-000001',
      issuedAt: new Date().toISOString(),
      seller: { name: 'RentFlow' },
      customer: { name: 'Long List', email: 'l@example.test' },
      rental: { reference: 'RF-LONG01', startAt: new Date().toISOString() },
      lines,
      totals: [{ label: 'Total payable', amount: 7000, strong: true }],
      notes: [],
    });
    const { pages, text } = await pdfText(buffer);
    expect(pages).toBeGreaterThan(2);
    expect(text).toContain('Item 70');
    expect(text).toContain(`Page ${pages} of ${pages}`);
  });

  it('Urdu names and items are drawn in a font that has every Urdu letter (Batch F)', async () => {
    const require = createRequire(import.meta.url);
    const open = (path) => openSync(require.resolve(path));
    const fonts = {
      regular: open('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'),
      arabic: open(
        '@expo-google-fonts/noto-naskh-arabic/400Regular/NotoNaskhArabic_400Regular.ttf',
      ),
      'arabic-bold': open(
        '@expo-google-fonts/noto-naskh-arabic/700Bold/NotoNaskhArabic_700Bold.ttf',
      ),
    };
    const missing = (font, value) => font.layout(value).glyphs.filter((g) => g.id === 0).length;
    const urdu = ['علی کرایہ دار', 'کیمرہ ٹرائی پوڈ', 'مکان ۱۲، لاہور۔', 'ے ہ ۂ ڈ ڑ ں گ'];
    for (const value of urdu) {
      // The defect: DejaVu has no ے / ہ / ۔ glyphs, so these printed as empty boxes.
      expect(fontFor(value)).toBe('arabic');
      expect(fontFor(value, 'bold')).toBe('arabic-bold');
      expect(missing(fonts.arabic, value)).toBe(0);
      expect(missing(fonts['arabic-bold'], value)).toBe(0);
    }
    expect(missing(fonts.regular, 'کرایہ دار ے')).toBeGreaterThan(0);
    // Latin, Greek and Cyrillic stay in DejaVu.
    expect(fontFor('Ali Rentals — Σ Ж')).toBe('regular');
    expect(fontFor('Ali Rentals', 'bold')).toBe('bold');

    const buffer = await renderDocumentPdf({
      type: 'invoice',
      title: 'Rental invoice',
      number: 'INV-2026-000002',
      issuedAt: new Date().toISOString(),
      seller: { name: 'RentFlow' },
      customer: { name: 'علی کرایہ دار', email: 'a@example.test' },
      rental: { reference: 'RF-URDU01', startAt: new Date().toISOString() },
      lines: [
        {
          description: 'کیمرہ ٹرائی پوڈ',
          detail: 'Brand Model',
          period: '2 days',
          rate: 'Rs 1,000/day',
          quantity: 1,
          unitAmount: 2000,
          amount: 2000,
        },
      ],
      totals: [{ label: 'Total payable', amount: 2000, strong: true }],
      notes: ['واپسی پر شناختی کارڈ ساتھ لائیں۔'],
    });
    const embedded = buffer.toString('latin1').match(/\/FontName \/[A-Z]{6}\+[\w-]+/g) ?? [];
    expect(embedded.some((name) => name.endsWith('+NotoNaskhArabic-Bold'))).toBe(true);
    expect(embedded.some((name) => name.endsWith('+NotoNaskhArabic-Regular'))).toBe(true);
    const { text } = await pdfText(buffer);
    expect(text).toContain('INV-2026-000002');
    expect(text).toContain('RF-URDU01');
  });

  it('issued documents cannot be modified, and tampering is detected', async () => {
    const rental = await checkedOutRental(vendor, customer);
    const [invoice] = await list(customer, rental.reservation.reference);
    await expect(
      FinancialDocument.updateOne({ number: invoice.number }, { $set: { total: 1 } }),
    ).rejects.toThrow(/immutable/);
    // Bypass the model (direct database write) to simulate tampering.
    await FinancialDocument.collection.updateOne(
      { number: invoice.number },
      { $set: { 'snapshot.totals.0.amount': 1 } },
    );
    const res = await download(vendor, `/vendor/documents/${invoice.number}/pdf`);
    expect(res.status).toBe(500);
  });
});
