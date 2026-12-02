import {
  BarChart3,
  Boxes,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  LayoutDashboard,
  LifeBuoy,
  Menu,
  Package,
  PackageOpen,
  Settings,
  Tags,
  Workflow,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import { Outlet, useLocation, useNavigate, useRouterState } from '@tanstack/react-router';
import Link from '../../ui/Link.jsx';
import { linkTo } from '../../../lib/routing.js';
import { useAuth } from '../../../features/auth/AuthContext.js';
import NotificationBell from '../../../features/notifications/NotificationBell.jsx';
import Wordmark from '../../brand/Wordmark.jsx';
import ApiStatus from '../../status/ApiStatus.jsx';
import Dialog from '../../ui/Dialog.jsx';
import DropdownMenu from '../../ui/DropdownMenu.jsx';
import IconButton from '../../ui/IconButton.jsx';

/**
 * Vendor navigation (Phase 9D) — existing routes only, grouped by job.
 * `also`: extra path prefixes that keep an item active (unit pages belong to Equipment).
 */
const VENDOR_NAV = [
  {
    group: 'Operations',
    items: [
      { to: '/vendor', label: 'Overview', icon: LayoutDashboard, end: true },
      { to: '/vendor/reservations', label: 'Reservations', icon: ClipboardList },
      { to: '/vendor/calendar', label: 'Calendar', icon: CalendarDays },
    ],
  },
  {
    group: 'Inventory',
    items: [
      { to: '/vendor/inventory', label: 'Equipment', icon: Package, also: ['/vendor/units'] },
      { to: '/vendor/categories', label: 'Categories', icon: Tags },
      { to: '/vendor/packages', label: 'Packages', icon: PackageOpen },
      { to: '/vendor/overview', label: 'Stock summary', icon: Boxes },
    ],
  },
  {
    group: 'Service',
    items: [
      { to: '/vendor/maintenance', label: 'Maintenance', icon: Wrench },
      { to: '/vendor/support', label: 'Support', icon: LifeBuoy },
    ],
  },
  {
    group: 'Insight',
    items: [
      { to: '/vendor/analytics', label: 'Analytics', icon: BarChart3 },
      { to: '/vendor/automation', label: 'Automation', icon: Workflow },
    ],
  },
  { group: 'System', items: [{ to: '/vendor/settings', label: 'Settings', icon: Settings }] },
];

// Top-bar-only destinations, for the page context line.
const EXTRA = [
  { to: '/vendor/notifications', label: 'Notifications', group: 'Account' },
  { to: '/vendor/account', label: 'Profile', group: 'Account' },
];

function isActive(item, pathname) {
  if (item.end) return pathname === item.to || pathname === `${item.to}/`;
  return [item.to, ...(item.also ?? [])].some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

/** Where am I: "Inventory / Equipment" for the top bar. */
function contextFor(pathname) {
  for (const { group, items } of VENDOR_NAV) {
    const item = items.find((i) => isActive(i, pathname));
    if (item) return { group, label: item.label };
  }
  const extra = EXTRA.find((e) => pathname.startsWith(e.to));
  return extra ? { group: extra.group, label: extra.label } : { group: 'Vendor', label: '' };
}

function NavList({ pathname, inverse, onNavigate }) {
  return (
    <div className="space-y-6">
      {VENDOR_NAV.map(({ group, items }) => (
        <div key={group}>
          <p
            className={`px-3 text-[0.6875rem] font-semibold tracking-[0.08em] uppercase ${
              inverse ? 'text-on-inverse-muted' : 'text-muted'
            }`}
          >
            {group}
          </p>
          <ul className="mt-1.5 space-y-0.5">
            {items.map((item) => {
              const active = isActive(item, pathname);
              const Icon = item.icon;
              return (
                <li key={item.to}>
                  {/* Link, not NavLink: NavLink would replace aria-current with its own
                      path match, losing nested sections such as unit pages under Equipment. */}
                  <Link
                    {...linkTo(item.to)}
                    onClick={onNavigate}
                    aria-current={active ? 'page' : undefined}
                    className={`relative flex min-h-9 items-center gap-2.5 rounded-sm px-3 text-sm transition-colors ${
                      inverse
                        ? active
                          ? 'bg-inverse-raised font-medium text-on-inverse'
                          : 'text-on-inverse-muted hover:bg-inverse-raised hover:text-on-inverse'
                        : active
                          ? 'bg-sunken font-medium text-ink'
                          : 'text-ink-soft hover:bg-hover hover:text-ink'
                    }`}
                  >
                    {active && (
                      <span
                        aria-hidden="true"
                        className={`absolute inset-y-1.5 left-0 w-0.5 ${inverse ? 'bg-lime' : 'bg-ink'}`}
                      />
                    )}
                    <Icon aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.75} />
                    {item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

function AccountMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;
  return (
    <DropdownMenu
      label={user.fullName}
      trigger={
        <>
          <span
            aria-hidden="true"
            className="flex size-7 items-center justify-center rounded-full bg-sunken text-xs font-semibold text-ink"
          >
            {user.fullName.slice(0, 1).toUpperCase()}
          </span>
          {/* sr-only on phones keeps the accessible name when only the initial shows */}
          <span className="sr-only sm:not-sr-only sm:max-w-36 sm:truncate">{user.fullName}</span>
          <ChevronDown aria-hidden="true" className="size-4 text-muted" />
        </>
      }
      triggerClassName="inline-flex min-h-10 items-center gap-2 rounded-md px-2 text-sm text-ink hover:bg-hover"
      items={[
        { label: 'Profile', to: '/vendor/account' },
        { label: 'Notifications', to: '/vendor/notifications' },
        { label: 'Customer storefront', to: '/' },
        {
          label: 'Sign out',
          onSelect: async () => {
            try {
              await logout();
            } finally {
              navigate({ to: '/', replace: true });
            }
          },
        },
      ]}
    />
  );
}

/**
 * Vendor workspace (Phase 9D): carbon sidebar with grouped navigation on
 * `lg+`, a compact top bar with page context, notifications and account, and
 * a navigation drawer below `lg`. The customer header/footer never render here.
 */
export default function VendorShell() {
  const { pathname } = useLocation();
  const busy = useRouterState({ select: (state) => state.status === 'pending' });
  const [drawer, setDrawer] = useState(false);
  const context = contextFor(pathname);

  return (
    <div className="min-h-dvh bg-canvas lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <a
        href="#vendor-main"
        className="sr-only z-50 bg-lime px-4 py-2 text-sm font-medium text-carbon focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>

      <aside
        data-surface="inverse"
        aria-label="Vendor workspace"
        className="hidden bg-inverse lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col"
      >
        <div className="px-6 pt-5 pb-6">
          <Link
            to="/vendor"
            aria-label="rentflow vendor portal"
            className="inline-block rounded-xs"
          >
            <Wordmark tone="inverse" className="text-xl" />
          </Link>
          <p className="mt-0.5 text-xs text-on-inverse-muted">Vendor portal</p>
        </div>
        <nav aria-label="Vendor portal" className="min-h-0 flex-1 overflow-y-auto px-3 pb-6">
          <NavList pathname={pathname} inverse />
        </nav>
        <div className="border-t border-line-inverse px-6 py-3 text-on-inverse-muted [&_*]:text-on-inverse-muted">
          <ApiStatus />
        </div>
      </aside>

      <div className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 border-b border-line bg-surface">
          <div className="flex h-14 items-center gap-3 px-4 sm:px-6 lg:px-8">
            <div className="lg:hidden">
              <IconButton
                icon={Menu}
                label="Open navigation"
                aria-expanded={drawer}
                onClick={() => setDrawer(true)}
              />
            </div>
            <Link to="/vendor" aria-label="rentflow vendor portal home" className="lg:hidden">
              <Wordmark className="text-lg" />
            </Link>
            <p className="hidden min-w-0 truncate text-sm sm:block">
              <span className="text-muted">{context.group}</span>
              {context.label && (
                <>
                  <span aria-hidden="true" className="px-1.5 text-line-strong">
                    /
                  </span>
                  <span className="font-medium text-ink">{context.label}</span>
                </>
              )}
            </p>
            <div className="ml-auto flex items-center gap-1">
              <NotificationBell />
              <AccountMenu />
            </div>
          </div>
          <div
            aria-hidden="true"
            className={`h-0.5 bg-ink transition-opacity ${busy ? 'opacity-100' : 'opacity-0'}`}
          />
        </header>

        <main
          id="vendor-main"
          tabIndex={-1}
          className="w-full min-w-0 flex-1 px-4 pb-12 outline-none sm:px-6 lg:px-8"
        >
          <div className="mx-auto w-full max-w-wide">
            <Outlet />
          </div>
        </main>
      </div>

      <Dialog
        open={drawer}
        onClose={() => setDrawer(false)}
        title="Vendor portal"
        placement="right"
      >
        {drawer && (
          <nav aria-label="Vendor navigation">
            <NavList pathname={pathname} onNavigate={() => setDrawer(false)} />
            <div className="mt-6 border-t border-line pt-4">
              <ApiStatus />
            </div>
          </nav>
        )}
      </Dialog>
    </div>
  );
}
