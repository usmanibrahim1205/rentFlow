import { useEffect, useRef } from 'react';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextField from '../../components/form/TextField.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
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
    <div className="space-y-6 pb-12">
      <PageHeader
        title="Analytics"
        meta={
          <span>
            Figures computed from RentFlow records. Deposits are never counted as revenue; no profit
            is shown because costs are not recorded.
          </span>
        }
      />

      <section
        aria-label="Period selection"
        className="flex flex-wrap items-end gap-3 border-y border-line py-4"
      >
        <SelectField
          label="Reporting period"
          className="w-full sm:w-48"
          value={preset}
          onChange={(e) => update({ preset: e.target.value })}
          options={PRESETS}
        />
        {custom && (
          <>
            <TextField
              type="date"
              label="From date"
              className="w-full sm:w-44"
              value={from}
              onChange={(e) => setDate('from', e.target.value)}
            />
            <TextField
              type="date"
              label="To date"
              className="w-full sm:w-44"
              value={to}
              onChange={(e) => setDate('to', e.target.value)}
            />
          </>
        )}
        <SelectField
          label="Category (utilization)"
          className="w-full sm:w-52"
          value={category}
          onChange={(e) => update({ category: e.target.value })}
          options={[
            { value: '', label: 'All categories' },
            ...(categories.data ?? []).map((c) => ({ value: c.slug, label: c.name })),
          ]}
        />
        <p className="w-full type-caption text-muted" aria-live="polite">
          {!ready ? null : d && !updating ? (
            <>
              <span className="font-medium text-ink">{periodLabel(d.period)}</span> ·{' '}
              {d.period.days} days · compared with {periodLabel(d.period.previous)} · Pakistan
              business dates (Asia/Karachi)
            </>
          ) : updating ? (
            'Updating figures for the selected period…'
          ) : null}
        </p>
      </section>

      {reversed ? (
        <FormMessage>The start date must be on or before the end date.</FormMessage>
      ) : !ready ? (
        <p className="text-sm text-muted">Choose both dates for a custom range.</p>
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
            className={`pt-6 transition-opacity ${updating ? 'opacity-50' : ''}`}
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
