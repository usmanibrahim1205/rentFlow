import { useState } from 'react';
import { buttonStyles } from './styles.js';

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
        className={buttonStyles[variant]}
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
        className={variant === 'danger' ? buttonStyles.danger : buttonStyles.primary}
        disabled={busy}
        onClick={confirm}
      >
        {busy ? 'Working…' : confirmLabel}
      </button>
      <button
        type="button"
        className={buttonStyles.ghost}
        disabled={busy}
        onClick={() => setConfirming(false)}
      >
        Cancel
      </button>
    </span>
  );
}
