/**
 * Quick filter strip: the most-used values of one filter as pill chips. These
 * are toggle buttons in a labelled group (aria-pressed), not WAI-ARIA tabs —
 * they filter one list instead of switching panels. When the current value is
 * not one of the items, none is pressed; keep a full selector next to the
 * strip so every value stays reachable.
 *
 * `items`: [{ value, label, count? }]. `count`, when given, renders as a small
 * pill badge inside the chip (e.g. "Active 2") — real data only, never a guess.
 */
export default function FilterTabs({ items, value, onChange, label, className = '' }) {
  return (
    <div
      role="group"
      aria-label={label}
      className={`scrollbar-subtle flex gap-2 overflow-x-auto overflow-y-hidden [[data-portal=vendor]_&]:max-sm:flex-wrap ${className}`}
    >
      {items.map((item) => {
        const active = item.value === value;
        return (
          <button
            key={item.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(item.value)}
            className={`inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium whitespace-nowrap transition-colors duration-(--duration-fast) [[data-portal=vendor]_&]:max-sm:min-h-11 ${
              active
                ? 'border-primary bg-primary text-on-primary'
                : 'border-line-strong text-ink-soft hover:border-ink-soft hover:text-ink'
            }`}
          >
            {item.label}
            {item.count !== undefined && (
              <span
                className={`min-w-5 rounded-full px-1.5 text-xs leading-5 tabular-nums ${
                  active ? 'bg-white/20' : 'bg-sunken text-ink-soft'
                }`}
              >
                {item.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
