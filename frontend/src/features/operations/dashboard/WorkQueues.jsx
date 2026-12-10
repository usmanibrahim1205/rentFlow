import { BellOff, CircleAlert, CalendarX, ListOrdered, Zap } from 'lucide-react';
import Link from '../../../components/ui/Link.jsx';
import { linkTo } from '../../../lib/routing.js';
import Card, { CardHeader } from '../../../components/ui/Card.jsx';
import Metric from '../../../components/ui/Metric.jsx';
import StatusBadge from '../../../components/ui/StatusBadge.jsx';
import {
  QUEUE_LABELS,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../../lib/format.js';
import { formatDateTime } from '../../../lib/time.js';
import { queueHref } from './dashboardData.js';

const QUEUE_HINTS = {
  overdue: 'Past the expected return time',
  attention: 'Bookings at risk — decide what to do',
  preparation: 'Confirmed bookings to get ready',
  pickup: 'Prepared and waiting for the customer',
  returns: 'Equipment out with customers',
  inspection: 'Returned units waiting for inspection',
  settlement: 'Inspected — settle and complete',
};
const ORDER = [
  'overdue',
  'attention',
  'preparation',
  'pickup',
  'returns',
  'inspection',
  'settlement',
];

/** One work queue: header with count, a hint, and the first few reservations. */
function Queue({ name, count, items }) {
  return (
    <section aria-labelledby={`queue-${name}`} className="min-w-0 border-t border-line pt-3">
      <div className="flex items-baseline justify-between gap-3">
        <h3 id={`queue-${name}`} className="text-sm font-semibold text-ink">
          {QUEUE_LABELS[name]}{' '}
          <span className="font-normal text-muted tabular-nums">({count})</span>
        </h3>
        {count > 0 && (
          <Link
            {...linkTo(queueHref(name))}
            className="shrink-0 text-xs font-medium text-ink-soft underline-offset-2 hover:text-ink hover:underline"
          >
            {count > items.length ? 'View all' : 'Open'}
          </Link>
        )}
      </div>
      <p className="mt-0.5 text-xs text-muted">{QUEUE_HINTS[name]}</p>
      {items.length === 0 ? (
        <p className="mt-2 text-[0.8125rem] text-muted">Nothing here.</p>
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
 * Work queues and automation figures (kept from Phase 9D below the overview):
 * every lifecycle queue with its first reservations, and the automation
 * counts, so nothing the old dashboard showed is lost.
 */
export default function WorkQueues({ counts: c, queues }) {
  return (
    <Card aria-labelledby="queues-heading" className="p-5">
      <CardHeader
        id="queues-heading"
        title="Work queues"
        description="Every open reservation, grouped by its next step."
        actions={
          <Link
            to="/vendor/reservations"
            className="text-[0.8125rem] font-medium text-ink-soft underline-offset-2 hover:text-ink hover:underline"
          >
            All reservations
          </Link>
        }
      />
      <div className="mt-4 grid gap-x-8 gap-y-5 md:grid-cols-2 2xl:grid-cols-3">
        {ORDER.map((name) => (
          <Queue key={name} name={name} count={c[name]} items={queues[name] ?? []} />
        ))}
      </div>

      <section aria-labelledby="automation-heading" className="mt-6 border-t border-line pt-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h3 id="automation-heading" className="text-sm font-semibold text-ink">
            Automation
          </h3>
          <Link
            to="/vendor/analytics"
            className="text-xs text-muted underline-offset-2 hover:text-ink hover:underline"
          >
            Charges, payments and trends are in Analytics
          </Link>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Metric
            label="Failed notifications"
            icon={BellOff}
            value={c.failedNotifications ?? 0}
            to="/vendor/automation?tab=delivery&status=attention"
            tone={c.failedNotifications ? 'danger' : 'default'}
          />
          <Metric
            label="Missed pickups"
            icon={CalendarX}
            value={c.missedPickups ?? 0}
            to="/vendor/automation?tab=missed"
            tone={c.missedPickups ? 'warning' : 'default'}
          />
          <Metric
            label="Automation errors"
            icon={Zap}
            value={c.automationFailures ?? 0}
            to="/vendor/automation"
            tone={c.automationFailures ? 'danger' : 'default'}
          />
          <Metric
            label="Active waitlist"
            icon={ListOrdered}
            value={c.activeWaitlist ?? 0}
            to="/vendor/automation?tab=waitlist"
          />
        </dl>
      </section>
    </Card>
  );
}
