import { useState } from 'react';
import { Link, useParams } from 'react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles, inputStyles } from '../../components/ui/styles.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import {
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_STATUS_LABELS,
  SUPPORT_STATUS_TONES,
  vendorSupportApi,
} from './assistant.api.js';

const STATE_LABELS = {
  configured: 'Configured (live status not verified)',
  misconfigured: 'Misconfigured',
  mock: 'Mock — deterministic test assistant, not real AI',
  disabled: 'Disabled',
};

function Status({ status }) {
  return (
    <StatusBadge tone={SUPPORT_STATUS_TONES[status]}>
      {SUPPORT_STATUS_LABELS[status] ?? status}
    </StatusBadge>
  );
}

/** AI configuration and aggregate usage only — never customer conversations. */
function AiOverview() {
  const data = useResource(
    (signal) =>
      Promise.all([
        vendorSupportApi.aiStatus({ signal }),
        vendorSupportApi.aiUsage({ signal }),
      ]).then(([s, u]) => ({ status: s.status, usage: u.usage })),
    'vendor-ai',
  );
  if (data.status === 'error')
    return <LoadError error={data.error} onRetry={data.reload} what="AI status" />;
  if (!data.data) return <p className="text-sm text-muted">Loading AI status…</p>;
  const { status, usage } = data.data;
  const day = usage.last24h;
  return (
    <section aria-labelledby="ai-heading" className="border border-line bg-surface p-4 text-sm">
      <h2 id="ai-heading" className="font-semibold">
        Customer AI assistant
      </h2>
      <p className="mt-1">
        <StatusBadge tone={status.isRealAi ? 'positive' : status.enabled ? 'warning' : 'neutral'}>
          {STATE_LABELS[status.state] ?? status.state}
        </StatusBadge>{' '}
        {status.model && <span className="font-mono text-xs">{status.model}</span>}
      </p>
      <p className="mt-1 text-xs text-muted">{status.detail}</p>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ['Requests (24 h)', day.requests],
          ['Errors (24 h)', day.failures],
          ['Customers (24 h)', day.distinctCustomers],
          ['Requests (7 days)', usage.last7d.requests],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted">{label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {day.errors.length > 0 && (
        <p className="mt-2 text-xs text-ink-soft">
          Errors: {day.errors.map((e) => `${e.code} × ${e.count}`).join(', ')}
        </p>
      )}
      <p className="mt-2 text-xs text-muted">
        Limits: {status.limits.perUserPerMinute}/min and {status.limits.perUserPerDay}/day per
        customer, {status.limits.maxToolCallsPerRequest} tool calls and{' '}
        {status.limits.maxMessageChars} characters per message. Tokens (24 h): {day.inputTokens} in
        / {day.outputTokens} out — no cost estimate is shown.
      </p>
    </section>
  );
}

export default function VendorSupportPage() {
  const { reference } = useParams();
  return reference ? <IssueDetail reference={reference} /> : <IssueQueue />;
}

