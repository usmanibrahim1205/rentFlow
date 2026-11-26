import { Link, NavLink, Outlet, ScrollRestoration, useNavigation } from 'react-router';
import { useAuth } from '../../features/auth/AuthContext.js';
import NotificationBell from '../../features/notifications/NotificationBell.jsx';
import Wordmark from '../brand/Wordmark.jsx';
import ApiStatus from '../status/ApiStatus.jsx';
import AccountMenu from './AccountMenu.jsx';

/**
 * INTERIM frame for /vendor/* (Phase 9B). It only separates the vendor
 * portal from the customer storefront header; the vendor shell itself
 * (sidebar, grouped navigation) is redesigned in Phase 9D.
 */
export default function VendorFrame() {
  const navigation = useNavigation();
  const { user } = useAuth();
  const isVendor = user?.role === 'vendor';

  return (
    <div className="flex min-h-dvh flex-col">
      <div
        aria-hidden="true"
        className={`h-0.5 bg-ink transition-opacity ${navigation.state !== 'idle' ? 'opacity-100' : 'opacity-0'}`}
      />
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 px-4 sm:px-6">
          <div className="flex items-center gap-6">
            <Link to={isVendor ? '/vendor' : '/'} aria-label="rentflow home" className="py-4">
              <Wordmark className="text-lg" />
            </Link>
            {isVendor && (
              <nav aria-label="Primary" className="flex gap-5">
                <NavLink
                  to="/vendor"
                  className="inline-flex min-h-10 items-center text-sm font-medium text-ink"
                >
                  Vendor portal
                </NavLink>
                <NavLink
                  to="/equipment"
                  className="inline-flex min-h-10 items-center text-sm text-muted hover:text-ink"
                >
                  Storefront
                </NavLink>
              </nav>
            )}
          </div>
          <div className="-mr-2 flex items-center gap-1 sm:mr-0 sm:gap-2">
            <NotificationBell />
            <AccountMenu />
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-4 sm:px-6">
        <Outlet />
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <p className="text-xs text-muted">
            rentflow · staff portal ·{' '}
            <Link to="/" className="underline-offset-2 hover:text-ink hover:underline">
              Customer storefront
            </Link>
          </p>
          <ApiStatus />
        </div>
      </footer>
      <ScrollRestoration />
    </div>
  );
}
