import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { notificationsApi, notifyNotificationsChanged } from './notifications.api.js';

/** `/account/notifications` and `/vendor/notifications` — own notifications only. */
export default function NotificationsPage() {
  const [params, setParams] = useSearchParams();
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

  return (
    <div className="pb-12">
      <PageHeader
        title="Notifications"
        actions={
          <button type="button" className={buttonStyles.secondary} onClick={markAll}>
            Mark all as read
          </button>
        }
      />
      <div className="flex flex-wrap items-center gap-3 border-y border-line py-3">
        <select
          aria-label="Show"
          className={filterSelectStyles}
          value={unread ? 'unread' : 'all'}
          onChange={(e) => setParams(e.target.value === 'unread' ? { unread: 'true' } : {})}
        >
          <option value="all">All notifications</option>
          <option value="unread">Unread only</option>
        </select>
      </div>
      <div className="mt-3">
        <ActionError error={error} />
      </div>
      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="your notifications" />
      ) : !list.data ? (
        <LoadingState label="Loading notifications" />
      ) : items.length === 0 ? (
        <div className="mt-6">
          <EmptyState title={unread ? 'No unread notifications' : 'No notifications yet'}>
            Updates about your reservations and rentals appear here.
          </EmptyState>
        </div>
      ) : (
        <ul className="divide-y divide-line" aria-label="Notifications">
          {items.map((n) => (
            <li
              key={n.id}
              className={`flex flex-wrap items-start justify-between gap-3 py-4 ${n.read ? '' : 'border-l-2 border-accent pl-3'}`}
              data-testid="notification"
            >
              <div className="min-w-0 flex-1">
                <p className={`text-sm ${n.read ? 'text-ink-soft' : 'font-semibold'}`}>
                  {n.link ? (
                    <Link
                      to={n.link}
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
                <p className="mt-0.5 text-sm text-ink-soft">{n.message}</p>
                <p className="mt-1 text-xs text-muted">{formatDateTime(n.createdAt)}</p>
              </div>
              {!n.read && (
                <button
                  type="button"
                  className={buttonStyles.small}
                  onClick={() => markRead(n.id)}
                  aria-label={`Mark “${n.title}” as read`}
                >
                  Mark read
                </button>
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
