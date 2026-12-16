import { ChevronDown, RefreshCw, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import Card from '../../components/ui/Card.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import Link from '../../components/ui/Link.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formatPKR } from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import AssistantAvatar from '../assistant/AssistantAvatar.jsx';
import { businessAiApi } from '../business-assistant/businessAi.api.js';

/**
 * Batch AI-4 — inventory intelligence on the vendor Equipment page. All figures are computed
 * by the backend (AI-2 metric definitions); Flo only explains and orders the evidence-based
 * suggestions. Cached per period and day; "Refresh" recomputes. Nothing is changed
 * automatically: each suggestion links to the equipment record for staff to decide.
 */

const PERIODS = [
  { value: 'last_30_days', label: 'Last 30 days' },
  { value: 'last_90_days', label: 'Last 90 days' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'this_year', label: 'This year' },
];

const GROUPS = [
  { key: 'frequentlyRented', label: 'Frequently rented', tone: 'text-forest' },
  { key: 'highUtilization', label: 'High utilization', tone: 'text-forest' },
  { key: 'underutilized', label: 'Underutilized', tone: 'text-warning-ink' },
  { key: 'idle', label: 'Idle', tone: 'text-warning-ink' },
  { key: 'shortages', label: 'Upcoming shortages', tone: 'text-danger-ink' },
  { key: 'insufficientHistory', label: 'Too little history', tone: 'text-muted' },
];

const TIME = new Intl.DateTimeFormat('en-PK', {
  timeZone: 'Asia/Karachi',
  hour: 'numeric',
  minute: '2-digit',
  day: 'numeric',
  month: 'short',
});

const percent = (v) => (v === null || v === undefined ? '—' : `${v}%`);

export default function InventoryInsights() {
  const [period, setPeriod] = useState('last_30_days');
  const [open, setOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState(null);
  const resource = useResource(
    (signal) => businessAiApi.inventoryInsights(period, { signal }),
    ['inventory-insights', period],
  );
  const v = resource.data?.insights;

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setNotice(null);
    try {
      const result = await businessAiApi.refreshInventoryInsights(period);
      resource.setData(result);
      if (result.throttled) setNotice('Just refreshed — showing the latest insights.');
    } catch (error) {
      setNotice(error?.message ?? 'The insights could not be refreshed.');
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <Card
      as="section"
      aria-labelledby="insights-heading"
      className="p-4 sm:p-5"
      data-testid="inventory-insights"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <AssistantAvatar
            variant="business"
            size="md"
            state={
              refreshing || resource.status === 'loading'
                ? 'searching'
                : resource.status === 'error' && !v
                  ? 'error'
                  : v && open
                    ? 'explaining'
                    : 'welcome'
            }
          />
          <div className="min-w-0">
            <h2 id="insights-heading" className="text-base font-semibold text-ink">
              Inventory insights
            </h2>
            {v && (
              <p className="text-[0.8125rem] text-muted" data-testid="insights-generated">
                {v.period.label} · generated {TIME.format(new Date(v.generatedAt))} ·{' '}
                {v.source === 'fallback' ? 'standard summary (AI unavailable)' : 'explained by Flo'}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <InlineSelect label="Period" value={period} onChange={setPeriod} options={PERIODS} />
          <button
            type="button"
            className={buttonClass('secondary', 'sm')}
            onClick={refresh}
            disabled={refreshing || resource.status === 'loading'}
          >
            <RefreshCw aria-hidden="true" className={refreshing ? 'animate-spin' : ''} />
            {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </div>
      {notice && (
        <p role="status" className="mt-2 text-xs text-muted">
          {notice}
        </p>
      )}

      {resource.status === 'error' && !v ? (
        // Secondary panel: a quiet message, so the page's own errors stay the only alert.
        <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-muted">
          Inventory insights are unavailable right now.
          <button type="button" className={buttonClass('ghost', 'sm')} onClick={resource.reload}>
            Try loading insights again
          </button>
        </p>
      ) : !v ? (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-6" aria-hidden="true">
          {GROUPS.map((g) => (
            <Skeleton key={g.key} className="h-14 rounded-xl" />
          ))}
        </div>
      ) : (
        <>
          <p className="mt-3 flex items-start gap-2 rounded-2xl bg-sf-tint px-3 py-2.5 text-sm text-ink">
            <Sparkles aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-forest" />
            <span>
              <span className="font-semibold text-forest">{v.headline}</span> {v.summary}
            </span>
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
            {GROUPS.map((g) => (
              <div key={g.key} className="rounded-xl border border-line bg-surface px-3 py-2">
                <p className={`font-display text-lg font-semibold tabular-nums ${g.tone}`}>
                  {v.groups[g.key]?.length ?? 0}
                </p>
                <p className="text-[0.75rem] text-muted">{g.label}</p>
              </div>
            ))}
          </div>

          {v.recommendations.length > 0 && (
            <ul className="mt-3 divide-y divide-line" aria-label="Suggestions">
              {v.recommendations.slice(0, open ? 12 : 4).map((r) => (
                <li key={r.key} className="flex items-start justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink">{r.title}</p>
                    <p className="text-[0.8125rem] leading-5 text-muted">
                      {r.reason ? `${r.reason} ` : ''}
                      <span className="text-ink-soft">Evidence: {r.evidence}</span>
                    </p>
                  </div>
                  <Link
                    to={r.link}
                    className="shrink-0 text-xs font-medium text-forest hover:underline"
                  >
                    Open
                  </Link>
                </li>
              ))}
            </ul>
          )}

          <button
            type="button"
            className={`${buttonClass('ghost', 'sm')} mt-2`}
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            <ChevronDown aria-hidden="true" className={open ? 'rotate-180' : ''} />
            {open ? 'Hide ranking' : 'Show equipment ranking'}
          </button>

          {open && (
            <div className="mt-2 overflow-x-auto">
              <table className="w-full min-w-[40rem] text-left text-xs">
                <caption className="sr-only">Equipment ranked by rental revenue</caption>
                <thead className="text-muted">
                  <tr>
                    <th className="py-1.5 pr-2 font-medium">#</th>
                    <th className="py-1.5 pr-2 font-medium">Equipment</th>
                    <th className="py-1.5 pr-2 text-right font-medium">Rental revenue</th>
                    <th className="py-1.5 pr-2 text-right font-medium">Share</th>
                    <th className="py-1.5 pr-2 text-right font-medium">Utilization</th>
                    <th className="py-1.5 pr-2 text-right font-medium">Checkouts</th>
                    <th className="py-1.5 font-medium">Now</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {v.rows.slice(0, 15).map((r) => (
                    <tr key={r.key}>
                      <td className="py-1.5 pr-2 tabular-nums">{r.rank}</td>
                      <td className="py-1.5 pr-2">
                        <Link to={r.link} className="font-medium text-ink hover:underline">
                          {r.name}
                        </Link>
                        {r.note && <p className="text-muted">{r.note}</p>}
                      </td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">
                        {formatPKR(r.history.revenue)}
                      </td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">
                        {percent(r.history.revenueSharePercent)}
                      </td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">
                        {r.history.sufficient
                          ? percent(r.history.utilizationPercent)
                          : 'Too little history'}
                      </td>
                      <td className="py-1.5 pr-2 text-right tabular-nums">{r.history.checkouts}</td>
                      <td className="py-1.5 text-ink-soft">
                        {r.current.inService} in service
                        {r.current.inMaintenance ? ` · ${r.current.inMaintenance} maintenance` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-[0.75rem] leading-5 text-muted">
                {v.definitions.utilization} {v.definitions.insufficientHistory}{' '}
                {v.definitions.current}
              </p>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
