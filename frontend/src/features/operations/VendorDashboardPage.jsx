import {
  AlarmClock,
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Banknote,
  CalendarClock,
  CalendarDays,
  CircleAlert,
  CircleCheck,
  ClipboardCheck,
  Clock,
  Gauge,
  Info,
  PackageCheck,
  TriangleAlert,
  Truck,
  Undo2,
  Wrench,
} from 'lucide-react';
import { lazy, Suspense } from 'react';
import Link from '../../components/ui/Link.jsx';
import { linkTo, useUrlSearchParams } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import ActionRow from '../../components/ui/ActionRow.jsx';
import Card, { CardHeader, CountBadge } from '../../components/ui/Card.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import IconTile from '../../components/ui/IconTile.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import KpiCard from '../../components/ui/KpiCard.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import ProgressRing from '../../components/ui/ProgressRing.jsx';
import Sparkline from '../../components/ui/Sparkline.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import {
  formatPKR,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import { useAuth } from '../auth/AuthContext.js';
import { vendorAiApi } from '../vendor-ai/vendorAi.api.js';
import { vendorReservationsApi } from '../vendor-reservations/vendorReservations.api.js';
import {
  attentionItems,
  businessToday,
  DEFAULT_PERIOD,
  formatClock,
  formatLongDay,
  greeting,
  itemsSummary,
  PERIODS,
  periodOf,
  queueHref,
  revenueBuckets,
  scheduleFor,
} from './dashboard/dashboardData.js';
import { operationsApi } from './operations.api.js';
import ExtensionRequestQueue from './dashboard/ExtensionRequestQueue.jsx';
import DailyBriefingCard from '../business-assistant/DailyBriefingCard.jsx';
import WorkQueues from './dashboard/WorkQueues.jsx';

// Recharts is ~390 kB: load the revenue chart after the operational figures.
const RevenueChart = lazy(() => import('./dashboard/RevenueChart.jsx'));

const SCHEDULE_LIMIT = 100;
const number = new Intl.NumberFormat('en-PK');

// ---- header -------------------------------------------------------------------------

function DashboardHeader({ period, onPeriod, pending }) {
  const { user } = useAuth();
  const firstName = user?.fullName?.trim().split(/\s+/)[0];
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        <p className="text-sm text-muted">{formatLongDay()}</p>
        <h1 className="mt-1 text-[1.625rem] leading-8 font-semibold tracking-[-0.02em] text-ink sm:text-[1.75rem] sm:leading-9">
          {greeting()}
          {firstName ? `, ${firstName}` : ''}
        </h1>
        <p className="mt-1 text-sm text-ink-soft">
          Here’s what’s happening with your rental business today.
        </p>
      </div>
      <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
        <InlineSelect
          label="Reporting period for revenue and utilization"
          icon={CalendarDays}
          value={period}
          onChange={onPeriod}
          options={PERIODS}
          className="min-w-40 flex-1 sm:flex-none"
        />
        {pending > 0 ? (
          <Link
            {...linkTo('/vendor/reservations?payment=approval')}
            className={`${buttonClass('accent', 'md')} min-h-9 flex-1 sm:flex-none`}
          >
            <CalendarClock aria-hidden="true" />
            Review {pending} request{pending === 1 ? '' : 's'}
          </Link>
        ) : (
          <Link
            to="/vendor/calendar"
            className={`${buttonClass('secondary', 'md')} min-h-9 flex-1 sm:flex-none`}
          >
            <CalendarDays aria-hidden="true" />
            Open calendar
          </Link>
        )}
      </div>
    </header>
  );
}

// ---- KPI row --------------------------------------------------------------------------

function Comparison({ comparison, days }) {
  if (!comparison) return <span>No earlier period to compare</span>;
  if (comparison.percent === null || comparison.percent === undefined) {
    // The previous period had nothing, so growth is undefined — say so plainly.
    return <span>Nothing in the previous {days} days</span>;
  }
  const { percent } = comparison;
  if (percent === 0) return <span>Same as the previous {days} days</span>;
  const up = percent > 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1">
      <span
        className={`inline-flex items-center gap-0.5 font-medium tabular-nums ${
          up ? 'text-success-ink' : 'text-danger-ink'
        }`}
      >
        <Icon aria-hidden="true" className="size-3.5" strokeWidth={2} />
        <span className="sr-only">{up ? 'Up' : 'Down'}</span>
        {Math.abs(percent)}%
      </span>
      <span>vs previous {days} days</span>
    </span>
  );
}

