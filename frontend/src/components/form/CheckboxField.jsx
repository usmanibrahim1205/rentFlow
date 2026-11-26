import { useId } from 'react';

/**
 * Checkbox with its label on the right and an optional description. The
 * label row is the click target (at least 40px tall); the description is
 * linked with aria-describedby rather than folded into the accessible name.
 * The native control is kept (tinted carbon), so keyboard and screen-reader
 * behaviour is the browser's.
 */
export default function CheckboxField({ label, description, error, className = '', ...props }) {
  const id = useId();
  const descId = description ? `${id}-desc` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  return (
    <div className={className}>
      <div className="flex min-h-10 items-start gap-3 py-2">
        <input
          id={id}
          type="checkbox"
          aria-invalid={error ? true : undefined}
          aria-describedby={[descId, errorId].filter(Boolean).join(' ') || undefined}
          className="mt-0.5 size-4 shrink-0 cursor-pointer accent-carbon disabled:cursor-not-allowed"
          {...props}
        />
        <div>
          <label htmlFor={id} className="block cursor-pointer text-sm text-ink">
            {label}
          </label>
          {description && (
            <p id={descId} className="mt-0.5 type-caption text-muted">
              {description}
            </p>
          )}
        </div>
      </div>
      {error && (
        <p id={errorId} className="type-caption font-medium text-danger-ink">
          <span className="sr-only">Error: </span>
          {error}
        </p>
      )}
    </div>
  );
}
