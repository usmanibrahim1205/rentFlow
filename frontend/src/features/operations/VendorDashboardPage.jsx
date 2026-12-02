import { ArrowRight, CircleAlert, CircleCheck } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Metric from '../../components/ui/Metric.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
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
const queueHref = (name) => `/vendor/reservations?queue=${name}&status=all`;

const today = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  timeZone: 'Asia/Karachi',
});

/** One work queue as a compact list (not a card). Every row links to the reservation. */
function Queue({ name, count, items }) {
  return (
    <section aria-labelledby={`queue-${name}`} className="min-w-0">
      <div className="flex items-baseline justify-between gap-3 border-b border-ink pb-2">
        <h3 id={`queue-${name}`} className="text-sm font-semibold">
          {QUEUE_LABELS[name]}{' '}
          <span className="font-normal text-muted tabular-nums">({count})</span>
        </h3>
        {count > items.length && (
          <Link
            {...linkTo(queueHref(name))}
            className="text-xs font-medium underline underline-offset-2"
          >
            View all
          </Link>
        )}
      </div>
      <p className="mt-1.5 text-xs text-muted">{QUEUE_HINTS[name]}</p>
      {items.length === 0 ? (
        <p className="mt-2 text-sm text-muted">Nothing here.</p>
      ) : (
        <ul className="mt-1 divide-y divide-line text-sm">
          {items.map((item) => (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2"
            >
              <div className="min-w-0">
                <Link
                  to={`/vendor/reservations/${item.id}`}
                  className="font-mono text-[0.8125rem] font-medium underline-offset-4 hover:underline"
                >
                  {item.reference}
                </Link>{' '}
                <span className="break-words text-ink-soft">{item.customerName}</span>
                {item.openFlags.length > 0 && (
                  <p className="mt-0.5 flex gap-1.5 text-xs text-danger-ink">
                    <CircleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
                    {item.openFlags[0]}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 text-xs text-muted tabular-nums">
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

/**
 * `/vendor` — the operational work queue (Phase 9D): a handful of key
 * figures, what needs attention (only non-zero signals), today's schedule,
 * then the remaining queues. All figures are the dashboard API's own counts;
 * no money totals (charges and cash collected are in Analytics).
 */
export default function VendorDashboardPage() {
  const dashboard = useResource((signal) => operationsApi.dashboard({ signal }), 'dashboard');
  const c = dashboard.data?.counts;

  // Requires attention: each signal is shown only when it is actually non-zero.
  const attention = c
    ? [
        [c.overdue, 'overdue rental(s)', queueHref('overdue')],
        [c.attention, 'reservation(s) at risk — unit unavailable', queueHref('attention')],
        [c.missedPickups ?? 0, 'missed pickup(s)', '/vendor/automation?tab=missed'],
        [
          c.failedNotifications ?? 0,
          'failed notification(s)',
          '/vendor/automation?tab=delivery&status=attention',
        ],
        [c.automationFailures ?? 0, 'automation error(s)', '/vendor/automation'],
        [
          c.highPriorityMaintenanceReviews ?? 0,
          'high-priority maintenance review(s)',
          '/vendor/maintenance?tab=health&classification=high_priority_review',
        ],
        [c.openSupportIssues ?? 0, 'open support request(s)', '/vendor/support'],
        [
          c.outstandingBalances,
          'closed rental(s) with a balance owed',
          '/vendor/reservations?status=completed',
        ],
      ].filter(([n]) => n > 0)
    : [];

  return (
    <div className="pt-6 sm:pt-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-muted">{today.format(new Date())}</p>
          <h1 className="mt-0.5 type-title">Today’s operations</h1>
        </div>
        <div className="flex gap-2">
          <Link to="/vendor/reservations" className={buttonClass('secondary', 'sm')}>
            Reservations
          </Link>
          <Link to="/vendor/calendar" className={buttonClass('secondary', 'sm')}>
            Calendar
          </Link>
        </div>
      </div>

      {dashboard.status === 'error' ? (
        <div className="mt-6">
          <LoadError error={dashboard.error} onRetry={dashboard.reload} what="the dashboard" />
        </div>
      ) : !dashboard.data ? (
        <div aria-busy="true" className="mt-8 grid grid-cols-2 gap-6 lg:grid-cols-6">
          <p role="status" className="sr-only">
            Loading dashboard…
          </p>
          {[0, 1, 2, 3, 4, 5].map((n) => (
            <Skeleton key={n} className="h-14 w-full" />
          ))}
        </div>
      ) : (
        <>
          <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-5 border-y border-line py-5 sm:grid-cols-3 xl:grid-cols-6">
            <Metric
              label="Awaiting confirmation"
              value={c.pending}
              to="/vendor/reservations?status=pending_confirmation"
              tone={c.pending > 0 ? 'warning' : 'default'}
            />
            <Metric label="Pickups today" value={c.pickupsToday} to={queueHref('preparation')} />
            <Metric label="Returns due today" value={c.returnsDueToday} to={queueHref('returns')} />
            <Metric
              label="Overdue"
              value={c.overdue}
              to={queueHref('overdue')}
              tone={c.overdue > 0 ? 'danger' : 'default'}
            />
            <Metric label="To inspect" value={c.inspection} to={queueHref('inspection')} />
            <Metric label="Open maintenance" value={c.maintenance} to="/vendor/maintenance" />
          </dl>

          <section aria-labelledby="attention-heading" className="mt-8">
            <h2 id="attention-heading" className="type-section">
              Requires attention
            </h2>
            {attention.length === 0 ? (
              <p className="mt-2 flex items-center gap-2 text-sm text-success-ink">
                <CircleCheck aria-hidden="true" className="size-4" />
                Nothing needs attention right now.
              </p>
            ) : (
              <ul className="mt-3 divide-y divide-line border-y border-line">
                {attention.map(([count, text, to]) => (
                  <li key={text}>
                    <Link
                      {...linkTo(to)}
                      className="group flex min-h-11 items-center gap-3 py-2 text-sm hover:bg-hover"
                    >
                      <CircleAlert aria-hidden="true" className="size-4 shrink-0 text-danger" />
                      <span className="min-w-0 flex-1">
                        <span className="font-semibold tabular-nums">{count}</span> {text}
                      </span>
                      <ArrowRight
                        aria-hidden="true"
                        className="size-4 shrink-0 text-muted group-hover:text-ink"
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="today-heading" className="mt-10">
            <h2 id="today-heading" className="type-section">
              Today’s schedule
            </h2>
            <div className="mt-4 grid gap-8 lg:grid-cols-2">
              {['pickup', 'returns'].map((name) => (
                <Queue key={name} name={name} count={c[name]} items={dashboard.data.queues[name]} />
              ))}
            </div>
          </section>

          <section aria-labelledby="queues-heading" className="mt-10">
            <h2 id="queues-heading" className="type-section">
              Work queues
            </h2>
            <div className="mt-4 grid gap-8 lg:grid-cols-2">
              {['overdue', 'attention', 'preparation', 'inspection', 'settlement'].map((name) => (
                <Queue key={name} name={name} count={c[name]} items={dashboard.data.queues[name]} />
              ))}
            </div>
          </section>

          <section aria-labelledby="automation-heading" className="mt-10">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 id="automation-heading" className="type-section">
                Automation
              </h2>
              <Link
                to="/vendor/analytics"
                className="text-xs text-muted underline underline-offset-2"
              >
                Charges, payments and trends are in Analytics
              </Link>
            </div>
            <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
              <Metric
                label="Failed notifications"
                value={c.failedNotifications ?? 0}
                to="/vendor/automation?tab=delivery&status=attention"
                tone={c.failedNotifications ? 'danger' : 'default'}
              />
              <Metric
                label="Missed pickups"
                value={c.missedPickups ?? 0}
                to="/vendor/automation?tab=missed"
                tone={c.missedPickups ? 'warning' : 'default'}
              />
              <Metric
                label="Automation errors"
                value={c.automationFailures ?? 0}
                to="/vendor/automation"
                tone={c.automationFailures ? 'danger' : 'default'}
              />
              <Metric
                label="Active waitlist"
                value={c.activeWaitlist ?? 0}
                to="/vendor/automation?tab=waitlist"
              />
            </dl>
          </section>
        </>
      )}
    </div>
  );
}
