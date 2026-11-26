import FieldShell from './FieldShell.jsx';

/**
 * Native date / datetime-local / time input with the shared label, hint and
 * error. Native pickers are kept on purpose: they are accessible, localised
 * and work well on phones. RentFlow times are Pakistan time, so the default
 * hint says so.
 */
export default function DateTimeField({
  label,
  error,
  hint = 'Pakistan time (PKT)',
  type = 'datetime-local',
  className,
  ...props
}) {
  return (
    <FieldShell label={label} error={error} hint={hint} className={className}>
      {(control) => (
        <input
          type={type}
          {...control}
          {...props}
          className={`${control.className} tabular-nums`}
        />
      )}
    </FieldShell>
  );
}
