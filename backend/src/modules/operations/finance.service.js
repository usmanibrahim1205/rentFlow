import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { Reservation } from '../reservations/reservation.model.js';
import {
  assertNoCardData,
  financialSummary,
  ledgerFor,
  loadReservation,
  persist,
  postEntry,
  toId,
} from './common.js';
import { Inspection } from './inspection.model.js';
import { LedgerEntry } from './ledger.model.js';
import { computeLateFee, summarizeLedger } from './lifecycle.js';
import { reservationEvent } from '../automation/events.js';
import { refreshRefundTaskInTx } from './refund.service.js';
import { COMPLETED_FINANCE_TYPES, refreshFinancialStatus } from './settlementState.js';

/** Entry types a vendor can record by hand (charges come from the workflow). */
export const MANUAL_ENTRY_TYPES = Object.freeze([
  'rental_payment',
  'deposit_collected',
  'deposit_deduction',
  'deposit_refund',
  'refund',
  'adjustment_charge',
  'adjustment_credit',
]);
const NEEDS_METHOD = new Set(['rental_payment', 'deposit_collected', 'deposit_refund', 'refund']);
const NO_FINANCE = new Set(['pending_confirmation', 'rejected', 'expired']);

const invalid = (path, message) => ApiError.validation([{ location: 'body', path, message }]);

/**
 * Late fees: finalised = posted to the ledger (at return, or when a vendor
 * extended an overdue rental); estimated = what the units still out would
 * owe if returned now. They are always reported separately.
 */
export function lateFeeView(doc, entries, now = new Date()) {
  const finalized = entries.filter((e) => e.type === 'late_fee').reduce((s, e) => s + e.amount, 0);
  const outstanding = (doc.allocations ?? []).filter((a) => a.state === 'checked_out');
  let estimated = 0;
  let overdueMinutes = 0;
  if (doc.policy?.lateFee && doc.endAt <= now && outstanding.length > 0) {
    // Every unit still out has the same expected return time.
    const fee = computeLateFee(doc.endAt, now, doc.policy.lateFee);
    estimated = fee.amount * outstanding.length;
    overdueMinutes = fee.overdueMinutes;
  }
  return {
    finalized,
    estimated,
    estimatedUnits: estimated > 0 ? outstanding.length : 0,
    overdueMinutes,
    policy: doc.policy?.lateFee ?? null,
  };
}

