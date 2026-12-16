import { Bell, BellOff, CheckCheck } from 'lucide-react';
import { useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams, linkTo } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import Button from '../../components/ui/Button.jsx';
import Card from '../../components/ui/Card.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { useResource } from '../../lib/useResource.js';
import AccountHeader from '../account/AccountHeader.jsx';
import NotificationCard from './NotificationCard.jsx';
import { notificationsApi, notifyNotificationsChanged } from './notifications.api.js';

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

  const onPageChange = (p) => setParams({ ...(unread && { unread }), page: String(p) });

  if (!inAccount)
    return (
      <VendorNotifications
        list={list}
        items={items}
        unread={unread}
        pathname={pathname}
        error={error}
        markRead={markRead}
        markAll={markAll}
        onPageChange={onPageChange}
      />
    );

  return (
    <div className="pb-4">
      <AccountHeader
        overline="Account"
        title="Notifications"
        description="Updates about your reservations, rentals, waitlist and support requests."
        actions={markAllButton}
      />
      <nav aria-label="Show" className="mt-4 mb-1 flex gap-1.5">
        {[
          ['All', pathname, !unread],
          ['Unread', `${pathname}?unread=true`, Boolean(unread)],
        ].map(([label, to, active]) => (
          <Link
            key={label}
            {...linkTo(to)}
            aria-current={active ? 'page' : undefined}
            className={`inline-flex min-h-9 items-center rounded-full px-3.5 text-[0.8125rem] font-semibold transition-colors ${
              active
                ? 'bg-sf-lime-soft text-forest'
                : 'text-ink-soft hover:bg-sf-hover hover:text-ink'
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
        <div aria-busy="true" className="mt-1 space-y-2.5">
          <p role="status" className="sr-only">
            Loading notifications…
          </p>
          {[0, 1, 2].map((n) => (
            <div key={n} className="flex gap-4 rounded-lg border border-line bg-surface p-4">
              <Skeleton className="size-9 shrink-0 rounded-md" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-4 w-3/4" />
              </div>
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            icon={unread ? BellOff : Bell}
            title={unread ? 'No unread notifications' : 'No notifications yet'}
          >
            Updates about your reservations and rentals appear here.
          </EmptyState>
        </div>
      ) : (
        <ul className="mt-1 space-y-2.5" aria-label="Notifications">
          {items.map((n) => (
            <NotificationCard key={n.id} notification={n} onMarkRead={markRead} />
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

/**
 * Vendor layout of the same list (Phase R5): workspace header, one Card with an
 * All / Unread strip, rows with an unread marker, and pagination in the footer.
 * Behaviour (reading, marking, paging) is the shared logic above.
 */
function VendorNotifications({
  list,
  items,
  unread,
  pathname,
  error,
  markRead,
  markAll,
  onPageChange,
}) {
  const unreadOnPage = items.filter((n) => !n.read).length;
  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Notifications"
        description="Shop alerts: new requests, overdue rentals, failed inspections, maintenance and delivery problems. Open one to go straight to the record."
        actions={
          <Button
            variant="secondary"
            icon={CheckCheck}
            onClick={markAll}
            className="min-h-9 flex-1 sm:flex-none"
          >
            Mark all as read
          </Button>
        }
      />
      <Card aria-labelledby="notifications-heading" className="overflow-hidden">
        <h2 id="notifications-heading" className="sr-only">
          Notifications
        </h2>
        <div className="flex flex-wrap items-end justify-between gap-x-4 border-b border-line px-4">
          <nav aria-label="Show" className="flex gap-5">
            {[
              ['All', pathname, !unread],
              ['Unread', `${pathname}?unread=true`, Boolean(unread)],
            ].map(([label, to, active]) => (
              <Link
                key={label}
                {...linkTo(to)}
                aria-current={active ? 'page' : undefined}
                className={`-mb-px inline-flex min-h-10 items-center border-b-2 text-sm transition-colors duration-(--duration-fast) ${
                  active
                    ? 'border-primary font-medium text-ink'
                    : 'border-transparent text-muted hover:border-line-strong hover:text-ink'
                }`}
              >
                {label}
              </Link>
            ))}
          </nav>
          {list.data && (
            <p className="py-2.5 text-[0.8125rem] text-muted tabular-nums" aria-live="polite">
              {unreadOnPage > 0 ? `${unreadOnPage} unread on this page` : 'All caught up'}
            </p>
          )}
        </div>
        {error && (
          <div className="px-4 pt-4">
            <ActionError error={error} />
          </div>
        )}
        {list.status === 'error' ? (
          <div className="p-4">
            <LoadError error={list.error} onRetry={list.reload} what="your notifications" />
          </div>
        ) : !list.data ? (
          <div aria-busy="true" className="divide-y divide-line">
            <p role="status" className="sr-only">
              Loading notifications…
            </p>
            {[0, 1, 2].map((n) => (
              <div key={n} className="space-y-2 px-4 py-4">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-4 w-3/4" />
              </div>
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-4">
            <EmptyState
              compact
              icon={BellOff}
              title={unread ? 'No unread notifications' : 'No notifications yet'}
            >
              Shop alerts appear here as reservations, returns and inspections happen.
            </EmptyState>
          </div>
        ) : (
          <ul className="space-y-2.5 bg-canvas/50 p-3 sm:p-4" aria-label="Notifications">
            {items.map((n) => (
              <NotificationCard key={n.id} notification={n} onMarkRead={markRead} />
            ))}
          </ul>
        )}
        {list.data && items.length > 0 && (
          <div className="border-t border-line px-4">
            <Pagination
              pagination={list.data.pagination}
              label="notifications"
              onPageChange={onPageChange}
            />
          </div>
        )}
      </Card>
    </div>
  );
}
