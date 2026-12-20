import { reservationEvent } from '../automation/events.js';
import { financialSummary } from './common.js';

/**
 * Operational completion and financial settlement are separate (Phase 1).
 *
 * A rental is `completed` once the equipment is back (or declared lost), inspected and
 * every charge is decided. Its money can still be open: `completion.financialStatus` is
 * `outstanding` while the customer owes a balance, and becomes `settled` the moment the
 * ledger says nothing is owed — whoever recorded the payment (cash in Finance, a verified
 * NayaPay balance payment, a written-off adjustment credit). Custody is never reopened.
 *
 * Runs inside the caller's transaction, right after a ledger posting; idempotent.
 */
export async function refreshFinancialStatus(session, doc, { actorType, actor = null, now }) {
  if (doc.status !== 'completed' || !doc.completion?.at) return null;
  const summary = await financialSummary(doc, session);
  const next = financialStatusFor(summary);
  if (doc.completion.financialStatus === next) return null;
  doc.completion.financialStatus = next;
  doc.completion.settledAt = next === 'settled' ? now : null;
  if (next === 'settled') {
    await reservationEvent(session, 'rental.settled', doc, {
      actorType,
      actor,
      data: { paid: summary.paid },
    });
  }
  return next;
}

/**
 * `outstanding` — the customer owes money; `refund_due` — the shop owes the customer
 * (deposit still held or overpayment; a refund task tracks the transfer); `settled`.
 */
export function financialStatusFor(summary) {
  if (summary.balance > 0) return 'outstanding';
  if (summary.depositHeld > 0 || summary.balance < 0) return 'refund_due';
  return 'settled';
}

/** Ledger entry types that may still be recorded on a completed rental. */
export const COMPLETED_FINANCE_TYPES = Object.freeze([
  'rental_payment',
  'refund',
  'adjustment_credit',
  // Settling a deposit still held at completion (deduct toward a balance, or refund it).
  'deposit_deduction',
  'deposit_refund',
]);
