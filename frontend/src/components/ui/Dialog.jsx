import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import IconButton from './IconButton.jsx';
import { useVisualViewport } from '../../lib/useVisualViewport.js';

/**
 * Modal dialog on the native <dialog> element: showModal() gives a real focus
 * trap, makes the page behind inert and puts the dialog in the top layer.
 *
 * - Controlled: `open` + `onClose` (Escape, the close button and a backdrop
 *   click call onClose; set `dismissible={false}` for a busy/blocking step).
 * - Focus moves to `initialFocus` (a ref), else the first [autofocus] element,
 *   else the dialog; on close it returns to the element that opened it.
 * - `placement="right"` renders the same component as a drawer (side panel).
 * - Labelled by its title; `description` is announced as its description.
 */
export default function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  placement = 'center',
  dismissible = true,
  initialFocus,
  surfaceClassName,
}) {
  const ref = useRef(null);
  const returnTo = useRef(null);
  const titleId = useId();
  const descId = useId();
  useVisualViewport(ref, open, '(max-width: 1023px)');

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return undefined;
    if (open && !dialog.open) {
      returnTo.current = document.activeElement;
      // jsdom (tests) has no showModal; the open attribute is equivalent there.
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      const target =
        initialFocus?.current ?? dialog.querySelector('[autofocus], [data-autofocus]') ?? dialog;
      target.focus();
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      returnTo.current?.focus?.();
    }
    return undefined;
  }, [open, initialFocus]);

  // Restore focus if the dialog unmounts while open.
  useEffect(() => {
    const dialog = ref.current;
    const back = returnTo;
    return () => {
      if (dialog?.open) back.current?.focus?.();
    };
  }, []);

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (dismissible) onClose?.();
    }
  }

  const widths = { sm: 'sm:max-w-sm', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-5xl' };
  const frame =
    placement === 'right'
      ? `m-0 ml-auto h-dvh max-h-none w-full max-w-md animate-panel-in border-l border-line`
      : `m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] ${widths[size] ?? widths.md} animate-overlay-in rounded-lg`;

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      data-placement={placement}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      // Native Escape handling is replaced by onKeyDown above (one close path).
      onCancel={(event) => event.preventDefault()}
      onClick={(event) => {
        if (dismissible && event.target === ref.current) onClose?.();
      }}
      className={`rf-dialog ${frame} flex-col ${surfaceClassName ?? 'bg-surface'} p-0 text-ink shadow-overlay outline-none open:flex`}
    >
      <header className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
        <div className="min-w-0">
          <h2 id={titleId} className="type-section">
            {title}
          </h2>
          {description && (
            <p id={descId} className="mt-1 text-sm text-ink-soft">
              {description}
            </p>
          )}
        </div>
        {dismissible && (
          <IconButton
            icon={X}
            label="Close"
            size="sm"
            onClick={onClose}
            className="-mr-2"
            data-dialog-close
          />
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-sm">{children}</div>
      {footer && (
        <footer
          className={`flex flex-wrap items-center justify-end gap-2 border-t border-line ${surfaceClassName ?? 'bg-canvas'} px-5 py-3`}
        >
          {footer}
        </footer>
      )}
    </dialog>
  );
}
