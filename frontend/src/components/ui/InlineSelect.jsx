import { ChevronDown } from 'lucide-react';
import { controlStyles } from './styles.js';

/**
 * Compact selector for toolbars (date range, sort): a native <select> — so
 * keyboard, screen reader and phone pickers all work — dressed as a 36px
 * control with an optional leading icon. `label` is the accessible name (no
 * visible label: the selected option text says what it is).
 * `options`: [{ value, label }]. `prefix` (Phase R3) adds a short visible
 * lead-in ("Status", "Sort by") inside the control; the accessible name is
 * still `label`.
 */
export default function InlineSelect({
  label,
  value,
  onChange,
  options,
  icon: Icon,
  prefix,
  className = '',
}) {
  const lead = Icon ? '2.25rem' : '0.75rem';
  return (
    <span className={`relative inline-flex min-w-0 ${className}`}>
      {Icon && (
        <Icon
          aria-hidden="true"
          strokeWidth={1.75}
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-soft"
        />
      )}
      {prefix && (
        <span
          aria-hidden="true"
          style={{ left: lead }}
          className="pointer-events-none absolute top-1/2 -translate-y-1/2 text-sm whitespace-nowrap text-muted"
        >
          {prefix}:
        </span>
      )}
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={prefix ? { paddingLeft: `calc(${lead} + ${prefix.length + 1.25}ch)` } : undefined}
        className={`${controlStyles} min-h-9 w-full min-w-0 cursor-pointer appearance-none truncate py-1.5 pr-9 font-medium max-sm:min-h-11 ${
          Icon ? 'pl-9' : ''
        }`}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown
        aria-hidden="true"
        strokeWidth={1.75}
        className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-ink-soft"
      />
    </span>
  );
}
