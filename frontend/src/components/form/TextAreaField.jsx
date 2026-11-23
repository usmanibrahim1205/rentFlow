import FieldShell from './FieldShell.jsx';

export default function TextAreaField({ label, error, hint, className, rows = 4, ...props }) {
  return (
    <FieldShell label={label} error={error} hint={hint} className={className}>
      {(control) => <textarea rows={rows} {...control} {...props} />}
    </FieldShell>
  );
}
