import { useState } from 'react';
import { buttonClass } from './styles.js';

// Trigger looks: `small` is the compact secondary used in dense rows.
const VARIANT_LOOKS = {
  secondary: buttonClass('secondary'),
  small: buttonClass('secondary', 'sm'),
  danger: buttonClass('danger'),
};

/**
 * Two-step button for consequential actions (archive, retire, remove).
 * The first click asks for confirmation inline instead of a browser dialog.
 */
export default function ConfirmButton({
  children,
  confirmLabel,
  prompt,
  onConfirm,
  variant = 'secondary',
  disabled,
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!confirming) {
    return (
      <button
        type="button"
        className={VARIANT_LOOKS[variant]}
        disabled={disabled}
        onClick={() => setConfirming(true)}
      >
        {children}
      </button>
    );
  }

  async function confirm() {
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {prompt && <span className="text-xs text-ink-soft">{prompt}</span>}
      <button
        type="button"
        className={variant === 'danger' ? buttonClass('danger') : buttonClass('primary')}
        disabled={busy}
        onClick={confirm}
      >
        {busy ? 'Working…' : confirmLabel}
      </button>
      <button
        type="button"
        className={buttonClass('ghost', 'sm')}
        disabled={busy}
        onClick={() => setConfirming(false)}
      >
        Cancel
      </button>
    </span>
  );
}
