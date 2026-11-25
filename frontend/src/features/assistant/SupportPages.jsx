import { useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, inputStyles } from '../../components/ui/styles.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import {
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_STATUS_LABELS,
  SUPPORT_STATUS_TONES,
  supportApi,
} from './assistant.api.js';

const STATUS_FILTERS = [
  ['all', 'All'],
  ['active', 'Open'],
  ['resolved', 'Resolved'],
];

function Status({ status }) {
  return (
    <StatusBadge tone={SUPPORT_STATUS_TONES[status]}>
      {SUPPORT_STATUS_LABELS[status] ?? status}
    </StatusBadge>
  );
}

function NewIssueForm({ onCreated }) {
  const [form, setForm] = useState({ category: 'reservation', description: '', reservation: '' });
  const [state, setState] = useState({ busy: false, error: null });
  async function submit(event) {
    event.preventDefault();
    setState({ busy: true, error: null });
    try {
      const { issue } = await supportApi.create({
        category: form.category,
        description: form.description,
        ...(form.reservation.trim() && { reservation: form.reservation.trim().toUpperCase() }),
      });
      setForm({ category: 'reservation', description: '', reservation: '' });
      setState({ busy: false, error: null });
      onCreated(issue);
    } catch (error) {
      setState({ busy: false, error });
    }
  }
  return (
    <form
      onSubmit={submit}
      className="space-y-3 border border-line bg-surface p-4"
      aria-label="New support request"
    >
      <h2 className="text-base font-semibold">New support request</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="text-xs font-medium">Category</span>
          <select
            className={`${inputStyles} mt-1`}
            value={form.category}
            onChange={(e) => setForm({ ...form, category: e.target.value })}
          >
            {Object.entries(SUPPORT_CATEGORY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm">
          <span className="text-xs font-medium">Reservation reference (optional)</span>
          <input
            className={`${inputStyles} mt-1`}
            value={form.reservation}
            placeholder="RF-ABC234"
            onChange={(e) => setForm({ ...form, reservation: e.target.value })}
          />
        </label>
      </div>
      <label className="block text-sm">
        <span className="text-xs font-medium">What happened?</span>
        <textarea
          className={`${inputStyles} mt-1`}
          rows={4}
          maxLength={3000}
          value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })}
        />
      </label>
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
      <button type="submit" className={buttonStyles.primary} disabled={state.busy}>
        {state.busy ? 'Sending…' : 'Send to the shop'}
      </button>
    </form>
  );
}

/** Customer: own support requests. */
export function CustomerSupportListPage() {
  const [status, setStatus] = useState('all');
  const [created, setCreated] = useState(null);
  const issues = useResource(
    (signal) => supportApi.list({ status, limit: 50 }, { signal }),
    `support-${status}-${created?.reference ?? ''}`,
  );
  return (
    <div className="pb-10">
      <PageHeader
        title="Support requests"
        meta={
          <span>
            Questions the assistant could not answer?{' '}
            <Link to="/assistant" className="underline underline-offset-2">
              Ask RentFlow
            </Link>{' '}
            first, or contact the shop here.
          </span>
        }
      />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section>
          <div className="mb-3 flex gap-2" role="group" aria-label="Filter by status">
            {STATUS_FILTERS.map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={status === value}
                className={status === value ? buttonStyles.primary : buttonStyles.secondary}
                onClick={() => setStatus(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {created && (
            <p role="status" className="mb-3 text-sm text-success">
              Request {created.reference} sent. The shop will reply here and you will get a
              notification.
            </p>
          )}
          {issues.status === 'error' ? (
            <LoadError error={issues.error} onRetry={issues.reload} what="support requests" />
          ) : !issues.data ? (
            <LoadingState label="Loading support requests" />
          ) : issues.data.items.length === 0 ? (
            <EmptyState title="No support requests">
              Anything you send to the shop appears here.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {issues.data.items.map((issue) => (
                <li key={issue.reference} className="py-3">
                  <Link
                    to={`/account/support/${issue.reference}`}
                    className="flex flex-wrap items-center gap-3"
                  >
                    <span className="font-mono text-sm font-medium">{issue.reference}</span>
                    <Status status={issue.status} />
                    <span className="text-sm text-ink-soft">
                      {SUPPORT_CATEGORY_LABELS[issue.category]}
                    </span>
                    <span className="ml-auto text-xs text-muted">
                      {formatDateTime(issue.createdAt)}
                    </span>
                  </Link>
                  <p className="mt-1 line-clamp-2 text-sm text-ink-soft">{issue.description}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
        <NewIssueForm onCreated={setCreated} />
      </div>
    </div>
  );
}

/** Customer: one request with the shop's responses. */
export function CustomerSupportDetailPage() {
  const { reference } = useParams();
  const location = useLocation();
  const issue = useResource(
    (signal) => supportApi.get(reference, { signal }).then((r) => r.issue),
    reference,
  );
  if (issue.status === 'error') {
    return (
      <div className="py-8">
        <LoadError error={issue.error} onRetry={issue.reload} what="this support request" />
      </div>
    );
  }
  if (!issue.data) return <LoadingState label="Loading support request" />;
  const i = issue.data;
  return (
    <div className="max-w-3xl pb-10">
      <PageHeader
        back={{ to: '/account/support', label: 'Support requests' }}
        title={`Support request ${i.reference}`}
        meta={
          <>
            <Status status={i.status} />
            <span>{SUPPORT_CATEGORY_LABELS[i.category]}</span>
            {i.reservation && (
              <Link
                to={`/account/reservations/${i.reservation}`}
                className="underline underline-offset-2"
              >
                {i.reservation}
              </Link>
            )}
          </>
        }
      />
      {location.state?.justCreated && (
        <p role="status" className="mb-4 text-sm text-success">
          Sent. The shop will reply here and you will get a notification.
        </p>
      )}
      <section className="border border-line p-4">
        <h2 className="text-sm font-semibold">Your description</h2>
        <p className="mt-2 text-sm whitespace-pre-line">{i.description}</p>
        <p className="mt-2 text-xs text-muted">Sent {formatDateTime(i.createdAt)}</p>
      </section>
      <section className="mt-6">
        <h2 className="text-sm font-semibold">Responses from the shop</h2>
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
    </div>
  );
}
