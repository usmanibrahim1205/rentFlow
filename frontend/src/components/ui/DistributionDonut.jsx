/**
 * Share-of-total donut (Phase R4) for a handful of real counts — e.g. units in
 * service / in maintenance / retired. Plain SVG (no chart library on first
 * paint). The ring is decorative; the legend beside it carries every label and
 * count as text, so nothing depends on colour. With a zero total only the track
 * is drawn and the centre reads 0.
 *
 * `segments`: [{ key, label, value, color, hint? }] — `color` is a CSS colour
 * (use the semantic tokens, e.g. `var(--color-success)`).
 */
export default function DistributionDonut({
  segments,
  centerLabel = 'Total',
  size = 132,
  stroke = 16,
  className = '',
}) {
  const total = segments.reduce((sum, s) => sum + (Number(s.value) || 0), 0);
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  // A 2px gap between segments when there is more than one.
  const drawn = segments.filter((s) => s.value > 0);
  const gap = drawn.length > 1 ? 2 : 0;
  let offset = 0;

  return (
    <div className={`flex flex-wrap items-center gap-x-6 gap-y-4 ${className}`}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg
          aria-hidden="true"
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          className="-rotate-90"
        >
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke="var(--color-mist)"
            strokeWidth={stroke}
          />
          {total > 0 &&
            drawn.map((s) => {
              const length = (s.value / total) * c;
              const dash = Math.max(length - gap, 0.5);
              const circle = (
                <circle
                  key={s.key}
                  cx={size / 2}
                  cy={size / 2}
                  r={r}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={stroke}
                  strokeDasharray={`${dash} ${c - dash}`}
                  strokeDashoffset={-offset}
                />
              );
              offset += length;
              return circle;
            })}
        </svg>
        <div
          aria-hidden="true"
          className="absolute inset-0 flex flex-col items-center justify-center"
        >
          <span className="text-2xl leading-7 font-semibold tracking-[-0.02em] text-ink tabular-nums">
            {total}
          </span>
          <span className="text-xs text-muted">{centerLabel}</span>
        </div>
      </div>
      <dl className="min-w-[11rem] flex-1 space-y-2.5 text-sm">
        {segments.map((s) => (
          <div key={s.key} className="flex items-start justify-between gap-4">
            <dt className="flex min-w-0 items-start gap-2 text-ink-soft">
              <span
                aria-hidden="true"
                className="mt-1 size-2.5 shrink-0 rounded-[3px]"
                style={{ background: s.color }}
              />
              <span className="min-w-0">
                {s.label}
                {s.hint && <span className="block text-xs text-muted">{s.hint}</span>}
              </span>
            </dt>
            <dd className="font-semibold text-ink tabular-nums">{s.value}</dd>
          </div>
        ))}
        <div className="sr-only">
          <dt>{centerLabel}</dt>
          <dd>{total}</dd>
        </div>
      </dl>
    </div>
  );
}
