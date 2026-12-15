import { z } from 'zod';
import { isCalendarDate, MAX_RANGE_DAYS } from '../analytics/period.js';
import { businessMidnight, nextDay } from '../reservations/time.js';

/**
 * Batch AI-2 — business reporting periods for Flo for Business.
 *
 * Periods are inclusive Pakistan business dates (Asia/Karachi) converted to a half-open UTC
 * interval [start, end), exactly like the analytics module (ANALYTICS.md), and carry a
 * `previous` comparison period so the existing deterministic analytics functions can be used
 * unchanged. Every period has a human label; the assistant must state it in its answer.
 *
 * Comparison rules (the "previous" period):
 *   - complete calendar units (yesterday, last_week, last_month, month=YYYY-MM, last_year,
 *     year) → the previous complete unit;
 *   - "to date" units (this_week, this_month, this_year) → the same number of days at the
 *     start of the previous unit (like-for-like: 1–15 Dec vs 1–15 Nov);
 *   - today → yesterday; rolling windows and custom ranges → the same number of days
 *     immediately before.
 */

const DAY_MS = 86_400_000;
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const PERIOD_PRESETS = Object.freeze([
  'today',
  'yesterday',
  'tomorrow',
  'this_week',
  'last_week',
  'next_7_days',
  'this_month',
  'last_month',
  'this_year',
  'last_year',
  'last_7_days',
  'last_30_days',
  'last_90_days',
  'month',
  'year',
  'custom',
]);

export const periodSchema = z.strictObject({
  preset: z.enum(PERIOD_PRESETS),
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM')
    .optional(),
  year: z.number().int().min(2000).max(2100).optional(),
  from: ymd.optional(),
  to: ymd.optional(),
});

/** JSON-schema fragment for the provider (kept small: the descriptions carry the rules). */
export const PERIOD_PARAM = {
  type: 'object',
  description:
    'Business dates in Asia/Karachi. preset "month" needs month (YYYY-MM); "year" needs year; "custom" needs from and to (YYYY-MM-DD, inclusive). this_* presets run to today.',
  properties: {
    preset: { type: 'string', enum: [...PERIOD_PRESETS] },
    month: { type: 'string' },
    year: { type: 'integer' },
    from: { type: 'string' },
    to: { type: 'string' },
  },
  required: ['preset'],
};

export class BusinessPeriodError extends Error {}

export const karachiToday = (now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now);

export function addDays(isoDate, n) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const daysBetween = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
const monthStart = (isoDate) => `${isoDate.slice(0, 7)}-01`;
function monthEnd(isoMonth) {
  const [y, m] = isoMonth.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}
