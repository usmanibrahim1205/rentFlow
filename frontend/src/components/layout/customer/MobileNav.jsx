import { ArrowRight, Menu, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Link from '../../ui/Link.jsx';
import { linkTo, navLinkProps } from '../../../lib/routing.js';
import { useAuth } from '../../../features/auth/AuthContext.js';
import Wordmark from '../../storefront/Wordmark.jsx';
import { sfButton } from '../../storefront/styles.js';
import { useOpenAssistant } from '../../../features/assistant/chat/AssistantChatContext.js';
import HeaderSearch from './HeaderSearch.jsx';

/**
 * Phone and tablet navigation (Phase C1): a full-screen ivory sheet on the
 * native <dialog> (focus trap, inert page, Escape closes, focus returns to the
 * menu button). Large serif destinations first, then the account, then the
 * sign-in actions within thumb reach. Content renders only while open, so its
 * links never duplicate the header's.
 */
export default function MobileNav({ primary, accountLinks, onSignOut }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const button = useRef(null);
  const { status, user } = useAuth();
  const openAssistant = useOpenAssistant();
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

  const linkClass = ({ isActive }) =>
    `group flex min-h-15 items-center justify-between border-b border-linen font-serif text-[1.75rem] leading-none sm:min-h-16 sm:text-[2rem] ${
      isActive ? 'text-forest' : 'text-ink'
    }`;
  const accountClass = ({ isActive }) =>
    `flex min-h-12 items-center text-[0.9375rem] ${
      isActive ? 'font-bold text-forest' : 'text-ink-soft hover:text-ink'
    }`;

  const destinations = [...primary, { to: '/rental', label: 'Rental cart' }];

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label="Open menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="inline-flex size-11 items-center justify-center rounded-md text-ink transition-colors hover:bg-sf-hover"
      >
        <Menu aria-hidden="true" strokeWidth={1.75} className="size-5" />
      </button>
      <dialog
        ref={ref}
        aria-label="Menu"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            close();
          }
        }}
        onCancel={(event) => event.preventDefault()}
        className="sf-drawer m-0 h-dvh max-h-none w-full max-w-none flex-col bg-ivory p-0 text-ink outline-none open:flex"
      >
        {open && (
          <>
            <div className="sf-gutter flex h-(--sf-header-h) shrink-0 items-center justify-between">
              <Link to="/" onClick={close} aria-label="rentflow home" className="rounded-xs">
                <Wordmark className="text-[1.5rem] leading-none" />
              </Link>
              <button
                type="button"
                data-autofocus
                aria-label="Close menu"
                onClick={close}
                className="inline-flex size-11 items-center justify-center rounded-md text-ink transition-colors hover:bg-sf-hover"
              >
                <X aria-hidden="true" strokeWidth={1.75} className="size-5" />
              </button>
            </div>
            <nav
              aria-label="Mobile"
              className="sf-gutter flex-1 overflow-y-auto overscroll-contain pb-[max(2rem,env(safe-area-inset-bottom))]"
            >
              <div className="sf-drawer-item pt-5" style={{ '--i': 0 }}>
                <HeaderSearch onSubmit={close} />
              </div>
              <ul className="mt-5 border-t border-linen">
                {destinations.map((item, index) => (
                  <li key={item.to} className="sf-drawer-item" style={{ '--i': index }}>
                    <Link
                      {...linkTo(item.to)}
                      {...navLinkProps(linkClass)}
                      onClick={(event) => {
                        close();
                        if (item.to === '/assistant') openAssistant(event);
                      }}
                    >
                      {item.label}
                      <ArrowRight
                        aria-hidden="true"
                        strokeWidth={1.5}
                        className="sf-arrow size-5 text-forest"
                      />
                    </Link>
                  </li>
                ))}
              </ul>

              {status === 'authenticated' ? (
                <div className="sf-drawer-item mt-8" style={{ '--i': destinations.length }}>
                  <p className="sf-eyebrow text-muted">{user.fullName}</p>
                  <ul className="mt-2">
                    {accountLinks.map((item) => (
                      <li key={item.to}>
                        <Link
                          {...linkTo(item.to)}
                          {...navLinkProps(accountClass, { end: true })}
                          onClick={close}
                        >
                          {item.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                  <button
                    type="button"
                    className="mt-3 min-h-11 text-sm font-bold text-forest underline underline-offset-4"
                    onClick={() => {
                      close();
                      onSignOut();
                    }}
                  >
                    Sign out
                  </button>
                </div>
              ) : status === 'unauthenticated' ? (
                <div
                  className="sf-drawer-item mt-10 grid gap-3 sm:grid-cols-2"
                  style={{ '--i': destinations.length }}
                >
                  <Link
                    to="/register"
                    onClick={close}
                    className={`${sfButton('primary', 'lg')} w-full`}
                  >
                    Create account
                  </Link>
                  <Link
                    to="/login"
                    onClick={close}
                    className={`${sfButton('outline', 'lg')} w-full`}
                  >
                    Sign in
                  </Link>
                </div>
              ) : null}

              <p
                className="sf-drawer-item mt-10 text-xs text-muted"
                style={{ '--i': destinations.length + 1 }}
              >
                Rental times are shown in Pakistan Standard Time (PKT).
              </p>
            </nav>
          </>
        )}
      </dialog>
    </>
  );
}
