/**
 * Operational stock indicator: units currently in service (not in
 * maintenance or retired). It is NOT availability for specific dates —
 * that needs an availability check for the customer's period.
 * Text always carries the meaning; the dot only reinforces it.
 * `variant="pill"` is the compact tinted chip used on catalogue cards; it may wrap to a second
 * line in a narrow tile rather than widen the page.
 */
export default function StockIndicator({ availability, size = 'sm', variant = 'plain' }) {
  const { inStock, availableUnits } = availability;
  const badge = variant === 'badge';
  const stockText = inStock
    ? `In stock · ${availableUnits} unit${availableUnits === 1 ? '' : 's'}`
    : 'Currently unavailable';
  const text = badge ? (inStock ? 'Available' : 'Unavailable') : stockText;
  const pill = variant === 'pill' || badge;

  return (
    <span
      title={
        badge
          ? `${stockText}. Check your dates for availability.`
          : 'Units in service — check your dates for availability'
      }
      className={`inline-flex items-center gap-1.5 ${
        pill ? 'max-w-full rounded-xl text-balance' : 'whitespace-nowrap'
      } ${
        size === 'lg' ? 'text-sm font-medium' : pill ? 'text-[0.6875rem] font-semibold' : 'text-xs'
      } ${pill ? `px-2 py-0.5 ${inStock ? 'bg-success-soft' : 'bg-sunken'}` : ''} ${
        inStock ? 'text-success-ink' : 'text-muted'
      }`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 rounded-full ${
          inStock
            ? `bg-success ${badge ? '' : 'ring-[3px] ring-success/15'}`
            : 'border border-muted'
        }`}
      />
      {text}
    </span>
  );
}
