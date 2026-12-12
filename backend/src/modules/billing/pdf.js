import { createRequire } from 'node:module';
import PDFDocument from 'pdfkit';
import { when } from '../automation/templates.js';

/**
 * Renders a financial document snapshot to PDF (Batch B).
 *
 * - Text is real text (selectable, searchable) in DejaVu Sans, embedded from the
 *   `dejavu-fonts-ttf` package: no network or external assets. It covers Latin,
 *   Latin Extended, Greek and Cyrillic names.
 * - A string containing Arabic-script letters (Urdu, Arabic, Persian names and addresses) is
 *   drawn in Noto Naskh Arabic (SIL OFL 1.1, `@expo-google-fonts/noto-naskh-arabic`), which
 *   has the Urdu letters DejaVu lacks (ے, ہ, ۔ …) and is shaped and laid out right to left by
 *   fontkit. Limitation: a string mixing Urdu with Latin words is laid out as one run, and
 *   scripts covered by neither font (e.g. CJK) still print as missing glyphs.
 * - Everything printed comes from the stored snapshot. Untrusted strings
 *   (names, reasons, references) are drawn as plain text after control and
 *   bidirectional-override characters are removed, so they cannot change the
 *   layout or impersonate other content.
 * - Long descriptions wrap; tables continue on new pages with their header.
 */

const require = createRequire(import.meta.url);
const FONT_REGULAR = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const FONT_BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
const FONT_ARABIC =
  require.resolve('@expo-google-fonts/noto-naskh-arabic/400Regular/NotoNaskhArabic_400Regular.ttf');
const FONT_ARABIC_BOLD =
  require.resolve('@expo-google-fonts/noto-naskh-arabic/700Bold/NotoNaskhArabic_700Bold.ttf');
// Arabic, Arabic Supplement, Arabic Extended-A and the presentation forms (Urdu uses these).
const ARABIC_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
/** The registered font for a string: Arabic-script text gets the Naskh face of the same weight. */
export const fontFor = (value, font = 'regular') =>
  ARABIC_SCRIPT.test(value) ? (font === 'bold' ? 'arabic-bold' : 'arabic') : font;

// Batch G: brand accents match the locked Forest Green / Warm Ivory identity
// (frontend/src/styles/index.css --color-forest / --color-ivory); the neutral
// grays below are presentation-only and unrelated to the brand palette.
const COLORS = {
  forest: '#153D2B',
  ivory: '#F6F5EF',
  ink: '#141414',
  soft: '#3D3D3B',
  muted: '#636360',
  line: '#D9D9D4',
  sunken: '#EFEFEC',
};
const PAGE = { margin: 50, width: 595.28, height: 841.89 };
const CONTENT_WIDTH = PAGE.width - PAGE.margin * 2;
const BOTTOM = PAGE.height - 70; // room for the footer
const COLUMNS = { description: 250, quantity: 45, unit: 100 };

// C0/C1 controls, bidirectional overrides/isolates and zero-width joiners used for spoofing.
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/g;
export const clean = (value) =>
  String(value ?? '')
    .replace(UNSAFE, '')
    .replace(/\s+/g, ' ')
    .trim();

const pkr = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 0 });
export const money = (amount) => `${amount < 0 ? '−' : ''}Rs ${pkr.format(Math.abs(amount ?? 0))}`;

