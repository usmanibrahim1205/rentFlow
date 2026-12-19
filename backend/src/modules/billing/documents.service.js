import { createHash } from 'node:crypto';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { recordEvent } from '../automation/events.js';
import { DOCUMENT_LABELS, when } from '../automation/templates.js';
import { ledgerFor } from '../operations/common.js';
import { Reservation } from '../reservations/reservation.model.js';
import { DOCUMENT_TYPES, DocumentCounter, FinancialDocument } from './document.model.js';

/**
 * Batch B document issuance. Documents follow the ledger, never the UI:
 *
 * - invoice                once the agreed rental charge is posted (checkout) — a request,
 *                          a confirmation or a cancelled booking never gets one;
 * - extension_invoice      per extension that posted an extension charge and/or late fees
 *                          for the overdue time (linked to the rental invoice);
 * - billing_adjustment     later charges and credits: late-return fees (one per return),
 *                          damage, missing accessories, manual adjustments;
 * - receipt                per recorded payment and per recorded deposit received;
 * - deposit_refund_receipt per recorded deposit refund — never because a rental ended.
 *
 * Issuing is idempotent (unique `sourceKey`), numbers come from a per-type,
 * per-year counter incremented inside the issuing transaction, and each
 * document stores an immutable snapshot (historic prices, not the catalogue).
 * No tax, discounts or commissions exist in RentFlow, so none are shown, and
 * documents say they are not tax invoices.
 */

const ADJUSTMENT_TYPES = new Set([
  'late_fee',
  'damage_charge',
  'missing_accessory_charge',
  'adjustment_charge',
  'adjustment_credit',
]);
const LABELS = {
  late_fee: 'Late return fee',
  damage_charge: 'Damage charge',
  missing_accessory_charge: 'Missing accessory charge',
  adjustment_charge: 'Adjustment (charge)',
  adjustment_credit: 'Adjustment (credit)',
};
const METHOD_LABELS = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  card_terminal: 'Card terminal',
  mobile_wallet: 'Mobile wallet',
  nayapay: 'NayaPay',
  other: 'Other',
};

const yearInPakistan = (date) =>
  Number(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', year: 'numeric' }).format(date),
  );
const id = (value) => String(value?._id ?? value);
const hashOf = (snapshot) => createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');

/** Equipment description lines from a reservation item's booking-time snapshot. */
function itemDescription(item) {
  const make = [item.brand, item.model].filter(Boolean).join(' ');
  return {
    description: item.equipmentName,
    detail: [make, item.package ? `Part of package: ${item.package.name}` : '']
      .filter(Boolean)
      .join(' · '),
  };
}

function durationText(days, hours) {
  const parts = [];
  if (days > 0) parts.push(`${days} day${days === 1 ? '' : 's'}`);
  if (hours > 0) parts.push(`${hours} hour${hours === 1 ? '' : 's'}`);
  return parts.join(' + ') || '0 hours';
}

