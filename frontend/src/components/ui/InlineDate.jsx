import { controlStyles } from './styles.js';

/**
 * Toolbar date input (Phase R3): a native date picker dressed as a 36px
 * control with a short visible prefix ("From", "To"), matching InlineSelect.
 * `label` is the accessible name ("From date").
 */
export default function InlineDate({ label, prefix, value, onChange, className = '' }) {
  return (
    <span className={`relative inline-flex min-w-0 ${className}`}>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-sm text-muted"
      >
        {prefix}:
      </span>
      <input
        type="date"
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        style={{ paddingLeft: `calc(0.75rem + ${prefix.length + 1.25}ch)` }}
        className={`${controlStyles} min-h-9 w-full min-w-0 py-1.5 font-medium tabular-nums max-sm:min-h-11`}
      />
    </span>
  );
}
