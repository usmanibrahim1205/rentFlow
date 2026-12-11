import { Minus, Plus } from 'lucide-react';
import { useId } from 'react';

/**
 * Compact quantity control: − / number / +. The number input stays editable
 * (and is what the label names), so typing and assistive tech both work.
 */
export default function QuantityStepper({
  label = 'Quantity',
  value,
  onChange,
  min = 1,
  max = 10,
  showLabel = true,
  className = '',
}) {
  const id = useId();
  // "Quantity of Sony A7" → "quantity of Sony A7": product names keep their case.
  const spoken = label.charAt(0).toLowerCase() + label.slice(1);
  const clamp = (n) => Math.max(min, Math.min(max, Math.trunc(Number(n)) || min));
  const step =
    'inline-flex size-9 items-center justify-center rounded-md text-ink-soft transition-colors hover:bg-sf-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-35 [&_svg]:size-4';
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <label
        htmlFor={id}
        className={showLabel ? 'text-[0.8125rem] font-semibold text-ink-soft' : 'sr-only'}
      >
        {label}
      </label>
      <div className="inline-flex items-center rounded-lg border border-linen bg-porcelain p-0.5">
        <button
          type="button"
          className={step}
          aria-label={`Decrease ${spoken}`}
          disabled={value <= min}
          onClick={() => onChange(clamp(value - 1))}
        >
          <Minus aria-hidden="true" strokeWidth={2} />
        </button>
        <input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={value}
          onChange={(event) => onChange(clamp(event.target.value))}
          className="w-10 bg-transparent text-center text-sm font-semibold text-ink tabular-nums outline-none [appearance:textfield] focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-forest [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        <button
          type="button"
          className={step}
          aria-label={`Increase ${spoken}`}
          disabled={value >= max}
          onClick={() => onChange(clamp(value + 1))}
        >
          <Plus aria-hidden="true" strokeWidth={2} />
        </button>
      </div>
    </div>
  );
}