function rateText(pricing) {
  return [
    `Rs ${pricing.dailyRate.toLocaleString('en-PK')}/day`,
    pricing.hourlyRate ? `Rs ${pricing.hourlyRate.toLocaleString('en-PK')}/hour` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** Every document the ledger currently justifies, in the order its records were made. */
export function dueDocuments(doc, entries) {
  const due = [];
  const used = new Set();
  const take = (list) => list.forEach((e) => used.add(id(e._id)));

  const rental = entries.find((e) => e.type === 'rental_charge');
  if (rental) {
    take([rental]);
    due.push({ type: 'invoice', sourceKey: `invoice:${id(doc._id)}`, entries: [rental] });
  }

  (doc.extensions ?? []).forEach((extension, index) => {
    const charge = entries.find(
      (e) => e.type === 'extension_charge' && id(e.extension) === id(extension._id),
    );
    const lateFees = entries.filter(
      (e) => e.type === 'late_fee' && e.idempotencyKey.endsWith(`:ext${index + 1}`),
    );
    const list = [...(charge ? [charge] : []), ...lateFees];
    if (list.length === 0) return;
    take(list);
    due.push({
      type: 'extension_invoice',
      sourceKey: `extension:${id(extension._id)}`,
      entries: list,
      extension,
      extensionNumber: index + 1,
    });
  });

  // Late-return fees of one return operation are one adjustment; other adjustments one each.
  const groups = new Map();
  for (const entry of entries) {
    if (!ADJUSTMENT_TYPES.has(entry.type) || used.has(id(entry._id))) continue;
    let key = `adjustment:${id(entry._id)}`;
    if (entry.type === 'late_fee' && entry.allocation) {
      const allocation = (doc.allocations ?? []).find((a) => id(a._id) === id(entry.allocation));
      if (allocation?.returnKey) key = `adjustment:return:${id(doc._id)}:${allocation.returnKey}`;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(entry);
  }
  for (const [sourceKey, list] of groups) {
    take(list);
    due.push({ type: 'billing_adjustment', sourceKey, entries: list });
  }

  for (const entry of entries) {
    if (entry.type === 'rental_payment' || entry.type === 'deposit_collected') {
      due.push({ type: 'receipt', sourceKey: `receipt:${id(entry._id)}`, entries: [entry] });
    } else if (entry.type === 'deposit_refund') {
      due.push({
        type: 'deposit_refund_receipt',
        sourceKey: `deposit_refund:${id(entry._id)}`,
        entries: [entry],
      });
    }
  }
  const firstAt = (d) => Math.min(...d.entries.map((e) => new Date(e.createdAt).getTime()));
  return due.sort((a, b) => firstAt(a) - firstAt(b));
}

/** Builds the immutable snapshot (everything the PDF shows). */
export function buildSnapshot(candidate, { doc, number, issuedAt, seller, invoiceNumber }) {
  const base = {
    version: 1,
    type: candidate.type,
    number,
    issuedAt,
    currency: 'PKR',
    seller,
    customer: { name: doc.customerSnapshot.fullName, email: doc.customerSnapshot.email },
    rental: {
      reference: doc.reference,
      startAt: doc.startAt,
      originalEndAt: doc.originalEndAt ?? doc.endAt,
      endAt: doc.endAt,
    },
    relatedInvoice: candidate.type === 'invoice' ? null : (invoiceNumber ?? null),
    notes: [],
  };
  const entry = candidate.entries[0];

  switch (candidate.type) {
    case 'invoice': {
      const lines = doc.items.map((item) => ({
        ...itemDescription(item),
        period: durationText(item.pricing.days, item.pricing.hours),
        rate: rateText(item.pricing),
        quantity: item.quantity,
        unitAmount: item.pricing.unitCharge,
        amount: item.pricing.rentalCharge,
      }));
      const rentalCharges = entry.amount;
      const deposit = doc.pricing.depositTotal;
      return {
        ...base,
        title: 'Rental invoice',
        lines,
        deposit: {
          amount: deposit,
          lines: doc.items
            .filter((item) => item.pricing.deposit > 0)
            .map((item) => ({
              description: item.equipmentName,
              quantity: item.quantity,
              unitAmount: item.pricing.securityDeposit,
              amount: item.pricing.deposit,
            })),
        },
        totals: [
          { label: 'Rental charges', amount: rentalCharges },
          { label: 'Refundable security deposit', amount: deposit },
          { label: 'Total payable', amount: rentalCharges + deposit, strong: true },
        ],
        total: rentalCharges + deposit,
        notes: [
          'Prices are those agreed when the reservation was made.',
          'The security deposit is refundable and is not a rental charge.',
          'Payments are recorded at the shop and shown on separate receipts.',
        ],
      };
    }
    case 'extension_invoice': {
      const { extension } = candidate;
      const lines = [];
      const charge = candidate.entries.find((e) => e.type === 'extension_charge');
      if (charge) {
        for (const line of extension.lines ?? []) {
          const item = doc.items[line.itemIndex];
          if (!item || line.charge === 0) continue;
          lines.push({
            ...itemDescription(item),
            period: `Extra time until ${when(extension.toEndAt)}`,
            rate: rateText(item.pricing),
            quantity: line.quantity,
            unitAmount: line.unitCharge,
            amount: line.charge,
          });
        }
      }
      const lateFees = candidate.entries.filter((e) => e.type === 'late_fee');
      for (const fee of lateFees) {
        lines.push({
          description: 'Late fee until the extension was approved',
          detail: fee.reason,
          period: fee.calculation
            ? `${fee.calculation.billableHours} billable hour(s) after ${fee.calculation.graceMinutes} min grace`
            : '',
          rate: fee.calculation ? `Rs ${fee.calculation.hourlyFeePerUnit}/hour per unit` : '',
          quantity: 1,
          unitAmount: fee.amount,
          amount: fee.amount,
        });
      }
      const total = candidate.entries.reduce((sum, e) => sum + e.amount, 0);
      return {
        ...base,
        title: 'Supplementary invoice — rental extension',
        extension: {
          number: candidate.extensionNumber,
          fromEndAt: extension.fromEndAt,
          toEndAt: extension.toEndAt,
          approvedAt: extension.at,
        },
        lines,
        totals: [
          ...(charge ? [{ label: 'Extension charges', amount: charge.amount }] : []),
          ...(lateFees.length
            ? [{ label: 'Late fees', amount: lateFees.reduce((s, e) => s + e.amount, 0) }]
            : []),
          { label: 'Additional amount payable', amount: total, strong: true },
        ],
        total,
        notes: [
          'This supplements the rental invoice; it does not replace it.',
          'Extensions do not change the refundable security deposit.',
        ],
      };
    }
    case 'billing_adjustment': {
      const lines = candidate.entries.map((e) => {
        const credit = e.type === 'adjustment_credit';
        return {
          description: LABELS[e.type],
          detail: e.reason,
          period: '',
          rate: '',
          quantity: 1,
          unitAmount: credit ? -e.amount : e.amount,
          amount: credit ? -e.amount : e.amount,
          direction: credit ? 'credit' : 'charge',
        };
      });
      const total = lines.reduce((sum, l) => sum + l.amount, 0);
      return {
        ...base,
        title: total < 0 ? 'Billing adjustment — credit' : 'Billing adjustment',
        lines,
        totals: [
          {
            label: total < 0 ? 'Total credited' : 'Additional amount payable',
            amount: Math.abs(total),
            strong: true,
          },
        ],
        total,
        notes: ['This adjusts the rental invoice; earlier documents are unchanged.'],
      };
    }
    case 'receipt': {
      const deposit = entry.type === 'deposit_collected';
      return {
        ...base,
        title: deposit ? 'Receipt — security deposit received' : 'Payment receipt',
        payment: {
          kind: deposit ? 'deposit' : 'payment',
          amount: entry.amount,
          method: METHOD_LABELS[entry.method] ?? 'Not recorded',
          reference: entry.reference ?? '',
          recordedAt: entry.createdAt,
        },
        lines: [],
        totals: [{ label: 'Amount received', amount: entry.amount, strong: true }],
        total: entry.amount,
        notes: deposit
          ? ['This is a refundable security deposit, held separately from rental charges.']
          : ['Thank you for your payment.'],
      };
    }
    case 'deposit_refund_receipt':
      return {
        ...base,
        title: 'Deposit refund receipt',
        payment: {
          kind: 'deposit_refund',
          amount: entry.amount,
          method: METHOD_LABELS[entry.method] ?? 'Not recorded',
          reference: entry.reference ?? '',
          recordedAt: entry.createdAt,
        },
        lines: [],
        totals: [{ label: 'Deposit refunded', amount: entry.amount, strong: true }],
        total: entry.amount,
        notes: ['Part or all of your refundable security deposit was returned to you.'],
      };
    default:
      throw new Error(`Unknown document type ${candidate.type}`);
  }
}

/** Document types announced by message; receipts accompany the existing payment message. */
const ANNOUNCED = new Set([
  'invoice',
  'extension_invoice',
  'billing_adjustment',
  'deposit_refund_receipt',
]);

async function nextNumber(type, issuedAt, session) {
  const prefix = DOCUMENT_TYPES[type];
  const year = yearInPakistan(issuedAt);
  const counter = await DocumentCounter.findOneAndUpdate(
    { _id: `${prefix}-${year}` },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after', session },
  );
  return `${prefix}-${year}-${String(counter.seq).padStart(6, '0')}`;
}

export function sellerFrom(env) {
  return {
    name: env?.BUSINESS_NAME || 'RentFlow',
    address: env?.BUSINESS_ADDRESS || '',
    phone: env?.BUSINESS_PHONE || '',
    email: env?.BUSINESS_EMAIL || '',
  };
}

export function createDocumentService({ env } = {}) {
  const seller = sellerFrom(env);

  async function issueOne(candidate, reservationId) {
    try {
      return await runTransaction(async (session) => {
        if (await FinancialDocument.exists({ sourceKey: candidate.sourceKey }).session(session)) {
          return null;
        }
        const doc = await Reservation.findById(reservationId).session(session).lean();
        const invoice = await FinancialDocument.findOne(
          { reservation: doc._id, type: 'invoice' },
          { number: 1 },
        )
          .session(session)
          .lean();
        const issuedAt = new Date();
        const number = await nextNumber(candidate.type, issuedAt, session);
        // Stored as plain JSON (dates as ISO strings), exactly what is hashed and rendered.
        const snapshot = JSON.parse(
          JSON.stringify(
            buildSnapshot(candidate, {
              doc,
              number,
              issuedAt,
              seller,
              invoiceNumber: invoice?.number,
            }),
          ),
        );
        const [created] = await FinancialDocument.create(
          [
            {
              number,
              type: candidate.type,
              reservation: doc._id,
              customer: doc.customer,
              sourceKey: candidate.sourceKey,
              ledgerEntries: candidate.entries.map((e) => e._id),
              issuedAt,
              total: snapshot.total,
              snapshot,
              contentHash: hashOf(snapshot),
            },
          ],
          { session },
        );
        if (ANNOUNCED.has(candidate.type)) {
          await recordEvent(session, {
            type: 'document.issued',
            reservation: doc._id,
            customer: doc.customer,
            entity: { kind: 'document', id: created._id },
            actorType: 'system',
            data: {
              reference: doc.reference,
              documentType: candidate.type,
              documentLabel: DOCUMENT_LABELS[candidate.type],
              number,
              amount: Math.abs(snapshot.total),
            },
          });
        }
        return created;
      });
    } catch (error) {
      // A concurrent issuer committed the same document first.
      if (error?.code === 11000 && error.keyPattern?.sourceKey) return null;
      throw error;
    }
  }

  /** Issues every document the ledger justifies and that does not exist yet. Idempotent. */
  async function issueDue(reservationId) {
    const doc = await Reservation.findById(reservationId).lean();
    if (!doc) return [];
    const entries = await ledgerFor(doc._id);
    const existing = new Set(
      (await FinancialDocument.find({ reservation: doc._id }, { sourceKey: 1 }).lean()).map(
        (d) => d.sourceKey,
      ),
    );
    const issued = [];
    for (const candidate of dueDocuments(doc, entries)) {
      if (existing.has(candidate.sourceKey)) continue;
      const created = await issueOne(candidate, doc._id);
      if (created) issued.push(created);
    }
    return issued;
  }

  async function listForReservation(reservationId) {
    await issueDue(reservationId);
    return FinancialDocument.find({ reservation: reservationId })
      .sort({ issuedAt: 1, _id: 1 })
      .lean();
  }

  async function forCustomer(user, reference) {
    const doc = await Reservation.findOne({ customer: user._id, reference }, { _id: 1 }).lean();
    if (!doc) throw ApiError.notFound('Reservation not found');
    return listForReservation(doc._id);
  }

  async function customerDocument(user, reference, number) {
    const document = await FinancialDocument.findOne({ number, customer: user._id }).lean();
    // Same answer whether the number does not exist or belongs to someone else.
    if (!document || document.snapshot?.rental?.reference !== reference) {
      throw ApiError.notFound('Document not found');
    }
    return verified(document);
  }

  async function vendorDocument(number) {
    const document = await FinancialDocument.findOne({ number }).lean();
    if (!document) throw ApiError.notFound('Document not found');
    return verified(document);
  }

  function verified(document) {
    if (hashOf(document.snapshot) !== document.contentHash) {
      throw new ApiError(500, 'DOCUMENT_INTEGRITY', 'This document failed its integrity check');
    }
    return document;
  }

  return { issueDue, listForReservation, forCustomer, customerDocument, vendorDocument };
}

/** List view (no snapshot internals beyond what both audiences may see). */
export function documentSummary(d) {
  return {
    number: d.number,
    type: d.type,
    title: d.snapshot.title,
    issuedAt: d.issuedAt,
    total: d.total,
    currency: 'PKR',
    relatedInvoice: d.snapshot.relatedInvoice ?? null,
  };
}
