import { ArrowRight, BellRing, RefreshCw, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formatPKR } from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import AssistantAvatar from '../assistant/AssistantAvatar.jsx';
import BriefingDeliverySettings from './BriefingDeliverySettings.jsx';
import { businessAiApi } from './businessAi.api.js';

/**
 * Batch AI-4 — the AI Daily Business Briefing on the vendor dashboard. The backend caches it
 * per Karachi day; "Refresh" recomputes (server cooldown + lease prevent duplicate model
 * calls). Figures and recommendations come from RentFlow's records; Flo only orders and
 * explains them. When AI is unavailable the deterministic briefing is shown and labelled.
 */

const TIME = new Intl.DateTimeFormat('en-PK', {
  timeZone: 'Asia/Karachi',
  hour: 'numeric',
  minute: '2-digit',
  day: 'numeric',
  month: 'short',
});

const PRIORITY = {
  high: { dot: 'bg-danger', label: 'Urgent' },
  medium: { dot: 'bg-warning', label: 'Today' },
  low: { dot: 'bg-sage', label: 'When possible' },
};

function sourceText(b) {
  if (b.source === 'gemini' || b.source === 'mock') return 'Prioritised by Flo';
  return b.fallbackReason === 'AI_DISABLED'
    ? 'Standard summary (AI is turned off)'
    : 'Standard summary (AI was unavailable)';
}

function Stat({ label, value, tone = 'text-ink' }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-2">
      <p className={`font-display text-lg leading-6 font-semibold tabular-nums ${tone}`}>{value}</p>
      <p className="text-[0.75rem] leading-4 text-muted">{label}</p>
    </div>
  );
}

export default function DailyBriefingCard() {
  const resource = useResource((signal) => businessAiApi.briefing({ signal }), 'daily-briefing');
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState(null);
  const [showSettings, setShowSettings] = useState(false);
  const b = resource.data?.briefing;

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setNotice(null);
    try {
      const result = await businessAiApi.refreshBriefing();
      resource.setData(result);
      if (result.throttled) setNotice('Just refreshed — showing the latest briefing.');
      else if (result.inProgress) setNotice('A refresh is already in progress.');
    } catch (error) {
      setNotice(error?.message ?? 'The briefing could not be refreshed.');
    } finally {
      setRefreshing(false);
    }
  }

  const c = b?.facts?.counts;
  return (
    <Card
      as="section"
      aria-labelledby="briefing-heading"
      className="p-5"
      data-testid="daily-briefing"
    >
      <CardHeader
        id="briefing-heading"
        title={
          <span className="flex items-center gap-2">
            <AssistantAvatar
              size="sm"
              state={
                refreshing || resource.status === 'loading'
                  ? 'processing'
                  : resource.status === 'error' && !b
                    ? 'error'
                    : b
                      ? 'explaining'
                      : 'idle'
              }
            />
            Daily briefing
          </span>
        }
        description={
          b ? (
            <span data-testid="briefing-generated">
              Generated {TIME.format(new Date(b.generatedAt))} · {sourceText(b)}
              {b.stale ? ' · from an earlier day, refresh for today' : ''}
            </span>
          ) : (
            'Your operations for today, from RentFlow’s records.'
          )
        }
        actions={
          <>
            <button
              type="button"
              className={buttonClass('ghost', 'sm')}
              onClick={() => setShowSettings((v) => !v)}
              aria-expanded={showSettings}
            >
              <BellRing aria-hidden="true" />
              WhatsApp
            </button>
            <button
              type="button"
              className={buttonClass('secondary', 'sm')}
              onClick={refresh}
              disabled={refreshing || resource.status === 'loading'}
              aria-busy={refreshing}
            >
              <RefreshCw aria-hidden="true" className={refreshing ? 'animate-spin' : ''} />
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </>
        }
      />
      {notice && (
        <p role="status" className="mt-2 text-xs text-muted">
          {notice}
        </p>
      )}
      {showSettings && <BriefingDeliverySettings />}

      {resource.status === 'error' && !b ? (
        <div className="mt-3">
          <LoadError error={resource.error} onRetry={resource.reload} what="the briefing" />
        </div>
      ) : !b ? (
        <div className="mt-4 space-y-3" aria-hidden="true">
          <Skeleton className="h-5 w-2/3 rounded" />
          <Skeleton className="h-16 w-full rounded-xl" />
        </div>
      ) : (
        <>
          <div className="mt-4 rounded-2xl bg-sf-tint px-4 py-3">
            <p className="flex items-start gap-2 font-display text-[0.95rem] font-semibold text-forest">
              <Sparkles aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              {b.headline}
            </p>
            <p className="mt-1 text-sm leading-6 text-ink-soft">{b.summary}</p>
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Pickups today" value={c.pickupsToday} />
            <Stat label="Returns due today" value={c.returnsDueToday} />
            <Stat label="To prepare" value={c.rentalsToPrepare} />
            <Stat label="Pending requests" value={c.pendingRequests} />
            <Stat label="Extension requests" value={c.pendingExtensionRequests} />
            <Stat
              label="Overdue"
              value={c.overdueRentals}
              tone={c.overdueRentals ? 'text-danger-ink' : 'text-ink'}
            />
            <Stat label="Outstanding" value={formatPKR(b.facts.money.outstandingReceivables)} />
            <Stat
              label="Shortages / conflicts"
              value={b.facts.shortages.length + b.facts.maintenanceConflicts.length}
              tone={
                b.facts.shortages.length + b.facts.maintenanceConflicts.length
                  ? 'text-warning-ink'
                  : 'text-ink'
              }
            />
          </div>

          {b.recommendations.length > 0 ? (
            <ol className="mt-4 divide-y divide-line" aria-label="Recommended actions">
              {b.recommendations.slice(0, 6).map((r) => (
                <li
                  key={r.key}
                  className="flex items-start gap-3 py-2.5"
                  data-testid={`briefing-${r.key}`}
                >
                  <span
                    className={`mt-1.5 size-2 shrink-0 rounded-full ${PRIORITY[r.priority]?.dot ?? 'bg-sage'}`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">
                      <span className="sr-only">{PRIORITY[r.priority]?.label}: </span>
                      {r.title}
                    </p>
                    <p className="text-[0.8125rem] leading-5 text-muted">{r.reason ?? r.detail}</p>
                  </div>
                  {r.link && (
                    <Link
                      to={r.link}
                      className="shrink-0 text-xs font-medium text-forest hover:underline"
                    >
                      Open
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p className="mt-4 text-sm text-muted">Nothing needs attention right now.</p>
          )}
          <Link
            to="/vendor/flo"
            className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-forest hover:underline"
          >
            Ask Flo for Business for details (“brief me”)
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Link>
        </>
      )}
    </Card>
  );
}