function KpiRow({ counts, countsFailed, analytics, period }) {
  const o = analytics.data;
  const analyticsLoading = analytics.status === 'loading' && !o;
  const analyticsFailed = analytics.status === 'error';
  const revenue = o?.kpis.netChargesAssessed;
  const utilization = o?.utilization.total;
  const trend = o?.financial.trend.map((d) => d.chargesAssessed ?? 0);
  const up = (revenue?.comparison?.percent ?? 0) >= 0;
  const c = counts;

  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-4 xl:grid-cols-4">
      <KpiCard
        icon={Banknote}
        iconTone="lime"
        label="Net revenue"
        value={analyticsFailed ? '—' : formatPKR(revenue?.value ?? 0)}
        loading={analyticsLoading}
        to={`/vendor/analytics?tab=financial&preset=${period}`}
        testId="kpi-revenue"
        visual={<Sparkline values={trend} tone={up ? 'positive' : 'negative'} />}
      >
        {analyticsFailed ? (
          'Revenue is unavailable right now'
        ) : (
          <Comparison comparison={revenue?.comparison} days={o?.period.days} />
        )}
      </KpiCard>

      <KpiCard
        icon={PackageCheck}
        label="Active rentals"
        value={c ? c.returns : '—'}
        loading={!c && !countsFailed}
        to={queueHref('returns')}
        testId="kpi-active"
      >
        {countsFailed && 'Unavailable right now'}
        {c &&
          (c.returnsDueToday > 0
            ? `${c.returnsDueToday} due back today`
            : c.returns > 0
              ? 'None due back today'
              : 'No equipment out with customers')}
      </KpiCard>

      <KpiCard
        icon={CalendarClock}
        iconTone={c?.pending > 0 ? 'warning' : 'neutral'}
        label="Needs your approval"
        value={c ? c.pending : '—'}
        loading={!c && !countsFailed}
        to={
          c && (c.paymentHoldsEndingSoon > 0 || (c.pending === 0 && c.paymentsNeedingReview > 0))
            ? '/vendor/payments?view=review'
            : '/vendor/reservations?payment=approval'
        }
        testId="kpi-pending"
      >
        {countsFailed && 'Unavailable right now'}
        {c &&
          // A paid booking about to lose its hold is the most urgent thing here: it shows
          // even when ordinary approval requests are also waiting.
          (c.paymentHoldsEndingSoon > 0 ? (
            <span className="font-medium text-danger-ink">
              {c.paymentHoldsEndingSoon} payment hold{c.paymentHoldsEndingSoon === 1 ? '' : 's'}{' '}
              ending soon
            </span>
          ) : c.pending > 0 ? (
            <span className="font-medium text-warning-ink">Confirm before the hold expires</span>
          ) : c.paymentsNeedingReview > 0 ? (
            <span className="font-medium text-warning-ink">
              {c.paymentsNeedingReview} payment{c.paymentsNeedingReview === 1 ? '' : 's'} to review
            </span>
          ) : (c.awaitingPayment ?? 0) + (c.verifyingPayment ?? 0) > 0 ? (
            `${c.awaitingPayment + c.verifyingPayment} prepaid awaiting payment`
          ) : (
            'No requests waiting'
          ))}
      </KpiCard>

      <KpiCard
        icon={Gauge}
        label="Inventory utilization"
        value={
          analyticsFailed || utilization?.utilizationPercent == null
            ? '—'
            : `${utilization.utilizationPercent}%`
        }
        loading={analyticsLoading}
        to={`/vendor/analytics?tab=utilization&preset=${period}`}
        testId="kpi-utilization"
        visual={
          utilization?.utilizationPercent != null && (
            <ProgressRing value={utilization.utilizationPercent} />
          )
        }
      >
        {analyticsFailed
          ? 'Utilization is unavailable right now'
          : utilization?.availableServiceHours > 0
            ? `${number.format(utilization.checkedOutHours)} of ${number.format(
                utilization.availableServiceHours,
              )} service hours rented`
            : 'No units in service this period'}
      </KpiCard>
    </div>
  );
}

// ---- revenue performance ----------------------------------------------------------------

