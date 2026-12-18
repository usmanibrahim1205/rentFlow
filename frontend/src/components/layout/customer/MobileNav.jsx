import { ArrowRight, Menu, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import Link from '../../ui/Link.jsx';
import { navLinkProps } from '../../../lib/routing.js';
import Wordmark from '../../storefront/Wordmark.jsx';

const linkClass = ({ isActive }) =>
  `group flex min-h-14 items-center justify-between gap-3 rounded-full px-4 font-manrope text-lg font-bold transition-colors ${
    isActive ? 'bg-forest text-ivory' : 'text-ink hover:bg-sf-hover'
  }`;

const accountLinkClass = ({ isActive }) =>
  `flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold transition-colors ${
    isActive ? 'bg-forest text-ivory' : 'text-forest hover:bg-sf-tint'
  }`;

export default function MobileNav({ primary, account }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const button = useRef(null);
  const accountHeadingId = useId();
  const close = () => setOpen(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
      dialog.querySelector('[data-autofocus]')?.focus();
    } else if (!open && dialog.open) {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      button.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const desktop = window.matchMedia?.('(min-width: 64rem)');
    function closeOnDesktop(event) {
      if (event.matches) setOpen(false);
    }
    desktop?.addEventListener?.('change', closeOnDesktop);
    return () => desktop?.removeEventListener?.('change', closeOnDesktop);
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label="Open menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="inline-flex size-10 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-sf-hover hover:text-ink"
      >
        <Menu aria-hidden="true" strokeWidth={1.75} className="size-5" />
      </button>
      <dialog
        ref={ref}
        aria-label="Menu"
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        className="sf-drawer m-0 h-dvh max-h-none w-full max-w-none flex-col bg-ivory p-0 text-ink outline-none open:flex"
      >
        {open && (
          <>
            <div className="flex h-(--sf-header-h) shrink-0 items-center justify-between px-4 sm:px-8">
              <Link to="/" onClick={close} aria-label="rentflow home" className="rounded-xs">
                <Wordmark className="text-[1.5rem] leading-none" />
              </Link>
              <button
                type="button"
                data-autofocus
                aria-label="Close menu"
                onClick={close}
                className="inline-flex size-10 items-center justify-center rounded-full text-ink-soft transition-colors hover:bg-sf-hover hover:text-ink"
              >
                <X aria-hidden="true" strokeWidth={1.75} className="size-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] sm:px-8">
              <nav aria-label="Mobile">
                <ul className="space-y-1">
                  {primary.map(({ to, label }, index) => (
                    <li key={to} className="sf-drawer-item" style={{ '--i': index }}>
                      <Link
                        to={to}
                        {...navLinkProps(linkClass, { end: to === '/' })}
                        onClick={close}
                      >
                        {label}
                        <ArrowRight
                          aria-hidden="true"
                          strokeWidth={1.75}
                          className="sf-arrow size-5"
                        />
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
              <nav
                aria-labelledby={accountHeadingId}
                className="mt-4 rounded-2xl bg-sf-sidebar p-3"
              >
                <h2
                  id={accountHeadingId}
                  className="px-3 pt-1 pb-2 text-xs font-semibold text-forest"
                >
                  Account actions
                </h2>
                <ul className="space-y-1">
                  {account.map(({ to, label, onSelect }) => (
                    <li key={label}>
                      {to ? (
                        <Link
                          to={to}
                          {...navLinkProps(accountLinkClass, { end: true })}
                          onClick={close}
                        >
                          {label}
                        </Link>
                      ) : (
                        <button
                          type="button"
                          className={`${accountLinkClass({})} w-full`}
                          onClick={() => {
                            close();
                            onSelect();
                          }}
                        >
                          {label}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </nav>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
