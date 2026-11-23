import FieldShell from './FieldShell.jsx';

/** `options` is a list of `{ value, label, disabled? }`. */
export default function SelectField({
  label,
  error,
  hint,
  className,
  options,
  placeholder,
  ...props
}) {
  return (
    <FieldShell label={label} error={error} hint={hint} className={className}>
      {(control) => (
        <select {...control} {...props}>
          {placeholder !== undefined && <option value="">{placeholder}</option>}
          {options.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
        </select>
      )}
    </FieldShell>
  );
}
