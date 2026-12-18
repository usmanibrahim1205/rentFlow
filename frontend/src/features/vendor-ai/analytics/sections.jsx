import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  Ban,
  BellRing,
  CalendarClock,
  CalendarPlus,
  CalendarX,
  CheckCircle2,
  CircleCheck,
  ClipboardCheck,
  Clock,
  Coins,
  Gauge,
  Hourglass,
  Info,
  ListOrdered,
  Minus,
  PackageCheck,
  PackageOpen,
  Percent,
  Receipt,
  Repeat,
  ShieldCheck,
  Siren,
  Sparkles,
  Timer,
  TimerOff,
  TriangleAlert,
  UserCheck,
  UserPlus,
  Users,
  Wallet,
  Wrench,
  XCircle,
} from 'lucide-react';
import { lazy, Suspense } from 'react';
import Link from '../../../components/ui/Link.jsx';
import { linkTo } from '../../../lib/routing.js';
import LoadingState from '../../../components/feedback/LoadingState.jsx';
import Card, { CardHeader } from '../../../components/ui/Card.jsx';
import DataTable from '../../../components/ui/DataTable.jsx';
import EmptyState from '../../../components/ui/EmptyState.jsx';
import LoadError from '../../../components/ui/LoadError.jsx';
import Metric from '../../../components/ui/Metric.jsx';
import Notice from '../../../components/ui/Notice.jsx';
import IconTile from '../../../components/ui/IconTile.jsx';
import { formatPKR, RESERVATION_STATUS_LABELS } from '../../../lib/format.js';
import { formatDateTime } from '../../../lib/time.js';
import { useResource } from '../../../lib/useResource.js';
import { CLASSIFICATION_LABELS, vendorAiApi } from '../vendorAi.api.js';
import ChartFigure from './ChartFigure.jsx';
import { dateLabel, fmt, periodLabel } from './format.js';

const charts = {
  FinancialTrendChart: lazy(() =>
    import('./charts.jsx').then((m) => ({ default: m.FinancialTrendChart })),
  ),
  ReservationsTrendChart: lazy(() =>
    import('./charts.jsx').then((m) => ({ default: m.ReservationsTrendChart })),
  ),
  UtilizationChart: lazy(() =>
    import('./charts.jsx').then((m) => ({ default: m.UtilizationChart })),
  ),
};

/** Loads the chart code on first use; the fallback has the chart's height (no layout shift). */
function LazyChart({ chart, data }) {
  const Chart = charts[chart];
  return (
    <Suspense fallback={<div className="size-full animate-pulse rounded-lg bg-sunken" />}>
      <Chart data={data} />
    </Suspense>
  );
}

/*
 * `good` says which direction is favourable for this figure ('up' | 'down');
 * the change is then coloured success / warning. Without it (a neutral count)
 * the change stays ink — colour never implies a judgement the data does not make.
 */
function Delta({ comparison, unit, good }) {
  if (!comparison) return null;
  const { previous, delta, percent } = comparison;
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±';
  const favourable = good && delta !== 0 ? delta > 0 === (good === 'up') : null;
  const tone =
    favourable === null ? 'text-ink-soft' : favourable ? 'text-success-ink' : 'text-warning-ink';
  const Arrow = delta > 0 ? ArrowUpRight : delta < 0 ? ArrowDownRight : Minus;
  return (
    <span className={`flex items-start gap-1 tabular-nums ${tone}`}>
      <Arrow aria-hidden="true" strokeWidth={2} className="mt-0.5 size-3.5 shrink-0" />
      <span>
        {sign}
        {fmt(unit, Math.abs(delta))} vs previous ({fmt(unit, previous)}
        {percent === null ? ', no baseline' : `, ${percent > 0 ? '+' : ''}${percent}%`})
      </span>
    </span>
  );
}

