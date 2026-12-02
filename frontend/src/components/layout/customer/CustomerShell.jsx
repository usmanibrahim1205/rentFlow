import { ChevronDown, Menu, ShoppingBag } from 'lucide-react';
import { useState } from 'react';
import { Outlet, useMatches, useNavigate, useRouterState } from '@tanstack/react-router';
import Link from '../../ui/Link.jsx';
import { linkTo, navLinkProps } from '../../../lib/routing.js';
import { useAuth } from '../../../features/auth/AuthContext.js';
import NotificationBell from '../../../features/notifications/NotificationBell.jsx';
import { useRentalCart } from '../../../features/rental/RentalCartContext.js';
import Wordmark from '../../brand/Wordmark.jsx';
import Dialog from '../../ui/Dialog.jsx';
import DropdownMenu from '../../ui/DropdownMenu.jsx';
import IconButton from '../../ui/IconButton.jsx';
import CustomerFooter from './CustomerFooter.jsx';
import { useDocumentTitle } from '../../../lib/documentTitle.js';

/** Primary destinations — existing routes only. Vendors see their portal instead of Ask. */
function primaryNav(user) {
  const items = [
    { to: '/equipment', label: 'Equipment' },
    { to: '/packages', label: 'Packages' },
  ];
  if (user?.role === 'vendor') items.push({ to: '/vendor', label: 'Vendor portal' });
  else items.push({ to: '/assistant', label: 'Ask RentFlow' });
  return items;
}

const ACCOUNT_LINKS = [
  { to: '/account/reservations', label: 'My reservations' },
  { to: '/account/notifications', label: 'Notifications' },
  { to: '/account/waitlist', label: 'Waitlist' },
  { to: '/account/support', label: 'Support' },
  { to: '/account', label: 'Profile' },
];

const navLinkClass = ({ isActive }) =>
  [
    'relative inline-flex h-16 items-center text-sm transition-colors duration-(--duration-fast)',
    'after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:transition-colors',
    isActive
      ? 'font-medium text-on-inverse after:bg-lime'
      : 'text-on-inverse-muted after:bg-transparent hover:text-on-inverse',
  ].join(' ');

