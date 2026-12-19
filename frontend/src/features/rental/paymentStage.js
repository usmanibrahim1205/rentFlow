/**
 * The customer's advance payment, in the same words on every customer surface (booking page,
 * account list, Flo's rental card). `stage` comes from the server (reservation.payment.stage).
 */
export const CUSTOMER_PAYMENT_STAGE = {
  awaiting_payment: {
    label: 'Advance payment needed',
    detail: 'Send the advance shown on the payment page to confirm this booking.',
    action: 'Go to payment',
  },
  verifying: {
    label: 'Payment being verified',
    detail:
      'We have your receipt and are waiting for NayaPay to confirm the money. Your booking confirms automatically.',
    action: 'View payment',
  },
  in_review: {
    label: 'Payment being checked',
    detail:
      'The rental team is checking your payment. You will be notified as soon as it is decided.',
    action: 'View payment',
  },
  shop_verifies: {
    label: 'Advance to the shop',
    detail:
      'Send the advance shown on the payment page; the rental team verifies it and confirms your booking.',
    action: 'View payment details',
  },
  paid: { label: 'Advance payment verified' },
  not_needed: { label: 'No advance payment needed' },
  recorded: { label: 'Advance recorded by the shop' },
};

/** Stages where the booking is still waiting on its payment (the payment page is useful). */
export const PAYMENT_OPEN = new Set([
  'awaiting_payment',
  'verifying',
  'in_review',
  'shop_verifies',
]);