/** One analytics figure on the shared Metric, with its previous-period comparison. */
function Figure({ label, metric, unit = 'count', hint, to, icon, tone, good }) {
  return (
    <Metric
      label={label}
      icon={icon}
      tone={tone}
      value={fmt(unit, metric.value)}
      testId={`kpi-${label}`}
      to={to}
      hint={
        metric.comparison || hint ? (
          <>
            <Delta comparison={metric.comparison} unit={unit} good={good} />
            {hint && <span className="block text-muted">{hint}</span>}
          </>
        ) : undefined
      }
    />
  );
}
const v = (value, comparison = null) => ({ value, comparison });

/**
 * A titled group of figures in one Card (Phase R5): heading, one-line scope
 * ("in this period" / "right now"), then the figures on hairline rules.
 */
function FigureGroup({
  title,
  description,
  actions,
  as = 'h2',
  cols = 'lg:grid-cols-4',
  children,
}) {
  return (
    <Card className="p-4 sm:p-5">
      <CardHeader
        title={title}
        description={description}
        actions={actions}
        as={as}
        className="mb-4"
      />
      <dl className={`grid grid-cols-2 gap-2.5 sm:gap-3 ${cols}`}>{children}</dl>
    </Card>
  );
}

/** A table in its own Card: the visible heading names the card, the caption names the table. */
function TableCard({ title, description, note, children }) {
  return (
    <Card className="overflow-hidden">
      <CardHeader title={title} description={description} as="h3" className="px-4 pt-4 pb-3" />
      {children}
      {note && <p className="border-t border-line px-4 py-2.5 text-xs text-muted">{note}</p>}
    </Card>
  );
}

const TOTAL_TINT = {
  neutral: 'bg-sunken/70',
  lime: 'bg-brand-soft/70',
  success: 'bg-success-soft/60',
  warning: 'bg-warning-soft/60',
  info: 'bg-info-soft/55',
};

/**
 * A labelled list of exact amounts (precise values beat charts for money).
 * `icon` + `tone` give each money category its own mark; the total row sits on
 * a tint of the same tone.
 */
