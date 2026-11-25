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
  const back = allocations.filter((a) => a.state === 'returned' || a.state === 'inspected').length;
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

/**
 * Late fee for one unit.
 *
 * - Returned (or still out) at or before expected return + grace → no fee.
 * - Otherwise the fee counts every STARTED hour since the expected return
 *   time (the grace period forgives short delays; it does not shift the
 *   clock): fee = ⌈late time / 1 h⌉ × hourly fee per unit.
 *
 * Example (grace 30 min, Rs 100/h): 30 min late → Rs 0; 31 min → Rs 100;
 * 60 min → Rs 100; 61 min → Rs 200.
 */
export function computeLateFee(expectedReturnAt, returnedAt, lateFeePolicy) {
  const lateMs = returnedAt.getTime() - expectedReturnAt.getTime();
  if (lateMs <= 0) return { overdueMinutes: 0, billableHours: 0, amount: 0, withinGrace: false };
  const overdueMinutes = Math.ceil(lateMs / MINUTE);
  if (overdueMinutes <= lateFeePolicy.graceMinutes) {
    return { overdueMinutes, billableHours: 0, amount: 0, withinGrace: true };
  }
  const billableHours = Math.ceil(lateMs / HOUR);
  const amount = billableHours * lateFeePolicy.hourlyFeePerUnit;
  if (!Number.isSafeInteger(amount)) {
    throw new ApiError(422, 'AMOUNT_OUT_OF_RANGE', 'Late fee is outside the supported range');
  }
  return { overdueMinutes, billableHours, amount, withinGrace: false };
}

/**
 * Financial position computed from the append-only ledger.
 *
 *   charges  = rental + extensions + late fees + damage + missing accessories
 *              + adjustment charges − adjustment credits      (revenue)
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
    revenue: charges,
    paid,
    balance: charges - paid,
    expectedBalance: charges + agreedRentalNotPosted - paid,
    depositRequired: reservation.pricing.depositTotal,
    depositCollected: totals.deposit_collected,
    depositHeld,
    rentalChargePosted,
  };
}