export function createFinanceService() {
  async function vendorView(id, now = new Date()) {
    const doc = await Reservation.findById(id);
    if (!doc) throw ApiError.notFound('Reservation not found');
    const entries = await ledgerFor(doc._id);
    const inspections = await Inspection.find({ reservation: doc._id })
      .sort({ createdAt: 1 })
      .lean();
    return {
      reservation: doc,
      entries,
      summary: summarizeLedger(entries, doc),
      lateFees: lateFeeView(doc, entries, now),
      inspections,
    };
  }

  async function customerView(user, reference, now = new Date()) {
    const doc = await Reservation.findOne({ customer: user._id, reference });
    if (!doc) throw ApiError.notFound('Reservation not found');
    const entries = await ledgerFor(doc._id);
    return {
      reservation: doc,
      entries,
      summary: summarizeLedger(entries, doc),
      lateFees: lateFeeView(doc, entries, now),
    };
  }

  /**
   * Records one manual entry. Rules are checked against the ledger inside the
   * transaction, and the reservation's finance revision is bumped, so two
   * concurrent entries can never both pass a limit only one of them fits in.
   */
  function record(id, vendor, input, { idempotencyKey }) {
    return runTransaction(async (session) => {
      const doc = await loadReservation({ _id: toId(id) }, session);
      const key = `manual:${idempotencyKey}`;
      const existing = await LedgerEntry.findOne({ reservation: doc._id, idempotencyKey: key })
        .session(session)
        .lean();
      if (existing) {
        if (existing.type !== input.type || existing.amount !== input.amount) {
          throw new ApiError(
            409,
            'IDEMPOTENCY_KEY_REUSED',
            'This Idempotency-Key was already used for a different entry',
          );
        }
        return { reservation: doc, entry: existing, replayed: true };
      }

      if (NO_FINANCE.has(doc.status)) {
        throw new ApiError(
          409,
          'FINANCE_CLOSED',
          `Payments cannot be recorded for a ${doc.status.replaceAll('_', ' ')} reservation`,
        );
      }
      // Phase 1: a completed rental stays financially payable (custody is not reopened).
      if (doc.status === 'completed' && !COMPLETED_FINANCE_TYPES.includes(input.type)) {
        throw new ApiError(
          409,
          'FINANCE_CLOSED',
          'This rental is completed: only payments of the outstanding balance, refunds and credits can be recorded',
        );
      }
      if (doc.status === 'cancelled' && !['refund', 'deposit_refund'].includes(input.type)) {
        throw new ApiError(
          409,
          'FINANCE_CLOSED',
          'Only refunds can be recorded after cancellation',
        );
      }
      if (NEEDS_METHOD.has(input.type) && !input.method) {
        throw invalid('method', 'Choose how the money was paid');
      }
      if (input.type.startsWith('adjustment') && input.reason.length < 3) {
        throw invalid('reason', 'Adjustments need a reason');
      }
      assertNoCardData(input.reference);
      assertNoCardData(input.reason, 'reason');

      const s = await financialSummary(doc, session);
      const limit = (max, message) => {
        if (input.amount > max)
          throw invalid('amount', max > 0 ? `${message} (at most Rs ${max})` : message);
      };
      switch (input.type) {
        case 'rental_payment':
          limit(Math.max(0, s.expectedBalance), 'More than the customer owes');
          break;
        case 'deposit_collected':
          limit(
            Math.max(0, s.depositRequired - s.totals.deposit_collected),
            'More than the required deposit',
          );
          break;
        case 'deposit_deduction':
          limit(
            Math.max(0, Math.min(s.depositHeld, s.balance)),
            'Deductions cover owed charges from the held deposit',
          );
          break;
        case 'deposit_refund':
          limit(s.depositHeld, 'More than the deposit held');
          break;
        case 'refund':
          limit(Math.max(0, -s.expectedBalance), 'More than the customer has overpaid');
          break;
        case 'adjustment_credit':
          limit(s.charges, 'A credit cannot exceed the charges');
          break;
        case 'adjustment_charge':
          if (!s.rentalChargePosted) {
            throw new ApiError(409, 'NOT_CHECKED_OUT', 'Adjustments are possible after checkout');
          }
          break;
        default:
          break;
      }

      let relatedEntry = null;
      if (input.relatedEntry) {
        relatedEntry = await LedgerEntry.findOne({
          _id: toId(input.relatedEntry),
          reservation: doc._id,
        }).session(session);
        if (!relatedEntry) throw invalid('relatedEntry', 'Entry not found on this reservation');
      }

      const entry = await postEntry(session, doc, {
        type: input.type,
        amount: input.amount,
        method: NEEDS_METHOD.has(input.type) ? input.method : null,
        reference: input.reference,
        reason: input.reason,
        relatedEntry: relatedEntry?._id ?? null,
        actorType: 'vendor',
        actor: vendor._id,
        idempotencyKey: key,
      });
      await refreshFinancialStatus(session, doc, {
        actorType: 'vendor',
        actor: vendor._id,
        now: new Date(),
      });
      // A refund recorded by hand keeps the consolidated refund task in step.
      if (['completed', 'cancelled'].includes(doc.status)) {
        await refreshRefundTaskInTx(session, doc, { now: new Date() });
      }
      await persist(doc, session);
      if (input.type === 'rental_payment') {
        await reservationEvent(session, 'payment.recorded', doc, {
          actorType: 'vendor',
          actor: vendor._id,
          data: { amount: input.amount },
        });
      }
      if (['deposit_refund', 'deposit_deduction'].includes(input.type)) {
        const after = await financialSummary(doc, session);
        if (after.depositCollected > 0 && after.depositHeld === 0) {
          await reservationEvent(session, 'deposit.settled', doc, {
            actorType: 'vendor',
            actor: vendor._id,
            data: {
              refunded: after.totals.deposit_refund,
              deducted: after.totals.deposit_deduction,
            },
          });
        }
      }
      return { reservation: doc, entry, replayed: false };
    });
  }

  return { vendorView, customerView, record };
}
