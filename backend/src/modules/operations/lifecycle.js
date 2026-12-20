import { ApiError } from '../../utils/ApiError.js';
import { LEDGER_TYPES } from './ledger.model.js';
import { RESERVATION_TRANSITIONS } from '../reservations/reservation.model.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/**
 * Phase 4 reservations have no allocation records. Build them from the
 * allocated units the first time a lifecycle operation touches the
 * reservation — nothing about the original booking changes.
 */
export function ensureAllocations(doc) {
  if (!doc.allocations || doc.allocations.length === 0) {
    doc.allocations = doc.items.flatMap((item, itemIndex) =>
      item.units.map((unit, index) => ({
        unit,
        equipment: item.equipment,
        itemIndex,
        assetCode: item.unitAssetCodes?.[index] ?? '',
        state: 'allocated',
      })),
    );
  }
  if (!doc.originalEndAt) doc.originalEndAt = doc.endAt;
  return doc;
}

/** Allocation states in which the unit is no longer with the customer. */
export const CLOSED_ALLOCATION_STATES = new Set(['returned', 'inspected', 'lost']);
/** Allocation states that are final for completion. */
export const SETTLED_ALLOCATION_STATES = new Set(['inspected', 'lost']);

export const outstandingAllocations = (doc) =>
  (doc.allocations ?? []).filter((a) => a.state === 'checked_out');

/**
 * Status implied by the allocations once the rental has started:
 * - any unit still out and the expected return has passed → overdue
 *   (even if other units were returned: overdue is never lost)
 * - some out, some back → partially_returned
 * - all out → active
 * - all back → awaiting_inspection (completion is an explicit vendor action)
 */
export function deriveRentalStatus(doc, now = new Date()) {
  const allocations = doc.allocations ?? [];
  const out = allocations.filter((a) => a.state === 'checked_out').length;
  // A unit declared lost is no longer out with the customer: its custody ended with the
  // documented declaration (it never counts as returned or inspected).
  const back = allocations.filter((a) => CLOSED_ALLOCATION_STATES.has(a.state)).length;
  if (out > 0) {
    if (doc.endAt <= now) return 'overdue';
    return back > 0 ? 'partially_returned' : 'active';
  }
  if (allocations.length > 0 && back === allocations.length) return 'awaiting_inspection';
  return doc.status;
}

const DERIVED = new Set(['active', 'overdue', 'partially_returned', 'awaiting_inspection']);

/** The status to show right now, independent of whether a background job has run. */
export function effectiveStatus(doc, now = new Date()) {
  if (doc.status === 'pending_confirmation' && doc.holdExpiresAt && doc.holdExpiresAt <= now) {
    return 'expired';
  }
  if (DERIVED.has(doc.status)) return deriveRentalStatus(doc, now);
  return doc.status;
}

/** Applies one status change after checking the transition matrix; records history. */
export function setStatus(doc, to, { actorType, actor = null, reason = '', now }) {
  const from = doc.status;
  if (from === to) return false;
  if (!RESERVATION_TRANSITIONS[from]?.includes(to)) {
    throw new ApiError(
      409,
      'INVALID_STATUS_TRANSITION',
      `A ${from.replaceAll('_', ' ')} reservation cannot become ${to.replaceAll('_', ' ')}`,
    );
  }
  doc.status = to;
  if (reason) doc.statusReason = reason;
  doc.statusHistory.push({ from, to, at: now, actorType, actor, reason });
  return true;
}

/** Re-derives the post-checkout status from the allocations and records it if it changed. */
export function syncRentalStatus(doc, context) {
  const derived = deriveRentalStatus(doc, context.now);
  return setStatus(doc, derived, context);
}

/** Identifies the late-fee formula recorded with every late-fee ledger entry. */
export const LATE_FEE_METHOD = 'deductible_grace_hourly_v2';

/**
 * Late fee for one unit — DEDUCTIBLE grace period (approved policy):
 *
 *   billable = max(0, actual overdue duration − grace period)
 *   fee      = ⌈billable / 1 h⌉ × hourly fee per unit
 *
 * Example (grace 30 min, Rs 100/h): 15 or 30 min late → Rs 0; 31 min → Rs 100;
 * 90 min → Rs 100; 91 min → Rs 200; 150 min → Rs 200.
 *
 * (Before Phase 6 the hours were counted from the expected return time. Ledger
 * entries finalised with that formula keep their recorded amount and
 * calculation; history is never rewritten.)
 */
export function computeLateFee(expectedReturnAt, returnedAt, lateFeePolicy) {
  const lateMs = returnedAt.getTime() - expectedReturnAt.getTime();
  const none = { overdueMinutes: 0, billableMinutes: 0, billableHours: 0, amount: 0 };
  if (lateMs <= 0) return { ...none, withinGrace: false, method: LATE_FEE_METHOD };
  const overdueMinutes = Math.ceil(lateMs / MINUTE);
  const billableMs = Math.max(0, lateMs - lateFeePolicy.graceMinutes * MINUTE);
  if (billableMs === 0) {
    return { ...none, overdueMinutes, withinGrace: true, method: LATE_FEE_METHOD };
  }
  const billableHours = Math.ceil(billableMs / HOUR);
  const amount = billableHours * lateFeePolicy.hourlyFeePerUnit;
  if (!Number.isSafeInteger(amount)) {
    throw new ApiError(422, 'AMOUNT_OUT_OF_RANGE', 'Late fee is outside the supported range');
  }
  return {
    overdueMinutes,
    billableMinutes: Math.ceil(billableMs / MINUTE),
    billableHours,
    amount,
    withinGrace: false,
    method: LATE_FEE_METHOD,
  };
}

/**
 * Financial position computed from the append-only ledger.
 *
 *   charges  = rental + extensions + late fees + damage + missing accessories
 *              + adjustment charges − adjustment credits      (charges; not recognised revenue)
 *   paid     = rental payments + deposit deductions − refunds
 *   balance  = charges − paid        (> 0 customer owes, < 0 refund due)
 *   deposit held = collected − deducted − refunded   (never counted as revenue)
 */
export function summarizeLedger(entries, reservation) {
  const totals = Object.fromEntries(Object.keys(LEDGER_TYPES).map((type) => [type, 0]));
  for (const entry of entries) totals[entry.type] += entry.amount;

  const charges =
    totals.rental_charge +
    totals.extension_charge +
    totals.late_fee +
    totals.damage_charge +
    totals.missing_accessory_charge +
    totals.loss_charge +
    totals.adjustment_charge -
    totals.adjustment_credit;
  const paid = totals.rental_payment + totals.deposit_deduction - totals.refund;
  const depositHeld = totals.deposit_collected - totals.deposit_deduction - totals.deposit_refund;
  const rentalChargePosted = totals.rental_charge > 0;
  // Before checkout the agreed rental charge is not yet posted, but customers
  // may already pay it.
  const agreedRentalNotPosted =
    !rentalChargePosted &&
    ['confirmed', 'preparing', 'ready_for_pickup'].includes(reservation.status)
      ? reservation.pricing.rentalSubtotal
      : 0;

  return {
    currency: 'PKR',
    totals,
    charges,
    paid,
    balance: charges - paid,
    expectedBalance: charges + agreedRentalNotPosted - paid,
    depositRequired: reservation.pricing.depositTotal,
    depositCollected: totals.deposit_collected,
    depositHeld,
    rentalChargePosted,
  };
}
