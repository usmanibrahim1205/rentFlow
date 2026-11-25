import { Link } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
import {
  QUEUE_LABELS,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { operationsApi } from './operations.api.js';

const QUEUE_HINTS = {
  preparation: 'Confirmed bookings to get ready',
  pickup: 'Prepared and waiting for the customer',
  returns: 'Equipment out with customers',
  overdue: 'Past the expected return time',
  inspection: 'Returned units waiting for inspection',
  attention: 'Bookings at risk — decide what to do',
  settlement: 'Inspected — settle and complete',
};
const QUEUE_ORDER = [
  'overdue',
  'attention',
  'pickup',
  'preparation',
  'returns',
  'inspection',
  'settlement',
];
const URGENT = new Set(['overdue', 'attention']);

function Stat({ label, value, to, urgent }) {
  return (
    <div className="border-l border-line pl-4">
      <Link to={to} className="block hover:text-accent-strong">
        <dt className="text-xs text-muted">{label}</dt>
        <dd
          className={`mt-1 text-2xl font-semibold tabular-nums ${urgent && value ? 'text-danger' : ''}`}
        >
          {value}
        </dd>
      </Link>
    </div>
  );
}

function Queue({ name, count, items }) {
  return (
    <section className="border-t border-line pt-4" aria-labelledby={`queue-${name}`}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 id={`queue-${name}`} className="text-sm font-semibold">
          {QUEUE_LABELS[name]}{' '}
          <span
            className={`tabular-nums ${URGENT.has(name) && count ? 'text-danger' : 'text-muted'}`}
          >
            ({count})
          </span>
        </h2>
        {count > items.length && (
          <Link to={`/vendor/reservations?queue=${name}&status=all`} className="text-xs underline">
            View all
          </Link>
        )}
      </div>
      <p className="text-xs text-muted">{QUEUE_HINTS[name]}</p>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-muted">Nothing here.</p>
      ) : (
        <ul className="mt-2 divide-y divide-line text-sm">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div>
                <Link
                  to={`/vendor/reservations/${item.id}`}
                  className="font-mono font-medium underline-offset-4 hover:underline"
                >
                  {item.reference}
                </Link>{' '}
                <span className="text-ink-soft">{item.customerName}</span>
                {item.openFlags.length > 0 && (
                  <p className="text-xs text-danger">{item.openFlags[0]}</p>
                )}
              </div>
              <div className="flex items-center gap-2 text-xs text-muted">
                <span>
                  {['returns', 'overdue'].includes(name)
                    ? `Due ${formatDateTime(item.endAt)}`
                    : name === 'inspection'
                      ? `${item.unitsToInspect} to inspect`
                      : formatDateTime(item.startAt)}
                </span>
                <StatusBadge tone={RESERVATION_STATUS_TONES[item.status]}>
                  {RESERVATION_STATUS_LABELS[item.status]}
                </StatusBadge>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** `/vendor` — operational dashboard: what needs doing now, computed from live data. */
export default function VendorDashboardPage() {
  const dashboard = useResource((signal) => operationsApi.dashboard({ signal }), 'dashboard');

  return (
    <section className="py-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-3xl font-semibold tracking-tight">Today’s operations</h1>
        <div className="flex gap-2">
          <Link to="/vendor/reservations" className={buttonStyles.secondary}>
            Reservations
          </Link>
          <Link to="/vendor/inventory" className={buttonStyles.secondary}>
            Inventory
          </Link>
        </div>
      </div>
      {dashboard.status === 'error' ? (
        <div className="mt-6">
          <LoadError error={dashboard.error} onRetry={dashboard.reload} what="the dashboard" />
        </div>
      ) : !dashboard.data ? (
        <LoadingState label="Loading dashboard" />
      ) : (
        <>
          <dl className="mt-8 grid grid-cols-2 gap-6 sm:grid-cols-3 lg:grid-cols-6">
            <Stat
              label="Awaiting confirmation"
              value={dashboard.data.counts.pending}
              to="/vendor/reservations?status=pending_confirmation"
            />
            <Stat
              label="Pickups today"
              value={dashboard.data.counts.pickupsToday}
              to="/vendor/reservations?queue=preparation&status=all"
            />
            <Stat
              label="Returns due today"
              value={dashboard.data.counts.returnsDueToday}
              to="/vendor/reservations?queue=returns&status=all"
            />
            <Stat
              label="Overdue"
              value={dashboard.data.counts.overdue}
              to="/vendor/reservations?queue=overdue&status=all"
              urgent
            />
            <Stat
              label="Open maintenance"
              value={dashboard.data.counts.maintenance}
              to="/vendor/maintenance"
            />
            <Stat
              label="Closed with balance owed"
              value={dashboard.data.counts.outstandingBalances}
              to="/vendor/reservations?status=completed"
            />
          </dl>
          <section aria-labelledby="automation-heading" className="mt-8">
            <h2 id="automation-heading" className="text-sm font-semibold">
              Automation
            </h2>
            <dl className="mt-3 grid grid-cols-2 gap-6 sm:grid-cols-4">
              <Stat
                label="Failed notifications"
                value={dashboard.data.counts.failedNotifications ?? 0}
                to="/vendor/automation?tab=delivery&status=attention"
                urgent
              />
              <Stat
                label="Missed pickups"
                value={dashboard.data.counts.missedPickups ?? 0}
                to="/vendor/automation?tab=missed"
                urgent
              />
              <Stat
                label="High-priority maintenance reviews"
                value={dashboard.data.counts.highPriorityMaintenanceReviews ?? 0}
                to="/vendor/maintenance?tab=health&classification=high_priority_review"
                urgent
              />
              <Stat
                label="Open support requests"
                value={dashboard.data.counts.openSupportIssues ?? 0}
                to="/vendor/support"
                urgent
              />
              <Stat
                label="Active waitlist"
                value={dashboard.data.counts.activeWaitlist ?? 0}
                to="/vendor/automation?tab=waitlist"
              />
              <Stat
                label="Automation errors"
                value={dashboard.data.counts.automationFailures ?? 0}
                to="/vendor/automation"
                urgent
              />
            </dl>
          </section>
          <div className="mt-10 grid gap-8 lg:grid-cols-2">
            {QUEUE_ORDER.map((name) => (
              <Queue
                key={name}
                name={name}
                count={dashboard.data.counts[name]}
                items={dashboard.data.queues[name]}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
