import { Link, NavLink, Outlet, ScrollRestoration, useNavigation } from 'react-router';
import { useAuth } from '../../features/auth/AuthContext.js';
import ApiStatus from '../status/ApiStatus.jsx';
import NotificationBell from '../../features/notifications/NotificationBell.jsx';
import AccountMenu from './AccountMenu.jsx';

function navClass({ isActive }) {
  return [
    'border-b-2 py-5 text-sm whitespace-nowrap transition-colors',
    isActive ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink',
  ].join(' ');
}

export default function AppShell() {
  const navigation = useNavigation();
  const isNavigating = navigation.state !== 'idle';
  const { status, user } = useAuth();

  const navItems = [{ to: '/equipment', label: 'Rentals' }];
  if (user?.role === 'vendor') {
    navItems.push({ to: '/vendor', label: 'Vendor portal', shortLabel: 'Portal' });
  } else {
    // Hidden on phones to keep the header on one line; the catalogue links to packages too.
    navItems.push({ to: '/packages', label: 'Packages', desktopOnly: true });
    navItems.push({ to: '/assistant', label: 'Ask RentFlow', shortLabel: 'Ask' });
  }

  return (
    <div className="flex min-h-dvh flex-col">
      {/* Thin progress rule while a lazily loaded route is fetched */}
      <div
        aria-hidden="true"
        className={`h-0.5 bg-ink transition-opacity ${isNavigating ? 'opacity-100' : 'opacity-0'}`}
      />

      <header className="border-b border-line bg-surface">
        {/* Interim (9A): wraps rather than overflowing on narrow phones; the 9B shell adds a menu. */}
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-3 px-4 sm:gap-x-6 sm:px-6">
          <div className="flex items-center gap-4 sm:gap-8">
            <Link
              to="/"
              className="py-4 font-display text-base font-semibold tracking-tight sm:text-lg"
            >
              RentFlow
            </Link>
            <nav aria-label="Primary" className="flex gap-3 sm:gap-6">
              {navItems.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  aria-label={item.label}
                  className={(state) =>
                    `${navClass(state)} ${item.desktopOnly ? 'hidden sm:block' : ''}`
                  }
                >
                  {item.shortLabel ? (
                    <>
                      <span className="sm:hidden">{item.shortLabel}</span>
                      <span className="hidden sm:inline">{item.label}</span>
                    </>
                  ) : (
                    item.label
                  )}
                </NavLink>
              ))}
            </nav>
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
            RentFlow · Equipment rental management
            {status === 'unauthenticated' && (
              <>
                {' · '}
                <Link
                  to="/vendor/login"
                  className="underline-offset-2 hover:text-ink hover:underline"
                >
                  Staff sign in
                </Link>
              </>
            )}
          </p>
          <ApiStatus />
        </div>
      </footer>

      <ScrollRestoration />
    </div>
  );
}
