/**
 * Business time. RentFlow operates in Asia/Karachi (PKT, UTC+05:00, no
 * daylight saving). Date-time inputs are interpreted as Karachi wall time
 * regardless of the visitor's own timezone; the API stores UTC.
 */
export const BUSINESS_TIME_ZONE = 'Asia/Karachi';
const BUSINESS_OFFSET = '+05:00';
const HOUR = 60 * 60 * 1000;

/** "2026-12-01T10:00" (Karachi wall time) → ISO string with offset, or null. */
export function localInputToIso(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value ?? '')) return null;
  const date = new Date(`${value}:00${BUSINESS_OFFSET}`);
  return Number.isNaN(date.getTime()) ? null : `${value}:00${BUSINESS_OFFSET}`;
}

const inputParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

/** Date → "YYYY-MM-DDTHH:mm" in Karachi wall time (for datetime-local inputs). */
export function toLocalInput(date) {
  const parts = Object.fromEntries(inputParts.formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Next full hour from now, as a datetime-local value. */
export function nextHourInput(offsetHours = 1) {
  return toLocalInput(new Date(Math.ceil(Date.now() / HOUR) * HOUR + (offsetHours - 1) * HOUR));
}

const dateTimeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const dayFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TIME_ZONE,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

export const formatDateTime = (value) => (value ? dateTimeFormat.format(new Date(value)) : '—');

/** Free text from the server (e.g. a ledger reason) with any ISO timestamp shown as a local time. */
export const formatTimestampsIn = (text) =>
  String(text).replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z\b/g, (iso) =>
    formatDateTime(iso),
  );
export const formatTime = (value) => (value ? timeFormat.format(new Date(value)) : '—');
export const formatDay = (value) => dayFormat.format(new Date(value));

/** Billable duration, e.g. 26 → "1 day 2 hours". */
export function durationLabel(hours) {
  const days = Math.floor(hours / 24);
  const rest = hours % 24;
  const parts = [];
  if (days) parts.push(`${days} day${days === 1 ? '' : 's'}`);
  if (rest) parts.push(`${rest} hour${rest === 1 ? '' : 's'}`);
  return parts.join(' ') || '0 hours';
}

/** Validates a rental period from datetime-local values. */
export function checkPeriod({ start, end }) {
  const startIso = localInputToIso(start);
  const endIso = localInputToIso(end);
  const errors = {};
  if (!startIso) errors.start = 'Choose a pickup date and time';
  if (!endIso) errors.end = 'Choose a return date and time';
  if (startIso && new Date(startIso) <= new Date()) errors.start = 'Pickup must be in the future';
  if (startIso && endIso && new Date(endIso) <= new Date(startIso)) {
    errors.end = 'Return must be after pickup';
  }
  return { errors, startAt: startIso, endAt: endIso, valid: Object.keys(errors).length === 0 };
}
