import {
  Ban,
  BellRing,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  Clock3,
  Hourglass,
  Inbox,
  Info,
  ListChecks,
  MailWarning,
  RotateCcw,
  ShieldCheck,
  TriangleAlert,
  Users,
  XCircle,
} from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState, { Skeleton } from '../../components/feedback/LoadingState.jsx';
import CheckboxField from '../../components/form/CheckboxField.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import Button from '../../components/ui/Button.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import FilterTabs from '../../components/ui/FilterTabs.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Metric from '../../components/ui/Metric.jsx';
import Notice from '../../components/ui/Notice.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import SettingGroup from '../../components/ui/SettingGroup.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { TabPanel, Tabs } from '../../components/ui/Tabs.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { RESERVATION_STATUS_LABELS } from '../../lib/format.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { automationApi } from './notifications.api.js';
import { AuditTab, HealthTab, SuppressedTab } from './AutomationConsole.jsx';

const TABS = [
  { id: 'delivery', label: 'Delivery jobs' },
  { id: 'health', label: 'Health and controls' },
  { id: 'captured', label: 'Captured messages' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'waitlist', label: 'Waitlist' },
  { id: 'missed', label: 'Missed pickups' },
  { id: 'suppressed', label: 'Suppressed' },
  { id: 'audit', label: 'Audit' },
];

// Channel and engine states, described by the active sender (backend integrationStatus.js).
const STATE_TONES = {
  active: 'positive',
  live: 'positive',
  live_unchecked: 'info',
  limited: 'warning',
  running: 'positive',
  degraded: 'warning',
  silent: 'warning',
  paused: 'warning',
  unavailable: 'negative',
  capture: 'warning',
  configured: 'info',
  disabled: 'neutral',
  misconfigured: 'negative',
  mock: 'warning',
};
const STATE_LABELS = {
  active: 'Active',
  live: 'Live via n8n',
  live_unchecked: 'Live via n8n',
  limited: 'Live for approved recipients only',
  running: 'Running',
  degraded: 'Running with problems',
  silent: 'n8n not reporting',
  paused: 'Paused',
  unavailable: 'Provider unavailable',
  capture: 'Capture only — nothing is sent',
  configured: 'Configured (not verified)',
  disabled: 'Disabled',
  misconfigured: 'Misconfigured',
  mock: 'Simulated endpoint — nothing reaches a real provider',
};

// Job states (backend terminology).
const JOB_STATUS = {
  pending: { label: 'Pending', tone: 'neutral' },
  processing: { label: 'Processing', tone: 'info' },
  retry: { label: 'Retry scheduled', tone: 'warning' },
  deferred: { label: 'Deferred', tone: 'neutral' },
  delivered: { label: 'Delivered', tone: 'positive' },
  failed: { label: 'Failed', tone: 'negative' },
  suppressed: { label: 'Suppressed', tone: 'neutral' },
  uncertain: { label: 'Uncertain', tone: 'warning' },
};
// Delivery environment, tracked separately from who processed the job (Express / n8n).
const DELIVERY_LABELS = {
  captured: 'Captured (not sent)',
  mock: 'Mock provider (not sent)',
  live: 'Live provider',
  unverified: 'Provider not verified',
  uncertain: 'Uncertain outcome',
};
const MECHANISM_LABELS = { express: 'RentFlow worker', n8n: 'n8n' };
const CHANNEL_LABELS = { email: 'Email', whatsapp: 'WhatsApp' };

