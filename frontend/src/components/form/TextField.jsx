import FieldShell from './FieldShell.jsx';

/** Labelled text input (any `type`). Built on FieldShell like every other field. */
export default function TextField({ label, error, hint, optional, className = '', ...inputProps }) {
  return (
    <FieldShell label={label} error={error} hint={hint} optional={optional} className={className}>
      {(control) => <input {...control} {...inputProps} />}
    </FieldShell>
  );
}
