import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Link } from 'react-router';
import LoadingState from '../../../components/feedback/LoadingState.jsx';
import DataTable from '../../../components/ui/DataTable.jsx';
import EmptyState from '../../../components/ui/EmptyState.jsx';
import LoadError from '../../../components/ui/LoadError.jsx';
import Metric from '../../../components/ui/Metric.jsx';
import SectionHeader from '../../../components/ui/SectionHeader.jsx';
import {
  axisProps,
  barProps,
  CHART_SERIES,
  gridProps,
  legendProps,
  tooltipProps,
} from '../../../lib/chartTheme.js';
import { formatPKR, RESERVATION_STATUS_LABELS } from '../../../lib/format.js';
import { formatDateTime } from '../../../lib/time.js';
import { useResource } from '../../../lib/useResource.js';
import { CLASSIFICATION_LABELS, vendorAiApi } from '../vendorAi.api.js';
import ChartFigure from './ChartFigure.jsx';
import { dateLabel, fmt, periodLabel } from './format.js';

const [S1, S2, , S4] = CHART_SERIES;

const compact = (v) => (v >= 1000 ? `${Math.round(v / 100) / 10}k` : v);

function Delta({ comparison, unit }) {
  if (!comparison) return null;
  const { previous, delta, percent } = comparison;
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±';
  return (
    <span className="block tabular-nums">
      {sign}
      {fmt(unit, Math.abs(delta))} vs previous ({fmt(unit, previous)}
      {percent === null ? ', no baseline' : `, ${percent > 0 ? '+' : ''}${percent}%`})
    </span>
  );
}

/** One analytics figure on the shared Metric, with its previous-period comparison. */
function Figure({ label, metric, unit = 'count', hint, to }) {
  return (
    <Metric
      label={label}
      value={fmt(unit, metric.value)}
      testId={`kpi-${label}`}
      to={to}
      hint={
        metric.comparison || hint ? (
          <>
            <Delta comparison={metric.comparison} unit={unit} />
            {hint && <span className="block">{hint}</span>}
          </>
        ) : undefined
      }
    />
  );
}
const v = (value, comparison = null) => ({ value, comparison });

function Figures({ children, cols = 'lg:grid-cols-4' }) {
  return (
    <dl className={`grid grid-cols-1 gap-x-6 min-[400px]:grid-cols-2 gap-y-6 ${cols}`}>
      {children}
    </dl>
  );
}

