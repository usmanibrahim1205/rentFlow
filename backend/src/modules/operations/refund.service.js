import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { reservationEvent } from '../automation/events.js';
import { IncomingPayment } from '../payments/incomingPayment.model.js';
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
import { RefundTask } from './refundTask.model.js';
import { refreshFinancialStatus } from './settlementState.js';

/**
 * Phase 7 — consolidated refunds. RentFlow computes what the shop owes the customer and
 * keeps one task per booking; a person makes the actual transfer outside RentFlow (no
 * banking automation, no payout API) and records it with its reference. Only then is the
 * ledger posted, so revenue, liabilities and refunds stay exact.
 */

/** Statuses whose remaining money is owed back once operations are over. */
export const REFUNDABLE_STATUSES = Object.freeze(['completed', 'cancelled']);

/** What is owed back for `doc` (deposit held + overpayment). */
export function refundDue(doc, summary) {
  if (!REFUNDABLE_STATUSES.includes(doc.status)) return { deposit: 0, overpayment: 0, total: 0 };
  const deposit = Math.max(0, summary.depositHeld);
  const overpayment = Math.max(0, -summary.balance);
  return { deposit, overpayment, total: deposit + overpayment };
}

/**
 * Creates, refreshes or closes the booking's refund task inside the caller's
 * transaction. Idempotent: the partial unique index keeps one open task per booking.
 */
export async function refreshRefundTaskInTx(session, doc, { now = new Date() } = {}) {
  const summary = await financialSummary(doc, session);
  const due = refundDue(doc, summary);
  const open = await RefundTask.findOne({ reservation: doc._id, open: true }).session(session);
  if (due.total === 0) {
    if (open) {
      open.status = 'closed';
      open.open = false;
      open.closedReason = 'Nothing is owed to the customer any more';
      open.computedAt = now;
      await open.save({ session });
    }
    return null;
  }
  const reason =
    doc.status === 'cancelled' ? 'cancelled' : due.overpayment > 0 ? 'overpaid' : 'completed';
  if (open) {
    if (open.deposit !== due.deposit || open.overpayment !== due.overpayment) {
      Object.assign(open, due, { reason, computedAt: now });
      await open.save({ session });
    }
    return open;
  }
  const [task] = await RefundTask.create(
    [
      {
        reservation: doc._id,
        customer: doc.customer,
        reference: doc.reference,
        ...due,
        reason,
        computedAt: now,
      },
    ],
    { session },
  );
  await reservationEvent(session, 'refund.due', doc, {
    actorType: 'system',
    data: { amount: due.total, deposit: due.deposit, overpayment: due.overpayment },
    dedupeKey: `refund.due:${task._id}`,
  });
  return task;
}

/** Staff context for sending the transfer: who to pay, and where online money came from. */
async function transferContext(doc) {
  const entries = await ledgerFor(doc._id);
  const incomingIds = entries.filter((e) => e.incomingPayment).map((e) => e.incomingPayment);
  const payers = incomingIds.length
    ? await IncomingPayment.find(
        { _id: op({ $in: incomingIds }) },
        { senderAccountTitle: 1, senderAccountMasked: 1, sourceInstitution: 1, amount: 1, transactionAt: 1 },
      ).lean()
    : [];
  return {
    customer: {
      name: doc.customerSnapshot?.fullName ?? '',
      phone: doc.customerSnapshot?.phone ?? '',
      email: doc.customerSnapshot?.email ?? '',
    },
    paidFrom: payers.map((p) => ({
      accountTitle: p.senderAccountTitle ?? '',
      account: p.senderAccountMasked ?? '',
      institution: p.sourceInstitution ?? null,
      amount: p.amount,
      at: p.transactionAt,
    })),
    methodsUsed: [...new Set(entries.filter((e) => e.method).map((e) => e.method))],
  };
}

export function refundTaskView(task, reservation = null, context = null) {
  return {
    id: String(task._id),
    reference: task.reference,
    status: task.status,
    deposit: task.deposit,
    overpayment: task.overpayment,
    total: task.total,
    reason: task.reason,
    computedAt: task.computedAt,
    createdAt: task.createdAt,
    transfer: task.status === 'paid' ? task.transfer : null,
    closedReason: task.closedReason || null,
    reservation: reservation
      ? {
          id: String(reservation._id),
          reference: reservation.reference,
          status: reservation.status,
          customerName: reservation.customerSnapshot?.fullName ?? '',
        }
      : null,
    context,
  };
}

