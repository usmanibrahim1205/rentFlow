import { Star } from 'lucide-react';
import { useId } from 'react';

/** Read-only stars with an accessible label ("4.5 out of 5 stars"). */
export function Stars({ value, size = 'sm', label }) {
  const rounded = Math.round(value ?? 0);
  const px = size === 'lg' ? 'size-5' : 'size-3.5';
  return (
    <span
      role="img"
      aria-label={label ?? `${value ?? 0} out of 5 stars`}
      className="inline-flex items-center gap-0.5"
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          aria-hidden="true"
          className={`${px} ${n <= rounded ? 'fill-current text-ink' : 'text-line-strong'}`}
          strokeWidth={1.75}
        />
      ))}
    </span>
  );
}

/**
 * Rating input: five radio buttons (arrow keys move between them, as with any radio
 * group), each labelled "N stars".
 */
export function StarInput({ value, onChange, label = 'Rating', error }) {
  const name = useId();
  return (
    <fieldset>
      <legend className="text-sm font-medium text-ink">{label}</legend>
      <div className="mt-1.5 flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <label
            key={n}
            className="cursor-pointer rounded-sm p-0.5 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-ink"
          >
            <input
              type="radio"
              name={name}
              value={n}
              checked={value === n}
              onChange={() => onChange(n)}
              className="sr-only"
            />
            <span className="sr-only">{n === 1 ? '1 star' : `${n} stars`}</span>
            <Star
              aria-hidden="true"
              className={`size-7 ${value && n <= value ? 'fill-current text-ink' : 'text-line-strong'}`}
              strokeWidth={1.5}
            />
          </label>
        ))}
      </div>
      {error && <p className="mt-1 text-sm text-danger-ink">{error}</p>}
    </fieldset>
  );
}

/** Rating distribution bars (5 → 1). Clicking a row filters by that rating when allowed. */
export function Distribution({ summary, onSelect, selected }) {
  return (
    <ul className="space-y-1 text-[0.8125rem]">
      {[5, 4, 3, 2, 1].map((n) => {
        const count = summary.distribution?.[n] ?? 0;
        const share = summary.count ? Math.round((count / summary.count) * 100) : 0;
        const content = (
          <>
            <span className="w-12 shrink-0 text-ink-soft tabular-nums">{n} star</span>
            <span aria-hidden="true" className="h-2 flex-1 overflow-hidden rounded-xs bg-linen">
              <span className="block h-full bg-ink" style={{ width: `${share}%` }} />
            </span>
            <span className="w-8 shrink-0 text-right text-muted tabular-nums">{count}</span>
          </>
        );
        return (
          <li key={n}>
            {onSelect && count > 0 ? (
              <button
                type="button"
                onClick={() => onSelect(selected === n ? null : n)}
                aria-pressed={selected === n}
                aria-label={`${n} star reviews: ${count}${selected === n ? ' (filter on)' : ''}`}
                className={`flex w-full items-center gap-2 rounded-xs px-1 py-0.5 hover:bg-hover ${selected === n ? 'bg-hover font-medium' : ''}`}
              >
                {content}
              </button>
            ) : (
              <div
                className="flex items-center gap-2 px-1 py-0.5"
                aria-label={`${n} star reviews: ${count}`}
              >
                {content}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
