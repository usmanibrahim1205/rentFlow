/** Words and tones for payment reconciliation (vendor portal, Phase 6). */

export const CASE_VIEWS = [
  { value: 'review', label: 'Needs review' },
  { value: 'unmatched', label: 'Unmatched' },
  { value: 'late', label: 'Late' },
  { value: 'duplicate', label: 'Duplicates' },
  { value: 'amount', label: 'Wrong amount' },
  { value: 'refunds', label: 'Refunds' },
  { value: 'pending', label: 'Waiting for receipt' },
  { value: 'verified', label: 'Verified' },
  { value: 'ignored', label: 'Set aside' },
  { value: 'emails', label: 'Unverified emails' },
  { value: 'all', label: 'All payments' },
];

export const CASE_STATUS = {
  received: { label: 'Waiting for receipt', tone: 'info' },
  needs_review: { label: 'Needs review', tone: 'warning' },
  matched: { label: 'Verified', tone: 'positive' },
  ignored: { label: 'Set aside', tone: 'neutral' },
  refund_due: { label: 'Refund due', tone: 'negative' },
  refunded: { label: 'Refunded', tone: 'neutral' },
};

export const CATEGORY_LABELS = {
  verified: 'Verified',
  pending: 'Waiting for receipt',
  review: 'Needs review',
  unmatched: 'Unmatched',
  late: 'Late payment',
  duplicate: 'Duplicate',
  incorrect_amount: 'Wrong amount',
  refund_due: 'Refund due',
  refunded: 'Refunded',
  ignored: 'Set aside',
};

/** Booking payment stage (reservation lists and detail). */
export const PAYMENT_STAGE = {
  approval: { label: 'Needs your approval', tone: 'warning' },
  manual_advance: { label: 'Approve after advance', tone: 'warning' },
  awaiting_payment: { label: 'Awaiting payment', tone: 'info' },
  verifying: { label: 'Verifying payment', tone: 'info' },
  needs_review: { label: 'Payment in review', tone: 'warning' },
  paid: { label: 'Advance verified', tone: 'positive' },
  no_advance: { label: 'No advance needed', tone: 'neutral' },
  advance_recorded: { label: 'Advance recorded', tone: 'positive' },
};

export const VERDICT = {
  match: { label: 'Matches', tone: 'positive' },
  mismatch: { label: 'Differs', tone: 'negative' },
  missing: { label: 'Not shown', tone: 'neutral' },
};

export const SET_ASIDE_KINDS = [
  { value: 'duplicate', label: 'Duplicate report of a payment already handled' },
  { value: 'not_rental_payment', label: 'Not a rental payment' },
  { value: 'other', label: 'Other (explain below)' },
];

export const REFUND_METHODS = [
  { value: 'nayapay', label: 'NayaPay' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'mobile_wallet', label: 'Mobile wallet' },
  { value: 'cash', label: 'Cash' },
  { value: 'other', label: 'Other' },
];
