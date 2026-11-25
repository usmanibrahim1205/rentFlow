import { NavLink, Outlet } from 'react-router';

const tabClass = ({ isActive }) =>
  [
    '-mb-px shrink-0 border-b-2 pb-3 text-sm',
    isActive ? 'border-ink font-medium text-ink' : 'border-transparent text-muted hover:text-ink',
  ].join(' ');

/** Signed-in customer area: reservations and profile. */
export default function AccountLayout() {
  return (
    <div className="pt-8">
      <nav
        aria-label="Account"
        className="flex gap-6 overflow-x-auto overflow-y-hidden border-b border-line"
      >
        <NavLink to="/account/reservations" className={tabClass}>
          Reservations
        </NavLink>
        <NavLink to="/account/notifications" className={tabClass}>
          Notifications
        </NavLink>
        <NavLink to="/account/waitlist" className={tabClass}>
          Waitlist
        </NavLink>
        <NavLink to="/account/support" className={tabClass}>
          Support
        </NavLink>
        <NavLink to="/account" end className={tabClass}>
          Profile
        </NavLink>
      </nav>
      <Outlet />
    </div>
  );
}