function FigureList({ title, label, rows, note, icon, tone = 'neutral' }) {
  return (
    <Card as="section" aria-label={label ?? title} className="p-4 sm:p-5">
      <div className="flex items-start gap-3">
        {icon && <IconTile icon={icon} tone={tone} size="sm" />}
        <div className="min-w-0">
          <h3 className="text-base leading-6 font-semibold tracking-[-0.01em] text-ink">{title}</h3>
          {note && <p className="mt-0.5 text-[0.8125rem] leading-5 text-muted">{note}</p>}
        </div>
      </div>
      <dl className="mt-3 text-sm">
        {rows.map(([k, value, total]) => (
          <div
            key={k}
            className={`flex justify-between gap-4 py-2 ${
              total
                ? `my-1 rounded-md px-2.5 font-semibold ${TOTAL_TINT[tone] ?? TOTAL_TINT.neutral}`
                : 'border-b border-line'
            }`}
          >
            <dt className={total ? 'text-ink' : 'text-ink-soft'}>{k}</dt>
            <dd className="text-right text-ink tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

// ---- overview ---------------------------------------------------------------------

export function Overview({ o }) {
  const k = o.kpis;
  const quiet = Object.values(k).every((m) => !m.value);
  return (
    <div className="space-y-5">
      {quiet && (
        <EmptyState title="No activity in this period.">
          No ledger entries, reservations or rentals were recorded between {periodLabel(o.period)}.
          Choose a longer period to compare.
        </EmptyState>
      )}
      <FigureGroup
        title="Money"
        description="Ledger postings in this period. Security deposits are reported separately and are never revenue."
      >
        <Figure
          label="Net charges assessed"
          icon={Receipt}
          tone="lime"
          good="up"
          metric={k.netChargesAssessed}
          unit="PKR"
          hint="Charges posted, minus credits. Not cash."
        />
        <Figure
          label="Net cash collected"
          icon={Wallet}
          tone="success"
          good="up"
          metric={k.netCashCollected}
          unit="PKR"
          hint="Payments minus refunds."
        />
        <Figure
          label="Outstanding receivables"
          icon={Hourglass}
          tone={k.outstandingReceivables.value > 0 ? 'warning' : 'default'}
          good="down"
          metric={k.outstandingReceivables}
          unit="PKR"
          hint="Owed at period end — not period revenue."
        />
        <Figure
          label="Deposits held"
          icon={ShieldCheck}
          tone="info"
          metric={k.depositsHeld}
          unit="PKR"
          hint="Refundable — never revenue."
        />
      </FigureGroup>
      {o.financial?.trend && (
        <ChartFigure
          title="Charges and cash over the period"
          description="Charges posted to rentals beside cash received (payments minus refunds), per day. Deposits are excluded from both."
          data={o.financial.trend}
          empty="No charges or cash were recorded in this period."
          columns={[
            ['date', 'Date', (d) => dateLabel(d, true)],
            ['chargesAssessed', 'Charges assessed', formatPKR],
            ['cashCollected', 'Cash collected', formatPKR],
          ]}
        >
          <LazyChart chart="FinancialTrendChart" data={o.financial.trend} />
        </ChartFigure>
      )}
      <FigureGroup
        title="Activity"
        description="Bookings and rentals in this period, plus two current figures."
      >
        <Figure
          label="Reservations created"
          icon={CalendarPlus}
          good="up"
          metric={k.reservationsCreated}
        />
        <Figure
          label="Rentals completed"
          icon={CircleCheck}
          good="up"
          metric={k.completedRentals}
        />
        <Figure
          label="Utilization"
          icon={Gauge}
          good="up"
          metric={k.utilizationPercent}
          unit="percent"
          hint="Checked-out ÷ in-service hours."
        />
        <Figure
          label="Active waitlist"
          icon={ListOrdered}
          metric={k.activeWaitlist}
          hint="Current snapshot, not period activity."
        />
      </FigureGroup>
    </div>
  );
}

// ---- financials -------------------------------------------------------------------

export function Financials({ f }) {
  const c = f.chargesAssessed;
  const p = f.collections;
  const end = f.snapshotAtPeriodEnd;
  return (
    <div className="space-y-5">
      <ChartFigure
        title="Charges assessed and cash collected per day"
        description="Charges are amounts posted to rentals; cash is payments received minus refunds. Deposits are excluded from both. Pakistan business dates."
        data={f.trend}
        columns={[
          ['date', 'Date', (d) => dateLabel(d, true)],
          ['chargesAssessed', 'Charges assessed', formatPKR],
          ['cashCollected', 'Cash collected', formatPKR],
        ]}
      >
        <LazyChart chart="FinancialTrendChart" data={f.trend} />
      </ChartFigure>
      <div className="grid gap-5 md:grid-cols-2">
        <FigureList
          title="Charges assessed"
          icon={Receipt}
          tone="lime"
          note="Amounts posted to rentals in this period. Not cash, and not profit."
          rows={[
            ['Rental charges', formatPKR(c.rental)],
            ['Extension charges', formatPKR(c.extensions)],
            ['Late fees', formatPKR(c.lateFees)],
            ['Damage charges', formatPKR(c.damage)],
            ['Missing-accessory charges', formatPKR(c.missingAccessories)],
            ['Adjustment charges', formatPKR(c.adjustmentCharges)],
            ['Adjustment credits (−)', formatPKR(c.adjustmentCredits)],
            ['Net charges assessed', formatPKR(c.net), true],
          ]}
        />
        <FigureList
          title="Payments and refunds"
          icon={Wallet}
          tone="success"
          note="Cash recorded in the ledger in this period."
          rows={[
            ['Payments received', formatPKR(p.paymentsReceived)],
            ['Refunds paid', formatPKR(p.refundsPaid)],
            ['Net cash collected', formatPKR(p.netCashCollected), true],
            ['Settled from deposits', formatPKR(p.settledFromDeposits)],
          ]}
        />
        <FigureList
          title="Balances at period end"
          icon={Hourglass}
          tone={end.outstandingReceivables > 0 ? 'warning' : 'neutral'}
          note="A snapshot of what is owed, not revenue for the period."
          rows={[
            ['Outstanding balances', formatPKR(end.outstandingReceivables), true],
            ['Rentals with a balance', String(end.reservationsWithBalance ?? '—')],
            ['Customer credit balances', formatPKR(end.customerCreditBalances)],
          ]}
        />
        <FigureList
          title="Security deposits (not revenue)"
          label="Security deposits"
          icon={ShieldCheck}
          tone="info"
          note="Refundable money held for customers. Applied deposits settle charges; they are not new income."
          rows={[
            ['Deposits collected', formatPKR(f.deposits.collected)],
            ['Deposits refunded', formatPKR(f.deposits.refunded)],
            ['Deposits applied to charges', formatPKR(f.deposits.appliedToCharges)],
            ['Deposits held at period end', formatPKR(end.depositsHeld), true],
          ]}
        />
      </div>
      <Notice icon={Info}>
        No profit, margin or earnings are shown: RentFlow does not record costs. Entries count in
        the period they were posted; later adjustments are new entries and never change earlier
        periods.
      </Notice>
    </div>
  );
}

// ---- rental activity --------------------------------------------------------------

export function Rentals({ r }) {
  const a = r.activity;
  const c = r.comparison;
  const breakdown = Object.entries(r.createdStatusBreakdown).map(([status, count]) => ({
    status,
    count,
  }));
  return (
    <div className="space-y-5">
      <FigureGroup
        title="Activity in this period"
        description="Lifecycle events that happened in the period. Counts overlap — one reservation can be created, confirmed and completed in the same period."
      >
        <Figure label="Created" icon={CalendarPlus} good="up" metric={v(a.created, c.created)} />
        <Figure
          label="Confirmed"
          icon={CircleCheck}
          good="up"
          metric={v(a.confirmed, c.confirmed)}
        />
        <Figure
          label="Rejected"
          icon={XCircle}
          metric={v(a.rejected)}
          hint={`Rate: ${fmt('percent', r.rates.rejectionRate)}`}
        />
        <Figure
          label="Cancelled"
          icon={Ban}
          good="down"
          metric={v(a.cancelled, c.cancelled)}
          hint={`Rate: ${fmt('percent', r.rates.cancellationRate)}`}
        />
        <Figure label="Expired holds" icon={TimerOff} metric={v(a.expired)} />
        <Figure
          label="Checked out"
          icon={PackageOpen}
          good="up"
          metric={v(a.checkedOut, c.checkedOut)}
        />
        <Figure
          label="Completed"
          icon={PackageCheck}
          good="up"
          metric={v(a.completed, c.completed)}
        />
        <Figure
          label="Missed pickups"
          icon={CalendarX}
          tone={a.missedPickups > 0 ? 'warning' : 'default'}
          good="down"
          metric={v(a.missedPickups, c.missedPickups)}
        />
        <Figure
          label="Extensions"
          icon={Repeat}
          metric={v(a.extensions, c.extensions)}
          hint={`${fmt('percent', r.rates.extensionRate)} of checkouts`}
        />
        <Figure
          label="Avg. booked duration"
          icon={CalendarClock}
          metric={v(a.averageBookedHours)}
          unit="hours"
        />
        <Figure
          label="Avg. actual duration"
          icon={Clock}
          metric={v(a.averageActualHours)}
          unit="hours"
          hint="Rentals completed in the period."
        />
        <Figure
          label="Avg. rental charge"
          icon={Coins}
          metric={v(a.averageRentalChargeAtCheckout)}
          unit="PKR"
          hint="At checkout."
        />
      </FigureGroup>
      <ChartFigure
        title="Reservations created per day"
        description="Each reservation is counted once, on the Pakistan business date it was created."
        data={r.trend}
        columns={[
          ['date', 'Date', (d) => dateLabel(d, true)],
          ['created', 'Created'],
        ]}
      >
        <LazyChart chart="ReservationsTrendChart" data={r.trend} />
      </ChartFigure>
      <div className="grid gap-5 lg:grid-cols-2">
        <TableCard
          title="Where this period's bookings stand"
          description="Current status of reservations created in this period."
          note="Each reservation appears once (mutually exclusive)."
        >
          <DataTable
            caption="Current status of reservations created in this period"
            variant="card"
            getRowKey={(row) => row.status}
            rows={breakdown}
            empty="No reservations were created in this period."
            columns={[
              {
                key: 'status',
                header: 'Status now',
                render: (row) =>
                  RESERVATION_STATUS_LABELS[row.status] ?? row.status.replaceAll('_', ' '),
              },
              { key: 'count', header: 'Reservations', numeric: true },
            ]}
          />
        </TableCard>
        <FigureGroup
          title="Right now"
          as="h3"
          cols="sm:grid-cols-3"
          description={`Current state at ${formatDateTime(r.snapshotNow.at)} — not limited to the period.`}
        >
          <Figure
            label="Awaiting confirmation"
            icon={Hourglass}
            tone={r.snapshotNow.pending > 0 ? 'info' : 'default'}
            metric={v(r.snapshotNow.pending)}
          />
          <Figure label="Upcoming" icon={CalendarClock} metric={v(r.snapshotNow.upcoming)} />
          <Figure label="Active" icon={PackageOpen} metric={v(r.snapshotNow.active)} />
          <Figure
            label="Overdue"
            icon={Siren}
            tone={r.snapshotNow.overdue > 0 ? 'danger' : 'default'}
            metric={v(r.snapshotNow.overdue)}
          />
          <Figure
            label="Awaiting inspection"
            icon={ClipboardCheck}
            tone={r.snapshotNow.awaitingInspection > 0 ? 'warning' : 'default'}
            metric={v(r.snapshotNow.awaitingInspection)}
          />
        </FigureGroup>
      </div>
    </div>
  );
}

// ---- utilization ------------------------------------------------------------------

export function Utilization({ u }) {
  const measured = u.byCategory.filter((c) => c.utilizationPercent !== null);
  const unmeasured = u.byCategory.filter((c) => c.utilizationPercent === null);
  const categories = measured.map((c) => ({
    name: c.category.name,
    utilization: c.utilizationPercent,
    scheduled: c.scheduledOccupancyPercent,
  }));
  const t = u.total;
  return (
    <div className="space-y-5">
      <Notice icon={Info} title="How utilization is measured">
        <p className="mt-0.5">{u.methodology}</p>
        <p className="mt-1">
          {u.capacityNote}
          {u.capacityIsEstimate && ' The capacity figure is an estimate.'}
        </p>
      </Notice>
      <FigureGroup
        title="Fleet utilization"
        description="Hours units spent with customers against the hours they were in service."
        cols="lg:grid-cols-5"
      >
        <Figure
          label="Utilization"
          icon={Gauge}
          tone="lime"
          metric={v(t.utilizationPercent)}
          unit="percent"
          hint="Actual rental custody."
        />
        <Figure label="Checked-out hours" icon={Timer} metric={v(t.checkedOutHours)} unit="hours" />
        <Figure
          label="In-service hours"
          icon={CheckCircle2}
          metric={v(t.availableServiceHours)}
          unit="hours"
          hint="The denominator."
        />
        <Figure
          label="Maintenance downtime"
          icon={Wrench}
          tone={t.maintenanceDowntimeHours > 0 ? 'warning' : 'default'}
          metric={v(t.maintenanceDowntimeHours)}
          unit="hours"
        />
        <Figure
          label="Scheduled occupancy"
          icon={CalendarClock}
          metric={v(t.scheduledOccupancyPercent)}
          unit="percent"
          hint="Future bookings in the rest of the period — not actual use."
        />
      </FigureGroup>
      <div className="space-y-2">
        <ChartFigure
          title="Utilization by category"
          description="Actual custody as a share of in-service hours, beside scheduled future occupancy (0–100%)."
          data={categories}
          empty="No category had in-service hours in this period."
          columns={[
            ['name', 'Category'],
            ['utilization', 'Utilization %', (x) => `${x}%`],
            ['scheduled', 'Scheduled future occupancy %', (x) => `${x}%`],
          ]}
        >
          <LazyChart chart="UtilizationChart" data={categories} />
        </ChartFigure>
        {unmeasured.length > 0 && (
          <p className="px-1 text-xs text-muted">
            Not measurable (no in-service hours in this period — shown as “—”, not 0%):{' '}
            {unmeasured.map((c) => c.category.name).join(', ')}.
          </p>
        )}
      </div>
      <TableCard
        title="Equipment performance"
        description="Per model: checkouts, custody hours and downtime in this period."
        note={
          u.underutilized.length > 0
            ? `Under 10% utilization: ${u.underutilized.map((e) => e.equipment.name).join(', ')}.`
            : undefined
        }
      >
        <DataTable
          caption="Equipment performance"
          variant="card"
          minWidth="44rem"
          stackBelow="lg"
          getRowKey={(e) => e.equipment.id}
          rows={u.byEquipment}
          empty="No units were in service in this period."
          columns={[
            {
              key: 'name',
              header: 'Equipment',
              render: (e) => <span className="font-medium text-ink">{e.equipment.name}</span>,
            },
            { key: 'units', header: 'Units', numeric: true },
            { key: 'checkouts', header: 'Checkouts', numeric: true },
            { key: 'out', header: 'Out (h)', numeric: true, render: (e) => e.checkedOutHours },
            {
              key: 'service',
              header: 'In service (h)',
              numeric: true,
              render: (e) => e.availableServiceHours,
            },
            {
              key: 'maint',
              header: 'Maintenance (h)',
              numeric: true,
              render: (e) => e.maintenanceDowntimeHours,
            },
            {
              key: 'util',
              header: 'Utilization',
              numeric: true,
              render: (e) => fmt('percent', e.utilizationPercent),
            },
            {
              key: 'sched',
              header: 'Scheduled',
              numeric: true,
              render: (e) => fmt('percent', e.scheduledOccupancyPercent),
            },
          ]}
        />
      </TableCard>
    </div>
  );
}

// ---- demand and customers ---------------------------------------------------------

export function Demand({ d }) {
  const w = d.waitlist;
  const c = d.customers;
  return (
    <div className="space-y-5">
      <FigureGroup
        title="Waitlist demand"
        description={`${w.note} Repeat notifications of one entry are not counted as new demand.`}
        cols="lg:grid-cols-3 2xl:grid-cols-6"
      >
        <Figure
          label="Waitlist entries"
          icon={ListOrdered}
          metric={v(w.entriesCreated)}
          hint="Created in the period."
        />
        <Figure
          label="Active now"
          icon={BellRing}
          tone={w.activeNow > 0 ? 'info' : 'default'}
          metric={v(w.activeNow)}
          hint="Snapshot."
        />
        <Figure
          label="Fulfilled"
          icon={CircleCheck}
          tone={w.fulfilled > 0 ? 'success' : 'default'}
          metric={v(w.fulfilled)}
        />
        <Figure
          label="Expired unfulfilled"
          icon={TimerOff}
          tone={w.expired > 0 ? 'warning' : 'default'}
          metric={v(w.expired)}
        />
        <Figure label="Cancelled" icon={Ban} metric={v(w.cancelled)} />
        <Figure
          label="Fulfilment rate"
          icon={Percent}
          metric={v(w.fulfilmentRate)}
          unit="percent"
          hint="Fulfilled ÷ (fulfilled + expired)."
        />
      </FigureGroup>
      <div className="grid gap-5 xl:grid-cols-2">
        <TableCard
          title="Waitlist demand by equipment"
          description="Models customers asked to be told about when nothing was free."
        >
          <DataTable
            caption="Waitlist demand by equipment"
            variant="card"
            minWidth="32rem"
            stackBelow="lg"
            getRowKey={(e) => e.equipment.id}
            rows={w.byEquipment}
            empty="No waitlist demand in this period."
            columns={[
              { key: 'name', header: 'Equipment', render: (e) => e.equipment.name },
              { key: 'entries', header: 'Entries', numeric: true },
              { key: 'unitsRequested', header: 'Units requested', numeric: true },
              { key: 'unfulfilledEntries', header: 'Unfulfilled', numeric: true },
              { key: 'notificationsSent', header: 'Notifications', numeric: true },
            ]}
          />
        </TableCard>
        <TableCard
          title="Most requested in reservations"
          description="Models booked most often in this period."
        >
          <DataTable
            caption="Most requested in reservations"
            variant="card"
            getRowKey={(e) => e.equipment.slug ?? e.equipment.name}
            rows={d.mostRequested}
            empty="No reservations were created in this period."
            columns={[
              { key: 'name', header: 'Equipment', render: (e) => e.equipment.name },
              { key: 'reservations', header: 'Reservations', numeric: true },
              { key: 'units', header: 'Units', numeric: true },
            ]}
          />
        </TableCard>
      </div>
      <FigureGroup
        title="Customer activity"
        description="Aggregates only — no customer identities or individual profiles."
        cols="lg:grid-cols-5"
      >
        <Figure label="New accounts" icon={UserPlus} metric={v(c.newAccounts)} />
        <Figure
          label="Renting customers"
          icon={Users}
          metric={v(c.rentingCustomers)}
          hint="With a reservation in the period."
        />
        <Figure label="First-time renters" icon={Sparkles} metric={v(c.firstTimeRenters)} />
        <Figure
          label="Returning renters"
          icon={UserCheck}
          metric={v(c.returningRenters)}
          hint="Also booked before the period."
        />
        <Figure
          label="Repeat bookers"
          icon={Repeat}
          metric={v(c.customersWithRepeatBookings)}
          hint="2+ reservations in the period."
        />
      </FigureGroup>
    </div>
  );
}

// ---- maintenance indicators -------------------------------------------------------

const CLASS_ORDER = [
  'maintenance_required',
  'high_priority_review',
  'review_recommended',
  'normal',
];

const CLASS_ICONS = {
  maintenance_required: Wrench,
  high_priority_review: TriangleAlert,
  review_recommended: ClipboardCheck,
  normal: CircleCheck,
};
const CLASS_TONES = {
  maintenance_required: 'danger',
  high_priority_review: 'danger',
  review_recommended: 'warning',
  normal: 'success',
};

export function MaintenanceIndicators({ u }) {
  const health = useResource(
    (signal) => vendorAiApi.intelligence({}, { signal }),
    'analytics-maintenance-health',
  );
  const downtime = u.byEquipment.filter((e) => e.maintenanceDowntimeHours > 0);
  return (
    <div className="space-y-5">
      {health.status === 'error' ? (
        <LoadError error={health.error} onRetry={health.reload} what="equipment health" />
      ) : !health.data ? (
        <LoadingState label="Loading classifications" />
      ) : (
        <FigureGroup
          title="Review classifications now"
          description="Current deterministic classifications from recorded inspections and maintenance — not limited to the selected period, and not failure predictions."
          actions={
            <Link
              {...linkTo('/vendor/maintenance?tab=health')}
              className="inline-flex items-center gap-1 text-sm font-medium text-ink underline-offset-4 hover:underline"
            >
              Open equipment health
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
          }
        >
          {CLASS_ORDER.map((c) => (
            <Metric
              key={c}
              label={CLASSIFICATION_LABELS[c]}
              icon={CLASS_ICONS[c]}
              tone={health.data.counts[c] > 0 ? CLASS_TONES[c] : 'default'}
              value={String(health.data.counts[c])}
              to={`/vendor/maintenance?tab=health&classification=${c}`}
            />
          ))}
        </FigureGroup>
      )}
      <TableCard
        title="Maintenance downtime in this period"
        description="Models whose units spent time out of service for repair."
      >
        <DataTable
          caption="Maintenance downtime in this period"
          variant="card"
          getRowKey={(e) => e.equipment.id}
          rows={downtime}
          empty="No maintenance downtime was recorded in this period."
          columns={[
            { key: 'name', header: 'Equipment', render: (e) => e.equipment.name },
            { key: 'units', header: 'Units', numeric: true },
            {
              key: 'maint',
              header: 'Downtime (h)',
              numeric: true,
              render: (e) => e.maintenanceDowntimeHours,
            },
            {
              key: 'service',
              header: 'In service (h)',
              numeric: true,
              render: (e) => e.availableServiceHours,
            },
          ]}
        />
      </TableCard>
    </div>
  );
}