/** A labelled list of exact amounts (precise values beat charts for money). */
function FigureList({ title, label, rows, note }) {
  return (
    <section aria-label={label ?? title} className="min-w-0">
      <h3 className="type-label text-ink">{title}</h3>
      <dl className="mt-2 border-t border-ink">
        {rows.map(([k, value, total]) => (
          <div
            key={k}
            className={`flex justify-between gap-4 border-b py-2 text-sm ${total ? 'border-ink font-semibold' : 'border-line'}`}
          >
            <dt className={total ? 'text-ink' : 'text-ink-soft'}>{k}</dt>
            <dd className="text-right tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {note && <p className="mt-2 type-caption text-muted">{note}</p>}
    </section>
  );
}

const chartMargin = { top: 4, right: 8, left: 0, bottom: 0 };

// ---- overview ---------------------------------------------------------------------

export function Overview({ o }) {
  const k = o.kpis;
  const quiet = Object.values(k).every((m) => !m.value);
  return (
    <div className="space-y-2">
      {quiet && (
        <EmptyState title="No activity in this period.">
          No ledger entries, reservations or rentals were recorded between {periodLabel(o.period)}.
          Choose a longer period to compare.
        </EmptyState>
      )}
      <SectionHeader
        title="Money"
        rule={!quiet}
        description="Ledger postings in this period. Security deposits are reported separately and are never revenue."
      />
      <Figures>
        <Figure
          label="Net charges assessed"
          metric={k.netChargesAssessed}
          unit="PKR"
          hint="Charges posted, minus credits. Not cash."
        />
        <Figure
          label="Net cash collected"
          metric={k.netCashCollected}
          unit="PKR"
          hint="Payments minus refunds."
        />
        <Figure
          label="Outstanding receivables"
          metric={k.outstandingReceivables}
          unit="PKR"
          hint="Owed at period end — not period revenue."
        />
        <Figure
          label="Deposits held"
          metric={k.depositsHeld}
          unit="PKR"
          hint="Refundable — never revenue."
        />
      </Figures>
      <div className="pt-6">
        <SectionHeader title="Activity" />
      </div>
      <Figures>
        <Figure label="Reservations created" metric={k.reservationsCreated} />
        <Figure label="Rentals completed" metric={k.completedRentals} />
        <Figure
          label="Utilization"
          metric={k.utilizationPercent}
          unit="percent"
          hint="Checked-out ÷ in-service hours."
        />
        <Figure
          label="Active waitlist"
          metric={k.activeWaitlist}
          hint="Current snapshot, not period activity."
        />
      </Figures>
    </div>
  );
}

// ---- financials -------------------------------------------------------------------

export function Financials({ f }) {
  const c = f.chargesAssessed;
  const p = f.collections;
  const end = f.snapshotAtPeriodEnd;
  return (
    <div className="space-y-8">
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
        <ResponsiveContainer>
          <BarChart data={f.trend} margin={chartMargin}>
            <CartesianGrid {...gridProps} />
            <XAxis
              dataKey="date"
              {...axisProps}
              tickFormatter={(d) => dateLabel(d)}
              minTickGap={12}
            />
            <YAxis {...axisProps} width={44} tickFormatter={compact} domain={[0, 'auto']} />
            <Tooltip
              {...tooltipProps}
              formatter={(value) => formatPKR(value)}
              labelFormatter={(d) => dateLabel(d, true)}
            />
            <Legend {...legendProps} />
            <Bar
              dataKey="chargesAssessed"
              name="Charges assessed (PKR)"
              fill={S1}
              {...barProps}
              isAnimationActive={false}
            />
            <Bar
              dataKey="cashCollected"
              name="Cash collected (PKR)"
              fill={S2}
              {...barProps}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </ChartFigure>
      <div className="grid gap-8 md:grid-cols-2">
        <FigureList
          title="Charges assessed"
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
          note="Refundable money held for customers. Applied deposits settle charges; they are not new income."
          rows={[
            ['Deposits collected', formatPKR(f.deposits.collected)],
            ['Deposits refunded', formatPKR(f.deposits.refunded)],
            ['Deposits applied to charges', formatPKR(f.deposits.appliedToCharges)],
            ['Deposits held at period end', formatPKR(end.depositsHeld), true],
          ]}
        />
      </div>
      <p className="max-w-reading type-caption text-muted">
        No profit, margin or earnings are shown: RentFlow does not record costs. Entries count in
        the period they were posted; later adjustments are new entries and never change earlier
        periods.
      </p>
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
    <div className="space-y-2">
      <SectionHeader
        title="Activity in this period"
        rule={false}
        description="Lifecycle events that happened in the period. Counts overlap — one reservation can be created, confirmed and completed in the same period."
      />
      <Figures>
        <Figure label="Created" metric={v(a.created, c.created)} />
        <Figure label="Confirmed" metric={v(a.confirmed, c.confirmed)} />
        <Figure
          label="Rejected"
          metric={v(a.rejected)}
          hint={`Rate: ${fmt('percent', r.rates.rejectionRate)}`}
        />
        <Figure
          label="Cancelled"
          metric={v(a.cancelled, c.cancelled)}
          hint={`Rate: ${fmt('percent', r.rates.cancellationRate)}`}
        />
        <Figure label="Expired holds" metric={v(a.expired)} />
        <Figure label="Checked out" metric={v(a.checkedOut, c.checkedOut)} />
        <Figure label="Completed" metric={v(a.completed, c.completed)} />
        <Figure label="Missed pickups" metric={v(a.missedPickups, c.missedPickups)} />
        <Figure
          label="Extensions"
          metric={v(a.extensions, c.extensions)}
          hint={`${fmt('percent', r.rates.extensionRate)} of checkouts`}
        />
        <Figure label="Avg. booked duration" metric={v(a.averageBookedHours)} unit="hours" />
        <Figure
          label="Avg. actual duration"
          metric={v(a.averageActualHours)}
          unit="hours"
          hint="Rentals completed in the period."
        />
        <Figure
          label="Avg. rental charge"
          metric={v(a.averageRentalChargeAtCheckout)}
          unit="PKR"
          hint="At checkout."
        />
      </Figures>
      <div className="pt-8">
        <ChartFigure
          title="Reservations created per day"
          description="Each reservation is counted once, on the Pakistan business date it was created."
          data={r.trend}
          columns={[
            ['date', 'Date', (d) => dateLabel(d, true)],
            ['created', 'Created'],
          ]}
        >
          <ResponsiveContainer>
            <LineChart data={r.trend} margin={chartMargin}>
              <CartesianGrid {...gridProps} />
              <XAxis
                dataKey="date"
                {...axisProps}
                tickFormatter={(d) => dateLabel(d)}
                minTickGap={12}
              />
              <YAxis {...axisProps} width={32} allowDecimals={false} domain={[0, 'auto']} />
              <Tooltip
                {...tooltipProps}
                cursor={{ stroke: 'var(--color-line-strong)' }}
                labelFormatter={(d) => dateLabel(d, true)}
              />
              <Line
                type="monotone"
                dataKey="created"
                name="Reservations created"
                stroke={S1}
                strokeWidth={2}
                dot={{ r: 2 }}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </ChartFigure>
      </div>
      <div className="grid gap-8 pt-8 lg:grid-cols-2">
        <div className="min-w-0">
          <DataTable
            caption="Current status of reservations created in this period"
            showCaption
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
          <p className="mt-2 type-caption text-muted">
            Each reservation appears once (mutually exclusive).
          </p>
        </div>
        <div className="min-w-0">
          <SectionHeader
            title="Right now"
            as="h3"
            rule={false}
            description={`Current state at ${formatDateTime(r.snapshotNow.at)} — not limited to the period.`}
          />
          <Figures cols="sm:grid-cols-3">
            <Figure label="Awaiting confirmation" metric={v(r.snapshotNow.pending)} />
            <Figure label="Upcoming" metric={v(r.snapshotNow.upcoming)} />
            <Figure label="Active" metric={v(r.snapshotNow.active)} />
            <Figure label="Overdue" metric={v(r.snapshotNow.overdue)} />
            <Figure label="Awaiting inspection" metric={v(r.snapshotNow.awaitingInspection)} />
          </Figures>
        </div>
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
    <div className="space-y-8">
      <div className="max-w-reading space-y-1 border-l-2 border-line-strong pl-3 type-caption text-ink-soft">
        <p className="font-semibold text-ink">How utilization is measured</p>
        <p>{u.methodology}</p>
        <p>
          {u.capacityNote}
          {u.capacityIsEstimate && ' The capacity figure is an estimate.'}
        </p>
      </div>
      <Figures cols="lg:grid-cols-5">
        <Figure
          label="Utilization"
          metric={v(t.utilizationPercent)}
          unit="percent"
          hint="Actual rental custody."
        />
        <Figure label="Checked-out hours" metric={v(t.checkedOutHours)} unit="hours" />
        <Figure
          label="In-service hours"
          metric={v(t.availableServiceHours)}
          unit="hours"
          hint="The denominator."
        />
        <Figure label="Maintenance downtime" metric={v(t.maintenanceDowntimeHours)} unit="hours" />
        <Figure
          label="Scheduled occupancy"
          metric={v(t.scheduledOccupancyPercent)}
          unit="percent"
          hint="Future bookings in the rest of the period — not actual use."
        />
      </Figures>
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
        <ResponsiveContainer>
          <BarChart data={categories} layout="vertical" margin={chartMargin}>
            <CartesianGrid {...gridProps} vertical horizontal={false} />
            <XAxis type="number" domain={[0, 100]} unit="%" {...axisProps} />
            <YAxis type="category" dataKey="name" width={96} {...axisProps} />
            <Tooltip {...tooltipProps} formatter={(x) => (x === null ? '—' : `${x}%`)} />
            <Legend {...legendProps} />
            <Bar
              dataKey="utilization"
              name="Utilization"
              fill={S1}
              {...barProps}
              isAnimationActive={false}
            />
            <Bar
              dataKey="scheduled"
              name="Scheduled future occupancy"
              fill={S4}
              {...barProps}
              isAnimationActive={false}
            />
          </BarChart>
        </ResponsiveContainer>
      </ChartFigure>
      {unmeasured.length > 0 && (
        <p className="type-caption text-muted">
          Not measurable (no in-service hours in this period — shown as “—”, not 0%):{' '}
          {unmeasured.map((c) => c.category.name).join(', ')}.
        </p>
      )}
      <DataTable
        caption="Equipment performance"
        showCaption
        minWidth="44rem"
        getRowKey={(e) => e.equipment.id}
        rows={u.byEquipment}
        empty="No units were in service in this period."
        columns={[
          { key: 'name', header: 'Equipment', render: (e) => e.equipment.name },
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
      {u.underutilized.length > 0 && (
        <p className="text-sm text-ink-soft">
          Under 10% utilization: {u.underutilized.map((e) => e.equipment.name).join(', ')}.
        </p>
      )}
    </div>
  );
}

// ---- demand and customers ---------------------------------------------------------

export function Demand({ d }) {
  const w = d.waitlist;
  const c = d.customers;
  return (
    <div className="space-y-2">
      <SectionHeader
        title="Waitlist demand"
        rule={false}
        description={`${w.note} Repeat notifications of one entry are not counted as new demand.`}
      />
      <Figures cols="lg:grid-cols-6">
        <Figure
          label="Waitlist entries"
          metric={v(w.entriesCreated)}
          hint="Created in the period."
        />
        <Figure label="Active now" metric={v(w.activeNow)} hint="Snapshot." />
        <Figure label="Fulfilled" metric={v(w.fulfilled)} />
        <Figure label="Expired unfulfilled" metric={v(w.expired)} />
        <Figure label="Cancelled" metric={v(w.cancelled)} />
        <Figure
          label="Fulfilment rate"
          metric={v(w.fulfilmentRate)}
          unit="percent"
          hint="Fulfilled ÷ (fulfilled + expired)."
        />
      </Figures>
      <div className="pt-6">
        <DataTable
          caption="Waitlist demand by equipment"
          showCaption
          minWidth="32rem"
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
      </div>
      <div className="pt-6">
        <SectionHeader
          title="Customer activity"
          description="Aggregates only — no customer identities or individual profiles."
        />
      </div>
      <Figures cols="lg:grid-cols-5">
        <Figure label="New accounts" metric={v(c.newAccounts)} />
        <Figure
          label="Renting customers"
          metric={v(c.rentingCustomers)}
          hint="With a reservation in the period."
        />
        <Figure label="First-time renters" metric={v(c.firstTimeRenters)} />
        <Figure
          label="Returning renters"
          metric={v(c.returningRenters)}
          hint="Also booked before the period."
        />
        <Figure
          label="Repeat bookers"
          metric={v(c.customersWithRepeatBookings)}
          hint="2+ reservations in the period."
        />
      </Figures>
      <div className="pt-6">
        <DataTable
          caption="Most requested in reservations"
          showCaption
          getRowKey={(e) => e.equipment.slug ?? e.equipment.name}
          rows={d.mostRequested}
          empty="No reservations were created in this period."
          columns={[
            { key: 'name', header: 'Equipment', render: (e) => e.equipment.name },
            { key: 'reservations', header: 'Reservations', numeric: true },
            { key: 'units', header: 'Units', numeric: true },
          ]}
        />
      </div>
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

export function MaintenanceIndicators({ u }) {
  const health = useResource(
    (signal) => vendorAiApi.intelligence({}, { signal }),
    'analytics-maintenance-health',
  );
  const downtime = u.byEquipment.filter((e) => e.maintenanceDowntimeHours > 0);
  return (
    <div className="space-y-2">
      <SectionHeader
        title="Review classifications now"
        rule={false}
        description="Current deterministic classifications from recorded inspections and maintenance — not limited to the selected period, and not failure predictions."
        actions={
          <Link
            to="/vendor/maintenance?tab=health"
            className="text-sm underline underline-offset-4"
          >
            Open equipment health
          </Link>
        }
      />
      {health.status === 'error' ? (
        <LoadError error={health.error} onRetry={health.reload} what="equipment health" />
      ) : !health.data ? (
        <LoadingState label="Loading classifications" />
      ) : (
        <Figures>
          {CLASS_ORDER.map((c) => (
            <Metric
              key={c}
              label={CLASSIFICATION_LABELS[c]}
              value={String(health.data.counts[c])}
              to={`/vendor/maintenance?tab=health&classification=${c}`}
            />
          ))}
        </Figures>
      )}
      <div className="pt-6">
        <DataTable
          caption="Maintenance downtime in this period"
          showCaption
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
      </div>
    </div>
  );
}
