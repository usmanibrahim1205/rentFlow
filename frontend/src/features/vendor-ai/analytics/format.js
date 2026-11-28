import { formatPKR } from '../../../lib/format.js';

/** Display a backend figure; null / undefined (undefined ratio, unknown) is "—", never 0. */
export const fmt = (unit, v) =>
  v === null || v === undefined
    ? '—'
    : unit === 'PKR'
      ? formatPKR(v)
      : unit === 'percent'
        ? `${v}%`
        : unit === 'hours'
          ? `${v} h`
          : String(v);

/** '2026-11-01' (a Pakistan business date) → '1 Nov' / '1 Nov 2026'. */
export const dateLabel = (d, withYear = false) =>
  new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(withYear && { year: 'numeric' }),
    timeZone: 'UTC',
  }).format(new Date(`${d}T00:00:00Z`));

export const periodLabel = (p) => `${dateLabel(p.from, true)} – ${dateLabel(p.to, true)}`;
