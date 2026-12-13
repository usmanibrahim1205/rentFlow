import {
  Bell,
  BellRing,
  CalendarRange,
  Heart,
  LifeBuoy,
  MessageCircle,
  Star,
  UserRound,
} from 'lucide-react';
import { Outlet } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo, navLinkProps } from '../../lib/routing.js';
import { useAuth } from '../auth/AuthContext.js';
import { useUnreadMessages } from '../messaging/useMessaging.js';
import AccountFloHelp from './AccountFloHelp.jsx';

// Existing destinations only, grouped to read like the approved navigation
// (rentals/wishlist first, communication in the middle, profile last) —
// no "Dashboard" entry: My rentals is the account's landing page.
const GROUPS = [
  [
    { to: '/account/reservations', label: 'My rentals', icon: CalendarRange },
    { to: '/account/wishlist', label: 'Wishlist', icon: Heart },
  ],
  [
    { to: '/account/messages', label: 'Messages', icon: MessageCircle, badge: 'messages' },
    { to: '/account/reviews', label: 'Reviews', icon: Star },
    { to: '/account/notifications', label: 'Notifications', icon: Bell },
    { to: '/account/waitlist', label: 'Availability alerts', icon: BellRing },
    { to: '/account/support', label: 'Support', icon: LifeBuoy },
  ],
  [{ to: '/account', label: 'Profile', icon: UserRound, end: true }],
];
const LINKS = GROUPS.flat();

const linkClass = ({ isActive }) =>
  [
    'flex min-h-10 shrink-0 items-center gap-2.5 rounded-full px-3.5 text-sm whitespace-nowrap transition-colors lg:w-full',
    isActive
      ? 'bg-sf-lime-soft font-semibold text-forest'
      : 'text-ink-soft hover:bg-sf-hover hover:text-ink',
  ].join(' ');

/**
 * Signed-in customer area: a light account navigation beside (desktop) or
 * above (phones) the page content. Not a dark admin sidebar, and no second
 * header.
 */
export default function AccountLayout() {
  const { user } = useAuth();
  const unread = useUnreadMessages('customer');
  return (
    <div
      data-workspace="customer"
      className="grid gap-5 pt-3 pb-4 sm:gap-6 sm:pt-8 lg:pt-10 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-10"
    >
      <div className="min-w-0 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-8rem)] lg:self-start lg:overflow-y-auto lg:overscroll-contain rf-scrollbar-hidden">
        <div className="rounded-2xl border border-line bg-surface p-4 shadow-card lg:p-5">
          <div className="hidden lg:block">
            <p className="type-overline text-muted">Your account</p>
            <p className="mt-1 truncate font-medium" title={user?.email}>
              {user?.fullName}
            </p>
          </div>
          <nav aria-label="Account" className="lg:mt-5">
            <div className="-mx-4 flex snap-x gap-2 overflow-x-auto overscroll-x-contain px-4 [scrollbar-width:none] sm:-mx-6 sm:px-6 lg:mx-0 lg:flex-col lg:gap-5 lg:overflow-visible lg:px-0">
              {GROUPS.map((group, index) => (
                <ul
                  key={index}
                  className="flex shrink-0 gap-2 lg:flex-col lg:gap-0.5 lg:border-t lg:border-line lg:pt-5 lg:first:border-t-0 lg:first:pt-0"
                >
                  {group.map(({ to, label, icon: Icon, end, badge }) => (
                    <li key={to} className="lg:w-full">
                      <Link {...linkTo(to)} {...navLinkProps(linkClass, { end })}>
                        <Icon aria-hidden="true" className="size-4 shrink-0 text-current opacity-70" />
                        {label}
                        {badge === 'messages' && unread.messages > 0 && (
                          <span className="ml-auto min-w-5 rounded-full bg-brand px-1.5 text-center text-[11px] leading-5 font-semibold text-on-brand tabular-nums">
                            {unread.messages > 99 ? '99+' : unread.messages}
                            <span className="sr-only"> unread</span>
                          </span>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              ))}
            </div>
          </nav>
          <AccountFloHelp className="mt-6 hidden lg:block" />
        </div>
      </div>
      <div className="min-w-0">
        <Outlet />
      </div>
    </div>
  );
}
