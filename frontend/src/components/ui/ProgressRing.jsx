/**
 * Utilization ring: brand arc (storefront lime, vendor Deep Forest) on a mist track, with the value animating in
 * (respects reduced motion through the global rule). Decorative — the card
 * prints the percentage — so it is hidden from assistive technology. A null
 * value draws only the track (unknown is never shown as 0%).
 */
export default function ProgressRing({ value, size = 52, stroke = 7, className = '' }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const pct = value === null || value === undefined ? 0 : Math.max(0, Math.min(100, value));
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={`shrink-0 -rotate-90 ${className}`}
    >
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke="var(--color-mist)"
        strokeWidth={stroke}
      />
      {pct > 0 && (
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="var(--color-brand)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - pct / 100)}
          className="transition-[stroke-dashoffset] duration-700 ease-standard"
        />
      )}
    </svg>
  );
}
