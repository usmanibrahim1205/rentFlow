import { Link, NavLink, Outlet, ScrollRestoration, useNavigation } from 'react-router';
import ApiStatus from '../status/ApiStatus.jsx';

const NAV_ITEMS = [
  { to: '/', label: 'Rentals', end: true },
  { to: '/vendor', label: 'Vendor portal' },
];

function navClass({ isActive }) {
  return [
    'border-b-2 py-5 text-sm transition-colors',
    isActive ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink',
  ].join(' ');
}

export default function AppShell() {
  const navigation = useNavigation();
  const isNavigating = navigation.state !== 'idle';

  return (
    <div className="flex min-h-dvh flex-col">
      {/* Thin progress rule while a lazily loaded route is fetched */}
      <div
        aria-hidden="true"
        className={`h-0.5 bg-accent transition-opacity ${isNavigating ? 'opacity-100' : 'opacity-0'}`}
      />

      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-6 px-6">
          <Link to="/" className="py-4 text-base font-semibold tracking-tight">
            RentFlow
          </Link>
          <nav aria-label="Primary" className="flex gap-6">
            {NAV_ITEMS.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end} className={navClass}>
                {item.label}
              </NavLink>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto w-full max-w-6xl flex-1 px-6">
        <Outlet />
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-6 py-4">
          <p className="text-xs text-muted">RentFlow · Equipment rental management</p>
          <ApiStatus />
        </div>
      </footer>

      <ScrollRestoration />
    </div>
  );
}
