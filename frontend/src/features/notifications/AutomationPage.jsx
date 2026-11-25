import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { automationApi } from './notifications.api.js';

const TABS = [
  { id: 'delivery', label: 'Delivery' },
  { id: 'captured', label: 'Captured messages' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'waitlist', label: 'Waitlist' },
  { id: 'missed', label: 'Missed pickups' },
];
const JOB_TONES = {
  pending: 'neutral',
  processing: 'warning',
  retry: 'warning',
  delivered: 'positive',
  failed: 'negative',
  suppressed: 'neutral',
  uncertain: 'negative',
};
const STATE_TONES = {
  active: 'positive',
  capture: 'warning',
  configured: 'warning',
  disabled: 'neutral',
  misconfigured: 'negative',
};
const STATE_LABELS = {
  active: 'Active',
  capture: 'Capture only — nothing is sent',
  configured: 'Configured (not verified)',
  disabled: 'Disabled',
  misconfigured: 'Misconfigured',
};
// Delivery environment, tracked separately from who delivered (Express / n8n).
const DELIVERY_LABELS = {
  captured: 'Captured (not sent)',
  mock: 'Mock provider (not sent)',
  live: 'Live provider',
  unverified: 'Provider not verified',
  uncertain: 'Uncertain outcome',
};
const MECHANISM_LABELS = { express: 'RentFlow worker', n8n: 'n8n' };

function ProviderStatus() {
  const status = useResource((signal) => automationApi.status({ signal }), 'automation-status');
  if (status.status === 'error')
    return <LoadError error={status.error} onRetry={status.reload} what="integration status" />;
  if (!status.data) return <LoadingState label="Loading status" />;
  const s = status.data;
  const rows = [
    ['In-app', s.providers.inApp],
    ['Email', s.providers.email],
    ['WhatsApp', s.providers.whatsapp],
    ['n8n', { provider: 'n8n', ...s.n8n }],
  ];
  return (
    <section
      aria-label="Integration status"
      className="grid gap-3 border-y border-line py-4 sm:grid-cols-2 lg:grid-cols-4"
    >
      {rows.map(([label, p]) => (
        <div key={label} className="text-sm" data-testid={`provider-${label}`}>
          <p className="flex items-center gap-2 font-medium">
            {label}{' '}
            <StatusBadge tone={STATE_TONES[p.state]}>
              {STATE_LABELS[p.state] ?? p.state}
            </StatusBadge>
          </p>
          <p className="mt-1 text-xs text-muted">{p.detail}</p>
        </div>
      ))}
      <p className="text-xs text-muted sm:col-span-2 lg:col-span-4">
        Delivery owner: <strong>{s.deliveryOwner === 'n8n' ? 'n8n' : 'RentFlow worker'}</strong> ·
        worker {s.worker.enabled ? `every ${s.worker.intervalSeconds}s` : 'disabled'} · failed
        events {s.failedEvents}
      </p>
    </section>
  );
}

