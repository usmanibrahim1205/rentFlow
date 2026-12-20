const pkr = new Intl.NumberFormat('en-PK', {
  style: 'currency',
  currency: 'PKR',
  maximumFractionDigits: 0,
});
const dateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' });

/** Formats a whole-rupee amount, e.g. 6500 → "Rs 6,500". */
export function formatPKR(amount) {
  return amount === null || amount === undefined ? '—' : pkr.format(amount);
}

export function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : dateFormat.format(date);
}

export const UNIT_STATUS_LABELS = {
  available: 'Available',
  maintenance: 'In maintenance',
  retired: 'Retired',
};

export const CONDITION_LABELS = {
  new: 'New',
  excellent: 'Excellent',
  good: 'Good',
  fair: 'Fair',
  poor: 'Poor',
};

export const RECORD_STATUS_LABELS = { active: 'Active', archived: 'Archived' };

export const RESERVATION_STATUS_LABELS = {
  pending_confirmation: 'Awaiting confirmation',
  confirmed: 'Confirmed',
  preparing: 'Preparing',
  ready_for_pickup: 'Ready for pickup',
  active: 'Active rental',
  overdue: 'Overdue',
  partially_returned: 'Partially returned',
  awaiting_inspection: 'Awaiting inspection',
  completed: 'Completed',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  expired: 'Expired',
};

/** Tone for StatusBadge per reservation status. */
export const RESERVATION_STATUS_TONES = {
  pending_confirmation: 'warning',
  confirmed: 'positive',
  preparing: 'warning',
  ready_for_pickup: 'positive',
  active: 'positive',
  overdue: 'negative',
  partially_returned: 'warning',
  awaiting_inspection: 'warning',
  completed: 'neutral',
  rejected: 'negative',
  cancelled: 'neutral',
  expired: 'neutral',
};

export const LEDGER_TYPE_LABELS = {
  rental_charge: 'Rental charge',
  extension_charge: 'Extension charge',
  late_fee: 'Late fee',
  damage_charge: 'Damage charge',
  missing_accessory_charge: 'Missing accessory charge',
  loss_charge: 'Lost / unreturned equipment',
  adjustment_charge: 'Adjustment (charge)',
  adjustment_credit: 'Adjustment (credit)',
  rental_payment: 'Payment received',
  deposit_collected: 'Deposit collected',
  deposit_deduction: 'Paid from deposit',
  deposit_refund: 'Deposit returned',
  refund: 'Refund',
};

export const PAYMENT_METHOD_LABELS = {
  cash: 'Cash',
  bank_transfer: 'Bank transfer',
  card_terminal: 'Card terminal',
  mobile_wallet: 'Mobile wallet',
  nayapay: 'NayaPay',
  other: 'Other',
};

export const ALLOCATION_STATE_LABELS = {
  allocated: 'Allocated',
  prepared: 'Prepared',
  checked_out: 'With customer',
  returned: 'Returned',
  inspected: 'Inspected',
  lost: 'Lost / not returned',
};

export const MAINTENANCE_STATUS_LABELS = {
  open: 'Open',
  in_progress: 'In progress',
  completed: 'Completed',
};

/** Whole rupees from a form input; null when empty or invalid. */
export function parseRupees(value) {
  const n = Number(String(value ?? '').trim());
  return String(value ?? '').trim() !== '' && Number.isInteger(n) && n >= 0 ? n : null;
}

/** Vendor work queues (see GET /vendor/reservations?queue=). */
export const QUEUE_LABELS = {
  preparation: 'To prepare',
  pickup: 'Ready for pickup',
  returns: 'Out with customers',
  overdue: 'Overdue',
  inspection: 'To inspect',
  attention: 'Needs attention',
  settlement: 'Ready to settle',
};