/** The job's state as people should read it: a "delivered" capture was never sent. */
function jobState(j) {
  if (j.status === 'delivered') {
    if (j.deliveryLabel === 'captured') return { label: 'Recorded — not sent', tone: 'neutral' };
    if (j.deliveryLabel === 'mock') return { label: 'Mock — not sent', tone: 'neutral' };
    if (j.deliveryLabel === 'unverified')
      return { label: 'Handed over — not verified', tone: 'info' };
    return { label: 'Accepted by provider', tone: 'positive' };
  }
  return JOB_STATUS[j.status] ?? { label: j.status, tone: 'neutral' };
}
const SECURITY_TEMPLATES = {
  account_email_verification: 'Email confirmation link',
  account_password_reset: 'Password reset link',
  account_phone_verification: 'WhatsApp verification code',
};
const templateLabel = (t) => {
  if (SECURITY_TEMPLATES[t]) return SECURITY_TEMPLATES[t];
  const s = String(t ?? '').replaceAll('_', ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Same footprint as the loaded status, so the sections below do not jump (layout shift). */
function StatusSkeleton() {
  return (
    <section aria-label="Integration status" aria-busy="true" className="space-y-4">
      <p role="status" className="sr-only">
        Loading status…
      </p>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((n) => (
          <div key={n} className="min-h-32 space-y-2 rounded-xl border border-line bg-surface p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-3 w-full" />
          </div>
        ))}
      </div>
      <Skeleton className="h-44 w-full rounded-xl" />
    </section>
  );
}

function ProviderStatus() {
  const status = useResource((signal) => automationApi.status({ signal }), 'automation-status');
  if (status.status === 'error')
    return <LoadError error={status.error} onRetry={status.reload} what="integration status" />;
  if (!status.data) return <StatusSkeleton />;
  const s = status.data;
  const rows = [
    ['In-app', 'In-app', s.providers.inApp],
    ['Email', 'Email', s.providers.email],
    ['WhatsApp', 'WhatsApp', s.providers.whatsapp],
    ['Workflow engine (n8n)', 'n8n', { provider: 'n8n', ...s.n8n }],
  ];
  const jobs = s.jobs ?? {};
  const count = (k) => String(jobs[k] ?? 0);
  const link = (status) => `/vendor/automation?tab=delivery&status=${status}`;
  return (
    <section aria-label="Integration status" className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {rows.map(([label, key, p]) => (
          <div
            key={key}
            className="min-w-0 rounded-xl border border-line bg-surface p-4 shadow-card"
            data-testid={`provider-${key}`}
          >
            <p className="text-[0.8125rem] font-medium text-ink-soft">{label}</p>
            <p className="mt-1.5">
              <StatusBadge tone={STATE_TONES[p.state]} wrap>
                {STATE_LABELS[p.state] ?? p.state}
              </StatusBadge>
            </p>
            <p className="mt-2 text-xs leading-5 break-words text-muted">{p.detail}</p>
            {p.lastAcceptedAt && (
              <p className="mt-1 text-xs leading-5 text-muted">
                Last accepted by the provider: {formatDateTime(p.lastAcceptedAt)}
              </p>
            )}
            {p.lastReportAt && (
              <p className="mt-1 text-xs leading-5 text-muted">
                Last report: {formatDateTime(p.lastReportAt)}
              </p>
            )}
          </div>
        ))}
      </div>
      <Card aria-labelledby="queue-heading" className="p-4 sm:p-5">
        <CardHeader
          id="queue-heading"
          title="Delivery queue"
          description="Every notification job by state. Select a figure to open the matching jobs."
          className="mb-4"
        />
        <p className="mb-5 max-w-reading text-[0.8125rem] leading-5 text-ink-soft">
          Jobs are processed by{' '}
          <strong className="font-medium text-ink">
            {s.deliveryOwner === 'n8n' ? 'n8n' : 'the RentFlow worker'}
          </strong>
          {s.deliveryOwner !== 'n8n' &&
            (s.worker.enabled ? ` (every ${s.worker.intervalSeconds} s)` : ' (worker disabled)')}
          . Processing a job does not prove a message arrived: each job’s delivery label says where
          it actually went — captured, mock, a live provider, or not verified.
        </p>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Metric
            label="Pending"
            icon={Hourglass}
            tone={jobs.pending ? 'info' : 'default'}
            value={count('pending')}
            to={link('pending')}
          />
          <Metric
            label="Retry scheduled"
            icon={RotateCcw}
            tone={jobs.retry ? 'warning' : 'default'}
            value={count('retry')}
            to={link('retry')}
          />
          <Metric
            label="Failed"
            icon={XCircle}
            value={count('failed')}
            to={link('failed')}
            tone={jobs.failed ? 'danger' : 'default'}
          />
          <Metric
            label="Uncertain"
            icon={CircleHelp}
            value={count('uncertain')}
            to={link('uncertain')}
            tone={jobs.uncertain ? 'warning' : 'default'}
          />
          <Metric
            label="Delivered or recorded"
            icon={CircleCheck}
            tone={jobs.delivered ? 'success' : 'default'}
            value={count('delivered')}
            to={link('delivered')}
          />
          <Metric
            label="Suppressed"
            icon={Ban}
            value={count('suppressed')}
            to={link('suppressed')}
          />
          <Metric
            label="Failed events"
            icon={TriangleAlert}
            value={String(s.failedEvents)}
            tone={s.failedEvents ? 'danger' : 'default'}
          />
          <Metric label="Captured messages" icon={Inbox} value={String(s.capturedMessages ?? 0)} />
        </dl>
      </Card>
    </section>
  );
}

function UncertainRetryDialog({ job, onClose, onConfirm }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [state, setState] = useState({ busy: false, error: null });
  async function confirm() {
    setState({ busy: true, error: null });
    try {
      await onConfirm();
    } catch (error) {
      setState({ busy: false, error });
    }
  }
  return (
    <Dialog
      open
      onClose={() => !state.busy && onClose()}
      dismissible={!state.busy}
      title="Confirm resend"
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={state.busy}>
            Cancel
          </Button>
          <Button onClick={confirm} loading={state.busy} disabled={!acknowledged}>
            Send again anyway
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-ink-soft">
        <p>
          {templateLabel(job.template)} by {CHANNEL_LABELS[job.channel] ?? job.channel} to{' '}
          {job.recipient.name ?? 'the customer'}.
        </p>
        <p>
          The original message may already have reached the recipient. Sending it again could
          deliver a duplicate. Your decision is recorded with your name and the time.
        </p>
        <CheckboxField
          label="I understand this may send a duplicate message"
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
        />
        {state.error && <FormMessage>{state.error.message}</FormMessage>}
      </div>
    </Dialog>
  );
}

/** Milestone E: close an uncertain send without sending anything. */
function ResolveDialog({ job, onClose, onResolve }) {
  const [state, setState] = useState({ busy: '', error: null });
  async function resolve(resolution) {
    setState({ busy: resolution, error: null });
    try {
      await onResolve(resolution);
    } catch (error) {
      setState({ busy: '', error });
    }
  }
  return (
    <Dialog
      open
      size="sm"
      onClose={() => !state.busy && onClose()}
      dismissible={!state.busy}
      title="Resolve uncertain message"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={Boolean(state.busy)}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            onClick={() => resolve('not_received')}
            loading={state.busy === 'not_received'}
            disabled={Boolean(state.busy)}
          >
            Close without resending
          </Button>
          <Button
            onClick={() => resolve('received')}
            loading={state.busy === 'received'}
            disabled={Boolean(state.busy)}
          >
            It arrived
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-ink-soft">
        <p>
          {templateLabel(job.template)} by {CHANNEL_LABELS[job.channel] ?? job.channel} to{' '}
          {job.recipient.name ?? 'the customer'}.
        </p>
        <p>
          The provider gave no definite answer, so RentFlow does not know whether it arrived.
          Neither choice sends anything. If the customer confirms they received it, choose{' '}
          <strong className="font-medium text-ink">It arrived</strong>. To resend instead, cancel
          and use Retry, which asks you to accept the risk of a duplicate.
        </p>
        {state.error && <FormMessage>{state.error.message}</FormMessage>}
      </div>
    </Dialog>
  );
}

function JobDetail({ job }) {
  const rows = [
    ['Event', templateLabel(job.template)],
    ['Channel', CHANNEL_LABELS[job.channel] ?? job.channel],
    ['Recipient', `${job.recipient.name ?? 'Customer'} (${job.recipient.address ?? '—'})`],
    ['State', jobState(job).label],
    ['Delivery label', DELIVERY_LABELS[job.deliveryLabel] ?? '—'],
    ['Processed by', MECHANISM_LABELS[job.mechanism] ?? job.mechanism ?? '—'],
    ['Provider', job.provider ?? '—'],
    ['Provider reference', job.providerMessageId ?? '—'],
    ['Attempts', `${job.attemptCount} of ${job.maxAttempts}`],
    ['Created', formatDateTime(job.createdAt)],
    ['Delivered at', formatDateTime(job.deliveredAt)],
    ['Next attempt', formatDateTime(job.nextAttemptAt)],
  ];
  return (
    <div className="space-y-5">
      <dl className="divide-y divide-line border-y border-line text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 py-2">
            <dt className="text-ink-soft">{k}</dt>
            <dd className="min-w-0 text-right font-medium break-words text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      {job.lastError && (
        <Notice tone="danger" icon={CircleAlert} title="Last error">
          {job.lastError.code}: {job.lastError.message}
        </Notice>
      )}
      <section aria-labelledby="attempts-heading">
        <h3 id="attempts-heading" className="text-sm font-semibold text-ink">
          Attempts
        </h3>
        {job.attempts.length === 0 ? (
          <p className="mt-1 text-muted">No attempts yet.</p>
        ) : (
          <ol className="mt-2 space-y-2 border-l border-line pl-3 text-sm">
            {job.attempts.map((a, i) => (
              <li key={i}>
                <p>
                  #{a.number ?? i + 1} · {a.outcome ?? 'in progress'}
                  {a.environment && ` · ${DELIVERY_LABELS[a.environment] ?? a.environment}`}
                </p>
                <p className="type-caption text-muted">
                  {formatDateTime(a.startedAt)} by {MECHANISM_LABELS[a.owner] ?? a.owner}
                  {a.provider && ` via ${a.provider}`}
                  {a.providerMessageId && ` · id ${a.providerMessageId}`}
                  {a.errorCode && ` · ${a.errorCode}`}
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>
      {job.manualRetries?.length > 0 && (
        <section aria-labelledby="manual-heading">
          <h3 id="manual-heading" className="text-sm font-semibold text-ink">
            Manual retries
          </h3>
          <ul className="mt-2 space-y-1 type-caption text-ink-soft">
            {job.manualRetries.map((r, i) => (
              <li key={i}>
                {formatDateTime(r.at)} · from {r.previousStatus} · {r.decision.replaceAll('_', ' ')}
                {r.acknowledgedPossibleDuplicate ? ' · duplicate risk acknowledged' : ''}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

const STATUS_TABS = [
  { value: 'all', label: 'All' },
  { value: 'attention', label: 'Needs attention' },
  { value: 'pending', label: 'Pending' },
  { value: 'retry', label: 'Retry scheduled' },
  { value: 'delivered', label: 'Delivered or recorded' },
];
const STATUS_FILTERS = [
  { value: 'all', label: 'All jobs' },
  { value: 'attention', label: 'Needs attention (failed + uncertain)' },
  ...Object.entries(JOB_STATUS).map(([value, s]) => ({ value, label: s.label })),
];

function DeliveryTab() {
  const [params, setParams] = useUrlSearchParams();
  const status = params.get('status') ?? 'all';
  const channel = params.get('channel') ?? '';
  const page = params.get('page') ?? '1';
  const jobs = useResource(
    (signal) =>
      automationApi.jobs({ status, channel: channel || undefined, page, limit: 20 }, { signal }),
    `jobs:${status}:${channel}:${page}`,
  );
  const [error, setError] = useState(null);
  const [detail, setDetail] = useState(null);
  const [confirming, setConfirming] = useState(null);
  const [resolving, setResolving] = useState(null);
  const update = (changes) =>
    setParams({ tab: 'delivery', status, ...(channel && { channel }), ...changes });

  async function retry(id, confirmPossibleDuplicate = false) {
    setError(null);
    try {
      await automationApi.retry(id, confirmPossibleDuplicate);
      jobs.reload();
    } catch (caught) {
      setError(caught);
    }
  }
  const items = jobs.data?.items ?? [];
  const detailJob = items.find((j) => j.id === detail);
  const confirmJob = items.find((j) => j.id === confirming);
  const resolveJob = items.find((j) => j.id === resolving);

  return (
    <Card aria-labelledby="jobs-heading" className="overflow-hidden">
      <h2 id="jobs-heading" className="sr-only">
        Delivery jobs
      </h2>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-line px-4">
        <FilterTabs
          label="Quick delivery-state filter"
          items={STATUS_TABS}
          value={status}
          onChange={(v) => update({ status: v })}
          className="min-w-0 max-sm:hidden"
        />
        <div className="grid w-full grid-cols-1 gap-2 py-2 sm:flex sm:w-auto">
          <InlineSelect
            label="Delivery state"
            prefix="State"
            value={status}
            onChange={(v) => update({ status: v })}
            options={STATUS_FILTERS}
            className="sm:w-72"
          />
          <InlineSelect
            label="Channel"
            prefix="Channel"
            value={channel}
            onChange={(v) => update({ channel: v })}
            options={[
              { value: '', label: 'All channels' },
              { value: 'email', label: 'Email' },
              { value: 'whatsapp', label: 'WhatsApp' },
            ]}
            className="sm:w-52"
          />
        </div>
      </div>
      {error && (
        <div className="px-4 pt-4">
          <ActionError error={error} />
        </div>
      )}
      {jobs.status === 'error' ? (
        <div className="p-4">
          <LoadError error={jobs.error} onRetry={jobs.reload} what="delivery jobs" />
        </div>
      ) : !jobs.data ? (
        <div className="p-4">
          <LoadingState label="Loading jobs" />
        </div>
      ) : items.length === 0 ? (
        <div className="p-4">
          <EmptyState compact icon={Inbox} title="No delivery jobs">
            No jobs match this filter.
          </EmptyState>
        </div>
      ) : (
        <ul className="divide-y divide-line text-sm" aria-label="Delivery jobs">
          {items.map((j) => {
            const state = jobState(j);
            const last = j.attempts.at(-1);
            return (
              <li
                key={j.id}
                className="grid gap-3 px-4 py-3.5 transition-colors hover:bg-hover/60 md:grid-cols-[minmax(0,1fr)_auto] md:items-start"
                data-testid="job"
              >
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium text-ink">{templateLabel(j.template)}</span>
                    <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
                    {j.security && <StatusBadge tone="info">Account security</StatusBadge>}
                    {j.reference && (
                      <Link
                        to={`/vendor/reservations/${j.reservation}`}
                        className="font-mono type-caption underline underline-offset-4"
                      >
                        {j.reference}
                      </Link>
                    )}
                  </p>
                  <p className="break-words text-ink-soft">
                    {CHANNEL_LABELS[j.channel] ?? j.channel} to {j.recipient.name ?? 'customer'} (
                    {j.recipient.address ?? '—'})
                  </p>
                  <p className="type-caption text-muted tabular-nums">
                    {j.deliveryLabel && (
                      <span data-testid="delivery-label">
                        {DELIVERY_LABELS[j.deliveryLabel] ?? j.deliveryLabel}
                        {j.mechanism && ` · ${MECHANISM_LABELS[j.mechanism] ?? j.mechanism}`}
                      </span>
                    )}
                    {j.deliveryLabel && ' — '}
                    Attempt {j.attemptCount} of {j.maxAttempts} · created{' '}
                    {formatDateTime(j.createdAt)}
                    {last && ` · last attempt ${formatDateTime(last.startedAt)}`}
                    {j.nextAttemptAt && ` · next retry ${formatDateTime(j.nextAttemptAt)}`}
                  </p>
                  {j.lastError && (
                    <p className="type-caption break-words text-danger-ink">
                      {j.lastError.code}: {j.lastError.message}
                    </p>
                  )}
                  {j.suppressedReason && (
                    <p className="type-caption text-muted">Suppressed: {j.suppressedReason}</p>
                  )}
                  {j.status === 'uncertain' && (
                    <p className="flex items-start gap-1.5 type-caption text-warning-ink">
                      <TriangleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
                      The provider may already have delivered this. It is never resent automatically
                      — retry only if you are sure it did not arrive.
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2 md:justify-end">
                  {j.canResolve && (
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-haspopup="dialog"
                      onClick={() => setResolving(j.id)}
                    >
                      Resolve
                    </Button>
                  )}
                  {j.canRetry && (
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-haspopup={j.retryRequiresConfirmation ? 'dialog' : undefined}
                      onClick={() =>
                        j.retryRequiresConfirmation ? setConfirming(j.id) : retry(j.id)
                      }
                    >
                      Retry
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-haspopup="dialog"
                    onClick={() => setDetail(j.id)}
                  >
                    Details
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {jobs.data && items.length > 0 && (
        <div className="border-t border-line px-4">
          <Pagination
            pagination={jobs.data.pagination}
            label="jobs"
            onPageChange={(p) => update({ page: String(p) })}
          />
        </div>
      )}
      <Dialog
        open={Boolean(detailJob)}
        onClose={() => setDetail(null)}
        placement="right"
        title={detailJob ? `Delivery job · ${templateLabel(detailJob.template)}` : 'Delivery job'}
      >
        {detailJob && <JobDetail job={detailJob} />}
      </Dialog>
      {resolveJob && (
        <ResolveDialog
          job={resolveJob}
          onClose={() => setResolving(null)}
          onResolve={async (resolution) => {
            await automationApi.resolve(resolveJob.id, resolution);
            setResolving(null);
            jobs.reload();
          }}
        />
      )}
      {confirmJob && (
        <UncertainRetryDialog
          job={confirmJob}
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            await automationApi.retry(confirmJob.id, true);
            setConfirming(null);
            jobs.reload();
          }}
        />
      )}
    </Card>
  );
}

function CapturedTab() {
  const [page, setPage] = useState(1);
  const list = useResource(
    (signal) => automationApi.captured({ page, limit: 20 }, { signal }),
    `captured:${page}`,
  );
  if (list.status === 'error')
    return <LoadError error={list.error} onRetry={list.reload} what="captured messages" />;
  if (!list.data) return <LoadingState label="Loading captured messages" />;
  return (
    <div className="space-y-4">
      <Notice tone="warning" icon={TriangleAlert} title="Development capture">
        These messages were recorded instead of being sent. No email or WhatsApp message left this
        computer, and no recipient received them.
      </Notice>
      {list.data.items.length === 0 ? (
        <EmptyState compact icon={Inbox} title="No captured messages">
          Messages recorded in capture mode appear here.
        </EmptyState>
      ) : (
        <Card as="div">
          <ul className="divide-y divide-line" aria-label="Captured messages">
            {list.data.items.map((m) => (
              <li key={m.id} className="space-y-2 px-4 py-4 sm:px-5" data-testid="captured">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium break-words text-ink">
                    {m.subject || templateLabel(m.template)}
                  </p>
                  <StatusBadge tone="neutral">Captured — not sent</StatusBadge>
                </div>
                <p className="type-caption text-muted">
                  {CHANNEL_LABELS[m.channel] ?? m.channel} · to {m.to} · event{' '}
                  {templateLabel(m.template)} · captured {formatDateTime(m.createdAt)}
                </p>
                <pre className="max-w-reading overflow-x-auto rounded-lg bg-sunken/60 p-3 font-sans text-sm whitespace-pre-wrap break-words text-ink-soft">
                  {m.text}
                </pre>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Pagination pagination={list.data.pagination} label="messages" onPageChange={setPage} />
    </div>
  );
}

const REMINDER_GROUPS = [
  {
    title: 'Pickup reminders',
    icon: BellRing,
    description: 'Sent to the customer before a confirmed pickup.',
    toggle: 'pickupReminders',
    toggleLabel: 'Send pickup reminders',
    field: 'pickupHoursBefore',
    fieldLabel: 'Hours before pickup',
    hint: '1–168 hours.',
  },
  {
    title: 'Return reminders',
    icon: Clock3,
    description: 'Sent before the agreed return time; an extension re-plans it automatically.',
    toggle: 'returnReminders',
    toggleLabel: 'Send return reminders',
    field: 'returnHoursBefore',
    fieldLabel: 'Hours before return',
    hint: '1–168 hours.',
  },
  {
    title: 'Overdue reminders',
    icon: TriangleAlert,
    description:
      'Sent when a rental becomes overdue, then repeated at most this often. A reminder never charges a fee; late fees follow the rental policy.',
    toggle: 'overdueReminders',
    toggleLabel: 'Send overdue reminders',
    field: 'overdueRepeatHours',
    fieldLabel: 'Repeat every (hours)',
    hint: '1–168 hours.',
  },
  {
    title: 'Missed-pickup alerts',
    icon: MailWarning,
    description:
      'Staff are alerted and the reservation is flagged for attention. Nothing is cancelled or charged.',
    toggle: 'missedPickupAlerts',
    toggleLabel: 'Alert staff about missed pickups',
    field: 'missedPickupMinutes',
    fieldLabel: 'Minutes after the booked start',
    hint: 'Minutes after the pickup time.',
  },
  {
    title: 'Outstanding-balance reminders',
    icon: ListChecks,
    description: 'Sent while a returned rental still has an unpaid balance.',
    toggle: 'settlementReminders',
    toggleLabel: 'Send outstanding-balance reminders',
    field: 'settlementRepeatHours',
    fieldLabel: 'At most every (hours)',
    hint: '1–168 hours.',
  },
];

function RemindersForm({ settings, onSaved, saved }) {
  const [reminders, setReminders] = useState(settings.reminders);
  const [waitlist, setWaitlist] = useState(settings.waitlist);
  const [state, setState] = useState({ message: '', tone: 'error', busy: false });
  async function save(event) {
    event.preventDefault();
    setState({ message: '', tone: 'error', busy: true });
    const ints = (obj) =>
      Object.fromEntries(
        Object.entries(obj).map(([k, v]) => [k, typeof v === 'boolean' ? v : Number(v)]),
      );
    try {
      const { settings: next } = await automationApi.saveSettings({
        version: settings.version,
        reminders: ints(reminders),
        waitlist: ints(waitlist),
      });
      // The form remounts for the new version, so the parent shows the confirmation.
      onSaved(next);
    } catch (error) {
      setState({ message: formErrorsFrom(error).message, tone: 'error', busy: false });
    }
  }
  return (
    <form aria-label="Reminder settings" className="space-y-4" onSubmit={save}>
      <Notice icon={Info}>
        Reminders are scheduled in UTC and shown to customers in Pakistan time (PKT). Changes apply
        to reminders planned from now on.
      </Notice>
      <Card as="div">
        {REMINDER_GROUPS.map((g) => (
          <SettingGroup key={g.field} icon={g.icon} legend={g.title} description={g.description}>
            <CheckboxField
              label={g.toggleLabel}
              checked={reminders[g.toggle]}
              onChange={(e) => setReminders((r) => ({ ...r, [g.toggle]: e.target.checked }))}
            />
            <TextField
              label={g.fieldLabel}
              hint={reminders[g.toggle] ? g.hint : `${g.hint} Turn the reminder on to change it.`}
              inputMode="numeric"
              disabled={!reminders[g.toggle]}
              value={String(reminders[g.field])}
              onChange={(e) => setReminders((r) => ({ ...r, [g.field]: e.target.value }))}
              className="sm:max-w-56"
            />
          </SettingGroup>
        ))}
        <SettingGroup
          icon={ShieldCheck}
          legend="Timing safeguards"
          description="Stop late or repeated messages after downtime, and pace waitlist notices."
        >
          <div className="grid gap-4">
            <TextField
              label="Stale limit (minutes)"
              hint="A reminder whose moment passed longer ago than this (e.g. after downtime) is skipped, so there is never a backlog."
              inputMode="numeric"
              value={String(reminders.maxDelayMinutes)}
              onChange={(e) => setReminders((r) => ({ ...r, maxDelayMinutes: e.target.value }))}
            />
            <TextField
              label="Waitlist re-notification cooldown (hours)"
              hint="How long a notified customer keeps their place before the next customer is told."
              inputMode="numeric"
              value={String(waitlist.cooldownHours)}
              onChange={(e) => setWaitlist((w) => ({ ...w, cooldownHours: e.target.value }))}
            />
          </div>
        </SettingGroup>
        <div className="space-y-3 border-t border-line px-4 py-4 sm:px-5">
          <FormMessage tone={state.message ? state.tone : 'success'}>
            {state.message || (saved ? 'Reminder settings saved.' : '')}
          </FormMessage>
          <div className="flex justify-end">
            <Button type="submit" loading={state.busy}>
              Save reminder settings
            </Button>
          </div>
        </div>
      </Card>
    </form>
  );
}

function RemindersTab() {
  const [saved, setSaved] = useState(false);
  const resource = useResource(
    (signal) => automationApi.settings({ signal }).then((r) => r.settings),
    'automation-settings',
  );
  if (resource.status === 'error')
    return <LoadError error={resource.error} onRetry={resource.reload} what="reminder settings" />;
  if (!resource.data) return <LoadingState label="Loading settings" />;
  return (
    <RemindersForm
      key={resource.data.version}
      settings={resource.data}
      saved={saved}
      onSaved={(next) => {
        setSaved(true);
        resource.setData(next);
      }}
    />
  );
}

const WAITLIST_STATUS = {
  waiting: { label: 'Waiting', tone: 'neutral' },
  notified: { label: 'Notified — no reservation yet', tone: 'info' },
  fulfilled: { label: 'Fulfilled (reserved)', tone: 'positive' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
};

function WaitlistTab() {
  const [status, setStatus] = useState('active');
  const [page, setPage] = useState(1);
  const list = useResource(
    (signal) => automationApi.waitlist({ status, page, limit: 50 }, { signal }),
    `vendor-waitlist:${status}:${page}`,
  );
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);

  async function evaluate() {
    setChecking(true);
    setError(null);
    try {
      setResult(await automationApi.evaluateWaitlist());
      list.reload();
    } catch (e) {
      setError(e);
    } finally {
      setChecking(false);
    }
  }

  const requested = (e) =>
    [
      ...e.items.map((i) => `${i.quantity} × ${i.name}`),
      ...(e.packages ?? []).map((p) => `${p.quantity} × ${p.name} (package)`),
    ].join(', ');

  return (
    <div className="space-y-4">
      <Notice icon={Users}>
        A notified customer has only been told the equipment looks available for their dates. They
        have no reservation or hold until they submit a request through the normal booking flow.
      </Notice>
      <Card aria-labelledby="waitlist-heading" className="overflow-hidden">
        <h2 id="waitlist-heading" className="sr-only">
          Waitlist
        </h2>
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
          <InlineSelect
            label="Show"
            prefix="Show"
            className="w-full sm:w-64"
            value={status}
            onChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
            options={[
              { value: 'active', label: 'Waiting and notified' },
              ...Object.entries(WAITLIST_STATUS).map(([value, s]) => ({
                value,
                label: s.label.split(' —')[0],
              })),
              { value: 'all', label: 'All entries' },
            ]}
          />
          {result && (
            <span role="status" className="text-[0.8125rem] text-ink-soft">
              Checked {result.evaluated}, notified {result.notified}.
            </span>
          )}
          <Button
            variant="secondary"
            onClick={evaluate}
            loading={checking}
            className="min-h-9 w-full sm:ml-auto sm:w-auto"
          >
            Check availability now
          </Button>
        </div>
        {error && (
          <div className="px-4 pt-4">
            <ActionError error={error} />
          </div>
        )}
        {list.status === 'error' ? (
          <div className="p-4">
            <LoadError error={list.error} onRetry={list.reload} what="the waitlist" />
          </div>
        ) : !list.data ? (
          <div className="p-4">
            <LoadingState label="Loading waitlist" />
          </div>
        ) : (
          <>
            <DataTable
              caption="Waitlist entries"
              variant="card"
              density="comfortable"
              minWidth="52rem"
              stackBelow="lg"
              rows={list.data.items}
              empty="Nobody is waiting."
              columns={[
                {
                  key: 'customer',
                  header: 'Customer',
                  render: (e) => (
                    <span className="font-medium text-ink">
                      {e.customer.fullName ?? 'Customer'}
                    </span>
                  ),
                },
                {
                  key: 'requested',
                  header: 'Requested',
                  width: '26%',
                  render: (e) => <span className="break-words">{requested(e)}</span>,
                },
                {
                  key: 'period',
                  header: 'Rental period',
                  render: (e) => (
                    <span className="tabular-nums">
                      {formatDateTime(e.startAt)} → {formatDateTime(e.endAt)}
                    </span>
                  ),
                },
                {
                  key: 'status',
                  header: 'Status',
                  render: (e) => (
                    <StatusBadge tone={WAITLIST_STATUS[e.status]?.tone} wrap>
                      {WAITLIST_STATUS[e.status]?.label ?? e.status}
                    </StatusBadge>
                  ),
                },
                {
                  key: 'notified',
                  header: 'Notifications',
                  render: (e) =>
                    e.notifyCount ? (
                      <span className="tabular-nums">
                        {e.notifyCount} · last {formatDateTime(e.notifiedAt)}
                      </span>
                    ) : (
                      'None'
                    ),
                },
                {
                  key: 'evaluated',
                  header: 'Last checked',
                  render: (e) => formatDateTime(e.lastEvaluatedAt),
                },
                { key: 'joined', header: 'Joined', render: (e) => formatDateTime(e.createdAt) },
              ]}
            />
            {list.data.items.length > 0 && (
              <div className="border-t border-line px-4">
                <Pagination
                  pagination={list.data.pagination}
                  label="entries"
                  onPageChange={setPage}
                />
              </div>
            )}
          </>
        )}
      </Card>
    </div>
  );
}

function waitingFor(startAt) {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(startAt)) / 60000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours} h ${minutes % 60} min` : `${Math.floor(hours / 24)} days`;
}

function MissedTab() {
  const list = useResource((signal) => automationApi.missedPickups({ signal }), 'missed-pickups');
  if (list.status === 'error')
    return <LoadError error={list.error} onRetry={list.reload} what="missed pickups" />;
  if (!list.data) return <LoadingState label="Loading missed pickups" />;
  return (
    <div className="space-y-4">
      <Notice icon={Info}>
        Confirmed reservations not picked up after the configured delay. Nothing is cancelled or
        charged automatically — contact the customer, then check out or cancel from the reservation.
      </Notice>
      <Card className="overflow-hidden">
        <DataTable
          caption="Missed pickups"
          variant="card"
          density="comfortable"
          minWidth="44rem"
          stackBelow="lg"
          rows={list.data.items}
          empty="No missed pickups."
          columns={[
            {
              key: 'ref',
              header: 'Reservation',
              render: (r) => (
                <Link
                  to={`/vendor/reservations/${r.id}`}
                  className="font-mono font-medium underline underline-offset-4"
                >
                  {r.reference}
                </Link>
              ),
            },
            { key: 'customer', header: 'Customer', render: (r) => r.customerName },
            { key: 'pickup', header: 'Scheduled pickup', render: (r) => formatDateTime(r.startAt) },
            { key: 'detected', header: 'Flagged', render: (r) => formatDateTime(r.detectedAt) },
            {
              key: 'late',
              header: 'Since pickup time',
              numeric: true,
              render: (r) => (
                <span className="font-medium text-warning-ink">{waitingFor(r.startAt)}</span>
              ),
            },
            {
              key: 'status',
              header: 'Status',
              render: (r) => RESERVATION_STATUS_LABELS[r.status] ?? r.status,
            },
          ]}
        />
      </Card>
    </div>
  );
}

/** `/vendor/automation` — delivery monitoring, captures, reminders, waitlist, missed pickups. */
export default function AutomationPage() {
  const [params, setParams] = useUrlSearchParams();
  const tab = TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'delivery';
  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Automation"
        description="Notifications, reminders and the waitlist. Customers cannot be messaged freely from here."
      />
      <ProviderStatus />
      <div>
        <Tabs
          idBase="automation"
          label="Automation sections"
          value={tab}
          onChange={(id) => setParams({ tab: id })}
          items={TABS}
        />
        <TabPanel idBase="automation" id={tab} className="pt-5">
          {tab === 'delivery' && <DeliveryTab />}
          {tab === 'health' && <HealthTab />}
          {tab === 'suppressed' && <SuppressedTab />}
          {tab === 'audit' && <AuditTab />}
          {tab === 'captured' && <CapturedTab />}
          {tab === 'reminders' && <RemindersTab />}
          {tab === 'waitlist' && <WaitlistTab />}
          {tab === 'missed' && <MissedTab />}
        </TabPanel>
      </div>
    </div>
  );
}