function IssueQueue() {
  const [status, setStatus] = useState('active');
  const issues = useResource(
    (signal) => vendorSupportApi.list({ status, limit: 50 }, { signal }),
    `vendor-support-${status}`,
  );
  return (
    <div className="space-y-6 pb-10">
      <PageHeader
        title="Support requests"
        meta={<span>Questions customers sent to the shop.</span>}
      />
      <AiOverview />
      <div className="flex items-center gap-2">
        <label htmlFor="support-status" className="text-sm text-ink-soft">
          Show
        </label>
        <select
          id="support-status"
          className={filterSelectStyles}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="active">Open and in progress</option>
          <option value="open">Open</option>
          <option value="in_progress">In progress</option>
          <option value="resolved">Resolved</option>
          <option value="all">All</option>
        </select>
      </div>
      {issues.status === 'error' ? (
        <LoadError error={issues.error} onRetry={issues.reload} what="support requests" />
      ) : !issues.data ? (
        <LoadingState label="Loading support requests" />
      ) : issues.data.items.length === 0 ? (
        <EmptyState title="Nothing waiting">New support requests appear here.</EmptyState>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {issues.data.items.map((i) => (
            <li key={i.reference} className="py-3">
              <Link
                to={`/vendor/support/${i.reference}`}
                className="flex flex-wrap items-center gap-3"
              >
                <span className="font-mono text-sm font-medium">{i.reference}</span>
                <Status status={i.status} />
                <span className="text-sm">{SUPPORT_CATEGORY_LABELS[i.category]}</span>
                <span className="text-sm text-ink-soft">{i.customer.name}</span>
                {i.reservation && (
                  <span className="font-mono text-xs text-muted">{i.reservation}</span>
                )}
                <span className="ml-auto text-xs text-muted">{formatDateTime(i.createdAt)}</span>
              </Link>
              <p className="mt-1 line-clamp-2 text-sm text-ink-soft">{i.description}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function IssueDetail({ reference }) {
  const issue = useResource(
    (signal) => vendorSupportApi.get(reference, { signal }).then((r) => r.issue),
    `vendor-issue-${reference}`,
  );
  const [message, setMessage] = useState('');
  const [resolve, setResolve] = useState(false);
  const [state, setState] = useState({ busy: false, error: null });

  async function run(action) {
    setState({ busy: true, error: null });
    try {
      const result = await action();
      issue.setData(result.issue);
      setState({ busy: false, error: null });
      return true;
    } catch (error) {
      setState({ busy: false, error });
      return false;
    }
  }

  if (issue.status === 'error')
    return <LoadError error={issue.error} onRetry={issue.reload} what="this request" />;
  if (!issue.data) return <LoadingState label="Loading support request" />;
  const i = issue.data;
  return (
    <div className="max-w-3xl space-y-6 pb-10">
      <PageHeader
        back={{ to: '/vendor/support', label: 'Support requests' }}
        title={`Support request ${i.reference}`}
        meta={
          <>
            <Status status={i.status} />
            <span>{SUPPORT_CATEGORY_LABELS[i.category]}</span>
            <span>{i.customer.name}</span>
            {i.reservationId && (
              <Link
                to={`/vendor/reservations/${i.reservationId}`}
                className="underline underline-offset-2"
              >
                {i.reservation}
              </Link>
            )}
          </>
        }
      />
      <section className="border border-line p-4 text-sm">
        <h2 className="font-semibold">Customer’s description</h2>
        <p className="mt-2 whitespace-pre-line">{i.description}</p>
        {i.aiSummary && (
          <p className="mt-3 text-xs text-ink-soft">
            <span className="font-medium">
              Assistant-prepared summary (reviewed by the customer):
            </span>{' '}
            {i.aiSummary}
          </p>
        )}
      </section>
      <section>
        <h2 className="text-sm font-semibold">Responses</h2>
        {i.responses.length === 0 ? (
          <p className="mt-2 text-sm text-muted">No response yet.</p>
        ) : (
          <ul className="mt-2 space-y-3">
            {i.responses.map((r) => (
              <li key={r.at} className="border-l-2 border-accent pl-3 text-sm">
                <p className="whitespace-pre-line">{r.message}</p>
                <p className="mt-1 text-xs text-muted">
                  {r.by} · {formatDateTime(r.at)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
      <form
        className="space-y-3 border border-line bg-surface p-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await run(() =>
            vendorSupportApi.respond(i.reference, {
              message,
              ...(resolve && { status: 'resolved' }),
            }),
          );
          if (ok) {
            setMessage('');
            setResolve(false);
          }
        }}
      >
        <label className="block text-sm">
          <span className="font-medium">Reply to the customer</span>
          <textarea
            className={`${inputStyles} mt-1`}
            rows={4}
            maxLength={3000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </label>
        {i.status !== 'resolved' && (
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={resolve}
              onChange={(e) => setResolve(e.target.checked)}
            />
            Mark as resolved
          </label>
        )}
        <button
          type="submit"
          className={buttonStyles.primary}
          disabled={state.busy || !message.trim()}
        >
          Send reply
        </button>
      </form>
      <div className="flex flex-wrap gap-2">
        {i.status === 'open' && (
          <button
            type="button"
            className={buttonStyles.secondary}
            disabled={state.busy}
            onClick={() =>
              run(() => vendorSupportApi.setStatus(i.reference, { status: 'in_progress' }))
            }
          >
            Mark in progress
          </button>
        )}
        {i.status !== 'resolved' ? (
          <button
            type="button"
            className={buttonStyles.secondary}
            disabled={state.busy}
            onClick={() =>
              run(() => vendorSupportApi.setStatus(i.reference, { status: 'resolved' }))
            }
          >
            Mark resolved
          </button>
        ) : (
          <button
            type="button"
            className={buttonStyles.secondary}
            disabled={state.busy}
            onClick={() => run(() => vendorSupportApi.setStatus(i.reference, { status: 'open' }))}
          >
            Reopen
          </button>
        )}
      </div>
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
      <section>
        <h2 className="text-sm font-semibold">History</h2>
        <ul className="mt-2 space-y-1 text-xs text-ink-soft">
          {i.statusHistory.map((h) => (
            <li key={`${h.to}-${h.at}`}>
              {formatDateTime(h.at)} — {h.from ? `${SUPPORT_STATUS_LABELS[h.from]} → ` : ''}
              {SUPPORT_STATUS_LABELS[h.to]} by {h.by}
              {h.note ? ` (${h.note})` : ''}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