function RevenueCard({ analytics, period }) {
  const o = analytics.data;
  const buckets = o ? revenueBuckets(o.financial.trend) : [];
  const total = o?.kpis.netChargesAssessed.value ?? 0;
  const periodLabel = PERIODS.find((p) => p.value === period)?.label.toLowerCase();
  const grouping = buckets.length && o?.financial.trend.length > 31 ? 'week' : 'day';

  let body;
  if (analytics.status === 'error') {
    body = <LoadError error={analytics.error} onRetry={analytics.reload} what="revenue figures" />;
  } else if (!o) {
    body = <Skeleton className="h-56 w-full rounded-lg" />;
  } else if (buckets.every((b) => !b.value)) {
    body = (
      <EmptyState compact icon={Banknote} title="No charges posted in this period.">
        Revenue appears here as rentals are charged. Choose a longer period to see earlier activity.
      </EmptyState>
    );
  } else {
    body = (
      <>
        <div className="h-56 w-full min-w-0 animate-fade-in" aria-hidden="true">
          <Suspense fallback={<Skeleton className="h-56 w-full rounded-lg" />}>
            <RevenueChart data={buckets} />
          </Suspense>
        </div>
        <div className="sr-only">
          <table>
            <caption>Net charges per {grouping}</caption>
            <thead>
              <tr>
                <th scope="col">{grouping === 'week' ? 'Week' : 'Day'}</th>
                <th scope="col">Net charges</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((b) => (
                <tr key={b.key}>
                  <th scope="row">{b.tooltipLabel}</th>
                  <td>{formatPKR(b.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </>
    );
  }

  return (
    <Card aria-labelledby="revenue-heading" className="flex flex-col p-5">
      <CardHeader
        id="revenue-heading"
        title="Revenue performance"
        description={
          o
            ? `Net charges per ${grouping}, ${periodLabel} · ${formatPKR(total)} in total`
            : 'Net charges assessed over time'
        }
        actions={
          <Link
            {...linkTo(`/vendor/analytics?tab=financial&preset=${period}`)}
            className="inline-flex items-center gap-1 rounded-md text-[0.8125rem] font-medium text-ink-soft hover:text-ink"
          >
            Financials
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Link>
        }
      />
      <div className="mt-4 flex-1">{body}</div>
      {o && (
        <p className="mt-3 flex items-start gap-1.5 text-xs text-muted">
          <Info aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          Charges posted minus credits. Cash collected and deposits are in Analytics.
        </p>
      )}
    </Card>
  );
}

// ---- today's operations --------------------------------------------------------------------

function Count({ value, tone }) {
  return (
    <span
      className={`text-xl leading-7 font-semibold tabular-nums ${
        tone === 'danger' ? 'text-danger-ink' : 'text-ink'
      }`}
    >
      {value}
    </span>
  );
}

function OperationsCard({ counts: c }) {
  const rows = c
    ? [
        {
          key: 'pickups',
          icon: Truck,
          title: 'Pickups today',
          description: 'Bookings starting today, to hand over',
          value: c.pickupsToday,
          to: queueHref('preparation'),
        },
        {
          key: 'returns',
          icon: Undo2,
          title: 'Returns due today',
          description: 'Rentals scheduled to come back today',
          value: c.returnsDueToday,
          to: queueHref('returns'),
        },
        {
          key: 'overdue',
          icon: AlarmClock,
          title: 'Overdue rentals',
          description:
            c.overdue > 0 ? 'Past their return time — follow up' : 'Nothing past its return time',
          value: c.overdue,
          to: queueHref('overdue'),
          tone: c.overdue > 0 ? 'danger' : undefined,
        },
        {
          key: 'inspection',
          icon: ClipboardCheck,
          title: 'To inspect',
          description: 'Returned units waiting for a condition check',
          value: c.inspection,
          to: queueHref('inspection'),
        },
        {
          key: 'maintenance',
          icon: Wrench,
          title: 'Open maintenance',
          description: 'Repairs and services not yet completed',
          value: c.maintenance,
          to: '/vendor/maintenance',
        },
      ]
    : [];

  return (
    <Card aria-labelledby="today-heading" className="p-5">
      <CardHeader
        id="today-heading"
        title="Today’s operations"
        description={`Key activities for ${formatLongDay()}`}
      />
      {!c ? (
        <div className="mt-3 space-y-3" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((n) => (
            <Skeleton key={n} className="h-11 w-full rounded-lg" />
          ))}
        </div>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {rows.map((row) => (
            <ActionRow
              key={row.key}
              to={row.to}
              leading={
                <IconTile
                  icon={row.icon}
                  size="sm"
                  tone={row.tone === 'danger' ? 'danger' : row.value > 0 ? 'lime' : 'neutral'}
                />
              }
              title={row.title}
              description={row.description}
              trailing={<Count value={row.value} tone={row.tone} />}
            />
          ))}
        </ul>
      )}
    </Card>
  );
}

// ---- requires attention ---------------------------------------------------------------------

const SEVERITY = {
  danger: { icon: CircleAlert, className: 'text-danger', label: 'Urgent' },
  warning: { icon: TriangleAlert, className: 'text-warning', label: 'Act soon' },
  info: { icon: Clock, className: 'text-info', label: 'Follow up' },
};

function AttentionCard({ counts }) {
  const items = attentionItems(counts);
  const total = items.reduce((sum, i) => sum + i.count, 0);
  const worst = items.some((i) => i.severity === 'danger')
    ? 'danger'
    : items.some((i) => i.severity === 'warning')
      ? 'warning'
      : 'neutral';

  return (
    <Card as="section" aria-labelledby="attention-heading" className="p-5">
      <CardHeader
        id="attention-heading"
        title="Requires attention"
        badge={total > 0 && <CountBadge count={total} tone={worst} label="items" />}
        description={
          total > 0
            ? 'Resolve these to keep rentals on track.'
            : 'Alerts appear here when something needs you.'
        }
      />
      {!counts ? (
        <div className="mt-3 space-y-3" aria-hidden="true">
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} className="h-11 w-full rounded-lg" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className="mt-4 flex items-center gap-2.5 rounded-lg bg-success-soft px-3 py-3 text-sm font-medium text-success-ink">
          <CircleCheck aria-hidden="true" className="size-4 shrink-0" />
          Nothing needs attention right now.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {items.map((item) => {
            const s = SEVERITY[item.severity];
            const Icon = s.icon;
            return (
              <ActionRow
                key={item.key}
                to={item.to}
                testId={`attention-${item.key}`}
                leading={
                  <span className="flex size-8 shrink-0 items-center justify-center">
                    <Icon
                      aria-hidden="true"
                      strokeWidth={1.75}
                      className={`size-5 ${s.className}`}
                    />
                    <span className="sr-only">{s.label}:</span>
                  </span>
                }
                title={
                  <>
                    <span className="tabular-nums">{item.count}</span> {item.text}
                  </>
                }
                description={item.description}
              />
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ---- today's schedule -----------------------------------------------------------------------

const KIND = {
  pickup: { label: 'Pickup', className: 'bg-brand-soft text-carbon' },
  return: { label: 'Return', className: 'bg-sunken text-ink-soft' },
};

function ScheduleCard({ schedule, today }) {
  const data = schedule.data;
  const entries = data ? scheduleFor(data.items, today) : [];
  const truncated = data && data.pagination?.total > data.items.length;

  let body;
  if (schedule.status === 'error') {
    body = <LoadError error={schedule.error} onRetry={schedule.reload} what="today’s schedule" />;
  } else if (!data) {
    body = (
      <div className="space-y-3" aria-hidden="true">
        {[0, 1, 2].map((n) => (
          <Skeleton key={n} className="h-12 w-full rounded-lg" />
        ))}
      </div>
    );
  } else if (entries.length === 0) {
    body = (
      <EmptyState compact icon={CalendarDays} title="No pickups or returns scheduled today.">
        Handovers and returns due today appear here in time order.
      </EmptyState>
    );
  } else {
    body = (
      <ol className="relative">
        {entries.map((entry, index) => {
          const r = entry.reservation;
          const kind = KIND[entry.kind];
          return (
            <li key={entry.key} className="relative">
              {index < entries.length - 1 && (
                <span
                  aria-hidden="true"
                  className="absolute top-8 -bottom-1 left-[0.4375rem] w-px bg-line"
                />
              )}
              <Link
                to={`/vendor/reservations/${r.id}`}
                className="group -mx-2 flex items-start gap-3 rounded-lg px-2 py-2.5 transition-colors duration-(--duration-fast) ease-standard hover:bg-hover"
              >
                <span
                  aria-hidden="true"
                  className="relative mt-1 size-3.5 shrink-0 rounded-full border-2 border-brand bg-surface ring-2 ring-surface"
                />
                <span className="flex min-w-0 flex-1 flex-col gap-1 sm:flex-row sm:items-start sm:gap-3">
                  <span className="flex shrink-0 items-center gap-2.5 sm:w-40">
                    <span className="w-[4.75rem] text-sm font-medium text-ink tabular-nums">
                      {formatClock(entry.at)}
                    </span>
                    <span
                      className={`inline-flex min-w-16 justify-center rounded-md px-2 py-0.5 text-xs font-medium ${kind.className}`}
                    >
                      {kind.label}
                    </span>
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-ink">
                      {itemsSummary(r.items)}
                    </span>
                    <span className="mt-0.5 block truncate text-[0.8125rem] text-muted">
                      <span className="font-mono text-xs">{r.reference}</span>
                      <span aria-hidden="true"> · </span>
                      {r.customer?.fullName}
                    </span>
                  </span>
                </span>
                <span className="hidden shrink-0 md:inline-flex">
                  <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
                    {RESERVATION_STATUS_LABELS[r.status]}
                  </StatusBadge>
                </span>
                <ArrowRight
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-slate transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-ink"
                />
              </Link>
            </li>
          );
        })}
      </ol>
    );
  }

  return (
    <Card aria-labelledby="schedule-heading" className="p-5">
      <CardHeader
        id="schedule-heading"
        title="Today’s schedule"
        description={
          data && entries.length > 0
            ? `${entries.filter((e) => e.kind === 'pickup').length} pickup(s) and ${
                entries.filter((e) => e.kind === 'return').length
              } return(s) due today`
            : 'Pickups and returns due today'
        }
        actions={
          <Link
            to="/vendor/calendar"
            className="inline-flex items-center gap-1 rounded-md text-[0.8125rem] font-medium text-ink-soft hover:text-ink"
          >
            View calendar
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Link>
        }
      />
      <div className="mt-3">{body}</div>
      {truncated && (
        <p className="mt-3 text-xs text-muted">
          Showing the first {SCHEDULE_LIMIT} reservations active today.{' '}
          <Link
            {...linkTo(`/vendor/reservations?from=${today}&to=${today}`)}
            className="underline underline-offset-2 hover:text-ink"
          >
            See all
          </Link>
        </p>
      )}
    </Card>
  );
}

// ---- page ------------------------------------------------------------------------------------

/**
 * `/vendor` — the vendor overview (Phase 9D, redesigned in Phase R1). Answers,
 * top to bottom: how the business is performing (revenue, rentals, requests,
 * utilization), what is happening today, what needs attention, and what to do
 * next. Operational figures come from `/vendor/dashboard`; revenue and
 * utilization from the deterministic analytics overview for the chosen period;
 * today's schedule from the reservations overlapping today. Each source loads
 * and fails on its own, so one slow or failed request never blanks the page.
 */
export default function VendorDashboardPage() {
  const [params, setParams] = useUrlSearchParams();
  const period = periodOf(params.get('period'));
  const today = businessToday();

  const dashboard = useResource((signal) => operationsApi.dashboard({ signal }), 'dashboard');
  const analytics = useResource(
    (signal) => vendorAiApi.overview({ preset: period }, { signal }),
    ['dashboard-analytics', period],
  );
  const schedule = useResource(
    (signal) =>
      vendorReservationsApi.list(
        { from: today, to: today, status: 'all', sort: 'start', limit: SCHEDULE_LIMIT },
        { signal },
      ),
    ['dashboard-schedule', today],
  );

  const c = dashboard.data?.counts;

  function onPeriod(value) {
    setParams(
      (current) => {
        if (value === DEFAULT_PERIOD) current.delete('period');
        else current.set('period', value);
        return current;
      },
      { replace: true },
    );
  }

  return (
    <div className="space-y-5 pt-6 sm:pt-7">
      <DashboardHeader period={period} onPeriod={onPeriod} pending={c?.pending ?? 0} />

      {dashboard.status === 'error' ? (
        <LoadError error={dashboard.error} onRetry={dashboard.reload} what="the dashboard" />
      ) : (
        !c && (
          <p role="status" className="sr-only">
            Loading dashboard…
          </p>
        )
      )}

      <KpiRow
        counts={c}
        countsFailed={dashboard.status === 'error'}
        analytics={analytics}
        period={period}
      />

      <DailyBriefingCard />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <RevenueCard analytics={analytics} period={period} />
        {dashboard.status !== 'error' && <OperationsCard counts={c} />}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        {dashboard.status !== 'error' && <AttentionCard counts={c} />}
        <ScheduleCard schedule={schedule} today={today} />
      </div>

      <ExtensionRequestQueue />

      {c && <WorkQueues counts={c} queues={dashboard.data.queues} />}
    </div>
  );
}
