import { useId } from 'react';
import { controlStyles } from '../ui/styles.js';

/**
 * Label + hint + error wrapper shared by every form control. `children`
 * receives the accessibility props to spread onto the control: the id the
 * label points at, aria-invalid, and aria-describedby for hint and error.
 * The error is text (with an "Error:" prefix for screen readers), never colour alone.
 */
export default function FieldShell({ label, error, hint, className = '', optional, children }) {
  const id = useId();
  // The hint is hidden while an error shows, so only reference what is rendered.
  const hintId = hint && !error ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;

  return (
    <div className={className}>
      <label htmlFor={id} className="block type-label text-ink">
        {label}
        {optional && <span className="ml-1 font-normal text-muted">(optional)</span>}
      </label>
      {children({
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': [hintId, errorId].filter(Boolean).join(' ') || undefined,
        className: `mt-1.5 block min-h-10 w-full ${controlStyles}`,
      })}
      {hint && !error && (
        <p id={hintId} className="mt-1.5 type-caption text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="mt-1.5 type-caption font-medium text-danger-ink">
          <span className="sr-only">Error: </span>
          {error}
        </p>
      )}
    </div>
  );
}