export function renderDocumentPdf(snapshot) {
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin },
    bufferPages: true,
    info: {
      Title: `${clean(snapshot.title)} ${clean(snapshot.number)}`,
      Author: clean(snapshot.seller?.name) || 'RentFlow',
      Subject: `Rental ${clean(snapshot.rental?.reference)}`,
      Creator: 'RentFlow',
    },
  });
  doc.registerFont('regular', FONT_REGULAR);
  doc.registerFont('bold', FONT_BOLD);
  doc.registerFont('arabic', FONT_ARABIC);
  doc.registerFont('arabic-bold', FONT_ARABIC_BOLD);

  const chunks = [];
  doc.on('data', (chunk) => chunks.push(chunk));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  let y = PAGE.margin;
  const ensure = (height, onBreak) => {
    if (y + height <= BOTTOM) return;
    doc.addPage();
    y = PAGE.margin;
    onBreak?.();
  };
  const text = (value, x, options = {}) => {
    const { font = 'regular', size = 9, color = COLORS.ink, width, align = 'left' } = options;
    const printed = clean(value);
    doc
      .font(fontFor(printed, font))
      .fontSize(size)
      .fillColor(color)
      .text(printed, x, y, { width, align });
  };
  const heightOf = (value, width, size = 9, font = 'regular') =>
    doc
      .font(fontFor(clean(value), font))
      .fontSize(size)
      .heightOfString(clean(value) || ' ', { width });

  // ---- header band -------------------------------------------------------------------
  doc.rect(0, 0, PAGE.width, 78).fill(COLORS.forest);
  doc.font('bold').fontSize(22).fillColor(COLORS.ivory).text('RentFlow', PAGE.margin, 26);
  doc
    .font('regular')
    .fontSize(9)
    .fillColor(COLORS.ivory)
    .text('Equipment rentals', PAGE.margin, 52);
  doc
    .font(fontFor(clean(snapshot.title), 'bold'))
    .fontSize(11)
    .fillColor(COLORS.ivory)
    .text(clean(snapshot.title), PAGE.margin, 30, { width: CONTENT_WIDTH, align: 'right' });
  doc
    .font('regular')
    .fontSize(9)
    .text(clean(snapshot.number), PAGE.margin, 48, { width: CONTENT_WIDTH, align: 'right' });
  y = 100;

  // ---- identity and dates ---------------------------------------------------------------
  const half = CONTENT_WIDTH / 2 - 10;
  const seller = snapshot.seller ?? {};
  const fromLines = [seller.name, seller.address, seller.phone, seller.email].filter(Boolean);
  const toLines = [snapshot.customer?.name, snapshot.customer?.email].filter(Boolean);
  const blockTop = y;
  text('FROM', PAGE.margin, { font: 'bold', size: 7.5, color: COLORS.muted });
  y += 12;
  fromLines.forEach((line, i) => {
    text(line, PAGE.margin, { font: i === 0 ? 'bold' : 'regular', width: half });
    y += heightOf(line, half, 9, i === 0 ? 'bold' : 'regular') + 1;
  });
  const leftBottom = y;
  y = blockTop;
  const right = PAGE.margin + half + 20;
  text('BILLED TO', right, { font: 'bold', size: 7.5, color: COLORS.muted });
  y += 12;
  toLines.forEach((line, i) => {
    text(line, right, { font: i === 0 ? 'bold' : 'regular', width: half });
    y += heightOf(line, half, 9, i === 0 ? 'bold' : 'regular') + 1;
  });
  y = Math.max(leftBottom, y) + 14;

  const facts = [
    ['Document number', snapshot.number],
    ['Issued', when(snapshot.issuedAt)],
    ['Rental reference', snapshot.rental?.reference],
    ...(snapshot.relatedInvoice ? [['Related invoice', snapshot.relatedInvoice]] : []),
    ['Pickup', when(snapshot.rental?.startAt)],
    [
      snapshot.extension ? 'Return (after this extension)' : 'Return',
      when(snapshot.extension?.toEndAt ?? snapshot.rental?.originalEndAt),
    ],
    ...(snapshot.extension ? [['Previous return', when(snapshot.extension.fromEndAt)]] : []),
    ['Currency', 'Pakistani rupee (PKR)'],
  ];
  doc.rect(PAGE.margin, y, CONTENT_WIDTH, facts.length * 15 + 12).fill(COLORS.sunken);
  y += 7;
  for (const [label, value] of facts) {
    text(label, PAGE.margin + 10, { size: 8.5, color: COLORS.muted, width: 150 });
    text(value, PAGE.margin + 170, { size: 8.5, width: CONTENT_WIDTH - 180 });
    y += 15;
  }
  y += 18;

  // ---- line items ---------------------------------------------------------------------------
  const x = {
    description: PAGE.margin,
    quantity: PAGE.margin + COLUMNS.description,
    unit: PAGE.margin + COLUMNS.description + COLUMNS.quantity,
    amount: PAGE.margin + COLUMNS.description + COLUMNS.quantity + COLUMNS.unit,
  };
  const amountWidth = CONTENT_WIDTH - (x.amount - PAGE.margin);
  const tableHeader = (labels) => {
    doc.rect(PAGE.margin, y, CONTENT_WIDTH, 18).fill(COLORS.forest);
    y += 5;
    text(labels[0], x.description + 6, { font: 'bold', size: 8, color: COLORS.ivory });
    text(labels[1], x.quantity, {
      font: 'bold',
      size: 8,
      color: COLORS.ivory,
      width: COLUMNS.quantity,
      align: 'right',
    });
    text(labels[2], x.unit, {
      font: 'bold',
      size: 8,
      color: COLORS.ivory,
      width: COLUMNS.unit - 6,
      align: 'right',
    });
    text(labels[3], x.amount, {
      font: 'bold',
      size: 8,
      color: COLORS.ivory,
      width: amountWidth - 6,
      align: 'right',
    });
    y += 17;
  };
  const table = (title, rows, labels = ['Description', 'Qty', 'Unit amount', 'Amount']) => {
    if (rows.length === 0) return;
    ensure(60);
    text(title, PAGE.margin, { font: 'bold', size: 10.5 });
    y += 18;
    tableHeader(labels);
    for (const row of rows) {
      const descWidth = COLUMNS.description - 12;
      const extra = [row.detail, row.period, row.rate].filter(Boolean).map(clean);
      const height =
        heightOf(row.description, descWidth, 9, 'bold') +
        extra.reduce((h, line) => h + heightOf(line, descWidth, 7.5) + 1, 0) +
        10;
      ensure(height, () => tableHeader(labels));
      const top = y;
      y += 5;
      text(row.description, x.description + 6, { font: 'bold', width: descWidth });
      y += heightOf(row.description, descWidth, 9, 'bold') + 1;
      for (const line of extra) {
        text(line, x.description + 6, { size: 7.5, color: COLORS.muted, width: descWidth });
        y += heightOf(line, descWidth, 7.5) + 1;
      }
      const after = y;
      y = top + 5;
      text(String(row.quantity ?? ''), x.quantity, { width: COLUMNS.quantity, align: 'right' });
      text(money(row.unitAmount), x.unit, { width: COLUMNS.unit - 6, align: 'right' });
      text(money(row.amount), x.amount, { width: amountWidth - 6, align: 'right', font: 'bold' });
      y = Math.max(after, top + 20) + 4;
      doc
        .moveTo(PAGE.margin, y)
        .lineTo(PAGE.margin + CONTENT_WIDTH, y)
        .lineWidth(0.5)
        .strokeColor(COLORS.line)
        .stroke();
    }
    y += 14;
  };

  table(snapshot.type === 'billing_adjustment' ? 'Adjustments' : 'Charges', snapshot.lines ?? []);
  if (snapshot.deposit?.lines?.length) {
    table('Refundable security deposit', snapshot.deposit.lines);
  }

  // ---- payment (receipts) ---------------------------------------------------------------------
  if (snapshot.payment) {
    const p = snapshot.payment;
    const rows = [
      [p.kind === 'deposit_refund' ? 'Refunded' : 'Received', money(p.amount)],
      ['Recorded on', when(p.recordedAt)],
      ['Method', p.method],
      ...(p.reference ? [['Payment reference', p.reference]] : []),
      [
        'For',
        p.kind === 'deposit'
          ? 'Refundable security deposit'
          : p.kind === 'deposit_refund'
            ? 'Return of the refundable security deposit'
            : 'Rental charges',
      ],
    ];
    ensure(rows.length * 16 + 30);
    text(p.kind === 'deposit_refund' ? 'Refund details' : 'Payment details', PAGE.margin, {
      font: 'bold',
      size: 10.5,
    });
    y += 18;
    for (const [label, value] of rows) {
      text(label, PAGE.margin, { size: 9, color: COLORS.muted, width: 150 });
      text(value, PAGE.margin + 160, { size: 9, width: CONTENT_WIDTH - 160 });
      y += 16;
    }
    y += 10;
  }

  // ---- totals -------------------------------------------------------------------------------
  const totals = snapshot.totals ?? [];
  ensure(totals.length * 18 + 20);
  const totalsX = PAGE.margin + CONTENT_WIDTH - 250;
  for (const row of totals) {
    if (row.strong) {
      doc.rect(totalsX, y - 4, 250, 20).fill(COLORS.forest);
      text(row.label, totalsX + 8, { font: 'bold', size: 9.5, color: COLORS.ivory, width: 140 });
      text(money(row.amount), totalsX + 140, {
        font: 'bold',
        size: 9.5,
        color: COLORS.ivory,
        width: 102,
        align: 'right',
      });
      y += 22;
    } else {
      text(row.label, totalsX + 8, { size: 9, color: COLORS.soft, width: 140 });
      text(money(row.amount), totalsX + 140, { size: 9, width: 102, align: 'right' });
      y += 17;
    }
  }
  y += 16;

  // ---- notes --------------------------------------------------------------------------------
  const notes = [
    ...(snapshot.notes ?? []),
    'This document is not a tax invoice. RentFlow does not charge or show tax.',
  ];
  for (const note of notes) {
    const h = heightOf(note, CONTENT_WIDTH, 8);
    ensure(h + 4);
    text(note, PAGE.margin, { size: 8, color: COLORS.muted, width: CONTENT_WIDTH });
    y += h + 3;
  }

  // ---- footer on every page -------------------------------------------------------------------
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    // The footer sits inside the bottom margin; without this pdfkit would start a new page.
    doc.page.margins.bottom = 0;
    const footerY = PAGE.height - 45;
    doc
      .moveTo(PAGE.margin, footerY - 8)
      .lineTo(PAGE.margin + CONTENT_WIDTH, footerY - 8)
      .lineWidth(0.5)
      .strokeColor(COLORS.line)
      .stroke();
    doc
      .font('regular')
      .fontSize(7.5)
      .fillColor(COLORS.muted)
      .text(
        `${clean(snapshot.number)} · ${clean(snapshot.rental?.reference)} · Page ${i - range.start + 1} of ${range.count}`,
        PAGE.margin,
        footerY,
        { width: CONTENT_WIDTH, align: 'center', lineBreak: false },
      );
  }
  doc.end();
  return done;
}
