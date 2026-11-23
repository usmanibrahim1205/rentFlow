import { useId } from 'react';

/**
 * Label + hint + error wrapper shared by form controls. `children` receives
 * the accessibility props to spread onto the control.
 */
export default function FieldShell({ label, error, hint, className = '', children }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;

  return (
    <div className={className}>
      <label htmlFor={id} className="block text-sm font-medium text-ink">
        {label}
      </label>
      {children({
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': [hintId, errorId].filter(Boolean).join(' ') || undefined,
        className: [
          'mt-1.5 block w-full rounded-md border bg-surface px-3 py-2 text-sm text-ink',
          'placeholder:text-muted focus:border-ink focus:outline-none',
          'disabled:cursor-not-allowed disabled:bg-paper disabled:text-muted',
          error ? 'border-danger' : 'border-line',
        ].join(' '),
      })}
      {hint && !error && (
        <p id={hintId} className="mt-1.5 text-xs text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} className="mt-1.5 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
