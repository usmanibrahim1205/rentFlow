import { createHash } from 'node:crypto';
import { ApiError } from '../../utils/ApiError.js';

export const HOUR_MS = 60 * 60 * 1000;
export const MAX_RENTAL_HOURS = 90 * 24; // 90 days
export const MAX_RESERVATION_TOTAL_PKR = 100_000_000_000; // far below Number.MAX_SAFE_INTEGER

function assertSafe(value, label) {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_RESERVATION_TOTAL_PKR) {
    throw new ApiError(422, 'AMOUNT_OUT_OF_RANGE', `${label} is outside the supported range`);
  }
  return value;
}

/** Billable hours for [startAt, endAt): partial hours round up. */
export function billableHours(startAt, endAt) {
  const ms = endAt.getTime() - startAt.getTime();
  if (!(ms > 0)) throw new ApiError(422, 'INVALID_PERIOD', 'End time must be after start time');
  return Math.ceil(ms / HOUR_MS);
}

/**
 * Cheapest charge for one unit over `hours` billable hours.
 *
 * - Daily-only equipment: every started 24-hour period is one day.
 * - Daily + hourly: try every number of whole days d = 0 … ⌈hours/24⌉ and
 *   charge the remaining hours hourly; keep the cheapest (ties → more days,
 *   i.e. the simpler bill). At most 91 iterations for the 90-day maximum.
 */
export function priceUnit({ dailyRate, hourlyRate }, hours) {
  const maxDays = Math.ceil(hours / 24);
  if (hourlyRate === null || hourlyRate === undefined) {
    return {
      days: maxDays,
      hours: 0,
      unitCharge: assertSafe(maxDays * dailyRate, 'Rental charge'),
    };
  }

  let best = null;
  for (let days = maxDays; days >= 0; days -= 1) {
    const extraHours = Math.max(0, hours - days * 24);
    const charge = days * dailyRate + extraHours * hourlyRate;
    if (best === null || charge < best.unitCharge) {
      best = { days, hours: extraHours, unitCharge: charge };
    }
  }
  assertSafe(best.unitCharge, 'Rental charge');
  return best;
}

/** Prices one line: unit charge × quantity, deposit × quantity (integers only). */
export function priceLine(equipmentPricing, hours, quantity) {
  const { dailyRate, hourlyRate = null, securityDeposit } = equipmentPricing;
  const unit = priceUnit({ dailyRate, hourlyRate }, hours);
  return {
    dailyRate,
    hourlyRate: hourlyRate ?? null,
    securityDeposit,
    billableHours: hours,
    days: unit.days,
    hours: unit.hours,
    unitCharge: unit.unitCharge,
    rentalCharge: assertSafe(unit.unitCharge * quantity, 'Rental charge'),
    deposit: assertSafe(securityDeposit * quantity, 'Security deposit'),
  };
}

export function totals(linePricings, hours) {
  const rentalSubtotal = assertSafe(
    linePricings.reduce((sum, line) => sum + line.rentalCharge, 0),
    'Rental subtotal',
  );
  const depositTotal = assertSafe(
    linePricings.reduce((sum, line) => sum + line.deposit, 0),
    'Deposit total',
  );
  return {
    currency: 'PKR',
    billableHours: hours,
    rentalSubtotal,
    depositTotal,
    totalPayable: assertSafe(rentalSubtotal + depositTotal, 'Total payable'),
  };
}

/**
 * Fingerprint of everything that determines the price. The client echoes it
 * back on submission; if the server's fresh calculation differs, the customer
 * must review the new quotation (prices are never silently changed).
 */
export function quoteVersion({ startAt, endAt, lines, pricing }) {
  const canonical = JSON.stringify({
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    lines: lines.map((line) => [
      String(line.equipment._id),
      line.quantity,
      line.package?.slug ?? null,
      line.pricing.dailyRate,
      line.pricing.hourlyRate,
      line.pricing.securityDeposit,
      line.pricing.rentalCharge,
      line.pricing.deposit,
    ]),
    totalPayable: pricing.totalPayable,
  });
  return createHash('sha256').update(canonical).digest('hex');
}