function DeliveryTab() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'all';
  const channel = params.get('channel') ?? '';
  const page = params.get('page') ?? '1';
  const jobs = useResource(
    (signal) =>
      automationApi.jobs({ status, channel: channel || undefined, page, limit: 20 }, { signal }),
    `jobs:${status}:${channel}:${page}`,
  );
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(null);
  const update = (changes) =>
    setParams({ tab: 'delivery', status, ...(channel && { channel }), ...changes });

  const [confirming, setConfirming] = useState(null);

  async function retry(id, confirmPossibleDuplicate = false) {
    setError(null);
    try {
      await automationApi.retry(id, confirmPossibleDuplicate);
      setConfirming(null);
      jobs.reload();
    } catch (caught) {
      setError(caught);
    }
  }

  return (
    <div>
      <div className="flex flex-wrap gap-3 py-4">
        <select
          aria-label="Job status"
          className={filterSelectStyles}
          value={status}
          onChange={(e) => update({ status: e.target.value })}
        >
          <option value="all">All jobs</option>
          <option value="attention">Needs attention (failed + uncertain)</option>
          {Object.keys(JOB_TONES).map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          aria-label="Channel"
          className={filterSelectStyles}
          value={channel}
          onChange={(e) => update({ channel: e.target.value })}
        >
          <option value="">All channels</option>
          <option value="email">Email</option>
          <option value="whatsapp">WhatsApp</option>
        </select>
      </div>
      <ActionError error={error} />
      {jobs.status === 'error' ? (
        <LoadError error={jobs.error} onRetry={jobs.reload} what="delivery jobs" />
      ) : !jobs.data ? (
        <LoadingState label="Loading jobs" />
      ) : jobs.data.items.length === 0 ? (
        <EmptyState title="No delivery jobs" />
      ) : (
        <ul className="divide-y divide-line text-sm" aria-label="Delivery jobs">
          {jobs.data.items.map((j) => (
            <li key={j.id} className="py-3" data-testid="job">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-medium">{j.template.replaceAll('_', ' ')}</span>{' '}
                  <span className="text-muted">
                    · {j.channel} to {j.recipient.name ?? 'customer'} ({j.recipient.address ?? '—'})
                  </span>
                  {j.reference && (
                    <Link
                      to={`/vendor/reservations/${j.reservation}`}
                      className="ml-2 font-mono text-xs underline"
                    >
                      {j.reference}
                    </Link>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {j.deliveryLabel && (
                    <span className="text-xs text-muted" data-testid="delivery-label">
                      {DELIVERY_LABELS[j.deliveryLabel] ?? j.deliveryLabel}
                      {j.mechanism && ` · ${MECHANISM_LABELS[j.mechanism] ?? j.mechanism}`}
                    </span>
                  )}
                  <StatusBadge tone={JOB_TONES[j.status]}>{j.status}</StatusBadge>
                  {j.canRetry && (
                    <button
                      type="button"
                      className={buttonStyles.small}
                      onClick={() =>
                        j.retryRequiresConfirmation ? setConfirming(j.id) : retry(j.id)
                      }
                    >
                      Retry
                    </button>
                  )}
                  <button
                    type="button"
                    className={buttonStyles.ghost}
                    onClick={() => setOpen(open === j.id ? null : j.id)}
                    aria-expanded={open === j.id}
                  >
                    Details
                  </button>
                </div>
              </div>
              {j.lastError && (
                <p className="mt-1 text-xs text-danger">
                  {j.lastError.code}: {j.lastError.message}
                </p>
              )}
              {j.suppressedReason && (
                <p className="mt-1 text-xs text-muted">Suppressed: {j.suppressedReason}</p>
              )}
              {j.status === 'uncertain' && (
                <p className="mt-1 text-xs text-accent-strong">
                  The provider may already have delivered this. Retry only if you are sure it did
                  not arrive.
                </p>
              )}
              {confirming === j.id && (
                <div
                  role="alertdialog"
                  aria-label="Confirm resend"
                  className="mt-2 border border-accent/40 bg-accent/5 p-3 text-xs"
                >
                  <p>
                    The original message may already have reached the recipient. Sending it again
                    could deliver a duplicate. Your decision is recorded with your name and the
                    time.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      className={buttonStyles.small}
                      onClick={() => retry(j.id, true)}
                    >
                      Send again anyway
                    </button>
                    <button
                      type="button"
                      className={buttonStyles.ghost}
                      onClick={() => setConfirming(null)}
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {j.manualRetries?.length > 0 && (
                <p className="mt-1 text-xs text-muted">
                  Manual retries:{' '}
                  {j.manualRetries
                    .map((r) => `${formatDateTime(r.at)} (${r.decision.replaceAll('_', ' ')})`)
                    .join('; ')}
                </p>
              )}
              {open === j.id && (
                <ol className="mt-2 space-y-1 border-l border-line pl-3 text-xs text-ink-soft">
                  {j.attempts.length === 0 && <li>No attempts yet.</li>}
                  {j.attempts.map((a, i) => (
                    <li key={i}>
                      #{i + 1} {formatDateTime(a.startedAt)} by {a.owner} —{' '}
                      {a.outcome ?? 'in progress'}
                      {a.provider && ` via ${a.provider}`}
                      {a.environment && ` · ${DELIVERY_LABELS[a.environment] ?? a.environment}`}
                      {a.providerMessageId && ` (id ${a.providerMessageId})`}
                      {a.errorCode && ` · ${a.errorCode}`}
                    </li>
                  ))}
                  {j.nextAttemptAt && <li>Next attempt {formatDateTime(j.nextAttemptAt)}</li>}
                </ol>
              )}
            </li>
          ))}
        </ul>
      )}
      {jobs.data && (
        <Pagination
          pagination={jobs.data.pagination}
          label="jobs"
          onPageChange={(p) => update({ page: String(p) })}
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
    <div className="py-4">
      <p className="mb-3 text-sm text-ink-soft">
        Development capture: these messages were recorded instead of being sent. No email or
        WhatsApp message left this computer.
      </p>
      {list.data.items.length === 0 ? (
        <EmptyState title="No captured messages" />
      ) : (
        <ul className="divide-y divide-line text-sm" aria-label="Captured messages">
          {list.data.items.map((m) => (
            <li key={m.id} className="py-3" data-testid="captured">
              <p className="font-medium">
                {m.subject || m.template}{' '}
                <span className="text-xs text-muted">
                  · {m.channel} to {m.to} · captured {formatDateTime(m.createdAt)}
                </span>
              </p>
              <pre className="mt-1 text-xs whitespace-pre-wrap text-ink-soft">{m.text}</pre>
            </li>
          ))}
        </ul>
      )}
      <Pagination pagination={list.data.pagination} label="messages" onPageChange={setPage} />
    </div>
  );
}

const REMINDER_FIELDS = [
  ['pickupReminders', 'pickupHoursBefore', 'Pickup reminder', 'hours before pickup'],
  ['returnReminders', 'returnHoursBefore', 'Return reminder', 'hours before return'],
  ['overdueReminders', 'overdueRepeatHours', 'Overdue reminder', 'repeat every N hours'],
  [
    'missedPickupAlerts',
    'missedPickupMinutes',
    'Missed pickup alert',
    'minutes after the booked start',
  ],
  [
    'settlementReminders',
    'settlementRepeatHours',
    'Outstanding balance reminder',
    'at most every N hours',
  ],
];

function RemindersForm({ settings, onSaved }) {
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
      const { settings: saved } = await automationApi.saveSettings({
        version: settings.version,
        reminders: ints(reminders),
        waitlist: ints(waitlist),
      });
      onSaved(saved);
      setState({ message: 'Reminder settings saved.', tone: 'success', busy: false });
    } catch (error) {
      setState({ message: formErrorsFrom(error).message, tone: 'error', busy: false });
    }
  }
  return (
    <form aria-label="Reminder settings" className="max-w-2xl space-y-4 py-4" onSubmit={save}>
      <p className="text-sm text-ink-soft">
        Times are scheduled in UTC and shown to customers in Pakistan time (PKT). A reminder whose
        moment passed more than the stale limit ago (e.g. after downtime) is skipped.
      </p>
      {REMINDER_FIELDS.map(([toggle, field, label, unit]) => (
        <div key={field} className="flex flex-wrap items-end gap-4">
          <label className="flex w-64 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={reminders[toggle]}
              onChange={(e) => setReminders((r) => ({ ...r, [toggle]: e.target.checked }))}
            />
            {label}
          </label>
          <TextField
            label={unit}
            inputMode="numeric"
            className="w-56"
            value={String(reminders[field])}
            onChange={(e) => setReminders((r) => ({ ...r, [field]: e.target.value }))}
          />
        </div>
      ))}
      <TextField
        label="Stale limit (minutes)"
        inputMode="numeric"
        className="w-56"
        value={String(reminders.maxDelayMinutes)}
        onChange={(e) => setReminders((r) => ({ ...r, maxDelayMinutes: e.target.value }))}
      />
      <TextField
        label="Waitlist repeat-notification cooldown (hours)"
        inputMode="numeric"
        className="w-72"
        value={String(waitlist.cooldownHours)}
        onChange={(e) => setWaitlist((w) => ({ ...w, cooldownHours: e.target.value }))}
      />
      <FormMessage tone={state.tone}>{state.message}</FormMessage>
      <button type="submit" className={buttonStyles.primary} disabled={state.busy}>
        Save reminder settings
      </button>
    </form>
  );
}

function RemindersTab() {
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
      onSaved={resource.setData}
    />
  );
}

function WaitlistTab() {
  const [status, setStatus] = useState('active');
  const list = useResource(
    (signal) => automationApi.waitlist({ status, limit: 50 }, { signal }),
    `vendor-waitlist:${status}`,
  );
  const [result, setResult] = useState(null);
  return (
    <div className="py-4">
      <div className="flex flex-wrap items-center gap-3">
        <select
          aria-label="Waitlist status"
          className={filterSelectStyles}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="active">Active</option>
          <option value="all">All</option>
        </select>
        <button
          type="button"
          className={buttonStyles.secondary}
          onClick={async () => {
            setResult(await automationApi.evaluateWaitlist());
            list.reload();
          }}
        >
          Check availability now
        </button>
        {result && (
          <span role="status" className="text-sm text-ink-soft">
            Checked {result.evaluated}, notified {result.notified}.
          </span>
        )}
      </div>
      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="the waitlist" />
      ) : !list.data ? (
        <LoadingState label="Loading waitlist" />
      ) : list.data.items.length === 0 ? (
        <div className="mt-4">
          <EmptyState title="Nobody is waiting" />
        </div>
      ) : (
        <ol className="mt-4 divide-y divide-line text-sm" aria-label="Waitlist entries">
          {list.data.items.map((e) => (
            <li key={e.id} className="flex flex-wrap justify-between gap-2 py-3">
              <span>
                <strong>{e.customer.fullName}</strong> —{' '}
                {e.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}
                <span className="block text-xs text-muted">
                  {formatDateTime(e.startAt)} → {formatDateTime(e.endAt)} · joined{' '}
                  {formatDateTime(e.createdAt)}
                </span>
              </span>
              <StatusBadge tone={e.status === 'notified' ? 'positive' : 'neutral'}>
                {e.status}
              </StatusBadge>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function MissedTab() {
  const list = useResource((signal) => automationApi.missedPickups({ signal }), 'missed-pickups');
  if (list.status === 'error')
    return <LoadError error={list.error} onRetry={list.reload} what="missed pickups" />;
  if (!list.data) return <LoadingState label="Loading missed pickups" />;
  return (
    <div className="py-4">
      <p className="mb-3 text-sm text-ink-soft">
        Confirmed reservations not picked up after the configured delay. Nothing is cancelled or
        charged automatically — contact the customer, then check out or cancel.
      </p>
      {list.data.items.length === 0 ? (
        <EmptyState title="No missed pickups" />
      ) : (
        <ul className="divide-y divide-line text-sm">
          {list.data.items.map((r) => (
            <li key={r.id} className="flex flex-wrap justify-between gap-2 py-3">
              <Link to={`/vendor/reservations/${r.id}`} className="font-mono font-medium underline">
                {r.reference}
              </Link>
              <span className="text-ink-soft">
                {r.customerName} · pickup was {formatDateTime(r.startAt)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** `/vendor/automation` — notification delivery, captures, reminders, waitlist. */
export default function AutomationPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some((t) => t.id === params.get('tab'))
    ? params.get('tab')
    : params.get('status')
      ? 'delivery'
      : 'delivery';
  return (
    <div className="pb-12">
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
      <nav
        aria-label="Automation sections"
        className="mt-4 flex gap-6 overflow-x-auto border-b border-line"
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setParams({ tab: t.id })}
            aria-current={tab === t.id ? 'page' : undefined}
            className={`-mb-px shrink-0 border-b-2 pb-3 text-sm ${tab === t.id ? 'border-ink font-medium' : 'border-transparent text-muted hover:text-ink'}`}
          >
            {t.label}
          </button>
        ))}
      </nav>
      {tab === 'delivery' && <DeliveryTab />}
      {tab === 'captured' && <CapturedTab />}
      {tab === 'reminders' && <RemindersTab />}
      {tab === 'waitlist' && <WaitlistTab />}
      {tab === 'missed' && <MissedTab />}
    </div>
  );
}
