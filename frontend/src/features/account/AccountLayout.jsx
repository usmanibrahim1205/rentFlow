import {
  Bell,
  BellRing,
  CalendarRange,
  ChevronDown,
  Heart,
  LifeBuoy,
  MessageCircle,
  Star,
  UserRound,
} from 'lucide-react';
import { Outlet, useMatchRoute } from '@tanstack/react-router';
import DropdownMenu from '../../components/ui/DropdownMenu.jsx';
import Link from '../../components/ui/Link.jsx';
import { linkTo, navLinkProps } from '../../lib/routing.js';
import { STICKY_PANEL_CLASS, useStickyPanel } from '../../lib/useStickyPanel.js';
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
const linkClass = ({ isActive }) =>
  [
    'flex min-h-10 shrink-0 items-center gap-2.5 rounded-full px-3.5 text-sm whitespace-nowrap transition-colors lg:w-full',
    isActive
      ? 'bg-sf-sidebar font-semibold text-forest'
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
  const matchRoute = useMatchRoute();
  const groups = GROUPS.map((group) =>
    group.map(({ badge, ...item }) => ({
      ...item,
      active: Boolean(matchRoute({ to: item.to, fuzzy: !item.end })),
      badge: badge === 'messages' && unread.messages > 0 && (
        <span className="ml-auto min-w-5 rounded-full bg-forest px-1.5 text-center text-[11px] leading-5 font-semibold text-ivory tabular-nums">
          {unread.messages > 99 ? '99+' : unread.messages}
          <span className="sr-only"> unread</span>
        </span>
      ),
    })),
  );
  const items = groups.flat();
  const current = items.find((item) => item.active);
  const CurrentIcon = current?.icon ?? UserRound;
  const inbox = current?.to === '/account/messages';
  const panelRef = useStickyPanel(!inbox);
  return (
    <div
      data-workspace="customer"
      className={
        inbox
          ? 'flex min-h-0 flex-1 flex-col'
          : 'grid gap-5 pt-3 pb-4 sm:gap-6 sm:pt-8 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-10 lg:pt-10'
      }
    >
      <div
        className={
          inbox
            ? 'relative z-20 shrink-0 border-b border-line bg-surface px-4 py-2 sm:px-6'
            : 'lg:hidden'
        }
      >
        <DropdownMenu
          label="Account sections"
          align="start"
          triggerClassName="inline-flex min-h-10 items-center gap-2 rounded-lg bg-sf-sidebar px-3 text-sm font-semibold text-forest hover:bg-sf-tint"
          trigger={
            <>
              <CurrentIcon aria-hidden="true" className="size-4" />
              {current?.label ?? 'Your account'}
              {current?.badge}
              <ChevronDown aria-hidden="true" className="size-4 opacity-70" />
            </>
          }
          items={items}
        />
      </div>
      {!inbox && (
        <div
          ref={panelRef}
          className={`hidden min-w-0 lg:block ${STICKY_PANEL_CLASS}`}
        >
          <div className="rounded-2xl border border-line bg-surface p-4 shadow-card lg:p-5">
            <div className="hidden lg:block">
              <p className="type-overline text-muted">Your account</p>
              <p className="mt-1 truncate font-medium" title={user?.email}>
                {user?.fullName}
              </p>
            </div>
            <nav aria-label="Account" className="lg:mt-5">
              <div className="flex flex-col gap-5">
                {groups.map((group, index) => (
                  <ul
                    key={index}
                    className="flex shrink-0 gap-2 lg:flex-col lg:gap-0.5 lg:border-t lg:border-line lg:pt-5 lg:first:border-t-0 lg:first:pt-0"
                  >
                    {group.map(({ to, label, icon: Icon, end, badge }) => (
                      <li key={to} className="lg:w-full">
                        <Link {...linkTo(to)} {...navLinkProps(linkClass, { end })}>
                          <Icon
                            aria-hidden="true"
                            className="size-4 shrink-0 text-current opacity-70"
                          />
                          {label}
                          {badge}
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
      )}
      <div className={inbox ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'min-w-0'}>
        <Outlet />
      </div>
    </div>
  );
}