/** Rental cart link with the actual item count (equipment + packages). */
function CartLink({ onNavigate }) {
  const { count } = useRentalCart();
  const label = count > 0 ? `Rental cart, ${count} item${count === 1 ? '' : 's'}` : 'Rental cart';
  return (
    <Link
      to="/rental"
      aria-label={label}
      title={label}
      onClick={onNavigate}
      {...navLinkProps(
        ({ isActive }) =>
          `relative inline-flex min-h-10 items-center gap-2 rounded-md px-2.5 text-sm transition-colors hover:bg-inverse-raised ${
            isActive ? 'text-on-inverse' : 'text-on-inverse-muted hover:text-on-inverse'
          }`,
      )}
    >
      <ShoppingBag aria-hidden="true" className="size-5" strokeWidth={1.75} />
      <span className="hidden lg:inline">Rental</span>
      {count > 0 && (
        <span
          data-testid="cart-count"
          className="min-w-5 rounded-xs bg-lime px-1 text-center text-xs leading-5 font-semibold text-carbon tabular-nums"
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
}

function useSignOut() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  return async () => {
    try {
      await logout();
    } finally {
      navigate({ to: '/', replace: true });
    }
  };
}

/** Desktop account control: menu when signed in, sign-in actions otherwise. */
function AccountControl() {
  const { status, user } = useAuth();
  const signOut = useSignOut();
  if (status === 'loading') return <span className="w-24" aria-hidden="true" />;
  if (status !== 'authenticated') {
    return (
      <div className="flex items-center gap-1">
        <Link
          to="/login"
          className="inline-flex min-h-10 items-center rounded-md px-3 text-sm text-on-inverse-muted hover:bg-inverse-raised hover:text-on-inverse"
        >
          Sign in
        </Link>
        <Link
          to="/register"
          className="inline-flex min-h-9 items-center rounded-md bg-lime px-3 text-sm font-medium text-carbon hover:bg-lime-hover"
        >
          Create account
        </Link>
      </div>
    );
  }
  const items =
    user.role === 'vendor'
      ? [
          { label: 'Vendor portal', to: '/vendor' },
          { label: 'Profile', to: '/vendor/account' },
        ]
      : ACCOUNT_LINKS.map((l) => ({ label: l.label, to: l.to }));
  items.push({ label: 'Sign out', onSelect: signOut });
  return (
    <DropdownMenu
      label={user.fullName}
      trigger={
        <>
          <span className="max-w-40 truncate">{user.fullName}</span>
          <ChevronDown aria-hidden="true" className="size-4" />
        </>
      }
      triggerClassName="inline-flex min-h-10 items-center gap-1.5 rounded-md px-3 text-sm text-on-inverse hover:bg-inverse-raised"
      items={items}
    />
  );
}

/** Phone navigation: a drawer with the same destinations as the desktop header. */
function MobileMenu() {
  const [open, setOpen] = useState(false);
  const { status, user } = useAuth();
  const signOut = useSignOut();
  const close = () => setOpen(false);
  const linkClass = ({ isActive }) =>
    `flex min-h-12 items-center border-b border-line text-base ${
      isActive ? 'font-semibold text-ink' : 'text-ink-soft hover:text-ink'
    }`;

  return (
    <>
      <IconButton
        icon={Menu}
        label="Open menu"
        aria-expanded={open}
        onClick={() => setOpen(true)}
        className="text-on-inverse-muted hover:bg-inverse-raised hover:text-on-inverse"
      />
      <Dialog open={open} onClose={close} title="Menu" placement="right">
        {/* Rendered only while open, so the links never duplicate the header's. */}
        {open && (
          <nav aria-label="Mobile">
            <ul>
              {primaryNav(user).map((item) => (
                <li key={item.to}>
                  <Link {...linkTo(item.to)} {...navLinkProps(linkClass)} onClick={close}>
                    {item.label}
                  </Link>
                </li>
              ))}
              <li>
                <Link to="/rental" {...navLinkProps(linkClass)} onClick={close}>
                  Rental cart
                </Link>
              </li>
            </ul>
            {status === 'authenticated' ? (
              <>
                <p className="mt-6 type-overline text-muted">{user.fullName}</p>
                <ul className="mt-1">
                  {(user.role === 'vendor'
                    ? [{ to: '/vendor/account', label: 'Profile' }]
                    : ACCOUNT_LINKS
                  ).map((item) => (
                    <li key={item.to}>
                      <Link
                        {...linkTo(item.to)}
                        {...navLinkProps(linkClass, { end: true })}
                        onClick={close}
                      >
                        {item.label}
                      </Link>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="mt-4 min-h-10 text-sm font-medium text-ink underline underline-offset-4"
                  onClick={() => {
                    close();
                    signOut();
                  }}
                >
                  Sign out
                </button>
              </>
            ) : status === 'unauthenticated' ? (
              <div className="mt-6 grid gap-2">
                <Link
                  to="/login"
                  onClick={close}
                  className="inline-flex min-h-12 items-center justify-center rounded-md border border-line-strong text-sm font-medium"
                >
                  Sign in
                </Link>
                <Link
                  to="/register"
                  onClick={close}
                  className="inline-flex min-h-12 items-center justify-center rounded-md bg-ink text-sm font-medium text-canvas"
                >
                  Create account
                </Link>
              </div>
            ) : null}
          </nav>
        )}
      </Dialog>
    </>
  );
}

/**
 * Customer portal frame (Phase 9B): carbon header with primary navigation,
 * cart, notifications and account; a phone drawer below `md`; the shared
 * footer. Pages render inside the storefront content width unless their
 * route sets `staticData: { fullBleed: true }` (the homepage).
 */
export default function CustomerShell() {
  useDocumentTitle();
  const busy = useRouterState({ select: (state) => state.status === 'pending' });
  const { user } = useAuth();
  const fullBleed = useMatches({
    select: (matches) => matches.some((m) => m.staticData?.fullBleed),
  });

  return (
    <div className="flex min-h-dvh flex-col bg-canvas">
      <a
        href="#main"
        className="sr-only z-50 bg-lime px-4 py-2 text-sm font-medium text-carbon focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <header data-surface="inverse" className="sticky top-0 z-30 bg-inverse">
        <div className="mx-auto flex h-16 max-w-storefront items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-10">
            <Link to="/" aria-label="rentflow home" className="shrink-0 rounded-xs">
              <Wordmark tone="inverse" className="text-[1.375rem]" />
            </Link>
            <nav aria-label="Primary" className="hidden gap-7 md:flex">
              {primaryNav(user).map((item) => (
                <Link key={item.to} {...linkTo(item.to)} {...navLinkProps(navLinkClass)}>
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <NotificationBell tone="inverse" />
            {user?.role !== 'vendor' && <CartLink />}
            <div className="hidden md:block">
              <AccountControl />
            </div>
            <div className="md:hidden">
              <MobileMenu />
            </div>
          </div>
        </div>
        {/* Route-loading rule */}
        <div
          aria-hidden="true"
          className={`h-0.5 bg-lime transition-opacity ${busy ? 'opacity-100' : 'opacity-0'}`}
        />
      </header>

      {/* min-height keeps the footer below the fold while a page loads, so it is not
          pushed down when the content arrives (measured CLS 0.6+ on slow connections). */}
      <main
        id="main"
        tabIndex={-1}
        className={
          fullBleed
            ? 'min-h-[calc(100dvh-4rem)] flex-1 outline-none'
            : 'mx-auto min-h-[calc(100dvh-4rem)] w-full max-w-storefront flex-1 px-4 outline-none sm:px-6 lg:px-8'
        }
      >
        <Outlet />
      </main>

      <CustomerFooter />
    </div>
  );
}