function shiftMonth(isoMonth, n) {
  const [y, m] = isoMonth.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
/** Monday of the ISO week containing the date. */
function weekStart(isoDate) {
  const day = new Date(`${isoDate}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(isoDate, -((day + 6) % 7));
}

const LABEL_DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const LABEL_MONTH = new Intl.DateTimeFormat('en-GB', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const asDate = (isoDate) => new Date(`${isoDate}T00:00:00Z`);
export const formatDay = (isoDate) => LABEL_DAY.format(asDate(isoDate));

/** "15 Dec 2026", "1–15 Dec 2026", "28 Nov – 3 Dec 2026", "November 2026". */
export function rangeLabel(from, to) {
  if (from === to) return formatDay(from);
  if (from === monthStart(from) && to === monthEnd(from.slice(0, 7)))
    return LABEL_MONTH.format(asDate(from));
  if (from.endsWith('-01-01') && to.endsWith('-12-31') && from.slice(0, 4) === to.slice(0, 4))
    return from.slice(0, 4);
  const [fy, fm] = from.split('-');
  const [ty, tm] = to.split('-');
  if (fy === ty && fm === tm) return `${Number(from.slice(8))}–${formatDay(to)}`;
  if (fy === ty)
    return `${LABEL_DAY.format(asDate(from)).replace(` ${fy}`, '')} – ${formatDay(to)}`;
  return `${formatDay(from)} – ${formatDay(to)}`;
}

function bounds(from, to) {
  return {
    from,
    to,
    days: daysBetween(from, to),
    start: businessMidnight(from),
    end: businessMidnight(nextDay(to)),
  };
}

/**
 * Resolves a period spec to { preset, from, to, days, start, end, label, previous:
 * { from, to, days, start, end, label, basis } }. Throws BusinessPeriodError.
 */
export function resolveBusinessPeriod(spec, now = new Date()) {
  const today = karachiToday(now);
  const preset = spec?.preset ?? 'last_30_days';
  let from;
  let to;
  let prev; // [from, to]
  let basis = 'previous period of equal length';
  let suffix = '';
  switch (preset) {
    case 'today':
      from = to = today;
      prev = [addDays(today, -1), addDays(today, -1)];
      basis = 'yesterday';
      break;
    case 'yesterday':
      from = to = addDays(today, -1);
      prev = [addDays(today, -2), addDays(today, -2)];
      basis = 'the day before';
      break;
    case 'tomorrow':
      from = to = addDays(today, 1);
      prev = [today, today];
      basis = 'today';
      break;
    case 'next_7_days':
      from = today;
      to = addDays(today, 6);
      prev = [addDays(today, -7), addDays(today, -1)];
      break;
    case 'this_week': {
      from = weekStart(today);
      to = today;
      const n = daysBetween(from, to);
      prev = [addDays(from, -7), addDays(from, n - 8)];
      basis = 'the same days of last week';
      suffix = ' (week to date)';
      break;
    }
    case 'last_week':
      from = addDays(weekStart(today), -7);
      to = addDays(from, 6);
      prev = [addDays(from, -7), addDays(from, -1)];
      basis = 'the week before';
      break;
    case 'this_month': {
      from = monthStart(today);
      to = today;
      const prevMonth = shiftMonth(today.slice(0, 7), -1);
      const n = daysBetween(from, to);
      const prevEnd = monthEnd(prevMonth);
      const candidate = addDays(`${prevMonth}-01`, n - 1);
      prev = [`${prevMonth}-01`, candidate > prevEnd ? prevEnd : candidate];
      basis = 'the same days of last month';
      suffix = ' (month to date)';
      break;
    }
    case 'last_month':
    case 'month': {
      const month = preset === 'last_month' ? shiftMonth(today.slice(0, 7), -1) : spec.month;
      if (!month) throw new BusinessPeriodError('preset "month" needs month (YYYY-MM)');
      from = `${month}-01`;
      to = monthEnd(month);
      const before = shiftMonth(month, -1);
      prev = [`${before}-01`, monthEnd(before)];
      basis = 'the previous month';
      break;
    }
    case 'this_year': {
      const y = Number(today.slice(0, 4));
      from = `${y}-01-01`;
      to = today;
      const n = daysBetween(from, to);
      const candidate = addDays(`${y - 1}-01-01`, n - 1);
      prev = [`${y - 1}-01-01`, candidate > `${y - 1}-12-31` ? `${y - 1}-12-31` : candidate];
      basis = 'the same days of last year';
      suffix = ' (year to date)';
      break;
    }
    case 'last_year':
    case 'year': {
      const y = preset === 'last_year' ? Number(today.slice(0, 4)) - 1 : spec.year;
      if (!y) throw new BusinessPeriodError('preset "year" needs year');
      from = `${y}-01-01`;
      to = `${y}-12-31`;
      prev = [`${y - 1}-01-01`, `${y - 1}-12-31`];
      basis = 'the previous year';
      break;
    }
    case 'last_7_days':
    case 'last_30_days':
    case 'last_90_days': {
      const n = { last_7_days: 7, last_30_days: 30, last_90_days: 90 }[preset];
      from = addDays(today, -(n - 1));
      to = today;
      prev = [addDays(from, -n), addDays(from, -1)];
      break;
    }
    case 'custom': {
      if (!spec.from || !spec.to)
        throw new BusinessPeriodError('A custom period needs both from and to dates');
      from = spec.from;
      to = spec.to;
      break;
    }
    default:
      throw new BusinessPeriodError('Unknown period preset');
  }
  if (!isCalendarDate(from) || !isCalendarDate(to)) throw new BusinessPeriodError('Invalid date');
  if (to < from) throw new BusinessPeriodError('The end date must not be before the start date');
  const days = daysBetween(from, to);
  if (days > MAX_RANGE_DAYS)
    throw new BusinessPeriodError(`Periods can be at most ${MAX_RANGE_DAYS} days`);
  if (to > addDays(today, 90))
    throw new BusinessPeriodError('Periods can end at most 90 days from today');
  if (!prev) prev = [addDays(from, -days), addDays(from, -1)];
  const current = bounds(from, to);
  const previous = bounds(prev[0], prev[1]);
  return {
    preset,
    ...current,
    label: `${rangeLabel(from, to)}${suffix}`,
    endsInFuture: to > today,
    previous: { ...previous, label: rangeLabel(prev[0], prev[1]), basis },
  };
}

/** Uses another resolved period as the comparison period ("compare A with B"). */
export function withComparison(period, other) {
  return {
    ...period,
    previous: {
      from: other.from,
      to: other.to,
      days: other.days,
      start: other.start,
      end: other.end,
      label: other.label,
      basis: 'the requested comparison period',
    },
  };
}

/** Compact, model-facing description of a period (no Date objects). */
export const periodView = (p) => ({
  from: p.from,
  to: p.to,
  label: p.label,
  days: p.days,
  ...(p.previous && {
    comparedWith: {
      from: p.previous.from,
      to: p.previous.to,
      label: p.previous.label,
      basis: p.previous.basis,
    },
  }),
});

/** One business day [start, end) for a YYYY-MM-DD date. */
export const dayBounds = (isoDate) => [
  businessMidnight(isoDate),
  businessMidnight(nextDay(isoDate)),
];
