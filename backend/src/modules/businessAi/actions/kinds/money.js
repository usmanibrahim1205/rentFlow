import { LedgerEntry, PAYMENT_METHODS } from '../../../operations/ledger.model.js';
import { ledgerFor } from '../../../operations/common.js';
import { summarizeLedger } from '../../../operations/lifecycle.js';
import { pkt } from '../../common.js';
import {
  blocked,
  fingerprint,
  needs,
  rentalByReference,
  reservationLink,
  statusLabel,
  text,
} from '../common.js';

/**
 * Recording money ALREADY received — executed by the EXISTING `finance.record` (limits,
 * card-data refusal, idempotency key, payment event, receipt documents). Only a rental
 * payment or a refundable deposit received; refunds, deductions, reversals and adjustments
 * are not offered to Flo. Deposits stay separate from rental revenue.
 */

const TYPES = {
  rental_payment: 'Rental payment',
  deposit_collected: 'Refundable deposit received',
};
const METHOD_LABELS = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  card_terminal: 'Card terminal',
  mobile_wallet: 'Mobile wallet',
  nayapay: 'NayaPay',
  other: 'Other',
};
const NO_FINANCE = ['pending_confirmation', 'rejected', 'expired', 'completed', 'cancelled'];

const methodLabel = (m) => METHOD_LABELS[m] ?? String(m).replaceAll('_', ' ');

const financeState = async (reservationId) => {
  const entries = await ledgerFor(reservationId);
  return fingerprint({ n: entries.length, last: entries.at(-1)?._id ?? null });
};

