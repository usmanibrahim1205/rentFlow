import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import FormMessage from '../../components/form/FormMessage.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles, inputStyles } from '../../components/ui/styles.js';
import { CHART_SERIES } from '../../lib/chartTheme.js';
import { formatPKR } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { catalogApi } from '../catalog/catalog.api.js';
import { vendorAiApi } from './vendorAi.api.js';

const TABS = [
  ['overview', 'Overview'],
  ['financial', 'Financial'],
  ['rentals', 'Rental activity'],
  ['utilization', 'Utilization'],
  ['demand', 'Demand'],
];
const PRESETS = [
  ['7d', 'Last 7 days'],
  ['30d', 'Last 30 days'],
  ['90d', 'Last 90 days'],
  ['month', 'Current month'],
  ['custom', 'Custom range'],
];
// Series colours from the shared chart tokens (lib/chartTheme.js); the full
// chart restyle (axes, grid, tooltip) is part of Phase 9E.
const [INK, ACCENT, , MUTED] = CHART_SERIES;

const value = (unit, v) =>
  v === null || v === undefined
    ? '—'
    : unit === 'PKR'
      ? formatPKR(v)
      : unit === 'percent'
        ? `${v}%`
        : unit === 'hours'
          ? `${v} h`
          : String(v);

function Delta({ comparison, unit }) {
  if (!comparison) return null;
  const { previous, delta, percent } = comparison;
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : '±';
  return (
    <span className="text-xs text-muted">
      {sign}
      {value(unit, Math.abs(delta))} vs previous ({value(unit, previous)}
      {percent === null ? ', no baseline' : `, ${percent > 0 ? '+' : ''}${percent}%`})
    </span>
  );
}

