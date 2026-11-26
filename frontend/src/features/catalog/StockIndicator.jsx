/**
 * Operational stock indicator: units currently in service (not in
 * maintenance or retired). It is NOT availability for specific dates —
 * that needs an availability check for the customer's period.
 */
export default function StockIndicator({ availability, size = 'sm' }) {
  const { inStock, availableUnits } = availability;
  const text = inStock
    ? `In stock · ${availableUnits} unit${availableUnits === 1 ? '' : 's'}`
    : 'Currently unavailable';

  return (
    <span
      title="Units in service — check your dates for availability"
      className={`inline-flex items-center gap-1.5 ${size === 'lg' ? 'text-sm' : 'text-xs'} ${
        inStock ? 'text-success-ink' : 'text-muted'
      }`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 shrink-0 ${inStock ? 'bg-success' : 'border border-muted'}`}
      />
      {text}
    </span>
  );
}
