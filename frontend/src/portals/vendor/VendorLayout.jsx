import { NavLink, Outlet, useLocation } from 'react-router';

const tabClass = (active) =>
  [
    '-mb-px shrink-0 border-b-2 pb-3 text-sm',
    active ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink',
  ].join(' ');

const TABS = [
  { to: '/vendor', label: 'Dashboard', end: true },
  { to: '/vendor/reservations', label: 'Reservations' },
  { to: '/vendor/maintenance', label: 'Maintenance' },
  { to: '/vendor/automation', label: 'Automation' },
  { to: '/vendor/support', label: 'Support' },
  { to: '/vendor/analytics', label: 'Analytics' },
  { to: '/vendor/calendar', label: 'Calendar' },
  // Unit pages live under /vendor/units but belong to the Inventory section.
  { to: '/vendor/inventory', label: 'Inventory', alsoActive: '/vendor/units' },
  { to: '/vendor/packages', label: 'Packages' },
  { to: '/vendor/categories', label: 'Categories' },
  { to: '/vendor/overview', label: 'Stock summary' },
  { to: '/vendor/settings', label: 'Settings' },
  { to: '/vendor/account', label: 'Profile' },
];

/** Layout for the business staff portal. */
export default function VendorLayout() {
  const { pathname } = useLocation();

  return (
    <div className="pt-8">
      <p className="text-sm font-medium text-accent">Vendor portal</p>
      <nav
        aria-label="Vendor portal"
        className="mt-4 flex gap-6 overflow-x-auto overflow-y-hidden border-b border-line"
      >
        {TABS.map((tab) => (
          <NavLink
            key={tab.to}
            to={tab.to}
            end={tab.end}
            className={({ isActive }) =>
              tabClass(isActive || (tab.alsoActive && pathname.startsWith(tab.alsoActive)))
            }
          >
            {tab.label}
          </NavLink>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}
