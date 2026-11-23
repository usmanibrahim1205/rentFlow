import { NavLink, Outlet, useLocation } from 'react-router';

const tabClass = (active) =>
  [
    '-mb-px shrink-0 border-b-2 pb-3 text-sm',
    active ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink',
  ].join(' ');

/** Layout for the business staff portal. Sections are added to the sub-navigation as they are built. */
export default function VendorLayout() {
  const { pathname } = useLocation();
  // Unit pages live under /vendor/units but belong to the Inventory section.
  const inUnits = pathname.startsWith('/vendor/units');

  return (
    <div className="pt-8">
      <p className="text-sm font-medium text-accent">Vendor portal</p>
      <nav
        aria-label="Vendor portal"
        className="mt-4 flex gap-6 overflow-x-auto overflow-y-hidden border-b border-line"
      >
        <NavLink to="/vendor" end className={({ isActive }) => tabClass(isActive)}>
          Overview
        </NavLink>
        <NavLink to="/vendor/inventory" className={({ isActive }) => tabClass(isActive || inUnits)}>
          Inventory
        </NavLink>
        <NavLink to="/vendor/categories" className={({ isActive }) => tabClass(isActive)}>
          Categories
        </NavLink>
        <NavLink to="/vendor/account" className={({ isActive }) => tabClass(isActive)}>
          Profile
        </NavLink>
      </nav>
      <Outlet />
    </div>
  );
}
