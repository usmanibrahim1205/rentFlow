import { useRef, useState } from 'react';
import Button from './Button.jsx';
import Dialog from './Dialog.jsx';

/**
 * Confirmation for consequential, hard-to-undo actions (cancel a reservation,
 * delete, settle). Focus starts on Cancel (the safe choice); while the action
 * runs the dialog cannot be dismissed and the confirm button shows progress.
 * A failure keeps the dialog open and shows the error inside it.
 *
 * Inline, low-risk confirmations keep using <ConfirmButton>.
 */
export default function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  children,
  confirmLabel = 'Confirm',
  busyLabel = 'Working…',
  tone = 'default',
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const cancelRef = useRef(null);

  function close() {
    if (busy) return;
    setError(null);
    onClose();
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      setBusy(false);
      onClose();
    } catch (err) {
      setBusy(false);
      setError(err?.message ?? 'The action failed. Try again.');
    }
  }

  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      size="sm"
      dismissible={!busy}
      initialFocus={cancelRef}
      footer={
        <>
          <Button ref={cancelRef} variant="secondary" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={confirm}
            loading={busy}
            loadingLabel={busyLabel}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-ink-soft">{children}</div>
      {error && (
        <p role="alert" className="mt-3 bg-danger-soft px-3 py-2 text-sm text-danger-ink">
          {error}
        </p>
      )}
    </Dialog>
  );
}
