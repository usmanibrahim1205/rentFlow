import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext.js';
import { NOTIFICATIONS_CHANGED, notificationsApi } from './notifications.api.js';

const POLL_MS = 30_000;

/**
 * Bell with the unread count. Polls every 30 s while the tab is visible
 * (no WebSockets needed for a count), and refreshes on navigation.
 */
export default function NotificationBell() {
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

  if (!signedIn) return null;
  const to = user.role === 'vendor' ? '/vendor/notifications' : '/account/notifications';
  const label = unread > 0 ? `Notifications, ${unread} unread` : 'Notifications';
  return (
    <Link
      to={to}
      aria-label={label}
      title={label}
      className="relative inline-flex size-9 items-center justify-center rounded-md text-ink-soft hover:bg-paper hover:text-ink"
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        className="size-5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
      >
        <path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8" strokeLinejoin="round" />
        <path d="M10.3 20a1.9 1.9 0 0 0 3.4 0" strokeLinecap="round" />
      </svg>
      {unread > 0 && (
        <span
          data-testid="unread-count"
          className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-accent px-1 text-center text-[10px] leading-4 font-semibold text-paper"
        >
          {unread > 99 ? '99+' : unread}
        </span>
      )}
    </Link>
  );
}
