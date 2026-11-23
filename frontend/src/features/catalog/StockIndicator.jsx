/**
 * Operational stock indicator. It reflects units that are in service (not in
 * maintenance or retired); it is not a promise for specific dates — date-based
 * availability arrives with reservations.
 */
export default function StockIndicator({ availability, size = 'sm' }) {
  const { inStock, availableUnits } = availability;
  const text = inStock
    ? `In stock · ${availableUnits} unit${availableUnits === 1 ? '' : 's'}`
    : 'Currently unavailable';

  return (
    <span
      className={`inline-flex items-center gap-1.5 ${size === 'lg' ? 'text-sm' : 'text-xs'} ${inStock ? 'text-success' : 'text-muted'}`}
    >
      <span
        aria-hidden="true"
        className={`size-1.5 rounded-full ${inStock ? 'bg-success' : 'bg-muted'}`}
      />
      {text}
    </span>
  );
}
