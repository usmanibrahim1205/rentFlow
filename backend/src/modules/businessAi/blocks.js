/**
 * Batch AI-2 — structured business-intelligence blocks.
 *
 * Every block is built by RentFlow from deterministic tool results — never from model text —
 * and validated before it is stored or rendered. The model may only choose WHICH blocks to
 * show and, for charts, one of the presentation types the block allows.
 *
 *   metrics  { title, period, items: [{ key, label, value, format, comparison? }] }
 *   chart    { title, period, chart: line|bar|hbar|donut, allowed: [...], format, series, data }
 *   table    { title, period?, columns: [{ key, label, format?, align? }], rows, total?, truncated? }
 *   summary  { title, sections: [{ key, label, count, tone, items: [{ label, detail, link? }] }] }
 *
 * Links are `{ label, to }` with `to` from VENDOR_ROUTES only (existing vendor portal pages).
 */

export const FORMATS = Object.freeze([
  'pkr',
  'count',
  'percent',
  'hours',
  'rating',
  'text',
  'date',
]);
export const CHART_TYPES = Object.freeze(['line', 'bar', 'hbar', 'donut']);
export const MAX_TABLE_ROWS = 25;
export const MAX_CHART_POINTS = 120;

/** Existing vendor portal routes the assistant may link to. */
export const VENDOR_ROUTES = Object.freeze({
  reservation: (id) => `/vendor/reservations/${id}`,
  reservations: (query = '') => `/vendor/reservations${query ? `?${query}` : ''}`,
  equipment: (id) => `/vendor/inventory/${id}`,
  unit: (id) => `/vendor/units/${id}`,
  inventory: () => '/vendor/inventory',
  packages: () => '/vendor/packages',
  categories: () => '/vendor/categories',
  reviews: () => '/vendor/reviews',
  moderation: () => '/vendor/moderation',
  support: (reference) => (reference ? `/vendor/support/${reference}` : '/vendor/support'),
  automation: () => '/vendor/automation',
  maintenance: () => '/vendor/maintenance',
  analytics: (tab) => `/vendor/analytics${tab ? `?tab=${tab}` : ''}`,
  calendar: () => '/vendor/calendar',
  dashboard: () => '/vendor',
  payments: (view) => `/vendor/payments${view ? `?view=${view}` : ''}`,
});

const ID = /^[a-f0-9]{24}$/i;
const SAFE_PATH = /^\/vendor(?:\/[A-Za-z0-9_-]+)*(?:\?[A-Za-z0-9_=&-]+)?$/;

export const link = (label, to) => ({ label: String(label).slice(0, 80), to });
export const reservationLink = (r) =>
  r?._id && ID.test(String(r._id))
    ? link(r.reference ?? 'Open rental', VENDOR_ROUTES.reservation(String(r._id)))
    : null;

/**
 * Comparison of two values. `percent` is null when the previous value is 0 or missing (growth
 * from zero is undefined), and `direction` is up / down / flat. `polarity` says whether an
 * increase is good (`up`), bad (`down`) or neither (`none`); the tone follows from it.
 */
