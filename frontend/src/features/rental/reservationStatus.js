import { formatDateTime, formatTime } from '../../lib/time.js';
import { CUSTOMER_PAYMENT_STAGE } from './paymentStage.js';

/**
 * Customer-facing wording per reservation status (Phase 9C). Every sentence
 * describes the backend status as it is — nothing claims confirmation,
 * preparation, inspection or completion before that status is reached.
 *
 * `headline`: the page's situation heading. `detail`: what it means now.
 * `next`: a one-line next step for the reservation history list.
 */
export const CUSTOMER_STATUS = {
  pending_confirmation: {
    headline: 'Your request is awaiting confirmation.',
    detail: (r) => {
      const stage = CUSTOMER_PAYMENT_STAGE[r.payment?.stage];
      return stage
        ? `${stage.detail} Your equipment is held until ${formatTime(r.holdExpiresAt)} PKT.`
        : `Your equipment is held until ${formatTime(r.holdExpiresAt)} PKT while the rental team confirms your request.`;
    },
    next: (r) =>
      `${CUSTOMER_PAYMENT_STAGE[r.payment?.stage]?.label ?? 'Awaiting confirmation'} · held until ${formatTime(r.holdExpiresAt)} PKT`,
  },
  confirmed: {
    headline: 'Your reservation is confirmed. See you at pickup.',
    detail: (r) => `Pickup from ${formatDateTime(r.startAt)} PKT.`,
    next: (r) => `Pickup ${formatDateTime(r.startAt)}`,
  },
  preparing: {
    headline: 'Your equipment is being prepared.',
    detail: (r) => `Pickup from ${formatDateTime(r.startAt)} PKT.`,
    next: (r) => `Being prepared · pickup ${formatDateTime(r.startAt)}`,
  },
  ready_for_pickup: {
    headline: 'Your equipment is ready for pickup.',
    detail: (r) => `Pickup from ${formatDateTime(r.startAt)} PKT.`,
    next: (r) => `Ready · pickup ${formatDateTime(r.startAt)}`,
  },
  active: {
    headline: 'Your rental is in progress.',
    detail: (r) => `Enjoy your rental. Please return everything by ${formatDateTime(r.endAt)} PKT.`,
    next: (r) => `Return by ${formatDateTime(r.endAt)}`,
  },
  partially_returned: {
    headline: 'Part of your rental is back.',
    detail: (r) =>
      `Thanks — part of your rental is back. The rest is due by ${formatDateTime(r.endAt)} PKT.`,
    next: (r) => `Rest due by ${formatDateTime(r.endAt)}`,
  },
  overdue: {
    headline: 'Your return is overdue.',
    detail: (r) => `Your return was due at ${formatDateTime(r.endAt)} PKT. Late fees apply.`,
    next: (r) => `Return was due ${formatDateTime(r.endAt)}`,
  },
  awaiting_inspection: {
    headline: 'Your equipment is being inspected.',
    detail: () => 'Everything is back. We are checking the equipment.',
    next: () => 'Returned · being inspected',
  },
  completed: {
    headline: 'Your rental is complete.',
    detail: (r) =>
      r.completion?.financialStatus === 'outstanding'
        ? 'Rental closed. A balance is still owed — you can pay it online below or at the shop.'
        : r.completion?.financialStatus === 'refund_due'
          ? 'Rental completed. Your refund is being sent by the shop.'
          : 'Rental completed. Thank you!',
    next: (r) =>
      r.completion?.financialStatus === 'outstanding'
        ? 'Closed · balance owed'
        : r.completion?.financialStatus === 'refund_due'
          ? 'Completed · refund on its way'
          : 'Completed',
  },
  rejected: {
    headline: 'This request was not accepted.',
    detail: (r) =>
      `The rental team could not accept this request.${r.statusReason ? ` Reason: ${r.statusReason}` : ''}`,
    next: () => 'Not accepted',
  },
  cancelled: {
    // Distinct from the detail sentence, which tests and screen readers match.
    headline: 'Reservation cancelled.',
    detail: (r) =>
      `This reservation was cancelled.${r.statusReason ? ` Reason: ${r.statusReason}` : ''}`,
    next: () => 'Cancelled',
  },
  expired: {
    headline: 'This request expired.',
    detail: () =>
      'This request was not confirmed in time, so the equipment was released. You can submit a new request.',
    next: () => 'Expired — equipment released',
  },
};

export const TERMINAL = new Set(['rejected', 'cancelled', 'expired']);

/** Statuses whose reservation can have charges, payments or a deposit. */
export const HAS_MONEY = new Set([
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
  'awaiting_inspection',
  'completed',
  'cancelled',
]);
