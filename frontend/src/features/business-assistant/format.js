import { formatPKR } from '../../lib/format.js';

const count = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

/** Formats a server-computed value by its declared format; null = not computable ("—"). */
export function formatBlockValue(value, format = 'count') {
  if (value === null || value === undefined) return '—';
  switch (format) {
    case 'pkr':
      return formatPKR(value);
    case 'percent':
      return `${count.format(value)}%`;
    case 'hours':
      return `${count.format(value)} h`;
    case 'rating':
      return `${Number(value).toFixed(1)} / 5`;
    case 'text':
    case 'date':
      return String(value);
    default:
      return typeof value === 'number' ? count.format(value) : String(value);
  }
}

/** Change against the comparison period, in words a person reads at a glance. */
export function comparisonText(comparison, format) {
  if (!comparison) return null;
  const { delta, percent, direction } = comparison;
  if (direction === 'flat') return 'No change';
  const sign = delta > 0 ? '+' : '−';
  const amount = formatBlockValue(Math.abs(delta), format === 'percent' ? 'percent' : format);
  return percent === null
    ? `${sign}${amount} (from zero)`
    : `${sign}${amount} · ${sign}${count.format(Math.abs(percent))}%`;
}

const DAY = 86_400_000;

/** History groups by the conversation's last activity: Today, Yesterday, Previous 7 days, Earlier. */
export function groupByDate(items, now = new Date()) {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const groups = [
    { label: 'Today', items: [] },
    { label: 'Yesterday', items: [] },
    { label: 'Previous 7 days', items: [] },
    { label: 'Earlier', items: [] },
  ];
  for (const item of items) {
    const at = new Date(item.lastMessageAt ?? item.updatedAt ?? item.createdAt).getTime();
    const idx =
      at >= midnight.getTime()
        ? 0
        : at >= midnight.getTime() - DAY
          ? 1
          : at >= midnight.getTime() - 7 * DAY
            ? 2
            : 3;
    groups[idx].items.push(item);
  }
  return groups.filter((g) => g.items.length);
}

const SAFE_LINK = /^\/vendor(?:\/[A-Za-z0-9_-]+)*(?:\?[A-Za-z0-9_=&-]+)?$/;
/** Only links to existing vendor portal paths are followed (same rule as the server). */
export const safeLink = (l) => (l && typeof l.to === 'string' && SAFE_LINK.test(l.to) ? l : null);

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
/** A chart is drawn only when every point is a finite number with a label. */
export function chartIsDrawable(block) {
  return (
    ['line', 'bar', 'hbar', 'donut'].includes(block.chart) &&
    Array.isArray(block.data) &&
    block.data.length > 0 &&
    Array.isArray(block.series) &&
    block.series.length > 0 &&
    block.data.every(
      (row) => typeof row.label === 'string' && block.series.every((s) => finite(row[s.key])),
    )
  );
}