export function compareValues(current, previous, polarity = 'none') {
  if (previous === null || previous === undefined || !Number.isFinite(previous)) return null;
  if (current === null || current === undefined || !Number.isFinite(current)) return null;
  const delta = round2(current - previous);
  const percent = previous === 0 ? null : Math.round((delta / Math.abs(previous)) * 1000) / 10;
  const direction = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
  let tone = 'neutral';
  if (direction !== 'flat' && polarity !== 'none')
    tone = (direction === 'up') === (polarity === 'up') ? 'positive' : 'negative';
  return {
    previous,
    delta,
    percent,
    direction,
    tone,
    ...(previous === 0 && delta !== 0 && { note: 'No percentage: the comparison value is 0' }),
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

export function metric(key, label, value, format = 'count', extra = {}) {
  return { key, label, value, format, ...extra };
}

/** A block registry for one request: ids b1, b2… in creation order. */
export function createBlockSet() {
  const blocks = [];
  return {
    blocks,
    add(block) {
      const checked = validateBlock(block);
      if (!checked.ok) {
        blocks.invalid = [
          ...(blocks.invalid ?? []),
          { title: block?.title, problems: checked.problems },
        ];
        return null;
      }
      const id = `b${blocks.length + 1}`;
      blocks.push({ id, ...block });
      return id;
    },
  };
}

const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/**
 * Deterministic numerical validation before a block can be shown. Rejects non-finite numbers,
 * negative money/counts where impossible, inconsistent comparisons (the stored percentage must
 * equal the recomputed one; no percentage against a zero base), malformed charts (unknown type,
 * non-numeric series, negative donut slices, an all-zero donut), oversized tables and links to
 * anything but an existing vendor portal path.
 */
export function validateBlock(block) {
  const problems = [];
  if (!block || typeof block !== 'object') return { ok: false, problems: ['not an object'] };
  const checkLink = (l, where) => {
    if (!l) return;
    if (typeof l.to !== 'string' || !SAFE_PATH.test(l.to)) problems.push(`${where}: unsafe link`);
  };
  const checkValue = (value, format, where) => {
    if (value === null) return; // shown as "—" (not computable)
    if (format === 'text' || format === 'date') {
      if (typeof value !== 'string') problems.push(`${where}: text expected`);
      return;
    }
    if (!finite(value)) problems.push(`${where}: not a finite number`);
    else if (['pkr', 'count', 'hours'].includes(format) && value < 0 && !where.includes('delta'))
      problems.push(`${where}: negative ${format}`);
    else if (format === 'rating' && (value < 0 || value > 5))
      problems.push(`${where}: rating out of range`);
  };
  switch (block.type) {
    case 'metrics': {
      if (!Array.isArray(block.items) || !block.items.length) problems.push('metrics: no items');
      for (const [i, item] of (block.items ?? []).entries()) {
        if (!FORMATS.includes(item.format)) problems.push(`metrics[${i}]: format`);
        checkValue(item.value, item.format, `metrics[${i}]`);
        const c = item.comparison;
        if (c) {
          if (!finite(c.previous) || !finite(c.delta)) problems.push(`metrics[${i}]: comparison`);
          else {
            if (finite(item.value) && Math.abs(item.value - c.previous - c.delta) > 0.01)
              problems.push(`metrics[${i}]: delta mismatch`);
            if (c.previous === 0 && c.percent !== null)
              problems.push(`metrics[${i}]: percent vs zero`);
            if (c.previous !== 0 && c.percent !== null) {
              const expected = Math.round((c.delta / Math.abs(c.previous)) * 1000) / 10;
              if (Math.abs(expected - c.percent) > 0.05)
                problems.push(`metrics[${i}]: percent mismatch`);
            }
          }
        }
      }
      break;
    }
    case 'chart': {
      if (!CHART_TYPES.includes(block.chart)) problems.push('chart: type');
      if (!Array.isArray(block.allowed) || !block.allowed.every((t) => CHART_TYPES.includes(t)))
        problems.push('chart: allowed');
      if (!Array.isArray(block.series) || !block.series.length) problems.push('chart: series');
      if (!Array.isArray(block.data)) problems.push('chart: data');
      else {
        if (block.data.length > MAX_CHART_POINTS) problems.push('chart: too many points');
        for (const [i, row] of block.data.entries()) {
          if (typeof row.label !== 'string') problems.push(`chart[${i}]: label`);
          for (const s of block.series ?? []) {
            if (!finite(row[s.key])) problems.push(`chart[${i}].${s.key}: not finite`);
            else if (block.format !== 'percent' && block.chart === 'donut' && row[s.key] < 0)
              problems.push(`chart[${i}]: negative slice`);
          }
        }
        if (
          (block.chart === 'donut' || block.allowed?.includes('donut')) &&
          block.data.reduce((sum, row) => sum + (row[block.series?.[0]?.key] ?? 0), 0) <= 0
        )
          problems.push('chart: empty distribution');
      }
      break;
    }
    case 'table': {
      if (!Array.isArray(block.columns) || !block.columns.length) problems.push('table: columns');
      if (!Array.isArray(block.rows)) problems.push('table: rows');
      else {
        if (block.rows.length > MAX_TABLE_ROWS) problems.push('table: too many rows');
        for (const [i, row] of block.rows.entries()) {
          for (const col of block.columns ?? []) {
            const v = row.cells?.[col.key];
            if (v === undefined) problems.push(`table[${i}].${col.key}: missing`);
            else if (
              col.format &&
              col.format !== 'text' &&
              col.format !== 'date' &&
              v !== null &&
              !finite(v)
            )
              problems.push(`table[${i}].${col.key}: not finite`);
          }
          checkLink(row.link, `table[${i}]`);
        }
      }
      break;
    }
    case 'summary': {
      for (const [i, s] of (block.sections ?? []).entries()) {
        if (!finite(s.count) || s.count < 0) problems.push(`summary[${i}]: count`);
        for (const item of s.items ?? []) checkLink(item.link, `summary[${i}]`);
        checkLink(s.link, `summary[${i}]`);
      }
      break;
    }
    default:
      problems.push('unknown block type');
  }
  for (const l of block.links ?? []) checkLink(l, 'links');
  return problems.length ? { ok: false, problems } : { ok: true };
}

/**
 * Largest-remainder split of an integer `total` by integer `weights`, so the parts always sum
 * to the total exactly (no rupee lost or created by rounding). All-zero weights → equal split.
 */
export function splitByWeights(total, weights) {
  if (!weights.length) return [];
  const sum = weights.reduce((a, b) => a + b, 0);
  const base = sum > 0 ? weights : weights.map(() => 1);
  const baseSum = sum > 0 ? sum : weights.length;
  const raw = base.map((w) => (total * w) / baseSum);
  const parts = raw.map(Math.floor);
  let rest = total - parts.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => [r - Math.floor(r), i])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) {
    if (rest <= 0) break;
    parts[i] += 1;
    rest -= 1;
  }
  return parts;
}
