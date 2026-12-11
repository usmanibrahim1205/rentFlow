import { Activity, CalendarDays, Coins, TriangleAlert, Users } from 'lucide-react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Metric from '../../components/ui/Metric.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { useResource } from '../../lib/useResource.js';
import { vendorSupportApi } from '../assistant/assistant.api.js';
import { PROVIDER_STATE_TONES, providerStateLabel } from './aiStatus.js';
import { vendorAiApi } from './vendorAi.api.js';

const FEATURE_LABELS = {
  customer_assistant: 'Customer assistant',
  inspection_analysis: 'Inspection analysis',
  maintenance_analysis: 'Maintenance interpretation',
  business_insights: 'Business insights',
  analytics_question: 'Analytics questions',
};
const LIMIT_CODES = ['AI_RATE_LIMITED', 'AI_DAILY_LIMIT'];
const n = (v) => (v ?? 0).toLocaleString('en-US');

function Provider({ label, p }) {
  return (
    <div
      className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card"
      data-testid={`ai-provider-${label}`}
    >
      <p className="text-[0.8125rem] font-medium text-ink-soft">{label}</p>
      <p className="mt-1 flex flex-wrap items-center gap-2">
        <StatusBadge tone={PROVIDER_STATE_TONES[p.state] ?? 'neutral'} wrap>
          {providerStateLabel(p.state)}
        </StatusBadge>
        {p.model && <span className="font-mono type-caption text-ink-soft">{p.model}</span>}
      </p>
      <p className="mt-2 text-xs leading-5 break-words text-muted">{p.detail}</p>
    </div>
  );
}

/**
 * AI provider state and aggregate usage — never prompts, conversations,
 * provider payloads or keys. "Configured" is not "working": RentFlow learns
 * whether a live provider answers only from real requests (the error counts).
 */
export default function AiUsagePanel() {
  const data = useResource(
    (signal) =>
      Promise.all([
        vendorSupportApi.aiStatus({ signal }),
        vendorAiApi.status({ signal }),
        vendorSupportApi.aiUsage({ signal }),
      ]).then(([customer, vendor, usage]) => ({
        customer: customer.status,
        vendor,
        usage: usage.usage,
        note: usage.note,
      })),
    'vendor-ai-usage',
  );
  if (data.status === 'error')
    return <LoadError error={data.error} onRetry={data.reload} what="AI status" />;
  if (!data.data) return <LoadingState label="Loading AI status" />;
  const { customer, vendor, usage, note } = data.data;
  const day = usage.last24h;
  const week = usage.last7d;
  const limitHits = [...(day.errors ?? [])].filter((e) => LIMIT_CODES.includes(e.code));

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-3">
        <Provider label="Customer assistant" p={customer} />
        <Provider label="Vendor text analysis" p={vendor.text} />
        <Provider label="Vendor image analysis" p={vendor.image} />
      </div>
      <p className="max-w-reading text-xs text-muted">
        “Configured” means a key and model are set; it does not prove the provider is answering.
        Failed requests appear in the error counts below.
      </p>
      <Card className="p-4 sm:p-5" aria-label="AI usage summary">
        <dl className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 lg:grid-cols-5">
          <Metric label="Requests (24 h)" icon={Activity} value={n(day.requests)} />
          <Metric
            label="Errors (24 h)"
            icon={TriangleAlert}
            value={n(day.failures)}
            tone={day.failures ? 'warning' : 'default'}
          />
          <Metric
            label="Customers using the assistant (24 h)"
            icon={Users}
            value={n(day.distinctCustomers)}
          />
          <Metric
            label="Tokens in / out (24 h)"
            icon={Coins}
            value={`${n(day.inputTokens)} / ${n(day.outputTokens)}`}
          />
          <Metric label="Requests (7 days)" icon={CalendarDays} value={n(week.requests)} />
        </dl>
        {(day.errors?.length ?? 0) > 0 && (
          <p className="mt-4 rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning-ink">
            Errors (24 h): {day.errors.map((e) => `${e.code} × ${e.count}`).join(', ')}
            {limitHits.length > 0 &&
              ' — usage limits were reached; requests resume when the allowance resets.'}
          </p>
        )}
      </Card>
      <Card className="overflow-hidden" aria-label="AI usage by feature">
        <CardHeader
          as="h3"
          title="Usage by feature"
          description="Last 7 days, per AI feature."
          className="px-4 pt-4 pb-3"
        />
        <DataTable
          caption="AI usage by feature (last 7 days)"
          variant="card"
          minWidth="40rem"
          getRowKey={(r) => r.feature}
          rows={week.byFeature ?? []}
          empty="No AI requests in the last 7 days."
          columns={[
            {
              key: 'feature',
              header: 'Feature',
              render: (r) => FEATURE_LABELS[r.feature] ?? r.feature,
            },
            { key: 'requests', header: 'Requests', numeric: true, render: (r) => n(r.requests) },
            { key: 'failures', header: 'Errors', numeric: true, render: (r) => n(r.failures) },
            {
              key: 'providerCalls',
              header: 'Provider calls',
              numeric: true,
              render: (r) => n(r.providerCalls),
            },
            { key: 'images', header: 'Images', numeric: true, render: (r) => n(r.images) },
            { key: 'in', header: 'Tokens in', numeric: true, render: (r) => n(r.inputTokens) },
            { key: 'out', header: 'Tokens out', numeric: true, render: (r) => n(r.outputTokens) },
          ]}
        />
      </Card>
      <div className="max-w-reading space-y-1 text-xs leading-5 text-muted">
        <p>
          Limits — customer assistant: {customer.limits.perUserPerMinute}/min and{' '}
          {customer.limits.perUserPerDay}/day per customer, {customer.limits.maxToolCallsPerRequest}{' '}
          tool calls and {customer.limits.maxMessageChars} characters per message. Vendor text
          analysis: {vendor.limits.textPerMinute}/min and {vendor.limits.textPerDay}/day. Image
          analysis: {vendor.limits.imagePerMinute}/min and {vendor.limits.imagePerDay}/day, at most{' '}
          {vendor.limits.maxImages} images per request.
        </p>
        <p>{note ?? 'No cost estimate is shown because prices are not verified here.'}</p>
      </div>
    </div>
  );
}
