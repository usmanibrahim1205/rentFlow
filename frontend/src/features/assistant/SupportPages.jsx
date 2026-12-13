import { ArrowLeft, ChevronRight, CircleCheck, LifeBuoy } from 'lucide-react';
import { useState } from 'react';
import { useLocation, useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import AccountHeader from '../account/AccountHeader.jsx';
import {
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_STATUS_LABELS,
  SUPPORT_STATUS_TONES,
  supportApi,
} from './assistant.api.js';
import AssistantEntry from './AssistantEntry.jsx';

const STATUS_FILTERS = [
  ['all', 'All'],
  ['active', 'Open'],
  ['resolved', 'Resolved'],
];
const CATEGORY_OPTIONS = Object.entries(SUPPORT_CATEGORY_LABELS).map(([value, label]) => ({
  value,
  label,
}));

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
      className="space-y-4 rounded-2xl border border-line bg-surface p-5 lg:sticky lg:top-24"
      aria-label="New support request"
    >
      <div>
        <h2 className="type-section">New support request</h2>
        <p className="mt-1 text-sm text-ink-soft">
          Goes to the rental team. They reply here and you get a notification.
        </p>
      </div>
      <SelectField
        label="Category"
        options={CATEGORY_OPTIONS}
        value={form.category}
        onChange={(e) => setForm({ ...form, category: e.target.value })}
      />
      <TextField
        label="Reservation reference"
        optional
        value={form.reservation}
        placeholder="RF-ABC234"
        autoCapitalize="characters"
        onChange={(e) => setForm({ ...form, reservation: e.target.value })}
      />
      <TextAreaField
        label="What happened?"
        rows={5}
        maxLength={3000}
        value={form.description}
        onChange={(e) => setForm({ ...form, description: e.target.value })}
      />
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
      <Button type="submit" className="w-full" loading={state.busy} loadingLabel="Sending…">
        Send to the shop
      </Button>
    </form>
  );
}

