/**
 * Notification priority (rental lifecycle automation).
 *
 *   security      account verification links and codes. Governed by the challenge service's
 *                 own per-account cooldowns and caps (accountSecurity/challenges.js); never
 *                 held by, nor counted against, the notification limits below.
 *   conversation  Flo's WhatsApp replies: the conversational circuit breakers apply.
 *   essential     transactional messages about a booking, a payment or the rental itself.
 *                 Not held by the general per-recipient limit; a separate, much higher abuse
 *                 cap applies (recipientLimits.<channel>.essentialPerDay).
 *   routine       reminders, review requests, availability alerts, unread-message nudges and
 *                 anything not listed as essential (including any future promotional
 *                 message). Held by the general per-recipient limit (recipientLimits.<channel>.perDay).
 *
 * Every tier keeps event-level deduplication (job keys), retry limits, channel provider caps,
 * pacing, consent, audience, the live-send gates and — for proactive WhatsApp — quiet hours.
 */

export const ESSENTIAL_TEMPLATES = Object.freeze([
  // booking
  'reservation_received',
  'reservation_confirmed',
  'reservation_rejected',
  'reservation_cancelled',
  'hold_expired',
  // rental lifecycle
  'ready_for_pickup',
  'checkout_confirmation',
  'extension_confirmation',
  'extension_revised',
  'extension_rejected',
  'extension_expired',
  'extension_payment_due',
  'return_acknowledgement',
  'rental_completed',
  'rental_settled',
  'unit_lost_recorded',
  'overdue_escalated',
  // money and records
  'payment_received',
  'balance_payment_verified',
  'payment_correction_requested',
  'payment_receipt_missing',
  'payment_refund_due',
  'payment_refunded',
  'refund_due',
  'charges_approved',
  'deposit_settled',
  'document_issued',
]);

const ESSENTIAL = new Set(ESSENTIAL_TEMPLATES);

/**
 * Financial records: never suppressed merely because the rental has moved on (a receipt,
 * a verified payment or a settlement stays true after the rental progresses).
 */
export const FINANCIAL_RECORD_TEMPLATES = Object.freeze([
  'payment_received',
  'balance_payment_verified',
  'payment_refunded',
  'charges_approved',
  'deposit_settled',
  'document_issued',
  'rental_settled',
]);

/** 'security' | 'conversation' | 'essential' | 'routine' */
export function notificationPriority(job) {
  if (job?.origin === 'security') return 'security';
  if (job?.origin === 'conversation') return 'conversation';
  return ESSENTIAL.has(job?.template) ? 'essential' : 'routine';
}

export const isEssentialTemplate = (template) => ESSENTIAL.has(template);

/** Defaults for the configurable per-recipient rolling 24-hour limits. */
export const RECIPIENT_LIMIT_DEFAULTS = Object.freeze({
  email: { perDay: 25, essentialPerDay: 60 },
  whatsapp: { perDay: 10, essentialPerDay: 30 },
});

/** Routine messages held longer than this are expired rather than sent late. */
export const ROUTINE_MAX_AGE_MS = 24 * 3600_000;
/**
 * Proactive WhatsApp updates held longer than this are expired when an e-mail copy of the
 * same event exists for the recipient (the e-mail carries the record; a day-old WhatsApp
 * ping only repeats it).
 */
export const WHATSAPP_MAX_AGE_MS = 24 * 3600_000;

/** When the message became due: its scheduled time (reminders are planned ahead), else creation. */
export const dueAt = (job) => new Date(job?.notBefore ?? job?.createdAt ?? Date.now());

/**
 * A message is "held" once it has been deferred at least once (quiet hours, a limit, pacing, a
 * provider outage). Held messages are re-validated before they go out (worker.js).
 */
export const isHeld = (job) => (job?.deferral?.count ?? 0) > 0;
