import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import Link from '../../../components/ui/Link.jsx';
import { linkTo } from '../../../lib/routing.js';
import TextField from '../../../components/form/TextField.jsx';
import Button from '../../../components/ui/Button.jsx';
import IconTile from '../../../components/ui/IconTile.jsx';
import LoadError from '../../../components/ui/LoadError.jsx';
import SectionHeader from '../../../components/ui/SectionHeader.jsx';
import StatusBadge from '../../../components/ui/StatusBadge.jsx';
import { formatDateTime } from '../../../lib/time.js';
import { useResource } from '../../../lib/useResource.js';
import { AiBlock, AiError, Limitations, ProviderNotice } from '../aiPresentation.jsx';
import { providerUnavailable, useVendorAiStatus } from '../aiStatus.js';
import { vendorAiApi } from '../vendorAi.api.js';
import { fmt, periodLabel } from './format.js';

// Starters map onto the six read-only analytics tools the backend exposes.
const STARTERS = [
  'Which equipment had the highest utilization?',
  'How did rental activity change compared with the previous period?',
  'Which equipment has the most waitlist demand?',
  'How much remains outstanding?',
  'Which equipment needs maintenance review?',
];
const TOOL_LABELS = {
  financialSummary: 'Financial summary',
  rentalActivity: 'Rental activity',
  equipmentUtilization: 'Equipment utilization',
  demandSummary: 'Demand summary',
  maintenanceReview: 'Maintenance review',
  comparePeriods: 'Period comparison',
};
const CATEGORY_LABELS = {
  financial: 'Financial',
  rentals: 'Rental activity',
  utilization: 'Utilization',
  demand: 'Demand',
  maintenance: 'Maintenance',
};

const samePeriod = (a, b) => a && b && a.from === b.from && a.to === b.to;