export function createRefundService() {
  async function list({ status = 'due', limit = 100 } = {}) {
    const filter = status === 'all' ? {} : { status };
    const tasks = await RefundTask.find(filter)
      .sort(status === 'due' ? { createdAt: 1 } : { updatedAt: -1 })
      .limit(limit)
      .lean();
    const reservations = await Reservation.find(
      { _id: op({ $in: tasks.map((t) => t.reservation) }) },
      { reference: 1, status: 1, customerSnapshot: 1 },
    ).lean();
    const byId = new Map(reservations.map((r) => [String(r._id), r]));
    return tasks.map((t) => refundTaskView(t, byId.get(String(t.reservation))));
  }

  async function detail(id) {
    const task = await RefundTask.findById(toId(id));
    if (!task) throw ApiError.notFound('Refund not found');
    const doc = await Reservation.findById(task.reservation);
    return refundTaskView(task, doc, doc ? await transferContext(doc) : null);
  }

  /**
   * Staff: "I have sent this refund". Requires the explicit confirmation and the transfer
   * reference; refuses when the amount owed changed since the task was shown.
   */
  function recordTransfer(id, vendor, input) {
    return runTransaction(async (session) => {
      const now = new Date();
      const task = await RefundTask.findById(toId(id)).session(session);
      if (!task) throw ApiError.notFound('Refund not found');
      if (task.status === 'paid') return { task, replayed: true };
      if (task.status !== 'due') {
        throw new ApiError(409, 'REFUND_CLOSED', 'Nothing is owed on this refund any more');
      }
      if (input.confirmTransferSent !== true) {
        throw ApiError.validation([
          { location: 'body', path: 'confirmTransferSent', message: 'Confirm the transfer was sent' },
        ]);
      }
      assertNoCardData(input.reference, 'reference');
      assertNoCardData(input.note ?? '', 'note');
      const doc = await loadReservation({ _id: task.reservation }, session);
      const summary = await financialSummary(doc, session);
      const due = refundDue(doc, summary);
      if (due.total !== input.amount || due.total !== task.total) {
        throw new ApiError(
          409,
          'REFUND_AMOUNT_CHANGED',
          `The amount owed is now Rs ${due.total}. Review it before recording the transfer.`,
          { due },
        );
      }
      const base = {
        method: input.method,
        reference: input.reference,
        actorType: 'vendor',
        actor: vendor._id,
      };
      const entries = [];
      if (due.deposit > 0) {
        entries.push(
          await postEntry(session, doc, {
            ...base,
            type: 'deposit_refund',
            amount: due.deposit,
            reason: 'Security deposit refunded',
            idempotencyKey: `refund_task:${task._id}:deposit`,
          }),
        );
      }
      if (due.overpayment > 0) {
        entries.push(
          await postEntry(session, doc, {
            ...base,
            type: 'refund',
            amount: due.overpayment,
            reason: 'Overpayment refunded',
            idempotencyKey: `refund_task:${task._id}:overpayment`,
          }),
        );
      }
      task.status = 'paid';
      task.open = false;
      task.transfer = {
        method: input.method,
        reference: input.reference,
        note: input.note ?? '',
        sentAt: input.sentAt ?? now,
        recordedAt: now,
        recordedBy: vendor._id,
        ledgerEntries: entries.map((e) => e._id),
      };
      await task.save({ session });
      await refreshFinancialStatus(session, doc, { actorType: 'vendor', actor: vendor._id, now });
      await reservationEvent(session, 'deposit.settled', doc, {
        actorType: 'vendor',
        actor: vendor._id,
        data: { refunded: due.total, deducted: summary.totals.deposit_deduction },
        dedupeKey: `deposit.settled:refund:${task._id}`,
      });
      await persist(doc, session);
      return { task, replayed: false };
    });
  }

  return { list, detail, recordTransfer };
}
