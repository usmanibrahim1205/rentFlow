/**
 * Quick filter strip (Phase R3): the most-used values of one filter as
 * underline tabs. These are toggle buttons in a labelled group (aria-pressed),
 * not WAI-ARIA tabs — they filter one list instead of switching panels. When
 * the current value is not one of the items, none is pressed; keep a full
 * selector next to the strip so every value stays reachable.
 *
 * `items`: [{ value, label }]
 */
export default function FilterTabs({ items, value, onChange, label, className = '' }) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`scrollbar-subtle flex gap-5 overflow-x-auto overflow-y-hidden ${className}`}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(item.value)}
            className={`-mb-px inline-flex min-h-10 shrink-0 items-center border-b-2 text-sm whitespace-nowrap transition-colors duration-(--duration-fast) ${
              active
                ? 'border-primary font-medium text-ink'
                : 'border-transparent text-muted hover:border-line-strong hover:text-ink'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
