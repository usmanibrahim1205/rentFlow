import { op } from '../../utils/query.js';

/**
 * How a booking gets (or got) confirmed, for the vendor (Phase 6).
 *
 * Only bookings the shop confirms itself are in the approval queue: legacy bookings
 * (no payment terms) and the small-deposit `manual` path, whose approval must record
 * the advance received. Prepaid bookings are confirmed by verified money only; their
 * pending stage follows the payment: awaiting_payment → verifying → (needs_review).
 */
export const PAYMENT_STAGES = Object.freeze([
  'approval',
  'manual_advance',
  'awaiting_payment',
  'verifying',
  'needs_review',
]);

const pendingLive = (now) => ({ status: 'pending_confirmation', holdExpiresAt: op({ $gt: now }) });

/** Pending bookings a vendor may approve or reject. */
export const approvalFilter = (now) => ({
  ...pendingLive(now),
  'payment.mode': op({ $ne: 'prepaid' }),
});

/** List filter for one stage (`approval` covers legacy and the manual-advance path). */
export function paymentStageFilter(stage, now) {
  switch (stage) {
    case 'approval':
      return approvalFilter(now);
    case 'manual_advance':
      return { ...pendingLive(now), 'payment.mode': 'manual' };
    case 'awaiting_payment':
      return {
        ...pendingLive(now),
        'payment.mode': 'prepaid',
        'payment.status': op({ $in: ['awaiting_payment', null] }),
      };
    case 'verifying':
    case 'needs_review':
      return { ...pendingLive(now), 'payment.mode': 'prepaid', 'payment.status': stage };
    default:
      return {};
  }
}

/** The stage of one booking, or how a confirmed one was confirmed. */
export function paymentStage(doc, status) {
  const payment = doc.payment;
  if (status === 'pending_confirmation') {
    if (!payment) return 'approval';
    if (payment.mode === 'manual')
      return payment.advanceRequired > 0 ? 'manual_advance' : 'approval';
    if (['verifying', 'needs_review'].includes(payment.status)) return payment.status;
    return 'awaiting_payment';
  }
  if (payment?.confirmedVia === 'payment') return 'paid';
  if (payment?.confirmedVia === 'zero_deposit') return 'no_advance';
  if (payment?.mode === 'manual' && payment.confirmedVia === 'vendor') return 'advance_recorded';
  return null;
}

/** Whether the vendor approval actions apply (never for prepaid bookings). */
export const approvalAllowed = (doc, status) =>
  status === 'pending_confirmation' && doc.payment?.mode !== 'prepaid';
