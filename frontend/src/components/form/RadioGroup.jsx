import { useId } from 'react';

/**
 * Radio buttons in a fieldset with a legend.
 * `options`: [{ value, label, description? }]. Arrow keys move between
 * options natively (same `name`).
 */
export default function RadioGroup({
  legend,
  name,
  options,
  value,
  onChange,
  error,
  inline = false,
  className = '',
}) {
  const id = useId();
  const errorId = error ? `${id}-error` : undefined;
  return (
    <fieldset className={className} aria-describedby={errorId}>
      <legend className="type-label text-ink">{legend}</legend>
      <div className={`mt-1 flex ${inline ? 'flex-wrap gap-x-6' : 'flex-col'}`}>
        {options.map((option) => (
          <label key={option.value} className="flex min-h-10 cursor-pointer items-start gap-3 py-2">
            <input
              type="radio"
              name={name ?? id}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange?.(option.value)}
              className="mt-0.5 size-4 shrink-0 cursor-pointer accent-carbon"
            />
            <span>
              <span className="block text-sm text-ink">{option.label}</span>
              {option.description && (
                <span className="mt-0.5 block type-caption text-muted">{option.description}</span>
              )}
            </span>
          </label>
        ))}
      </div>
      {error && (
        <p id={errorId} className="type-caption font-medium text-danger-ink">
          <span className="sr-only">Error: </span>
          {error}
        </p>
      )}
    </fieldset>
  );
}
