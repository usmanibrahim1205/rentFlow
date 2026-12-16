import FieldShell from './FieldShell.jsx';

/** Labelled text input (any `type`). Built on FieldShell like every other field. */
export default function TextField({
  label,
  error,
  hint,
  optional,
  className = '',
  icon: Icon,
  ...inputProps
}) {
  return (
    <FieldShell label={label} error={error} hint={hint} optional={optional} className={className}>
      {(control) =>
        Icon ? (
          <div className="relative">
            <Icon
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ink-soft"
            />
            <input {...control} {...inputProps} className={`${control.className} pl-10`} />
          </div>
        ) : (
          <input {...control} {...inputProps} />
        )
      }
    </FieldShell>
  );
}
