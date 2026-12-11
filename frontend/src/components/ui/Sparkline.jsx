import { useId } from 'react';

/**
 * Tiny trend line for KPI cards, drawn as plain SVG (no chart library on the
 * dashboard's first paint). Decorative: the card states the figure and its
 * comparison in text. Renders nothing for fewer than two points or an
 * all-zero series, so an empty period never shows a fake trend.
 */
export default function Sparkline({
  values,
  tone = 'ink',
  width = 96,
  height = 36,
  className = '',
}) {
  const gradientId = useId();
  if (!values || values.length < 2 || values.every((v) => !v)) return null;

  const max = Math.max(...values);
  const min = Math.min(0, ...values);
  const span = max - min || 1;
  const pad = 2;
  const x = (i) => (i / (values.length - 1)) * width;
  const y = (v) => pad + (1 - (v - min) / span) * (height - pad * 2);
  const line = values
    .map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`)
    .join('');
  const area = `${line}L${width},${height}L0,${height}Z`;
  const stroke =
    {
      positive: 'var(--color-success)',
      negative: 'var(--color-danger)',
      warning: 'var(--color-warning)',
    }[tone] ?? 'var(--color-slate)';

  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      preserveAspectRatio="none"
      className={`shrink-0 overflow-visible ${className}`}
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.16" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradientId})`} />
      <path
        d={line}
        fill="none"
        stroke={stroke}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
