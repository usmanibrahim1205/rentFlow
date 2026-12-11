/**
 * Calendar ⇄ rental period (Batch A). The rental period is the cart's pair of Karachi
 * wall-time inputs (`YYYY-MM-DDTHH:mm`); the calendar picks DATES and keeps the times the
 * customer already chose (10:00 when there are none). Pure functions, unit tested.
 */

export const DEFAULT_PICKUP_TIME = '10:00';
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const datePart = (value) => (typeof value === 'string' ? value.slice(0, 10) : '');
const timePart = (value) =>
  typeof value === 'string' && /T\d{2}:\d{2}$/.test(value) ? value.slice(11, 16) : '';

const toMinutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const fromMinutes = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/**
 * Applies a click on `date` to `period`. `phase` is what the click sets: 'start' (pickup)
 * or 'end' (return). Returns `{ period, phase }` with the phase for the next click.
 *  - pickup: keeps the pickup time; drops a return that would no longer be after it
 *  - return: before the pickup date → becomes the new pickup instead; on the pickup date
 *    itself the return defaults to four hours later (at most 23:45)
 */
export function selectDate(period, date, phase) {
  if (!DATE.test(date)) return { period, phase };
  const startTime = timePart(period.start) || DEFAULT_PICKUP_TIME;
  const startDate = datePart(period.start);

  if (phase === 'start' || !startDate || date < startDate) {
    const start = `${date}T${startTime}`;
    const keepEnd = period.end && period.end > start;
    return { period: { start, end: keepEnd ? period.end : '' }, phase: 'end' };
  }

  let endTime = timePart(period.end) || startTime;
  if (date === startDate && toMinutes(endTime) <= toMinutes(startTime)) {
    endTime = fromMinutes(Math.min(toMinutes(startTime) + 240, 23 * 60 + 45));
  }
  return { period: { start: period.start, end: `${date}T${endTime}` }, phase: 'start' };
}

/** Where `date` sits in the selected period: 'start', 'end', 'between' or null. */
export function rangeRole(period, date) {
  const start = datePart(period.start);
  const end = datePart(period.end);
  if (start && date === start) return 'start';
  if (end && date === end) return 'end';
  if (start && end && date > start && date < end) return 'between';
  return null;
}

/** `YYYY-MM` shifted by `delta` months. */
export function shiftMonth(month, delta) {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m - 1 + delta, 1)).toISOString().slice(0, 7);
}

/** `YYYY-MM-DD` shifted by `delta` days. */
export function shiftDate(date, delta) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + delta)).toISOString().slice(0, 10);
}

/** Today's date / month in Pakistan time. */
export function karachiToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now);
}
