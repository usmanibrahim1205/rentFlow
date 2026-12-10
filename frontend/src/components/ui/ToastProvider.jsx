import { CircleAlert, CircleCheck, Info, X } from 'lucide-react';
import { useCallback, useMemo, useRef, useState } from 'react';
import { ToastContext } from './toast.js';

const TONES = {
  // Icons sit on carbon, so they use the on-inverse status colours (all ≥ 6:1).
  success: { icon: CircleCheck, mark: 'text-brand-mark' },
  error: { icon: CircleAlert, mark: 'text-danger-on-inverse' },
  info: { icon: Info, mark: 'text-info-on-inverse' },
};
const MAX = 3;
const DURATION_MS = 6000;

/**
 * Transient confirmations ("Reservation confirmed"). Bottom-right on desktop,
 * bottom on phones; at most three; success/info auto-dismiss after 6 s,
 * errors stay until dismissed. Announced through polite (errors: assertive)
 * aria-live regions that exist before any toast appears. The regions carry no
 * role, so they never compete with a page's own role="alert" messages.
 * Toasts never carry the only copy of important information or an action
 * that cannot be reached elsewhere.
 */
export default function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const timers = useRef(new Map());
  const nextId = useRef(0);

  const dismiss = useCallback((id) => {
    clearTimeout(timers.current.get(id));
    timers.current.delete(id);
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const show = useCallback(
    ({ tone = 'success', title, message }) => {
      nextId.current += 1;
      const id = nextId.current;
      setToasts((list) => [...list, { id, tone, title, message }].slice(-MAX));
      if (tone !== 'error') {
        timers.current.set(
          id,
          setTimeout(() => dismiss(id), DURATION_MS),
        );
      }
      return id;
    },
    [dismiss],
  );

  const api = useMemo(() => ({ show, dismiss }), [show, dismiss]);

  const region = (live) => (
    <div
      aria-live={live}
      aria-relevant="additions"
      className="flex w-full flex-col items-center gap-2 sm:items-end"
    >
      {toasts
        .filter((t) => (t.tone === 'error') === (live === 'assertive'))
        .map((toast) => {
          const { icon: Icon, mark } = TONES[toast.tone] ?? TONES.info;
          return (
            <div
              key={toast.id}
              className="pointer-events-auto flex w-full animate-toast-in items-start gap-3 rounded-md bg-carbon px-4 py-3 text-sm text-on-inverse shadow-overlay sm:w-96"
            >
              <Icon aria-hidden="true" className={`mt-0.5 size-4 shrink-0 ${mark}`} />
              <div className="min-w-0 flex-1">
                <p className="font-medium">{toast.title}</p>
                {toast.message && <p className="mt-0.5 text-on-inverse-muted">{toast.message}</p>}
              </div>
              <button
                type="button"
                onClick={() => dismiss(toast.id)}
                aria-label="Dismiss notification"
                className="-m-1 inline-flex size-7 shrink-0 items-center justify-center rounded-sm text-on-inverse-muted hover:text-on-inverse focus-visible:outline-focus-inverse"
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>
          );
        })}
    </div>
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        data-toasts
        className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 sm:items-end"
      >
        {region('polite')}
        {region('assertive')}
      </div>
    </ToastContext.Provider>
  );
}
