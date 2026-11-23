import { NavLink, Outlet } from 'react-router';

const tabClass = ({ isActive }) =>
  [
    '-mb-px border-b-2 pb-3 text-sm',
    isActive ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink',
  ].join(' ');

/** Layout for the business staff portal. Sections are added to the sub-navigation as they are built. */
export default function VendorLayout() {
  return (
    <div className="pt-10">
      <p className="text-sm font-medium text-accent">Vendor portal</p>
      <nav aria-label="Vendor portal" className="mt-4 flex gap-6 border-b border-line">
        <NavLink to="/vendor" end className={tabClass}>
          Overview
        </NavLink>
        <NavLink to="/vendor/account" className={tabClass}>
          Profile
        </NavLink>
      </nav>
      <Outlet />
    </div>
  );
}
