import { Bell } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import { useAuth } from '../auth/AuthContext.js';
import { NOTIFICATIONS_CHANGED, notificationsApi } from './notifications.api.js';

const POLL_MS = 30_000;

/**
 * Bell with the unread count. Polls every 30 s while the tab is visible
 * (no WebSockets needed for a count), and refreshes on navigation.
 */
export default function NotificationBell({ tone = 'default', showForGuests = false }) {
  const { status, user } = useAuth();
  const location = useLocation();
  const [unread, setUnread] = useState(0);
  const signedIn = status === 'authenticated';

  useEffect(() => {
    if (!signedIn) return undefined;
    const controller = new AbortController();
    const load = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      notificationsApi
        .unreadCount({ signal: controller.signal })
        .then((r) => setUnread(r.unread))
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, POLL_MS);
    window.addEventListener(NOTIFICATIONS_CHANGED, load);
    return () => {
      controller.abort();
      clearInterval(timer);
      window.removeEventListener(NOTIFICATIONS_CHANGED, load);
    };
  }, [signedIn, location.pathname]);

  if (!signedIn && !showForGuests) return null;
  const to = user?.role === 'vendor' ? '/vendor/notifications' : '/account/notifications';
  const hasUnread = signedIn && unread > 0;
  const label = hasUnread ? `Notifications, ${unread} unread` : 'Notifications';
  return (
    <Link
      {...linkTo(to)}
      aria-label={label}
      title={label}
      className={`relative inline-flex size-10 items-center justify-center ${showForGuests ? 'rounded-full' : 'rounded-md'} ${
        tone === 'inverse'
          ? 'text-on-inverse-muted hover:bg-inverse-raised hover:text-on-inverse'
          : 'text-ink-soft hover:bg-hover hover:text-ink'
      }`}
    >
      <Bell aria-hidden="true" className="size-5" strokeWidth={1.75} />
      {hasUnread && (
        // Brand count: lime/carbon 14:1 (storefront), forest/ivory 11.5:1 (vendor); the count is also in the label.
        <span
          data-testid="unread-count"
          className={`absolute top-0.5 right-0.5 min-w-4 rounded-xs bg-brand px-1 text-center text-[10px] leading-4 font-semibold text-on-brand tabular-nums ring-2 ${tone === 'inverse' ? 'ring-inverse' : 'ring-surface'}`}
        >
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
