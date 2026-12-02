import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState, { Skeleton } from '../../components/feedback/LoadingState.jsx';
import CheckboxField from '../../components/form/CheckboxField.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextField from '../../components/form/TextField.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import Button from '../../components/ui/Button.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Metric from '../../components/ui/Metric.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import SectionHeader from '../../components/ui/SectionHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { TabPanel, Tabs } from '../../components/ui/Tabs.jsx';
import { RESERVATION_STATUS_LABELS } from '../../lib/format.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { automationApi } from './notifications.api.js';

const TABS = [
  { id: 'delivery', label: 'Delivery jobs' },
  { id: 'captured', label: 'Captured messages' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'waitlist', label: 'Waitlist' },
  { id: 'missed', label: 'Missed pickups' },
];

// Provider configuration states (from the backend's describe()).
const STATE_TONES = {
  active: 'positive',
  capture: 'warning',
  configured: 'info',
  disabled: 'neutral',
  misconfigured: 'negative',
  mock: 'warning',
};
const STATE_LABELS = {
  active: 'Active',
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
const templateLabel = (t) => {
  const s = String(t ?? '').replaceAll('_', ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** Same footprint as the loaded status, so the sections below do not jump (layout shift). */
function StatusSkeleton() {
  return (
    <section aria-label="Integration status" aria-busy="true" className="space-y-6">
      <p role="status" className="sr-only">
        Loading status…
      </p>
      <div className="grid gap-px overflow-hidden border border-line bg-line sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((n) => (
          <div key={n} className="min-h-32 space-y-2 bg-surface p-4">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-3 w-full" />
          </div>
        ))}
      </div>
      <Skeleton className="h-10 w-full max-w-reading" />
      <div className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4 xl:grid-cols-8">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
          <Skeleton key={n} className="h-14" />
        ))}
      </div>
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
    <section aria-label="Integration status" className="space-y-6">
      <div className="grid gap-px overflow-hidden border border-line bg-line sm:grid-cols-2 xl:grid-cols-4">
        {rows.map(([label, key, p]) => (
          <div key={key} className="min-w-0 bg-surface p-4" data-testid={`provider-${key}`}>
            <p className="type-caption text-muted">{label}</p>
            <p className="mt-1">
              <StatusBadge tone={STATE_TONES[p.state]} wrap>
                {STATE_LABELS[p.state] ?? p.state}
              </StatusBadge>
            </p>
            <p className="mt-2 type-caption break-words text-ink-soft">{p.detail}</p>
          </div>
        ))}
      </div>
      <p className="max-w-reading text-sm text-ink-soft">
        Jobs are processed by{' '}
        <strong className="font-medium text-ink">
          {s.deliveryOwner === 'n8n' ? 'n8n' : 'the RentFlow worker'}
        </strong>
        {s.deliveryOwner !== 'n8n' &&
          (s.worker.enabled ? ` (every ${s.worker.intervalSeconds} s)` : ' (worker disabled)')}
        . Processing a job does not prove a message arrived: each job’s delivery label says where it
        actually went — captured, mock, a live provider, or not verified.
      </p>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4 xl:grid-cols-8">
        <Metric label="Pending" value={count('pending')} to={link('pending')} />
        <Metric label="Retry scheduled" value={count('retry')} to={link('retry')} />
        <Metric
          label="Failed"
          value={count('failed')}
          to={link('failed')}
          tone={jobs.failed ? 'danger' : 'default'}
        />
        <Metric
          label="Uncertain"
          value={count('uncertain')}
          to={link('uncertain')}
          tone={jobs.uncertain ? 'warning' : 'default'}
        />
        <Metric label="Delivered or recorded" value={count('delivered')} to={link('delivered')} />
        <Metric label="Suppressed" value={count('suppressed')} to={link('suppressed')} />
        <Metric
          label="Failed events"
          value={String(s.failedEvents)}
          tone={s.failedEvents ? 'danger' : 'default'}
        />
        <Metric label="Captured messages" value={String(s.capturedMessages ?? 0)} />
      </dl>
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
      <dl className="divide-y divide-line border-y border-line">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 py-1.5">
            <dt className="text-ink-soft">{k}</dt>
            <dd className="min-w-0 text-right break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {job.lastError && (
        <p className="border-l-2 border-danger bg-danger-soft px-3 py-2 text-danger-ink">
          {job.lastError.code}: {job.lastError.message}
        </p>
      )}
      <section aria-labelledby="attempts-heading">
        <h3 id="attempts-heading" className="type-label text-ink">
          Attempts
        </h3>
        {job.attempts.length === 0 ? (
          <p className="mt-1 text-muted">No attempts yet.</p>
        ) : (
          <ol className="mt-2 space-y-2 border-l border-line pl-3">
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
          <h3 id="manual-heading" className="type-label text-ink">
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        <SelectField
          label="Delivery state"
          className="w-full sm:w-64"
          value={status}
          onChange={(e) => update({ status: e.target.value })}
          options={STATUS_FILTERS}
        />
        <SelectField
          label="Channel"
          className="w-full sm:w-44"
          value={channel}
          onChange={(e) => update({ channel: e.target.value })}
          options={[
            { value: '', label: 'All channels' },
            { value: 'email', label: 'Email' },
            { value: 'whatsapp', label: 'WhatsApp' },
          ]}
        />
      </div>
      <ActionError error={error} />
      {jobs.status === 'error' ? (
        <LoadError error={jobs.error} onRetry={jobs.reload} what="delivery jobs" />
      ) : !jobs.data ? (
        <LoadingState label="Loading jobs" />
      ) : items.length === 0 ? (
        <EmptyState title="No delivery jobs">No jobs match this filter.</EmptyState>
      ) : (
        <ul
          className="divide-y divide-line border-y border-line text-sm"
          aria-label="Delivery jobs"
        >
          {items.map((j) => {
            const state = jobState(j);
            const last = j.attempts.at(-1);
            return (
              <li
                key={j.id}
                className="grid gap-3 py-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-start"
                data-testid="job"
              >
                <div className="min-w-0 space-y-1">
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium text-ink">{templateLabel(j.template)}</span>
                    <StatusBadge tone={state.tone}>{state.label}</StatusBadge>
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
                    <p className="type-caption text-warning-ink">
                      The provider may already have delivered this. It is never resent automatically
                      — retry only if you are sure it did not arrive.
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2 md:justify-end">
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
      {jobs.data && (
        <Pagination
          pagination={jobs.data.pagination}
          label="jobs"
          onPageChange={(p) => update({ page: String(p) })}
        />
      )}
      <Dialog
        open={Boolean(detailJob)}
        onClose={() => setDetail(null)}
        placement="right"
        title={detailJob ? `Delivery job · ${templateLabel(detailJob.template)}` : 'Delivery job'}
      >
        {detailJob && <JobDetail job={detailJob} />}
      </Dialog>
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
    </div>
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
      <p className="border-l-2 border-warning bg-warning-soft px-3 py-2 text-sm text-warning-ink">
        Development capture: these messages were recorded instead of being sent. No email or
        WhatsApp message left this computer, and no recipient received them.
      </p>
      {list.data.items.length === 0 ? (
        <EmptyState title="No captured messages" />
      ) : (
        <ul className="divide-y divide-line border-y border-line" aria-label="Captured messages">
          {list.data.items.map((m) => (
            <li key={m.id} className="space-y-2 py-4" data-testid="captured">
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
              <pre className="max-w-reading overflow-x-auto bg-sunken p-3 font-sans text-sm whitespace-pre-wrap break-words text-ink-soft">
                {m.text}
              </pre>
            </li>
          ))}
        </ul>
      )}
      <Pagination pagination={list.data.pagination} label="messages" onPageChange={setPage} />
    </div>
  );
}

const REMINDER_GROUPS = [
  {
    title: 'Pickup reminders',
    description: 'Sent to the customer before a confirmed pickup.',
    toggle: 'pickupReminders',
    toggleLabel: 'Send pickup reminders',
    field: 'pickupHoursBefore',
    fieldLabel: 'Hours before pickup',
    hint: '1–168 hours.',
  },
  {
    title: 'Return reminders',
    description: 'Sent before the agreed return time; an extension re-plans it automatically.',
    toggle: 'returnReminders',
    toggleLabel: 'Send return reminders',
    field: 'returnHoursBefore',
    fieldLabel: 'Hours before return',
    hint: '1–168 hours.',
  },
  {
    title: 'Overdue reminders',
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
    <form aria-label="Reminder settings" className="max-w-3xl" onSubmit={save}>
      <p className="max-w-reading text-sm text-ink-soft">
        Reminders are scheduled in UTC and shown to customers in Pakistan time (PKT). Changes apply
        to reminders planned from now on.
      </p>
      {REMINDER_GROUPS.map((g) => (
        <fieldset key={g.field} className="mt-6 border-t border-line pt-5">
          <legend className="type-label text-ink">{g.title}</legend>
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_14rem] sm:items-start">
            <div>
              <p className="mt-0.5 max-w-reading type-caption text-ink-soft">{g.description}</p>
              <CheckboxField
                label={g.toggleLabel}
                checked={reminders[g.toggle]}
                onChange={(e) => setReminders((r) => ({ ...r, [g.toggle]: e.target.checked }))}
              />
            </div>
            <TextField
              label={g.fieldLabel}
              hint={g.hint}
              inputMode="numeric"
              disabled={!reminders[g.toggle]}
              value={String(reminders[g.field])}
              onChange={(e) => setReminders((r) => ({ ...r, [g.field]: e.target.value }))}
            />
          </div>
        </fieldset>
      ))}
      <fieldset className="mt-6 border-t border-line pt-5">
        <legend className="type-label text-ink">Timing safeguards</legend>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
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
      </fieldset>
      <div className="mt-6 space-y-3 border-t border-line pt-5">
        <FormMessage tone={state.message ? state.tone : 'success'}>
          {state.message || (saved ? 'Reminder settings saved.' : '')}
        </FormMessage>
        <Button type="submit" loading={state.busy}>
          Save reminder settings
        </Button>
      </div>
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
      <p className="max-w-reading text-sm text-ink-soft">
        A notified customer has only been told the equipment looks available for their dates. They
        have no reservation or hold until they submit a request through the normal booking flow.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <SelectField
          label="Show"
          className="w-full sm:w-52"
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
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
        <Button variant="secondary" onClick={evaluate} loading={checking}>
          Check availability now
        </Button>
        {result && (
          <span role="status" className="text-sm text-ink-soft">
            Checked {result.evaluated}, notified {result.notified}.
          </span>
        )}
      </div>
      <ActionError error={error} />
      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="the waitlist" />
      ) : !list.data ? (
        <LoadingState label="Loading waitlist" />
      ) : (
        <>
          <DataTable
            caption="Waitlist entries"
            minWidth="52rem"
            rows={list.data.items}
            empty="Nobody is waiting."
            columns={[
              {
                key: 'customer',
                header: 'Customer',
                render: (e) => e.customer.fullName ?? 'Customer',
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
          <Pagination pagination={list.data.pagination} label="entries" onPageChange={setPage} />
        </>
      )}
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
      <p className="max-w-reading text-sm text-ink-soft">
        Confirmed reservations not picked up after the configured delay. Nothing is cancelled or
        charged automatically — contact the customer, then check out or cancel from the reservation.
      </p>
      <DataTable
        caption="Missed pickups"
        minWidth="44rem"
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
            render: (r) => waitingFor(r.startAt),
          },
          {
            key: 'status',
            header: 'Status',
            render: (r) => RESERVATION_STATUS_LABELS[r.status] ?? r.status,
          },
        ]}
      />
    </div>
  );
}

/** `/vendor/automation` — delivery monitoring, captures, reminders, waitlist, missed pickups. */
export default function AutomationPage() {
  const [params, setParams] = useUrlSearchParams();
  const tab = TABS.some((t) => t.id === params.get('tab')) ? params.get('tab') : 'delivery';
  return (
    <div className="space-y-6 pb-12">
      <PageHeader
        title="Automation"
        meta={
          <span>
            Notifications, reminders and the waitlist. Customers cannot be messaged freely from
            here.
          </span>
        }
      />
      <ProviderStatus />
      <div>
        <SectionHeader title="Monitoring" />
        <Tabs
          idBase="automation"
          label="Automation sections"
          value={tab}
          onChange={(id) => setParams({ tab: id })}
          items={TABS}
        />
        <TabPanel idBase="automation" id={tab} className="pt-5">
          {tab === 'delivery' && <DeliveryTab />}
          {tab === 'captured' && <CapturedTab />}
          {tab === 'reminders' && <RemindersTab />}
          {tab === 'waitlist' && <WaitlistTab />}
          {tab === 'missed' && <MissedTab />}
        </TabPanel>
      </div>
    </div>
  );
}
