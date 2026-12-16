import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import FieldShell from './FieldShell.jsx';

/**
 * Password input with a show/hide toggle. The toggle's accessible name is
 * "Show"/"Hide" (with aria-pressed and aria-controls), so it never competes
 * with the field's own "Password" label for assistive technology or tests.
 */
export default function PasswordField({
  label = 'Password',
  error,
  hint,
  className,
  icon: Icon,
  ...props
}) {
  const [visible, setVisible] = useState(false);
  return (
    <FieldShell label={label} error={error} hint={hint} className={className}>
      {(control) => (
        <div className="relative mt-1.5">
          {Icon && (
            <Icon
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ink-soft"
            />
          )}
          <input
            {...control}
            {...props}
            type={visible ? 'text' : 'password'}
            className={`${control.className.replace('mt-1.5 ', '')} pr-20 ${Icon ? 'pl-10' : ''}`}
          />
          <button
            type="button"
            aria-controls={control.id}
            aria-pressed={visible}
            data-password-toggle
            onClick={() => setVisible((v) => !v)}
            className="absolute top-1/2 right-1 inline-flex min-h-8 -translate-y-1/2 items-center gap-1.5 rounded-sm px-2 text-xs font-medium text-ink-soft hover:bg-hover hover:text-ink"
          >
            {visible ? (
              <EyeOff aria-hidden="true" className="size-4" />
            ) : (
              <Eye aria-hidden="true" className="size-4" />
            )}
            {visible ? 'Hide' : 'Show'}
          </button>
        </div>
      )}
    </FieldShell>
  );
}