function Kpi({ label, metric, unit, hint }) {
  return (
    <div className="bg-paper px-4 py-3">
      <p className="text-xs text-ink-soft">{label}</p>
      <p className="text-xl font-semibold tabular-nums" data-testid={`kpi-${label}`}>
        {value(unit, metric.value)}
      </p>
      <Delta comparison={metric.comparison} unit={unit} />
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

/** Chart + equivalent data table (screen readers and "show data"). */
function ChartFigure({ title, description, data, columns, children }) {
  const [table, setTable] = useState(false);
  const empty = !data.length || data.every((d) => columns.slice(1).every(([k]) => !d[k]));
  return (
    <figure className="space-y-2 border border-line p-4">
      <figcaption>
        <span className="text-sm font-semibold">{title}</span>
        <span className="block text-xs text-muted">{description}</span>
      </figcaption>
      {empty ? (
        <p className="text-sm text-muted">No activity in this period.</p>
      ) : (
        <>
          <div className="h-64 w-full" aria-hidden="true">
            {children}
          </div>
          <button
            type="button"
            className={buttonStyles.ghost}
            onClick={() => setTable((t) => !t)}
            aria-expanded={table}
          >
            {table ? 'Hide data table' : 'Show data table'}
          </button>
          <table className={table ? 'w-full text-xs' : 'sr-only'}>
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                {columns.map(([, label]) => (
                  <th key={label} scope="col" className="text-left font-medium">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((row, i) => (
                <tr key={i}>
                  {columns.map(([k, , fmt]) => (
                    <td key={k}>{fmt ? fmt(row[k]) : row[k]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </figure>
  );
}

function Overview({ o }) {
  const k = o.kpis;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-px overflow-hidden border border-line bg-line sm:grid-cols-2 lg:grid-cols-4">
        <Kpi
          label="Net charges assessed"
          metric={k.netChargesAssessed}
          unit="PKR"
          hint="Charges posted, minus credits. Not cash."
        />
        <Kpi
          label="Net cash collected"
          metric={k.netCashCollected}
          unit="PKR"
          hint="Payments minus refunds."
        />
        <Kpi
          label="Outstanding receivables"
          metric={k.outstandingReceivables}
          unit="PKR"
          hint="Balances owed at period end."
        />
        <Kpi
          label="Deposits held"
          metric={k.depositsHeld}
          unit="PKR"
          hint="Refundable — never revenue."
        />
        <Kpi label="Reservations created" metric={k.reservationsCreated} unit="count" />
        <Kpi label="Rentals completed" metric={k.completedRentals} unit="count" />
        <Kpi
          label="Utilization"
          metric={k.utilizationPercent}
          unit="percent"
          hint="Checked-out ÷ in-service hours."
        />
        <Kpi
          label="Active waitlist"
          metric={k.activeWaitlist}
          unit="count"
          hint="Current snapshot."
        />
      </div>
      <Financial f={o.financial} compact />
    </div>
  );
}

function Financial({ f, compact = false }) {
  return (
    <div className="space-y-6">
      <ChartFigure
        title="Charges assessed and cash collected per day"
        description="Charges are amounts posted to rentals; cash is payments received minus refunds. Deposits are excluded from both."
        data={f.trend}
        columns={[
          ['date', 'Date'],
          ['chargesAssessed', 'Charges assessed', formatPKR],
          ['cashCollected', 'Cash collected', formatPKR],
        ]}
      >
        <ResponsiveContainer>
          <BarChart data={f.trend} margin={{ left: 8, right: 8 }}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="date" tickFormatter={(d) => d.slice(5)} fontSize={11} />
            <YAxis
              tickFormatter={(v) => (v >= 1000 ? `${v / 1000}k` : v)}
              fontSize={11}
              domain={[0, 'auto']}
            />
            <Tooltip formatter={(v) => formatPKR(v)} />
            <Legend />
            <Bar dataKey="chargesAssessed" name="Charges assessed (PKR)" fill={INK} />
            <Bar dataKey="cashCollected" name="Cash collected (PKR)" fill={ACCENT} />
          </BarChart>
        </ResponsiveContainer>
      </ChartFigure>
      {!compact && (
        <div className="grid gap-6 lg:grid-cols-3">
          <dl className="border border-line p-4 text-sm">
            <dt className="mb-2 font-semibold">Charges assessed</dt>
            {[
              ['Rental', f.chargesAssessed.rental],
              ['Extensions', f.chargesAssessed.extensions],
              ['Late fees', f.chargesAssessed.lateFees],
              ['Damage', f.chargesAssessed.damage],
              ['Missing accessories', f.chargesAssessed.missingAccessories],
              ['Adjustments (+)', f.chargesAssessed.adjustmentCharges],
              ['Credits (−)', f.chargesAssessed.adjustmentCredits],
              ['Net', f.chargesAssessed.net],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between border-b border-line py-1">
                <dd className="text-ink-soft">{k}</dd>
                <dd className="tabular-nums">{formatPKR(v)}</dd>
              </div>
            ))}
          </dl>
          <dl className="border border-line p-4 text-sm">
            <dt className="mb-2 font-semibold">Collections</dt>
            {[
              ['Payments received', f.collections.paymentsReceived],
              ['Refunds paid', f.collections.refundsPaid],
              ['Net cash collected', f.collections.netCashCollected],
              ['Settled from deposits', f.collections.settledFromDeposits],
              ['Outstanding (period end)', f.snapshotAtPeriodEnd.outstandingReceivables],
              ['Customer credit balances', f.snapshotAtPeriodEnd.customerCreditBalances],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between border-b border-line py-1">
                <dd className="text-ink-soft">{k}</dd>
                <dd className="tabular-nums">{formatPKR(v)}</dd>
              </div>
            ))}
          </dl>
          <dl className="border border-line p-4 text-sm" aria-label="Security deposits">
            <dt className="mb-2 font-semibold">Security deposits (not revenue)</dt>
            {[
              ['Collected', f.deposits.collected],
              ['Refunded', f.deposits.refunded],
              ['Applied to charges', f.deposits.appliedToCharges],
              ['Held at period end', f.snapshotAtPeriodEnd.depositsHeld],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between border-b border-line py-1">
                <dd className="text-ink-soft">{k}</dd>
                <dd className="tabular-nums">{formatPKR(v)}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

function Rentals({ r }) {
  const a = r.activity;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-px overflow-hidden border border-line bg-line sm:grid-cols-4">
        <Kpi
          label="Created"
          metric={{ value: a.created, comparison: r.comparison.created }}
          unit="count"
        />
        <Kpi
          label="Confirmed"
          metric={{ value: a.confirmed, comparison: r.comparison.confirmed }}
          unit="count"
        />
        <Kpi
          label="Cancelled"
          metric={{ value: a.cancelled, comparison: r.comparison.cancelled }}
          unit="count"
          hint={`Rate: ${value('percent', r.rates.cancellationRate)}`}
        />
        <Kpi label="Rejected" metric={{ value: a.rejected, comparison: null }} unit="count" />
        <Kpi
          label="Completed"
          metric={{ value: a.completed, comparison: r.comparison.completed }}
          unit="count"
        />
        <Kpi
          label="Missed pickups"
          metric={{ value: a.missedPickups, comparison: r.comparison.missedPickups }}
          unit="count"
        />
        <Kpi
          label="Extensions"
          metric={{ value: a.extensions, comparison: r.comparison.extensions }}
          unit="count"
          hint={`${value('percent', r.rates.extensionRate)} of checkouts`}
        />
        <Kpi
          label="Avg. actual duration"
          metric={{ value: a.averageActualHours, comparison: null }}
          unit="hours"
        />
      </div>
      <p className="text-xs text-muted">
        Snapshot now: {r.snapshotNow.active} active, {r.snapshotNow.overdue} overdue,{' '}
        {r.snapshotNow.pending} awaiting confirmation, {r.snapshotNow.awaitingInspection} awaiting
        inspection.
      </p>
      <ChartFigure
        title="Reservations created per day"
        description="Each reservation is counted once, on the day it was created (Pakistan time)."
        data={r.trend}
        columns={[
          ['date', 'Date'],
          ['created', 'Created'],
        ]}
      >
        <ResponsiveContainer>
          <BarChart data={r.trend}>
            <CartesianGrid strokeDasharray="3 3" vertical={false} />
            <XAxis dataKey="date" tickFormatter={(d) => d.slice(5)} fontSize={11} />
            <YAxis allowDecimals={false} fontSize={11} domain={[0, 'auto']} />
            <Tooltip />
            <Bar dataKey="created" name="Reservations created" fill={INK} />
          </BarChart>
        </ResponsiveContainer>
      </ChartFigure>
      <div className="border border-line p-4 text-sm">
        <p className="font-semibold">Current status of reservations created in this period</p>
        <ul className="mt-2 grid gap-1 sm:grid-cols-3">
          {Object.entries(r.createdStatusBreakdown).map(([s, n]) => (
            <li key={s}>
              {s.replaceAll('_', ' ')}: <span className="tabular-nums">{n}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Utilization({ u }) {
  const categories = u.byCategory.map((c) => ({
    name: c.category.name,
    utilization: c.utilizationPercent ?? 0,
    scheduled: c.scheduledOccupancyPercent ?? 0,
  }));
  return (
    <div className="space-y-6">
      <p className="text-xs text-muted">
        {u.methodology} {u.capacityNote}
      </p>
      <ChartFigure
        title="Utilization by category"
        description="Percentage of in-service hours units were checked out (0–100% scale)."
        data={categories}
        columns={[
          ['name', 'Category'],
          ['utilization', 'Utilization %'],
          ['scheduled', 'Scheduled future occupancy %'],
        ]}
      >
        <ResponsiveContainer>
          <BarChart data={categories} layout="vertical" margin={{ left: 24 }}>
            <CartesianGrid strokeDasharray="3 3" horizontal={false} />
            <XAxis type="number" domain={[0, 100]} unit="%" fontSize={11} />
            <YAxis type="category" dataKey="name" width={120} fontSize={11} />
            <Tooltip formatter={(v) => `${v}%`} />
            <Legend />
            <Bar dataKey="utilization" name="Utilization" fill={INK} />
            <Bar dataKey="scheduled" name="Scheduled future occupancy" fill={MUTED} />
          </BarChart>
        </ResponsiveContainer>
      </ChartFigure>
      <div className="overflow-x-auto border border-line">
        <table className="w-full min-w-[36rem] text-sm">
          <caption className="p-3 text-left font-semibold">Equipment performance</caption>
          <thead className="text-left text-xs text-muted">
            <tr>
              <th className="p-2">Equipment</th>
              <th className="p-2">Units</th>
              <th className="p-2">Checkouts</th>
              <th className="p-2">Out (h)</th>
              <th className="p-2">In service (h)</th>
              <th className="p-2">Maintenance (h)</th>
              <th className="p-2">Utilization</th>
            </tr>
          </thead>
          <tbody>
            {u.byEquipment.map((e) => (
              <tr key={e.equipment.id} className="border-t border-line">
                <td className="p-2">{e.equipment.name}</td>
                <td className="p-2 tabular-nums">{e.units}</td>
                <td className="p-2 tabular-nums">{e.checkouts}</td>
                <td className="p-2 tabular-nums">{e.checkedOutHours}</td>
                <td className="p-2 tabular-nums">{e.availableServiceHours}</td>
                <td className="p-2 tabular-nums">{e.maintenanceDowntimeHours}</td>
                <td className="p-2 tabular-nums">{value('percent', e.utilizationPercent)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {u.underutilized.length > 0 && (
        <p className="text-sm">
          Underutilized (&lt; 10%): {u.underutilized.map((e) => e.equipment.name).join(', ')}
        </p>
      )}
    </div>
  );
}

function Demand({ d }) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-px overflow-hidden border border-line bg-line sm:grid-cols-4">
        <Kpi
          label="Waitlist entries"
          metric={{ value: d.waitlist.entriesCreated, comparison: null }}
          unit="count"
        />
        <Kpi
          label="Active now"
          metric={{ value: d.waitlist.activeNow, comparison: null }}
          unit="count"
        />
        <Kpi
          label="Fulfilled"
          metric={{ value: d.waitlist.fulfilled, comparison: null }}
          unit="count"
        />
        <Kpi
          label="Expired unfulfilled"
          metric={{ value: d.waitlist.expired, comparison: null }}
          unit="count"
        />
        <Kpi
          label="New accounts"
          metric={{ value: d.customers.newAccounts, comparison: null }}
          unit="count"
        />
        <Kpi
          label="Renting customers"
          metric={{ value: d.customers.rentingCustomers, comparison: null }}
          unit="count"
        />
        <Kpi
          label="Returning renters"
          metric={{ value: d.customers.returningRenters, comparison: null }}
          unit="count"
        />
        <Kpi
          label="Repeat bookers"
          metric={{ value: d.customers.customersWithRepeatBookings, comparison: null }}
          unit="count"
        />
      </div>
      <p className="text-xs text-muted">
        {d.waitlist.note} Aggregates only — no customer identities.
      </p>
      {d.waitlist.byEquipment.length === 0 ? (
        <EmptyState title="No waitlist demand in this period" />
      ) : (
        <table className="w-full text-sm">
          <caption className="text-left font-semibold">Waitlist demand by equipment</caption>
          <thead className="text-left text-xs text-muted">
            <tr>
              <th>Equipment</th>
              <th>Entries</th>
              <th>Unfulfilled</th>
              <th>Notifications</th>
            </tr>
          </thead>
          <tbody>
            {d.waitlist.byEquipment.map((e) => (
              <tr key={e.equipment.id} className="border-t border-line">
                <td>{e.equipment.name}</td>
                <td className="tabular-nums">{e.entries}</td>
                <td className="tabular-nums">{e.unfulfilledEntries}</td>
                <td className="tabular-nums">{e.notificationsSent}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {d.mostRequested.length > 0 && (
        <p className="text-sm">
          Most requested in reservations:{' '}
          {d.mostRequested.map((e) => `${e.equipment.name} (${e.reservations})`).join(', ')}
        </p>
      )}
    </div>
  );
}

function AiPanel({ query }) {
  const insights = useResource(
    (signal) => vendorAiApi.insights({ signal }).then((r) => r.items),
    'ai-insights',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState(null);
  const latest = insights.data?.[0] ?? null;

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      await vendorAiApi.generateInsights(query);
      insights.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function ask(event) {
    event.preventDefault();
    setAsking(true);
    setAskError(null);
    try {
      const { answer: a } = await vendorAiApi.ask({ ...query, question });
      setAnswer(a);
    } catch (e) {
      setAskError(e);
    } finally {
      setAsking(false);
    }
  }

  return (
    <section
      aria-labelledby="ai-insights-heading"
      className="space-y-4 border border-line bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="ai-insights-heading" className="text-base font-semibold">
          AI insights
        </h2>
        <button type="button" className={buttonStyles.secondary} onClick={generate} disabled={busy}>
          {busy ? 'Interpreting…' : 'Generate insights for this period'}
        </button>
      </div>
      <p className="text-xs text-muted">
        The AI interprets the verified figures above; it never changes prices, inventory or records.
        Interpretations are not financial calculations.
      </p>
      {error && <FormMessage>{error.message} The figures above are unaffected.</FormMessage>}
      {insights.status === 'error' ? (
        <LoadError error={insights.error} onRetry={insights.reload} what="insights" />
      ) : !latest ? (
        <p className="text-sm text-muted">No insights generated yet.</p>
      ) : (
        <article aria-label="Latest insights" className="space-y-3">
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
            {latest.source === 'gemini'
              ? `AI (${latest.model})`
              : 'Mock test insights — not real AI'}{' '}
            · {latest.period.from} to {latest.period.to} · generated{' '}
            {formatDateTime(latest.generatedAt)}
            {latest.outdated && (
              <StatusBadge tone="warning">Historical snapshot — data has changed since</StatusBadge>
            )}
          </p>
          <p className="text-sm">{latest.result.overview}</p>
          {latest.result.limitations.map((l) => (
            <p key={l} className="text-xs text-accent-strong">
              {l}
            </p>
          ))}
          <ul className="space-y-3">
            {latest.result.insights.map((i) => (
              <li
                key={i.title}
                className="border-l-2 border-accent pl-3 text-sm"
                data-testid="ai-insight"
              >
                <p className="font-medium">{i.title}</p>
                <p className="text-xs text-ink-soft">
                  {i.metrics.map((m) => `${m.label}: ${value(m.unit, m.value)}`).join(' · ')}
                </p>
                <p>{i.interpretation}</p>
                <p className="text-ink-soft">Suggested: {i.suggestedAction}</p>
                {i.limitations && <p className="text-xs text-muted">Limitation: {i.limitations}</p>}
                {i.action && (
                  <Link to={i.action.path} className="text-xs underline underline-offset-2">
                    {i.action.label}
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </article>
      )}
      <form
        onSubmit={ask}
        className="space-y-2 border-t border-line pt-4"
        aria-label="Ask about your analytics"
      >
        <label htmlFor="analytics-question" className="text-sm font-medium">
          Ask about this period
        </label>
        <input
          id="analytics-question"
          className={inputStyles}
          maxLength={500}
          value={question}
          placeholder="Which equipment was rented most frequently? How much money is outstanding?"
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button
          type="submit"
          className={buttonStyles.primary}
          disabled={asking || question.trim().length < 3}
        >
          {asking ? 'Answering…' : 'Ask'}
        </button>
        {askError && <FormMessage>{askError.message}</FormMessage>}
        {answer && (
          <div className="space-y-1 text-sm" aria-label="Analytics answer">
            <p>{answer.result.answer}</p>
            <p className="text-xs text-muted">
              {answer.source === 'gemini' ? 'AI answer' : 'Mock test answer — not real AI'} · Data:{' '}
              {answer.result.sources.map((s) => s.tool).join(', ')}
            </p>
            {answer.result.actions.map((a) => (
              <Link key={a.type} to={a.path} className="mr-3 text-xs underline">
                {a.label}
              </Link>
            ))}
          </div>
        )}
      </form>
    </section>
  );
}

/** Vendor analytics: deterministic figures first, AI interpretation on request. */
export default function AnalyticsPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(([t]) => t === params.get('tab')) ? params.get('tab') : 'overview';
  const preset = params.get('preset') ?? '30d';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const category = params.get('category') ?? '';
  const query = {
    preset,
    ...(preset === 'custom' && from && to && { from, to }),
    ...(category && { category }),
  };
  const ready = preset !== 'custom' || (from && to);
  const data = useResource(
    (signal) => (ready ? vendorAiApi.overview(query, { signal }) : Promise.resolve(null)),
    `analytics-${JSON.stringify(query)}-${ready}`,
  );
  const categories = useResource(
    (signal) => catalogApi.categories({ signal }).then((r) => r.items),
    'analytics-categories',
  );
  const update = (changes) =>
    setParams({
      tab,
      preset,
      ...(from && { from }),
      ...(to && { to }),
      ...(category && { category }),
      ...changes,
    });

  return (
    <div className="space-y-6 pb-12">
      <PageHeader
        title="Analytics"
        meta={
          <span>
            Figures computed from RentFlow records (Pakistan time). Deposits are never counted as
            revenue; no profit is shown because costs are not recorded.
          </span>
        }
      />
      <div className="flex flex-wrap items-end gap-3" aria-label="Reporting period">
        <label className="text-sm">
          <span className="block text-xs text-muted">Period</span>
          <select
            className={filterSelectStyles}
            value={preset}
            onChange={(e) => update({ preset: e.target.value })}
            aria-label="Reporting period preset"
          >
            {PRESETS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        {preset === 'custom' && (
          <>
            <label className="text-sm">
              <span className="block text-xs text-muted">From</span>
              <input
                type="date"
                className={inputStyles}
                value={from}
                onChange={(e) => update({ from: e.target.value })}
                aria-label="From date"
              />
            </label>
            <label className="text-sm">
              <span className="block text-xs text-muted">To</span>
              <input
                type="date"
                className={inputStyles}
                value={to}
                onChange={(e) => update({ to: e.target.value })}
                aria-label="To date"
              />
            </label>
          </>
        )}
        <label className="text-sm">
          <span className="block text-xs text-muted">Category (utilization)</span>
          <select
            className={filterSelectStyles}
            value={category}
            onChange={(e) => update({ category: e.target.value })}
            aria-label="Category filter"
          >
            <option value="">All categories</option>
            {(categories.data ?? []).map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <nav
        aria-label="Analytics sections"
        className="flex gap-5 overflow-x-auto border-b border-line"
      >
        {TABS.map(([t, label]) => (
          <button
            key={t}
            type="button"
            className={`-mb-px border-b-2 pb-2 text-sm ${tab === t ? 'border-ink font-medium' : 'border-transparent text-muted hover:text-ink'}`}
            aria-current={tab === t ? 'page' : undefined}
            onClick={() => update({ tab: t })}
          >
            {label}
          </button>
        ))}
      </nav>
      {!ready ? (
        <p className="text-sm text-muted">Choose both dates for a custom range.</p>
      ) : data.status === 'error' ? (
        <LoadError error={data.error} onRetry={data.reload} what="analytics" />
      ) : !data.data ? (
        <LoadingState label="Calculating analytics" />
      ) : (
        <div className={data.status === 'loading' ? 'opacity-60' : ''}>
          <p className="mb-4 text-xs text-muted">
            {data.data.period.from} to {data.data.period.to} ({data.data.period.days} days) ·
            compared with {data.data.period.previous.from} to {data.data.period.previous.to}
          </p>
          {tab === 'overview' && <Overview o={data.data} />}
          {tab === 'financial' && <Financial f={data.data.financial} />}
          {tab === 'rentals' && <Rentals r={data.data.rentals} />}
          {tab === 'utilization' && <Utilization u={data.data.utilization} />}
          {tab === 'demand' && <Demand d={data.data.demand} />}
        </div>
      )}
      {ready && <AiPanel query={query} />}
    </div>
  );
}
