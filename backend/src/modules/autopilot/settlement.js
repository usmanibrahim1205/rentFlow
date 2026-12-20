import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { reservationEvent } from '../automation/events.js';
import { Equipment } from '../inventory/equipment.model.js';
import { financialSummary, loadReservation, persist, postEntry } from '../operations/common.js';
import { Inspection, needsChargeDecision } from '../operations/inspection.model.js';
import { priceMissingAccessories } from '../operations/inspectionAssist.js';
import { refreshRefundTaskInTx } from '../operations/refund.service.js';
import { RefundTask } from '../operations/refundTask.model.js';
import { completeInTx, completionState } from '../operations/rental.service.js';
import { refreshFinancialStatus } from '../operations/settlementState.js';
import { Reservation } from '../reservations/reservation.model.js';

/**
 * Phase 7 — settlement without manual bookkeeping. Per rental, in one transaction:
 *
 * 1. Missing accessories with a configured replacement price for EVERY missing item, on a
 *    unit that passed inspection with no damage and no customer-reported issue, are
 *    charged by policy (`decidedVia: 'policy'`, priced calculation kept). Anything
 *    uncertain — damage, an unpriced item, a reported issue — stays a staff decision.
 *    Damage is never valued automatically.
 * 2. Once nothing but money is open, the held deposit is applied to what is owed
 *    (`deposit_deduction`, never more than either).
 * 3. The rental is completed (system actor): `outstanding` when the customer still owes,
 *    `refund_due` when the shop owes them, else `settled`.
 * 4. A consolidated refund task is created/refreshed for whatever is owed back.
 *
 * Completed and cancelled rentals are re-checked so later payments, credits or refunds
 * keep their status, deduction and refund task right.
 */

const MONEY_BLOCKERS = new Set(['DEPOSIT_UNSETTLED', 'REFUND_DUE', 'BALANCE_OUTSTANDING']);

async function autoChargeMissing(session, doc, inspections, now) {
  let charged = 0;
  for (const inspection of inspections) {
    if (!needsChargeDecision(inspection) || inspection.chargeDecision?.decision) continue;
    if (inspection.result !== 'pass' || inspection.damageDescription) continue;
    const allocation = doc.allocations.id(inspection.allocation);
    if (!allocation || allocation.customerReportedIssues) continue;
    const equipment = await Equipment.findById(inspection.equipment, {
      name: 1,
      accessoryReplacementPrices: 1,
    })
      .session(session)
      .lean();
    const pricing = priceMissingAccessories(equipment, inspection.missingAccessories);
    if (!pricing.complete || pricing.total <= 0) continue;
    await postEntry(session, doc, {
      type: 'missing_accessory_charge',
      amount: pricing.total,
      inspection: inspection._id,
      allocation: inspection.allocation,
      reason: `Missing: ${pricing.priced.map((p) => p.name).join(', ')}`,
      calculation: { method: 'replacement_price', items: pricing.priced },
      actorType: 'system',
      actor: null,
      idempotencyKey: `missing:${inspection._id}`,
    });
    inspection.chargeDecision = {
      decision: 'charged',
      decidedBy: null,
      decidedAt: now,
      reason: 'Missing accessories charged at the configured replacement prices',
      decidedVia: 'policy',
      calculation: { items: pricing.priced, total: pricing.total },
    };
    await inspection.save({ session });
    await reservationEvent(session, 'charges.approved', doc, {
      actorType: 'system',
      data: { amount: pricing.total, reason: inspection.chargeDecision.reason },
      dedupeKey: `charges.approved:policy:${inspection._id}`,
    });
    charged += pricing.total;
  }
  return charged;
}

/** Applies the held deposit to what is owed (deterministic key: one per ledger state). */
async function applyDeposit(session, doc, summary) {
  const amount = Math.min(summary.depositHeld, summary.balance);
  if (amount <= 0) return 0;
  await postEntry(session, doc, {
    type: 'deposit_deduction',
    amount,
    reason: 'Security deposit applied to the amount owed',
    actorType: 'system',
    actor: null,
    idempotencyKey: `deposit_deduction:auto:${summary.totals.deposit_deduction}:${summary.charges}`,
  });
  return amount;
}

