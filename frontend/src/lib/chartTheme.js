/**
 * Recharts styling from the design tokens (Phase 9A). Series colours are CSS
 * variables, so a token change restyles every chart. Order matters: series 1
 * is carbon, 2 info blue, 3 amber, 4 slate — each ≥ 3:1 against white and
 * distinguishable without colour vision when paired with the legend order and
 * the data table every chart must offer.
 *
 * The highlight (storefront lime, vendor Deep Forest) is only for emphasising ONE mark (e.g. the current
 * period) and is always drawn with a series-1 outline (lime alone is 1.3:1 on white).
 * On the vendor palette series 1 is Deep Forest, 2 info blue, 3 amber, 4 olive grey.
 */
export const CHART_SERIES = [
  'var(--color-chart-1)',
  'var(--color-chart-2)',
  'var(--color-chart-3)',
  'var(--color-chart-4)',
];

export const CHART_HIGHLIGHT = {
  fill: 'var(--color-chart-highlight)',
  stroke: 'var(--color-chart-1)',
  strokeWidth: 1,
};

const tick = { fill: 'var(--color-muted)', fontSize: 12, fontFamily: 'var(--font-sans)' };

/** Spread onto <XAxis> / <YAxis>. */
export const axisProps = {
  tick,
  tickLine: false,
  axisLine: { stroke: 'var(--color-line)' },
};

/** Spread onto <CartesianGrid>: horizontal guides only. */
export const gridProps = {
  stroke: 'var(--color-chart-grid)',
  strokeDasharray: '2 4',
  vertical: false,
};

/** Spread onto <Tooltip>. */
export const tooltipProps = {
  cursor: { fill: 'var(--color-hover)' },
  contentStyle: {
    background: 'var(--color-carbon)',
    border: 'none',
    borderRadius: 'var(--radius-md)',
    boxShadow: 'var(--shadow-overlay)',
    color: 'var(--color-on-inverse)',
    fontSize: 12,
    padding: '8px 10px',
  },
  itemStyle: { color: 'var(--color-on-inverse)', padding: 0 },
  labelStyle: { color: 'var(--color-on-inverse-muted)', marginBottom: 4 },
};

/** Spread onto <Legend>. */
export const legendProps = {
  iconType: 'square',
  iconSize: 10,
  wrapperStyle: { fontSize: 12, color: 'var(--color-ink-soft)', paddingTop: 8 },
};

/** Bars: square-topped, thin gap. */
export const barProps = { radius: 0, maxBarSize: 28 };
