import { Bell, CalendarRange, Hourglass, LifeBuoy, UserRound } from 'lucide-react';
import { Outlet } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo, navLinkProps } from '../../lib/routing.js';
import { useAuth } from '../auth/AuthContext.js';

// Existing destinations only. "My rentals" is the reservation history.
const LINKS = [
  { to: '/account/reservations', label: 'My rentals', icon: CalendarRange },
  { to: '/account/notifications', label: 'Notifications', icon: Bell },
  { to: '/account/waitlist', label: 'Waitlist', icon: Hourglass },
  { to: '/account/support', label: 'Support', icon: LifeBuoy },
  { to: '/account', label: 'Profile', icon: UserRound, end: true },
];

const linkClass = ({ isActive }) =>
  [
    'flex min-h-10 shrink-0 items-center gap-2.5 text-sm whitespace-nowrap transition-colors',
    // Phones/tablets: underline tabs that scroll inside the nav, never the page.
    'border-b-2 px-1 lg:border-b-0 lg:border-l-2 lg:px-3',
    isActive
      ? 'border-ink font-medium text-ink'
      : 'border-transparent text-ink-soft hover:border-line-strong hover:text-ink',
  ].join(' ');

/**
 * Signed-in customer area (Phase 9C), inside the customer shell: a light
 * account navigation beside (desktop) or above (phones) the page content.
 * Not a dark admin sidebar, and no second header.
 */
export default function AccountLayout() {
  const { user } = useAuth();
  return (
    <div className="grid gap-6 pt-6 pb-4 sm:pt-10 lg:grid-cols-[12.5rem_minmax(0,1fr)] lg:gap-14">
      <div className="min-w-0 lg:sticky lg:top-24 lg:self-start">
        <div className="hidden lg:block">
          <p className="type-overline text-muted">Your account</p>
          <p className="mt-1 truncate font-medium" title={user?.email}>
            {user?.fullName}
          </p>
        </div>
        <nav aria-label="Account" className="lg:mt-5">
          <ul className="-mx-4 flex gap-4 overflow-x-auto border-b border-line px-4 sm:-mx-6 sm:px-6 lg:mx-0 lg:flex-col lg:gap-0.5 lg:overflow-visible lg:border-b-0 lg:px-0">
            {LINKS.map(({ to, label, icon: Icon, end }) => (
              <li key={to}>
                <Link {...linkTo(to)} {...navLinkProps(linkClass, { end })}>
                  <Icon aria-hidden="true" className="hidden size-4 text-muted lg:block" />
                  {label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </div>
      <div className="min-w-0">
        <Outlet />
      </div>
    </div>
  );
}
