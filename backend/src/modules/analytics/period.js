import { z } from 'zod';
import { businessMidnight, nextDay } from '../reservations/time.js';

/**
 * Reporting periods (Phase 8). Periods are BUSINESS dates in Asia/Karachi,
 * inclusive of both ends, converted to a half-open UTC interval [start, end)
 * for querying. "Previous period" is the same number of days immediately
 * before. Ranges are limited to 366 days.
 */

export const MAX_RANGE_DAYS = 366;
const DAY_MS = 86_400_000;
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const periodQuery = z.object({
  preset: z.enum(['7d', '30d', '90d', 'month', 'custom']).default('30d'),
  from: ymd.optional(),
  to: ymd.optional(),
  category: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .max(80)
    .optional(),
});

const karachiToday = (now) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now);
const addDays = (isoDate, n) => {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;

/** True for a YYYY-MM-DD string that names a real day (no 2026-02-31, no 2025-02-29). */
export function isCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

export class PeriodError extends Error {}

/** { from, to, days, start, end, previous: { from, to, start, end } } */
export function resolvePeriod({ preset = '30d', from, to } = {}, now = new Date()) {
  const today = karachiToday(now);
  let f;
  let t;
  if (preset === 'custom') {
    if (!from || !to) throw new PeriodError('A custom period needs both from and to dates');
    f = from;
    t = to;
  } else if (preset === 'month') {
    f = `${today.slice(0, 7)}-01`;
    t = today;
  } else {
    const n = { '7d': 7, '30d': 30, '90d': 90 }[preset];
    f = addDays(today, -(n - 1));
    t = today;
  }
  // Phase 10A (SEC-10A-01): a real calendar date only. `Date.parse` rolls
  // 2026-02-31 over to 3 March, which silently widened the period.
  if (!isCalendarDate(f) || !isCalendarDate(t)) {
    throw new PeriodError('Invalid date');
  }
  if (t < f) throw new PeriodError('The end date must not be before the start date');
  const days = daysBetween(f, t);
  if (days > MAX_RANGE_DAYS) throw new PeriodError(`Periods can be at most ${MAX_RANGE_DAYS} days`);
  if (t > addDays(today, 90)) throw new PeriodError('Periods can end at most 90 days from today');
  const pf = addDays(f, -days);
  const pt = addDays(f, -1);
  return {
    preset,
    from: f,
    to: t,
    days,
    start: businessMidnight(f),
    end: businessMidnight(nextDay(t)),
    previous: { from: pf, to: pt, start: businessMidnight(pf), end: businessMidnight(f) },
  };
}

/** Business dates [from … to] (for daily trend series). */
export function datesOf(from, to) {
  const out = [];
  for (let d = from; d <= to && out.length <= MAX_RANGE_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Percentage change, or null when the previous value is 0 (undefined growth). */
export function change(current, previous) {
  if (previous === null || previous === undefined) return null;
  const delta = current - previous;
  return {
    previous,
    delta,
    percent: previous === 0 ? null : Math.round((delta / previous) * 1000) / 10,
  };
}

/** Ratio as a percentage with one decimal, or null for a zero denominator. */
export const percent = (numerator, denominator) =>
  denominator > 0 ? Math.round((numerator / denominator) * 1000) / 10 : null;