/** Customer: own support requests (`/account/support`). */
export function CustomerSupportListPage() {
  const [status, setStatus] = useState('all');
  const [created, setCreated] = useState(null);
  const issues = useResource(
    (signal) => supportApi.list({ status, limit: 50 }, { signal }),
    `support-${status}-${created?.reference ?? ''}`,
  );
  return (
    <div className="pb-4">
      <AccountHeader
        overline="Account"
        title="Support"
        description={
          <>
            Questions about a rental? Try{' '}
            <AssistantEntry
              variant="bare"
              prompt=""
              context={{ intent: 'support' }}
              className="font-medium text-ink underline underline-offset-4"
            >
              Ask RentFlow
            </AssistantEntry>{' '}
            first, or send a request to the rental team.
          </>
        }
      />
      <div className="grid gap-10 pt-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section aria-label="Your support requests" className="min-w-0">
          <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Filter by status">
            {STATUS_FILTERS.map(([value, label]) => (
              <Button
                key={value}
                size="sm"
                className="max-lg:min-h-10 max-lg:px-3.5"
                variant={status === value ? 'primary' : 'secondary'}
                aria-pressed={status === value}
                onClick={() => setStatus(value)}
              >
                {label}
              </Button>
            ))}
          </div>
          {created && (
            <p role="status" className="mb-3 flex gap-2 text-sm text-success-ink">
              <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              Request {created.reference} sent. The shop will reply here and you will get a
              notification.
            </p>
          )}
          {issues.status === 'error' ? (
            <LoadError error={issues.error} onRetry={issues.reload} what="support requests" />
          ) : !issues.data ? (
            <div aria-busy="true" className="space-y-3">
              <p role="status" className="sr-only">
                Loading support requests…
              </p>
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : issues.data.items.length === 0 ? (
            <EmptyState icon={LifeBuoy} title="No support requests">
              Anything you send to the shop appears here.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {issues.data.items.map((issue) => (
                <li key={issue.reference} className="group relative py-4">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Link
                      to={`/account/support/${issue.reference}`}
                      className="font-mono text-sm font-medium after:absolute after:inset-0 group-hover:underline group-hover:underline-offset-4"
                    >
                      {issue.reference}
                    </Link>
                    <Status status={issue.status} />
                    <span className="text-sm text-ink-soft">
                      {SUPPORT_CATEGORY_LABELS[issue.category]}
                    </span>
                    {issue.reservation && (
                      <span className="font-mono text-xs text-muted">{issue.reservation}</span>
                    )}
                    <span className="ml-auto flex items-center gap-2 text-xs text-muted tabular-nums">
                      {formatDateTime(issue.createdAt)}
                      <ChevronRight aria-hidden="true" className="size-4" />
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-sm break-words text-ink-soft">
                    {issue.description}
                  </p>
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

/** Customer: one request with the shop's responses (`/account/support/:reference`). */
export function CustomerSupportDetailPage() {
  const { reference } = useParams({ strict: false });
  const location = useLocation();
  const issue = useResource(
    (signal) => supportApi.get(reference, { signal }).then((r) => r.issue),
    `support-issue:${reference}`,
  );
  if (issue.status === 'error') {
    return <LoadError error={issue.error} onRetry={issue.reload} what="this support request" />;
  }
  if (!issue.data) return <LoadingState label="Loading support request" />;
  const i = issue.data;
  return (
    <div className="max-w-3xl pb-4">
      <Link
        to="/account/support"
        className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Support
      </Link>
      <div className="mt-3 border-b border-line pb-6">
        <h1 className="font-display text-2xl font-semibold tracking-tight break-words sm:text-3xl">
          Support request {i.reference}
        </h1>
        <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-ink-soft">
          <Status status={i.status} />
          <span>{SUPPORT_CATEGORY_LABELS[i.category]}</span>
          {i.reservation && (
            <Link
              to={`/account/reservations/${i.reservation}`}
              className="font-mono text-ink underline underline-offset-2"
            >
              {i.reservation}
            </Link>
          )}
          <span className="text-muted tabular-nums">Sent {formatDateTime(i.createdAt)}</span>
          {i.resolvedAt && (
            <span className="text-muted tabular-nums">Resolved {formatDateTime(i.resolvedAt)}</span>
          )}
        </div>
      </div>
      {location.state?.justCreated && (
        <p role="status" className="mt-4 flex gap-2 text-sm text-success-ink">
          <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          Sent. The shop will reply here and you will get a notification.
        </p>
      )}

      <section aria-labelledby="description-heading" className="mt-6">
        <h2 id="description-heading" className="type-overline text-muted">
          Your description
        </h2>
        <p className="mt-2 text-sm break-words whitespace-pre-line">{i.description}</p>
      </section>

      {i.aiSummary && (
        <section
          aria-labelledby="summary-heading"
          className="mt-6 border-l-2 border-line-strong pl-4"
        >
          <h2 id="summary-heading" className="type-overline text-muted">
            Assistant-prepared summary you sent
          </h2>
          <p className="mt-2 text-sm break-words whitespace-pre-line text-ink-soft">
            {i.aiSummary}
          </p>
          <p className="mt-1 text-xs text-muted">
            Only this summary and your description were shared — not your conversation.
          </p>
        </section>
      )}

      <section aria-labelledby="responses-heading" className="mt-8 border-t border-line pt-6">
        <h2 id="responses-heading" className="type-section">
          Responses from the shop
        </h2>
        {i.responses.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            No response yet. You will get a notification when the rental team replies.
          </p>
        ) : (
          <ol className="mt-4 space-y-4">
            {i.responses.map((r) => (
              <li key={r.at} className="rounded-lg bg-surface px-4 py-3 text-sm">
                <p className="text-xs font-medium text-ink-soft">
                  {r.by} · <span className="tabular-nums">{formatDateTime(r.at)}</span>
                </p>
                <p className="mt-1 break-words whitespace-pre-line">{r.message}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
