import { CalendarRange } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Card from '../../components/ui/Card.jsx';
import InlineDate from '../../components/ui/InlineDate.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { TabPanel, Tabs } from '../../components/ui/Tabs.jsx';
import { useResource } from '../../lib/useResource.js';
import { catalogApi } from '../catalog/catalog.api.js';
import AnalyticsAi from './analytics/AnalyticsAi.jsx';
import {
  Demand,
  Financials,
  MaintenanceIndicators,
  Overview,
  Rentals,
  Utilization,
} from './analytics/sections.jsx';
import { periodLabel } from './analytics/format.js';
import { vendorAiApi } from './vendorAi.api.js';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'financial', label: 'Financials' },
  { id: 'rentals', label: 'Rental activity' },
  { id: 'utilization', label: 'Utilization' },
  { id: 'demand', label: 'Demand and customers' },
  { id: 'maintenance', label: 'Maintenance' },
];
const PRESETS = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'month', label: 'Current month' },
  { value: 'custom', label: 'Custom range' },
];

/** Vendor analytics: deterministic figures first, AI interpretation on request below them. */
export default function AnalyticsPage() {
  const [params, setParams] = useUrlSearchParams();
  const tab = TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'overview';
  const preset = params.get('preset') ?? '30d';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const category = params.get('category') ?? '';
  const custom = preset === 'custom';
  const reversed = custom && from && to && from > to;
  const ready = !custom || (from && to && !reversed);
  const query = {
    preset,
    ...(custom && from && to && { from, to }),
    ...(category && { category }),
  };
  const data = useResource(
    (signal) => (ready ? vendorAiApi.overview(query, { signal }) : Promise.resolve(null)),
    `analytics-${JSON.stringify(query)}-${ready}`,
  );
  const categories = useResource(
    (signal) => catalogApi.categories({ signal }).then((r) => r.items),
    'analytics-categories',
  );
  const update = (changes) =>
    setParams(
      Object.fromEntries(
        Object.entries({ tab, preset, from, to, category, ...changes }).filter(([, v]) => v),
      ),
    );
  // Two quick date edits must not overwrite each other: the URL (and so `from` /
  // `to`) only updates after a render, so the pending pair is kept in a ref and
  // re-synchronised with the URL after each commit (e.g. back navigation).
  const dates = useRef({ from, to });
  useEffect(() => {
    dates.current = { from, to };
  }, [from, to]);
  const setDate = (key, value) => {
    dates.current = { ...dates.current, [key]: value };
    update({ from: dates.current.from, to: dates.current.to });
  };
  const d = data.data;
  const updating = data.status === 'loading' && d;
  const invalid = data.status === 'error' && data.error?.status === 422;

  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Analytics"
        description="Figures computed from RentFlow records. Deposits are never counted as revenue; no profit is shown because costs are not recorded."
      />

      <Card as="section" aria-label="Period selection" className="p-3 sm:p-4">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-center">
          <InlineSelect
            label="Reporting period"
            prefix="Period"
            icon={CalendarRange}
            value={preset}
            onChange={(value) => update({ preset: value })}
            options={PRESETS}
            className="lg:w-60"
          />
          {custom && (
            <>
              <InlineDate
                label="From date"
                prefix="From"
                value={from}
                onChange={(value) => setDate('from', value)}
                className="lg:w-44"
              />
              <InlineDate
                label="To date"
                prefix="To"
                value={to}
                onChange={(value) => setDate('to', value)}
                className="lg:w-44"
              />
            </>
          )}
          <InlineSelect
            label="Category (utilization)"
            prefix="Category"
            value={category}
            onChange={(value) => update({ category: value })}
            options={[
              { value: '', label: 'All categories' },
              ...(categories.data ?? []).map((c) => ({ value: c.slug, label: c.name })),
            ]}
            className="lg:w-60"
          />
        </div>
        <p className="mt-2.5 text-[0.8125rem] leading-5 text-muted" aria-live="polite">
          {!ready ? null : d && !updating ? (
            <>
              <span className="font-medium text-ink">{periodLabel(d.period)}</span> ·{' '}
              {d.period.days} days · compared with {periodLabel(d.period.previous)} · Pakistan
              business dates (Asia/Karachi). The category filter applies to utilization only.
            </>
          ) : updating ? (
            'Updating figures for the selected period…'
          ) : null}
        </p>
      </Card>

      {reversed ? (
        <FormMessage>The start date must be on or before the end date.</FormMessage>
      ) : !ready ? (
        <p className="rounded-lg border border-dashed border-line-strong/60 px-4 py-6 text-center text-sm text-muted">
          Choose both dates for a custom range.
        </p>
      ) : invalid ? (
        <FormMessage>
          {data.error.message} Ranges can cover at most 366 days and end at most 90 days ahead.
        </FormMessage>
      ) : data.status === 'error' ? (
        <LoadError error={data.error} onRetry={data.reload} what="analytics" />
      ) : !d ? (
        <LoadingState label="Calculating analytics" />
      ) : (
        <div>
          <Tabs
            idBase="analytics"
            label="Analytics sections"
            value={tab}
            onChange={(id) => update({ tab: id })}
            items={TABS}
          />
          <TabPanel
            idBase="analytics"
            id={tab}
            className={`pt-5 transition-opacity ${updating ? 'opacity-50' : ''}`}
          >
            {updating && (
              <p className="sr-only" role="status">
                Showing the previous figures until the update finishes.
              </p>
            )}
            {tab === 'overview' && <Overview o={d} />}
            {tab === 'financial' && <Financials f={d.financial} />}
            {tab === 'rentals' && <Rentals r={d.rentals} />}
            {tab === 'utilization' && <Utilization u={d.utilization} />}
            {tab === 'demand' && <Demand d={d.demand} />}
            {tab === 'maintenance' && <MaintenanceIndicators u={d.utilization} />}
          </TabPanel>
        </div>
      )}
      {/* Rendered once figures exist: below them, and never pushed down by them (layout shift). */}
      {ready && d && <AnalyticsAi query={query} period={updating ? null : d.period} />}
    </div>
  );
}