export const recordPayment = {
  kind: 'record_payment',
  label: 'Record payment received',
  confirmLabel: 'Record payment',
  async prepare(
    { reference, amount, method, type = 'rental_payment', receiptReference = '' },
    ctx,
  ) {
    if (!TYPES[type])
      return needs('type', 'Ask whether this is a rental payment or the refundable deposit.');
    const missing = [];
    if (!reference) missing.push('rental reference');
    if (!Number.isInteger(amount) || amount <= 0)
      missing.push('amount actually received (whole rupees)');
    if (!PAYMENT_METHODS.includes(method))
      missing.push(`payment method (${PAYMENT_METHODS.map(methodLabel).join(', ')})`);
    if (missing.length)
      return needs(
        missing,
        `Ask the vendor for: ${missing.join(', ')}. Never assume a payment was received.`,
      );
    if (/\d(?:[ -]?\d){12,18}/.test(receiptReference))
      return needs(
        'receiptReference',
        'Never enter card numbers. Ask for a receipt or transaction number instead.',
      );
    const doc = await rentalByReference(reference);
    if (!doc) return needs('reference', `No rental has the reference "${text(reference, 20)}".`);
    if (NO_FINANCE.includes(doc.status))
      return blocked(
        'FINANCE_CLOSED',
        `Payments cannot be recorded on ${doc.reference} while it is "${statusLabel(doc.status)}".`,
      );
    const entries = await ledgerFor(doc._id);
    const s = summarizeLedger(entries, doc);
    const owed = Math.max(0, s.expectedBalance);
    const depositDue = Math.max(0, s.depositRequired - s.depositCollected);
    if (type === 'rental_payment' && amount > owed)
      return blocked(
        'AMOUNT_TOO_HIGH',
        owed > 0
          ? `Rs ${amount.toLocaleString('en-US')} is more than the Rs ${owed.toLocaleString('en-US')} still owed on ${doc.reference}.`
          : `Nothing is owed on ${doc.reference}.`,
      );
    if (type === 'deposit_collected' && amount > depositDue)
      return blocked(
        'AMOUNT_TOO_HIGH',
        depositDue > 0
          ? `Rs ${amount.toLocaleString('en-US')} is more than the Rs ${depositDue.toLocaleString('en-US')} deposit still due on ${doc.reference}.`
          : `The deposit of ${doc.reference} is already fully received.`,
      );
    const since = new Date(ctx.now.getTime() - 24 * 60 * 60 * 1000);
    const similar = entries.filter(
      (e) => e.type === type && e.amount === amount && new Date(e.createdAt) >= since,
    );
    const money =
      type === 'rental_payment'
        ? [
            { label: 'Charges agreed so far', amount: s.charges + (s.expectedBalance - s.balance) },
            { label: 'Paid so far', amount: s.paid },
            { label: 'Outstanding now', amount: owed },
            { label: 'Amount being recorded', amount, strong: true },
            { label: 'Outstanding after recording', amount: owed - amount, strong: true },
            { label: 'Refundable deposit held (separate)', amount: s.depositHeld },
          ]
        : [
            { label: 'Deposit required', amount: s.depositRequired },
            { label: 'Deposit received so far', amount: s.depositCollected },
            { label: 'Deposit amount being recorded', amount, strong: true },
            { label: 'Deposit still due after recording', amount: depositDue - amount },
            { label: 'Rental outstanding (unchanged)', amount: owed },
          ];
    return {
      ready: {
        subject: `reservation:${doc._id}:payment:${type}`,
        target: {
          type: 'reservation',
          id: String(doc._id),
          reference: doc.reference,
          label: `${doc.reference} · ${text(doc.customerSnapshot?.fullName, 60)}`,
        },
        params: {
          reservationId: String(doc._id),
          entry: { type, amount, method, reference: text(receiptReference, 100), reason: '' },
        },
        preview: {
          title: `Record ${TYPES[type].toLowerCase()} of Rs ${amount.toLocaleString('en-US')} for ${doc.reference}`,
          facts: [
            { label: 'Rental', value: doc.reference },
            { label: 'Customer', value: text(doc.customerSnapshot?.fullName, 80) },
            { label: 'Status', value: statusLabel(doc.status) },
            { label: 'Classification', value: TYPES[type] },
            { label: 'Method', value: methodLabel(method) },
            { label: 'Receipt / transaction no.', value: text(receiptReference, 100) || '—' },
            { label: 'Recorded at', value: 'Now (time of confirmation)' },
          ],
          money,
          warnings: similar.length
            ? [
                `A ${TYPES[type].toLowerCase()} of the same amount was already recorded on ${pkt(similar.at(-1).createdAt)}. Make sure this is a different payment.`,
              ]
            : [],
          effects: [
            'Records money the customer has ALREADY paid. It does not charge or contact a payment provider.',
            'RentFlow issues a receipt document for this entry.',
            ...(type === 'rental_payment'
              ? ['The customer is notified that the payment was received.']
              : ['The deposit is refundable and is never counted as rental revenue.']),
            'Ledger entries cannot be edited or deleted afterwards.',
          ],
          links: [reservationLink(doc)],
        },
        baseline: await financeState(doc._id),
      },
    };
  },
  state: (proposal) => financeState(proposal.params.reservationId),
  async execute(proposal, ctx) {
    const { reservation, entry, replayed } = await ctx.services.finance.record(
      proposal.params.reservationId,
      ctx.user,
      proposal.params.entry,
      { idempotencyKey: proposal.idempotencyKey },
    );
    const s = summarizeLedger(await ledgerFor(reservation._id), reservation);
    return {
      message: `${TYPES[entry.type]} of Rs ${entry.amount.toLocaleString('en-US')} (${methodLabel(entry.method)}) recorded on ${reservation.reference}. Outstanding now: Rs ${Math.max(0, s.expectedBalance).toLocaleString('en-US')}.`,
      replayed,
      links: [reservationLink(reservation)],
    };
  },
  async recover(proposal) {
    const entry = await LedgerEntry.findOne({
      reservation: proposal.params.reservationId,
      idempotencyKey: `manual:${proposal.idempotencyKey}`,
    }).lean();
    return entry
      ? {
          applied: true,
          result: { message: `Payment of Rs ${entry.amount.toLocaleString('en-US')} recorded.` },
        }
      : { applied: false };
  },
};