function Insight({ i }) {
  return (
    <li
      className="space-y-2 border-t border-line pt-3 first:border-t-0 first:pt-0"
      data-testid="ai-insight"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-medium text-ink">{i.title}</p>
        {i.category && (
          <StatusBadge tone="neutral">{CATEGORY_LABELS[i.category] ?? i.category}</StatusBadge>
        )}
      </div>
      {i.metrics?.length > 0 && (
        <div>
          <p className="type-caption font-semibold text-ink-soft">Verified figures</p>
          <dl className="mt-1 grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {i.metrics.map((m) => (
              <div
                key={m.key}
                className="flex justify-between gap-3 border-b border-line py-1 type-caption"
              >
                <dt className="text-ink-soft">{m.label}</dt>
                <dd className="text-right font-medium text-ink tabular-nums">
                  {fmt(m.unit, m.value)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}
      <p>
        <span className="type-caption font-semibold text-ink-soft">Interpretation: </span>
        {i.interpretation}
      </p>
      <p>
        <span className="type-caption font-semibold text-ink-soft">Suggested review: </span>
        {i.suggestedAction}
      </p>
      {i.limitations && <p className="type-caption text-muted">Limitation: {i.limitations}</p>}
      {i.action && (
        <Link
          {...linkTo(i.action.path)}
          className="inline-block text-sm underline underline-offset-4"
        >
          {i.action.label}
        </Link>
      )}
    </li>
  );
}

function InsightRecord({ record, selectedPeriod, label = 'Latest insights' }) {
  const otherPeriod = selectedPeriod && !samePeriod(record.period, selectedPeriod);
  return (
    <AiBlock
      aria-label={label}
      label={label}
      title="AI business insights"
      source={record.source}
      model={record.model}
      kind="insights"
      at={record.generatedAt}
      meta={
        <>
          {record.outdated && (
            <StatusBadge tone="warning" wrap>
              Historical snapshot — data has changed since
            </StatusBadge>
          )}
          {otherPeriod && (
            <StatusBadge tone="info" wrap>
              Describes a different period
            </StatusBadge>
          )}
        </>
      }
    >
      <p className="type-caption text-ink-soft">
        Reporting period: {periodLabel(record.period)}
        {otherPeriod && ` — not the period selected above (${periodLabel(selectedPeriod)}).`}
      </p>
      <p className="text-ink">{record.result.overview}</p>
      <Limitations items={record.result.limitations} />
      <ul className="space-y-3">
        {record.result.insights.map((i) => (
          <Insight key={i.title} i={i} />
        ))}
      </ul>
      <p className="type-caption text-ink-soft">
        Interpretations of the figures above, not calculations. Correlations are not causes and
        nothing is a forecast. No price, inventory, reservation or policy is changed.
      </p>
    </AiBlock>
  );
}

function Insights({ query, period, textProvider }) {
  const insights = useResource(
    (signal) => vendorAiApi.insights({ signal }).then((r) => r.items),
    'ai-insights',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [viewing, setViewing] = useState(null);
  const items = insights.data ?? [];
  const matching = items.find((x) => samePeriod(x.period, period));
  const shown = items.find((x) => x.id === viewing) ?? matching ?? items[0] ?? null;

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      await vendorAiApi.generateInsights(query);
      setViewing(null);
      insights.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-labelledby="ai-insights-heading"
      className="min-w-0 space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5"
    >
      <SectionHeader
        id="ai-insights-heading"
        rule={false}
        title="AI insights"
        description={`On request, the verified aggregate figures for ${period ? periodLabel(period) : 'this period'} are sent to the AI provider for interpretation. No customer names or contact details are sent.`}
        actions={
          <Button
            variant="secondary"
            onClick={generate}
            loading={busy}
            loadingLabel="Interpreting…"
            disabled={providerUnavailable(textProvider)}
          >
            Generate insights for this period
          </Button>
        }
      />
      <ProviderNotice provider={textProvider} manual="The analytics above are unaffected." />
      <AiError error={error} unaffected="The figures above are unaffected." />
      {insights.status === 'error' ? (
        <LoadError error={insights.error} onRetry={insights.reload} what="insights" />
      ) : !shown ? (
        insights.data && <p className="text-sm text-muted">No insights generated yet.</p>
      ) : (
        <InsightRecord record={shown} selectedPeriod={period} />
      )}
      {items.length > 1 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-ink-soft">
            Saved insights ({items.length})
          </summary>
          <ul className="mt-2 divide-y divide-line border-y border-line">
            {items.map((x) => (
              <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="type-caption text-ink-soft">
                  {periodLabel(x.period)} · generated {formatDateTime(x.generatedAt)}
                  {x.outdated ? ' · historical snapshot' : ''}
                </span>
                <Button size="sm" variant="ghost" onClick={() => setViewing(x.id)}>
                  {shown?.id === x.id ? 'Showing' : 'Show'}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function Questions({ query, period, textProvider }) {
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [asked, setAsked] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState(null);

  async function ask(event) {
    event.preventDefault();
    setAsking(true);
    setError(null);
    try {
      const { answer: a } = await vendorAiApi.ask({ ...query, question });
      setAnswer(a);
      setAsked(question);
    } catch (e) {
      setError(e);
    } finally {
      setAsking(false);
    }
  }

  const result = answer?.result;
  return (
    <section
      aria-labelledby="ai-questions-heading"
      className="min-w-0 space-y-4 rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5"
    >
      <SectionHeader
        id="ai-questions-heading"
        rule={false}
        title="Ask a question"
        description="Answers use only RentFlow’s aggregate analytics for the selected period — no individual customer records, conversations or raw database queries."
      />
      <form onSubmit={ask} aria-label="Ask about your analytics" className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <TextField
            label="Ask about this period"
            className="min-w-0 flex-1 basis-72"
            maxLength={500}
            value={question}
            placeholder="e.g. How much remains outstanding?"
            onChange={(e) => setQuestion(e.target.value)}
          />
          <Button
            type="submit"
            loading={asking}
            loadingLabel="Answering…"
            disabled={question.trim().length < 3 || providerUnavailable(textProvider)}
          >
            Ask
          </Button>
        </div>
        <div>
          <p className="type-caption text-muted">
            Starter questions (fill the box; nothing is sent until you press Ask)
          </p>
          <ul className="mt-1 flex flex-wrap gap-2">
            {STARTERS.map((s) => (
              <li key={s}>
                <button
                  type="button"
                  onClick={() => setQuestion(s)}
                  className="min-h-8 rounded-sm border border-line bg-surface px-2.5 text-left text-xs text-ink-soft hover:border-line-strong hover:text-ink"
                >
                  {s}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </form>
      <AiError error={error} />
      {result && (
        <AiBlock
          label="Analytics answer"
          title="AI answer"
          source={answer.source}
          model={answer.model}
          kind="answer"
        >
          <p className="type-caption text-ink-soft">Question: {asked}</p>
          <p className="text-ink">{result.answer}</p>
          {result.insufficientData && (
            <StatusBadge tone="warning" wrap>
              Insufficient data for a firm answer
            </StatusBadge>
          )}
          <Limitations items={result.limitations} />
          <p className="type-caption text-ink-soft">
            Data used: {result.sources.map((s) => TOOL_LABELS[s.tool] ?? s.tool).join(', ')}
            {period ? ` · period ${periodLabel(period)}` : ''}
          </p>
          {result.actions?.length > 0 && (
            <p className="flex flex-wrap gap-3">
              {result.actions.map((a) => (
                <Link
                  key={a.type}
                  {...linkTo(a.path)}
                  className="text-sm underline underline-offset-4"
                >
                  {a.label}
                </Link>
              ))}
            </p>
          )}
        </AiBlock>
      )}
    </section>
  );
}

/** AI interpretation of the deterministic analytics — always below, and visibly apart from, the figures. */
export default function AnalyticsAi({ query, period }) {
  const status = useVendorAiStatus();
  const textProvider = status.data?.text ?? null;
  return (
    <div className="space-y-4 border-t border-line pt-6">
      <div className="flex items-start gap-3">
        <IconTile icon={Sparkles} tone="info" size="sm" />
        <div>
          <h2 className="text-base leading-6 font-semibold text-ink">Intelligence</h2>
          <p className="mt-0.5 max-w-reading text-[0.8125rem] leading-5 text-muted">
            The AI interprets the verified figures above; it never changes prices, inventory or
            records. Interpretations are not financial calculations.
          </p>
        </div>
      </div>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Insights query={query} period={period} textProvider={textProvider} />
        <Questions query={query} period={period} textProvider={textProvider} />
      </div>
    </div>
  );
}