/** One rental. Returns what happened (for the sweep report). */
export async function settleReservation(reservationId, { now = new Date(), policy } = {}) {
  return runTransaction(async (session) => {
    const doc = await loadReservation({ _id: reservationId }, session);
    const s = policy.settlement;
    const out = { charged: 0, deducted: 0, completed: false, refund: null };
    if (doc.status === 'awaiting_inspection') {
      const inspections = await Inspection.find({ reservation: doc._id }).session(session);
      if (s.autoChargeMissingAccessories) {
        out.charged = await autoChargeMissing(session, doc, inspections, now);
      }
      const state = await completionState(doc, session);
      const blocking = state.blockers.filter(
        (b) =>
          !MONEY_BLOCKERS.has(b.code) ||
          (b.code === 'BALANCE_OUTSTANDING' && !s.completeWithOutstanding) ||
          (['DEPOSIT_UNSETTLED', 'REFUND_DUE'].includes(b.code) && !s.createRefundTasks),
      );
      if (blocking.length) {
        if (out.charged) await persist(doc, session);
        return out;
      }
      if (s.applyDepositToCharges) out.deducted = await applyDeposit(session, doc, state.summary);
      if (!s.autoComplete) {
        if (out.charged || out.deducted) await persist(doc, session);
        return out;
      }
      const summary = await financialSummary(doc, session);
      if (summary.balance > 0 && !s.completeWithOutstanding) {
        await persist(doc, session);
        return out;
      }
      await completeInTx(session, doc, summary, {
        actorType: 'system',
        note: 'Completed automatically: everything returned, inspected and decided',
        now,
      });
      out.completed = true;
    } else if (doc.status === 'completed') {
      if (s.applyDepositToCharges) {
        out.deducted = await applyDeposit(session, doc, await financialSummary(doc, session));
      }
      const changed = await refreshFinancialStatus(session, doc, { actorType: 'system', now });
      const status = doc.completion?.financialStatus;
      const quiet =
        !out.deducted &&
        !changed &&
        (status === 'outstanding' ||
          (status === 'refund_due' &&
            (await RefundTask.exists({ reservation: doc._id, open: true }).session(session))));
      if (quiet) return out; // nothing changes until money moves (no write every sweep)
    } else if (doc.status !== 'cancelled') {
      return out;
    }
    if (s.createRefundTasks && ['completed', 'cancelled'].includes(doc.status)) {
      out.refund = await refreshRefundTaskInTx(session, doc, { now });
    }
    doc.set('automation.settlementCheckedAt', now);
    await persist(doc, session);
    return out;
  });
}

/** Sweep: rentals waiting for settlement or with money still open. */
export async function runSettlementAutomation({ now = new Date(), policy, limit = 100 }) {
  const report = { completed: 0, charged: 0, deducted: 0, refunds: 0 };
  const recent = new Date(now.getTime() - 30 * 86_400_000);
  const candidates = await Reservation.find(
    {
      $or: [
        { status: 'awaiting_inspection' },
        {
          status: 'completed',
          'completion.financialStatus': op({ $in: ['outstanding', 'refund_due'] }),
        },
        {
          status: 'cancelled',
          updatedAt: op({ $gte: recent }),
          'automation.settlementCheckedAt': null,
        },
      ],
    },
    { _id: 1 },
  )
    .sort({ updatedAt: 1 })
    .limit(limit)
    .lean();
  for (const { _id } of candidates) {
    try {
      const out = await settleReservation(_id, { now, policy });
      if (out.completed) report.completed += 1;
      report.charged += out.charged;
      report.deducted += out.deducted;
      if (out.refund) report.refunds += 1;
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
    }
  }
  return report;
}
