/**
 * Notification templates. Every template receives only non-sensitive
 * variables (reservation reference, times, equipment NAMES, amounts) — never
 * asset codes, internal notes, inspection evidence or other customers' data.
 * All variables are escaped in HTML; links are internal app paths joined to
 * the configured APP_BASE_URL.
 */

const BUSINESS_TZ = 'Asia/Karachi';
const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TZ,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const pkr = new Intl.NumberFormat('en-PK', { maximumFractionDigits: 0 });

export const when = (value) => (value ? `${timeFormat.format(new Date(value))} PKT` : '—');
export const rs = (amount) => `Rs ${pkr.format(amount ?? 0)}`;

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Only relative in-app paths are allowed as notification links. A fragment is allowed:
 * account-security links carry their single-use token after `#`, which browsers never
 * send to a server (so it cannot reach access logs or Referer headers).
 */
export function safeLink(path) {
  return typeof path === 'string' && /^\/(?!\/)[\w\-/.?=&%#]*$/.test(path) ? path : null;
}

/** Batch B financial document types as named in messages. */
export const DOCUMENT_LABELS = {
  invoice: 'Invoice',
  extension_invoice: 'Supplementary invoice',
  billing_adjustment: 'Billing adjustment',
  receipt: 'Receipt',
  deposit_refund_receipt: 'Deposit refund receipt',
};

/** Payment-mode wording flags shared by RentFlow's renderer and the n8n catalogue. */
export function paymentFlags(v) {
  const zeroDeposit = v.confirmedVia === 'zero_deposit';
  return {
    prepaid: v.paymentMode === 'prepaid',
    zeroDeposit,
    prepaidDue: v.paymentMode === 'prepaid' && !zeroDeposit,
    manualDue: v.paymentMode === 'manual' && Boolean(v.holdExpiresAt) && v.advancePayable > 0,
    paidAdvance: v.confirmedVia === 'payment',
    advanceReceived: v.amountReceived ?? v.advancePayable ?? null,
  };
}

const f = (v) => paymentFlags(v);

const customerLink = (v) => `/account/reservations/${encodeURIComponent(v.reference)}`;
// Advance payments are paid on the checkout page; later payments on the rental page.
const paymentLink = (v) =>
  v.purpose && v.purpose !== 'advance' ? customerLink(v) : `/checkout/${encodeURIComponent(v.reference)}`;
const lossLabel = (v) => v.kindLabel ?? String(v.kind ?? 'lost').replaceAll('_', ' ');
const vendorLink = (v) => (v.reservationId ? `/vendor/reservations/${v.reservationId}` : '/vendor');

/**
 * Each template: { audience, reminder?, title(v), body(v) → lines[], link(v) }.
 * `reminder: true` marks optional reminders (governed by reminder preferences);
 * everything else is essential reservation/account information.
 */
const T = {
  // ---- account security (Milestones A/C) -------------------------------------
  // `path` / `code` come from the sealed delivery payload at send time only; they are
  // never stored in job vars, notifications or captured messages.
  account_email_verification: {
    audience: 'account',
    security: true,
    action: 'Confirm email address',
    title: () => 'Confirm your email address',
    body: (v) => [
      'Confirm that this email address belongs to your RentFlow account.',
      `The link can be used once and expires in ${v.expiresIn ?? '24 hours'}.`,
      'If you did not create a RentFlow account or ask to change your email address, ignore this message.',
    ],
    link: (v) => v.path,
  },
  account_password_reset: {
    audience: 'account',
    security: true,
    action: 'Choose a new password',
    title: () => 'Reset your RentFlow password',
    body: (v) => [
      'We received a request to reset the password of your RentFlow account.',
      `The link can be used once and expires in ${v.expiresIn ?? '30 minutes'}. Resetting signs you out everywhere.`,
      'If you did not ask for this, ignore this message — your password stays the same.',
    ],
    link: (v) => v.path,
  },
  account_phone_verification: {
    audience: 'account',
    security: true,
    action: 'Open RentFlow',
    title: () => 'RentFlow verification code',
    body: (v) => [
      `Your RentFlow verification code is ${v.code}.`,
      `It expires in ${v.expiresIn ?? '10 minutes'}. Never share it: RentFlow staff will never ask for it.`,
      'If you did not request it, ignore this message.',
    ],
    link: () => '/account',
  },
  // ---- customer -------------------------------------------------------------
  reservation_received: {
    audience: 'customer',
    title: (v) => `Request ${v.reference} received`,
    body: (v) => [
      `We received your reservation request ${v.reference} for ${v.equipment}.`,
      `Rental period: ${when(v.startAt)} → ${when(v.endAt)}.`,
      // Prepaid checkout: the booking is confirmed by the advance payment, not the shop.
      // Mirrors integrations/n8n/phase2/data/message-templates.json (flags: paymentFlags).
      f(v).zeroDeposit
        ? 'No advance payment is needed, so your booking is confirmed.'
        : f(v).prepaidDue
          ? v.holdExpiresAt
            ? `To confirm it, send the advance of ${rs(v.advancePayable)} by ${when(v.holdExpiresAt)}. The exact amount and payment details are on your booking page; it is confirmed automatically once the payment is verified, and the equipment is released if no payment arrives by then.`
            : `To confirm it, send the advance of ${rs(v.advancePayable)} shown on your booking page. It is confirmed automatically once the payment is verified.`
          : f(v).manualDue
            ? `To confirm it, send the advance of ${rs(v.advancePayable)}; the shop verifies the payment. The equipment is held until ${when(v.holdExpiresAt)}.`
            : // Phase 10B: a pending request holds the equipment only until the hold expires.
              v.holdExpiresAt
              ? `This is not yet a confirmed booking. The equipment is held until ${when(v.holdExpiresAt)}; if the rental team has not confirmed it by then, it is released.`
              : 'This is not yet a confirmed booking. The equipment is held for a limited time while the rental team reviews it.',
    ],
    link: customerLink,
  },
  reservation_confirmed: {
    audience: 'customer',
    title: (v) => `Reservation ${v.reference} confirmed`,
    body: (v) => [
      `Your reservation ${v.reference} is confirmed: ${v.equipment}.`,
      ...(f(v).paidAdvance
        ? [
            `We received your advance of ${rs(f(v).advanceReceived)}; it is held as your refundable security deposit.`,
          ]
        : []),
      `Pickup: ${when(v.startAt)}. Return by: ${when(v.endAt)}.`,
    ],
    link: customerLink,
  },
  reservation_rejected: {
    audience: 'customer',
    title: (v) => `Reservation ${v.reference} not accepted`,
    body: (v) => [
      `Sorry — the rental team could not accept reservation ${v.reference}.`,
      v.reason ? `Reason: ${v.reason}` : 'The equipment has been released.',
    ],
    link: customerLink,
  },
  reservation_cancelled: {
    audience: 'customer',
    title: (v) => `Reservation ${v.reference} cancelled`,
    body: (v) => [
      `Reservation ${v.reference} (${when(v.startAt)}) has been cancelled.`,
      v.reason ? `Reason: ${v.reason}` : '',
    ],
    link: customerLink,
  },
  hold_expired: {
    audience: 'customer',
    title: (v) => `Request ${v.reference} expired`,
    body: (v) =>
      f(v).prepaid
        ? [
            `Your booking ${v.reference} was not confirmed because no verified advance payment arrived in time, so the equipment was released.`,
            'If you already sent a payment, the shop will review it and contact you about a refund or a new booking.',
            'You are welcome to submit a new request.',
          ]
        : [
            `Your request ${v.reference} was not confirmed in time, so the equipment was released.`,
            'You are welcome to submit a new request.',
          ],
    link: customerLink,
  },
  pickup_reminder: {
    audience: 'customer',
    reminder: true,
    title: (v) => `Pickup reminder: ${v.reference}`,
    body: (v) => [
      `Your rental ${v.reference} (${v.equipment}) starts ${when(v.startAt)}.`,
      'Please bring your ID. Anything still owed (rental charge or the rest of the refundable deposit) is shown on your rental page: pay it online there or at the shop.',
    ],
    link: customerLink,
  },
  ready_for_pickup: {
    audience: 'customer',
    title: (v) => `${v.reference} is ready for pickup`,
    body: (v) => [
      `Your equipment for ${v.reference} is prepared and ready from ${when(v.startAt)}.`,
    ],
    link: customerLink,
  },
  checkout_confirmation: {
    audience: 'customer',
    title: (v) => `Picked up: ${v.reference}`,
    body: (v) => [
      `You picked up ${v.equipment} for ${v.reference}.`,
      `Please return everything by ${when(v.endAt)}.`,
    ],
    link: customerLink,
  },
  return_reminder: {
    audience: 'customer',
    reminder: true,
    title: (v) => `Return reminder: ${v.reference}`,
    body: (v) => [
      `Your rental ${v.reference} is due back ${when(v.endAt)}.`,
      'Need more time? You can request an extension from your account before then.',
    ],
    link: customerLink,
  },
  extension_confirmation: {
    audience: 'customer',
    title: (v) => `${v.reference} extended`,
    body: (v) => [
      `Your rental ${v.reference} now ends ${when(v.endAt)}.`,
      v.charge > 0 ? `Additional charge: ${rs(v.charge)}.` : 'No additional rental charge.',
      // Overdue extension (Phase 10B): late fees for the elapsed overdue time are separate.
      v.lateFeesPosted > 0 ? `Late fees for the time it was overdue: ${rs(v.lateFeesPosted)}.` : '',
    ],
    link: customerLink,
  },
  // ---- Lifecycle automation (Phases 1–8) ----------------------------------------
  rental_settled: {
    audience: 'customer',
    title: (v) => `Balance settled: ${v.reference}`,
    body: (v) => [`Thank you — nothing is owed for ${v.reference} any more.`],
    link: customerLink,
  },
  unit_lost_recorded: {
    audience: 'customer',
    title: (v) => `Equipment recorded as ${lossLabel(v)}: ${v.reference}`,
    body: (v) => [
      `The shop recorded ${v.equipmentName ?? 'an item'} from ${v.reference} as ${lossLabel(v)}.`,
      v.lateFees > 0 ? `Late fees until then: ${rs(v.lateFees)}.` : '',
      v.charge > 0 ? `Replacement charge: ${rs(v.charge)}.` : '',
      'Contact the shop if you have the item or believe this is wrong.',
    ],
    link: customerLink,
  },
  overdue_escalated: {
    audience: 'customer',
    title: (v) => `Urgent: ${v.reference} is still not returned`,
    body: (v) => [
      `Your rental ${v.reference} was due back ${when(v.endAt)} and is still outstanding.`,
      'Please return it today or contact the shop. Late fees continue under the rental terms.',
    ],
    link: customerLink,
  },
  extension_payment_due: {
    audience: 'customer',
    title: (v) => `Pay to confirm your extension: ${v.reference}`,
    body: (v) => [
      `Your extension of ${v.reference} to ${when(v.requestedEndAt)} is held for you until ${when(v.holdUntil)}.`,
      `Send ${rs(v.amount)} by NayaPay and upload the receipt on your rental page — it is approved as soon as the payment is verified.`,
    ],
    link: customerLink,
  },
  extension_expired: {
    audience: 'customer',
    title: (v) => `Extension request expired: ${v.reference}`,
    body: (v) => [
      `Your extension request for ${v.reference} expired${v.reason ? `: ${v.reason}` : ''}.`,
      `Please return everything by ${when(v.endAt)}, or ask again from your rental page.`,
    ],
    link: customerLink,
  },
  balance_payment_verified: {
    audience: 'customer',
    title: (v) => `Payment verified: ${v.reference}`,
    body: (v) => [
      `We verified your NayaPay payment of ${rs(v.amount)} for ${v.reference}.`,
      v.remaining > 0 ? `Still owed: ${rs(v.remaining)}.` : 'Nothing more is owed right now.',
    ],
    link: customerLink,
  },
  payment_receipt_missing: {
    audience: 'customer',
    title: (v) => `Upload your payment receipt: ${v.reference}`,
    body: (v) => [
      `A NayaPay payment of ${rs(v.amount)} arrived. Upload its receipt screenshot on your payment page so we can match it to ${v.reference}.`,
    ],
    link: paymentLink,
  },
  payment_deadline_near: {
    audience: 'customer',
    reminder: true,
    title: (v) => `Payment window closing: ${v.reference}`,
    body: (v) => [
      `Your payment of ${rs(v.amount)} for ${v.reference} must arrive by ${when(v.deadline)}.`,
      'After you pay, upload the receipt so it can be verified.',
    ],
    link: paymentLink,
  },
  refund_due: {
    audience: 'customer',
    title: (v) => `Refund on its way: ${v.reference}`,
    body: (v) => [
      v.deposit > 0
        ? `${rs(v.amount)} is due back to you for ${v.reference} (including your security deposit).`
        : `${rs(v.amount)} is due back to you for ${v.reference}.`,
      'The shop sends it to you directly; you will be told when it has been sent.',
    ],
    link: customerLink,
  },
  review_request: {
    audience: 'customer',
    reminder: true,
    title: (v) => `How was ${v.reference}?`,
    body: () => ['Thanks for renting with us. A short review helps other customers choose.'],
    link: customerLink,
  },
  // ---- Batch B: extension requests and billing documents ----------------------
  extension_revised: {
    audience: 'customer',
    title: (v) => `New terms for your extension: ${v.reference}`,
    body: (v) => [
      `The rental team approved extending ${v.reference} to ${when(v.requestedEndAt)}, but the terms changed since you asked (new total ${rs(v.charge)}).`,
      'Your rental has not been extended yet. Please review and accept the new terms in your account.',
    ],
    link: customerLink,
  },
  extension_rejected: {
    audience: 'customer',
    title: (v) => `Extension not approved: ${v.reference}`,
    body: (v) => [
      `The rental team could not extend ${v.reference}.`,
      v.reason ? `Reason: ${v.reason}` : '',
      `Please return everything by ${when(v.endAt)}.`,
    ],
    link: customerLink,
  },
  document_issued: {
    audience: 'customer',
    title: (v) => `${DOCUMENT_LABELS[v.documentType] ?? 'Document'} ${v.number} for ${v.reference}`,
    body: (v) => [
      `Your document ${v.number} for ${v.reference} is ready${v.amount > 0 ? ` (${rs(v.amount)})` : ''}.`,
      'Download it from your rental page.',
    ],
    link: customerLink,
  },
  overdue_reminder: {
    audience: 'customer',
    reminder: false, // essential: late fees accrue
    title: (v) => `${v.reference} is overdue`,
    body: (v) => [
      `Your rental ${v.reference} was due back ${when(v.endAt)}.`,
      'Please return the equipment as soon as possible — late fees apply after the grace period.',
    ],
    link: customerLink,
  },
  return_acknowledgement: {
    audience: 'customer',
    title: (v) => (v.allReturned ? `Returned: ${v.reference}` : `Partial return: ${v.reference}`),
    body: (v) => [
      v.allReturned
        ? `Thanks — everything for ${v.reference} is back. We will check the equipment and settle any deposit.`
        : `We received ${v.unitsReturned} item(s) for ${v.reference}. ${v.unitsOut} item(s) are still with you.`,
      v.lateFees > 0 ? `Late fees recorded: ${rs(v.lateFees)}.` : '',
    ],
    link: customerLink,
  },
  charges_approved: {
    audience: 'customer',
    title: (v) => `Additional charges for ${v.reference}`,
    body: (v) => [
      `After inspection, additional charges of ${rs(v.amount)} were applied to ${v.reference}.`,
      v.reason ? `Reason: ${v.reason}` : '',
      'Details are in your account.',
    ],
    link: customerLink,
  },
  payment_received: {
    audience: 'customer',
    title: (v) => `Payment received for ${v.reference}`,
    body: (v) => [`We recorded a payment of ${rs(v.amount)} for ${v.reference}. Thank you.`],
    link: customerLink,
  },
  payment_correction_requested: {
    audience: 'customer',
    title: (v) => `Please check your payment details for ${v.reference}`,
    body: (v) => [
      `The shop needs clearer payment evidence before it can confirm ${v.reference}: ${v.message}`,
      'Open your booking to upload a clearer receipt or correct the details. Reply to the shop in Messages if you need help.',
    ],
    link: (v) => `/checkout/${encodeURIComponent(v.reference)}`,
  },
  payment_refund_due: {
    audience: 'customer',
    title: (v) => `Your payment of ${rs(v.amount)} will be refunded`,
    body: (v) => [
      `The shop could not use your payment of ${rs(v.amount)} for ${v.reference} and will refund it to the account it came from.`,
      'You will be told when the refund has been sent.',
    ],
    link: customerLink,
  },
  payment_refunded: {
    audience: 'customer',
    title: (v) => `Refund of ${rs(v.amount)} sent`,
    body: (v) => [
      `The shop refunded ${rs(v.amount)} for ${v.reference}. Refund reference: ${v.refundReference}.`,
    ],
    link: customerLink,
  },
  payment_reminder: {
    audience: 'customer',
    reminder: true,
    title: (v) => `Balance due for ${v.reference}`,
    body: (v) => [
      `A balance of ${rs(v.balance)} is still owed for ${v.reference}.`,
      'You can pay it online from your rental page, or at the shop.',
    ],
    link: customerLink,
  },
  deposit_settled: {
    audience: 'customer',
    title: (v) => `Deposit settled for ${v.reference}`,
    body: (v) => [
      `Your security deposit for ${v.reference} has been settled.`,
      v.refunded > 0 ? `Returned to you: ${rs(v.refunded)}.` : '',
      v.deducted > 0 ? `Used for charges: ${rs(v.deducted)}.` : '',
    ],
    link: customerLink,
  },
  rental_completed: {
    audience: 'customer',
    title: (v) => `Rental ${v.reference} completed`,
    body: (v) => [
      v.outstanding > 0
        ? `Rental ${v.reference} is closed with ${rs(v.outstanding)} still owed.`
        : `Rental ${v.reference} is complete. Thank you for renting with us!`,
    ],
    link: customerLink,
  },
  waitlist_available: {
    audience: 'customer',
    title: () => 'Equipment you waited for is available',
    body: (v) => [
      `${v.equipment} is currently available for ${when(v.startAt)} → ${when(v.endAt)}.`,
      'This is not a reservation: availability is confirmed only when you submit a reservation request.',
    ],
    link: () => '/account/waitlist',
  },

  support_response: {
    audience: 'customer',
    title: (v) => `Reply to support request ${v.reference}`,
    body: () => ['The shop replied to your support request. Open it to read the response.'],
    link: (v) => `/account/support/${encodeURIComponent(v.reference)}`,
  },
  support_status: {
    audience: 'customer',
    title: (v) => `Support request ${v.reference}: ${String(v.status ?? '').replaceAll('_', ' ')}`,
    body: (v) => [`Your support request is now ${String(v.status ?? '').replaceAll('_', ' ')}.`],
    link: (v) => `/account/support/${encodeURIComponent(v.reference)}`,
  },

  // ---- Batch C: reviews and messages ------------------------------------------------------
  // Privacy: no review or message TEXT is ever put into a notification; only that something
  // happened, and a link that requires signing in.
  review_response: {
    audience: 'customer',
    title: () => 'The shop replied to your review',
    body: (v) => [
      `The rental team responded to your review${v.targetName ? ` of ${v.targetName}` : ''}.`,
    ],
    link: () => '/account/reviews',
  },
  message_unread: {
    audience: 'customer',
    action: 'Open messages',
    title: () => 'You have a new message from the shop',
    body: (v) => [
      `The rental team sent you a message${v.contextLabel ? ` about ${v.contextLabel}` : ''}.`,
      'Sign in to RentFlow to read and reply.',
    ],
    link: (v) => (v.conversationId ? `/account/messages/${v.conversationId}` : '/account/messages'),
  },
  vendor_new_review: {
    audience: 'vendor',
    title: (v) => `New ${v.rating}-star review`,
    body: (v) => [
      `A verified customer reviewed ${v.targetType === 'shop' ? 'the shop' : (v.targetName ?? 'a listing')}.`,
    ],
    link: () => '/vendor/reviews',
  },
  vendor_new_inquiry: {
    audience: 'vendor',
    title: (v) => `New customer inquiry${v.contextLabel ? `: ${v.contextLabel}` : ''}`,
    body: () => ['A customer started a conversation. Open Messages to reply.'],
    link: (v) => (v.conversationId ? `/vendor/messages/${v.conversationId}` : '/vendor/messages'),
  },
  vendor_message_unread: {
    audience: 'vendor',
    title: (v) => `Unread customer message${v.contextLabel ? `: ${v.contextLabel}` : ''}`,
    body: () => ['A customer is waiting for a reply.'],
    link: (v) => (v.conversationId ? `/vendor/messages/${v.conversationId}` : '/vendor/messages'),
  },

  // ---- vendor ----------------------------------------------------------------
  vendor_support_issue: {
    audience: 'vendor',
    title: (v) => `New support request ${v.reference}`,
    body: (v) => [
      `Category: ${v.category ?? 'other'}.${v.reservationReference ? ` Reservation ${v.reservationReference}.` : ''}`,
    ],
    link: (v) => `/vendor/support/${encodeURIComponent(v.reference)}`,
  },
  vendor_new_reservation: {
    audience: 'vendor',
    title: (v) => `New request ${v.reference}`,
    body: (v) => [
      `${v.equipment}, ${when(v.startAt)} → ${when(v.endAt)}.`,
      // Prepaid checkout: the customer's verified advance confirms it, not the shop.
      v.confirmedVia === 'zero_deposit'
        ? 'Confirmed automatically: no advance payment was required.'
        : v.paymentMode === 'prepaid'
          ? `It confirms automatically once the advance of ${rs(v.advancePayable)} is verified.`
          : v.paymentMode === 'manual'
            ? `Verify the advance of ${rs(v.advancePayable)}, then confirm before the hold expires.`
            : 'Confirm before the hold expires.',
    ],
    link: vendorLink,
  },
  vendor_payment_verified: {
    audience: 'vendor',
    title: (v) => `Advance received: ${v.reference}`,
    body: (v) => [
      `${rs(v.amount)} arrived by NayaPay and matched the customer's receipt, so booking ${v.reference} is confirmed.`,
      'It is held as a refundable security deposit, not rental revenue.',
    ],
    link: vendorLink,
  },
  vendor_extension_request: {
    audience: 'vendor',
    title: (v) => `Extension requested: ${v.reference}`,
    body: (v) => [
      `The customer asks to return at ${when(v.requestedEndAt)} instead of ${when(v.endAt)} (additional ${rs(v.charge)}). Review and approve or reject it.`,
    ],
    link: vendorLink,
  },
  vendor_preparation_due: {
    audience: 'vendor',
    title: (v) => `Prepare ${v.reference}`,
    body: (v) => [`Pickup ${when(v.startAt)}: ${v.equipment}. Preparation has not started.`],
    link: vendorLink,
  },
  vendor_missed_pickup: {
    audience: 'vendor',
    title: (v) => `Missed pickup: ${v.reference}`,
    body: (v) => [
      `${v.reference} was due for pickup ${when(v.startAt)} and has not been checked out.`,
      'Review it — nothing was cancelled automatically.',
    ],
    link: vendorLink,
  },
  vendor_overdue: {
    audience: 'vendor',
    title: (v) => `Overdue: ${v.reference}`,
    body: (v) => [`${v.reference} was due back ${when(v.endAt)}.`],
    link: vendorLink,
  },
  vendor_inspection_failed: {
    audience: 'vendor',
    title: (v) => `Inspection failed: ${v.equipmentName ?? 'unit'}`,
    body: (v) => [
      `A unit returned on ${v.reference} failed inspection and is on maintenance hold.`,
      v.affected > 0 ? `${v.affected} upcoming reservation(s) are affected.` : '',
    ],
    link: vendorLink,
  },
  vendor_maintenance: {
    audience: 'vendor',
    title: (v) => `Maintenance opened: ${v.equipmentName ?? 'unit'}`,
    body: (v) => [v.fault ? `Fault: ${v.fault}` : 'A unit was taken out of service.'],
    link: () => '/vendor/maintenance',
  },
  vendor_affected_reservation: {
    audience: 'vendor',
    title: (v) => `Needs attention: ${v.reference}`,
    body: (v) => [v.message ?? `${v.reference} is affected by an equipment problem.`],
    link: vendorLink,
  },
  vendor_overdue_escalated: {
    audience: 'vendor',
    title: (v) => `Escalated overdue: ${v.reference}`,
    body: (v) => [
      `${v.reference} has been overdue since ${when(v.endAt)} (${v.hours} h). Reminders were sent automatically.`,
      'Contact the customer. If the equipment will not come back, declare it lost with evidence.',
    ],
    link: vendorLink,
  },
  vendor_substitution_needed: {
    audience: 'vendor',
    title: (v) => `Unit needed: ${v.reference}`,
    body: (v) => [
      v.message ?? `An allocated unit for ${v.reference} is unavailable and no equivalent unit is free.`,
    ],
    link: vendorLink,
  },
  vendor_refund_due: {
    audience: 'vendor',
    title: (v) => `Refund to send: ${v.reference}`,
    body: (v) => [
      `${rs(v.amount)} is due back to the customer for ${v.reference}. Send it, then record the transfer in Refunds.`,
    ],
    link: () => '/vendor/attention?tab=refunds',
  },
  vendor_unit_lost: {
    audience: 'vendor',
    title: (v) => `Recorded as ${String(v.kind ?? 'lost').replaceAll('_', ' ')}: ${v.reference}`,
    body: (v) => [`${v.equipmentName ?? 'A unit'} on ${v.reference} left the inventory.`],
    link: vendorLink,
  },
  vendor_settlement_due: {
    audience: 'vendor',
    title: (v) => `Settle ${v.reference}`,
    body: (v) => [`${v.reference} is inspected and waiting for settlement and completion.`],
    link: vendorLink,
  },
  // Batch AI-4: the scheduled daily briefing (WhatsApp, configured staff recipient only).
  vendor_daily_briefing: {
    audience: 'vendor',
    title: (v) => `Daily briefing · ${v.day}`,
    body: (v) => [v.message],
    link: () => '/vendor',
  },
  vendor_delivery_failures: {
    audience: 'vendor',
    title: (v) => `${v.count} notification(s) failed`,
    body: () => ['Some customer notifications could not be delivered. Review them in Automation.'],
    link: () => '/vendor/automation?status=failed',
  },
};

export const TEMPLATE_NAMES = Object.freeze(Object.keys(T));
export const isReminderTemplate = (name) => Boolean(T[name]?.reminder);
export const templateAudience = (name) => T[name]?.audience ?? null;
export const isSecurityTemplate = (name) => Boolean(T[name]?.security);

// Batch G: brand accents match the locked Forest Green / Warm Ivory identity
// (frontend/src/styles/index.css --color-forest / --color-ivory / --color-sage).
// Table-based layout and inline styles only, by design — this has to render
// in real email clients (Outlook included), which strip <style> blocks and
// ignore flexbox/grid; no external assets or web fonts are loaded.
const EMAIL_COLORS = { forest: '#153D2B', ivory: '#F6F5EF', ink: '#1C2A21', muted: '#5B6960' };

/** Wraps one notification's text in the shared branded email layout. */
function renderEmailLayout({ greeting, lines, url, action, title }) {
  const body = [
    `<p style="margin:0 0 16px;font-size:15px;font-weight:600;color:${EMAIL_COLORS.ink}">${escapeHtml(greeting)}</p>`,
    ...lines.map(
      (line) =>
        `<p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:${EMAIL_COLORS.ink}">${escapeHtml(line)}</p>`,
    ),
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 4px"><tr><td style="border-radius:999px;background:${EMAIL_COLORS.forest}">` +
      `<a href="${escapeHtml(url)}" style="display:inline-block;padding:11px 24px;font-size:14px;font-weight:600;color:${EMAIL_COLORS.ivory};text-decoration:none;border-radius:999px">${escapeHtml(action ?? 'Open in RentFlow')}</a>` +
      '</td></tr></table>',
  ].join('');
  return [
    '<!doctype html><html><body style="margin:0;padding:24px 12px;background:' +
      EMAIL_COLORS.ivory +
      ';font-family:Arial,Helvetica,sans-serif">',
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden">`,
    `<tr><td style="background:${EMAIL_COLORS.forest};padding:20px 28px"><span style="font-size:18px;font-weight:700;color:${EMAIL_COLORS.ivory}">RentFlow</span></td></tr>`,
    `<tr><td style="padding:28px">${body}</td></tr>`,
    `<tr><td style="padding:16px 28px;border-top:1px solid #E3E4DA"><p style="margin:0;font-size:12px;color:${EMAIL_COLORS.muted}">${escapeHtml(title)} — RentFlow equipment rentals. Times are Pakistan Standard Time (PKT).</p></td></tr>`,
    '</table>',
    '</body></html>',
  ].join('');
}

/**
 * Renders one template for one recipient. Returns the in-app title/message
 * and link, and the email (subject/text/html) and WhatsApp (text) bodies.
 */
export function render(name, vars, { recipientName, appBaseUrl }) {
  const template = T[name];
  if (!template) throw new Error(`Unknown template ${name}`);
  const title = template.title(vars);
  const lines = template.body(vars).filter(Boolean);
  const link = safeLink(template.link(vars));
  const url = link ? new URL(link, appBaseUrl).toString() : appBaseUrl;
  const greeting = recipientName ? `Hello ${recipientName.split(' ')[0]},` : 'Hello,';

  const text = [
    greeting,
    '',
    ...lines,
    '',
    `${template.action ?? 'View'}: ${url}`,
    '',
    '— RentFlow',
  ].join('\n');
  const html = renderEmailLayout({ greeting, lines, url, action: template.action, title });
  return {
    title,
    message: lines.join(' '),
    link,
    subject: title,
    text,
    html,
    whatsapp: `*${title}*\n${lines.join('\n')}\n${url}`,
  };
}
