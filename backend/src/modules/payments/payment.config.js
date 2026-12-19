import { ApiError } from '../../utils/ApiError.js';

/** Unique top-up added to the base advance so each open payment has a distinct amount. */
export const TOP_UP_MIN = 1;
export const TOP_UP_MAX = 99;

/** Payment-confirmation settings resolved from the environment (see config/env.js). */
export function paymentSettings(env) {
  return Object.freeze({
    mode: env.BOOKING_CONFIRMATION_MODE ?? 'manual',
    autoConfirmPaused: env.PAYMENT_AUTO_CONFIRM_PAUSED ?? false,
    advancePercent: env.PAYMENT_ADVANCE_PERCENT ?? 50,
    holdMinutes: env.PAYMENT_HOLD_MINUTES ?? 40,
    graceMinutes: env.PAYMENT_GRACE_MINUTES ?? 15,
    amountCooldownMinutes: env.PAYMENT_AMOUNT_COOLDOWN_MINUTES ?? 1440,
    payee: Object.freeze({
      title: env.NAYAPAY_PAYEE_TITLE ?? null,
      account: env.NAYAPAY_PAYEE_ACCOUNT ?? null,
      iban: env.NAYAPAY_PAYEE_IBAN ?? null,
    }),
  });
}

/**
 * Advance terms for a booking, from its refundable security deposit only
 * (rental charges are never part of the advance).
 *
 *   baseAdvance = ⌈deposit × percent / 100⌉
 *   payable     = baseAdvance + topUp,  topUp ∈ [1, min(99, deposit − baseAdvance)]
 *
 * The whole payable amount is credited to the deposit, so it never exceeds
 * the required deposit. `capacity` is how many distinct payable amounts exist;
 * 0 means no unique amount fits (e.g. a Rs 1 deposit) and the booking cannot
 * use automatic payment matching. A zero deposit needs no advance at all.
 */
export function advanceTerms(depositTotal, { advancePercent }) {
  if (!Number.isSafeInteger(depositTotal) || depositTotal < 0) {
    throw new ApiError(
      422,
      'AMOUNT_OUT_OF_RANGE',
      'Security deposit is outside the supported range',
    );
  }
  if (depositTotal === 0) {
    return {
      depositRequired: 0,
      baseAdvance: 0,
      topUpMin: 0,
      topUpMax: 0,
      capacity: 0,
      advanceRequired: false,
    };
  }
  const baseAdvance = Math.ceil((depositTotal * advancePercent) / 100);
  const topUpMax = Math.max(0, Math.min(TOP_UP_MAX, depositTotal - baseAdvance));
  return {
    depositRequired: depositTotal,
    baseAdvance,
    topUpMin: topUpMax >= TOP_UP_MIN ? TOP_UP_MIN : 0,
    topUpMax,
    capacity: topUpMax >= TOP_UP_MIN ? topUpMax - TOP_UP_MIN + 1 : 0,
    advanceRequired: true,
  };
}
