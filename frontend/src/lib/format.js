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
