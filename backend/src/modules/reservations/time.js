/**
 * Time handling. Everything is stored and compared in UTC; the business
 * timezone is only used to build calendar days and for display.
 */
export const BUSINESS_TIME_ZONE = 'Asia/Karachi';

const partsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: BUSINESS_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Offset (ms) of the business timezone from UTC at `date`. */
function offsetAt(date) {
  const parts = Object.fromEntries(
    partsFormatter.formatToParts(date).map(({ type, value }) => [type, value]),
  );
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - (date.getTime() - date.getMilliseconds());
}

/** UTC instant of local midnight for a YYYY-MM-DD date in the business timezone. */
export function businessMidnight(isoDate) {
  const [year, month, day] = isoDate.split('-').map(Number);
  const guess = Date.UTC(year, month - 1, day);
  return new Date(guess - offsetAt(new Date(guess)));
}

/** YYYY-MM-DD strings for every day of a YYYY-MM month. */
export function daysOfMonth(month) {
  const [year, m] = month.split('-').map(Number);
  const count = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
}

export function nextDay(isoDate) {
  const [year, month, day] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}
