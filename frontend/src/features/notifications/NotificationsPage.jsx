import { useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams, linkTo } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import Button from '../../components/ui/Button.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import AccountHeader from '../account/AccountHeader.jsx';
import { notificationsApi, notifyNotificationsChanged } from './notifications.api.js';

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
function ago(value) {
  const minutes = Math.round((new Date(value) - Date.now()) / 60000);
  if (Math.abs(minutes) < 60) return relative.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return relative.format(hours, 'hour');
  return relative.format(Math.round(hours / 24), 'day');
}

/**
 * `/account/notifications` and `/vendor/notifications` — own notifications
 * only. Customers see it inside the account layout (Phase 9C); vendors keep
 * the shared page header inside VendorShell (9E). Reading and the header count stay in sync via
 * notifyNotificationsChanged().
 */
export default function NotificationsPage() {
  const [params, setParams] = useUrlSearchParams();
  const { pathname } = useLocation();
  const inAccount = !pathname.startsWith('/vendor');
  const page = params.get('page') ?? '1';
  const unread = params.get('unread') === 'true' ? 'true' : undefined;
  const list = useResource(
    (signal) => notificationsApi.list({ page, limit: 20, unread }, { signal }),
    `notifications:${page}:${unread}`,
  );
  const [error, setError] = useState(null);
  const [overrides, setOverrides] = useState({});
  const items = (list.data?.items ?? []).map((n) => overrides[n.id] ?? n);

  async function markRead(id) {
    setError(null);
    try {
      const { notification } = await notificationsApi.markRead(id);
      setOverrides((o) => ({ ...o, [id]: notification }));
      notifyNotificationsChanged();
    } catch (caught) {
      setError(caught);
    }
  }

  async function markAll() {
    setError(null);
    try {
      await notificationsApi.markAllRead();
      setOverrides({});
      list.reload();
      notifyNotificationsChanged();
    } catch (caught) {
      setError(caught);
    }
  }

  const markAllButton = (
    <Button variant="secondary" size="sm" onClick={markAll}>
      Mark all as read
    </Button>
  );

  return (
    <div className="pb-4">
      {inAccount ? (
        <AccountHeader
          overline="Account"
          title="Notifications"
          description="Updates about your reservations, rentals, waitlist and support requests."
          actions={markAllButton}
        />
      ) : (
        <PageHeader
          title="Notifications"
          meta={
            <span>
              Shop alerts: new requests, overdue rentals, failed inspections, maintenance and
              delivery problems. Open one to go straight to the record.
            </span>
          }
          actions={markAllButton}
        />
      )}
      <nav aria-label="Show" className="mt-4 flex gap-6 border-b border-line">
        {[
          ['All', pathname, !unread],
          ['Unread', `${pathname}?unread=true`, Boolean(unread)],
        ].map(([label, to, active]) => (
          <Link
            key={label}
            {...linkTo(to)}
            aria-current={active ? 'page' : undefined}
            className={`-mb-px inline-flex min-h-10 items-center border-b-2 text-sm ${
              active
                ? 'border-ink font-medium text-ink'
                : 'border-transparent text-muted hover:text-ink'
            }`}
          >
            {label}
          </Link>
        ))}
      </nav>
      <div className="mt-3">
        <ActionError error={error} />
      </div>
      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="your notifications" />
      ) : !list.data ? (
        <div aria-busy="true" className="divide-y divide-line">
          <p role="status" className="sr-only">
            Loading notifications…
          </p>
          {[0, 1, 2].map((n) => (
            <div key={n} className="space-y-2 py-4">
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="mt-6">
          <EmptyState title={unread ? 'No unread notifications' : 'No notifications yet'}>
            Updates about your reservations and rentals appear here.
          </EmptyState>
        </div>
      ) : (
        <ul className="divide-y divide-line border-b border-line" aria-label="Notifications">
          {items.map((n) => (
            <li key={n.id} className="flex items-start gap-3 py-4" data-testid="notification">
              <span
                aria-hidden="true"
                className={`mt-1.5 size-2 shrink-0 rounded-full ${n.read ? 'bg-transparent' : 'bg-ink'}`}
              />
              <div className="min-w-0 flex-1">
                <p
                  className={`text-sm break-words ${n.read ? 'text-ink-soft' : 'font-semibold text-ink'}`}
                >
                  {n.link ? (
                    <Link
                      {...linkTo(n.link)}
                      className="underline-offset-4 hover:underline"
                      onClick={() => !n.read && markRead(n.id)}
                    >
                      {n.title}
                    </Link>
                  ) : (
                    n.title
                  )}
                  {!n.read && <span className="sr-only"> (unread)</span>}
                </p>
                <p className="mt-0.5 text-sm break-words text-ink-soft">{n.message}</p>
                <p className="mt-1 text-xs text-muted tabular-nums">
                  <time dateTime={n.createdAt} title={formatDateTime(n.createdAt)}>
                    {ago(n.createdAt)}
                  </time>
                  <span aria-hidden="true"> · </span>
                  {formatDateTime(n.createdAt)}
                </p>
              </div>
              {!n.read && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="shrink-0"
                  onClick={() => markRead(n.id)}
                  aria-label={`Mark read: ${n.title}`}
                >
                  Mark read
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.data && (
        <Pagination
          pagination={list.data.pagination}
          label="notifications"
          onPageChange={(p) => setParams({ ...(unread && { unread }), page: String(p) })}
        />
      )}
    </div>
  );
}
