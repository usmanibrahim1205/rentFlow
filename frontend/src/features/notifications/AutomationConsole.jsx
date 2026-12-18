import { Info, PauseCircle, PlayCircle, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import FilterTabs from '../../components/ui/FilterTabs.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { automationApi } from './notifications.api.js';

/**
 * Milestone E — the operator's view of automation: is delivery possible right now and why
 * not, who runs the schedules, which addresses are suppressed, and who changed what.
 * The only control offered here is the emergency brake (pause / resume). The delivery owner,
 * event routing, audience, pacing, limits and live gates are changed only by an administrator
 * (command line and environment), never from the portal.
 */

const HEALTH_TONES = { healthy: 'positive', degraded: 'warning', unavailable: 'negative' };
const SCHEDULE_LABELS = {
  rentflow: 'RentFlow',
  n8n: 'n8n',
  'rentflow-fallback': 'RentFlow (n8n not reporting)',
};
const CHANNEL_LABELS = { email: 'Email', whatsapp: 'WhatsApp' };
const BLOCK_LABELS = {
  PAUSED: 'Paused',
  CHANNEL_DISABLED: 'Switched off',
  PROVIDER_UNAVAILABLE: 'Provider unavailable',
  QUIET_HOURS: 'Quiet hours',
};

function PauseDialog({ target, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState({ busy: false, error: null });
  const pausing = !target.paused;
  async function submit() {
    setState({ busy: true, error: null });
    try {
      await automationApi.pause({
        channel: target.channel,
        paused: pausing,
        ...(pausing && reason.trim() && { reason: reason.trim() }),
      });
      onDone();
    } catch (error) {
      setState({ busy: false, error });
    }
  }
  const what = target.channel === 'all' ? 'all delivery' : CHANNEL_LABELS[target.channel];
  return (
    <Dialog
      open
      size="sm"
      onClose={() => !state.busy && onClose()}
      dismissible={!state.busy}
      title={pausing ? `Pause ${what}` : `Resume ${what}`}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={state.busy}>
            Cancel
          </Button>
          <Button onClick={submit} loading={state.busy} variant={pausing ? 'danger' : 'primary'}>
            {pausing ? 'Pause' : 'Resume'}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-ink-soft">
        <p>
          {pausing
            ? 'Messages wait while paused and are sent once delivery resumes (if still relevant). Nothing is lost.'
            : 'Waiting messages will be sent again, subject to quiet hours, pacing and every other check.'}{' '}
          Your name and the time are recorded.
        </p>
        {pausing && (
          <TextField
            label="Reason"
            optional
            maxLength={200}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        )}
        {state.error && <FormMessage>{state.error.message}</FormMessage>}
      </div>
    </Dialog>
  );
}

export function HealthTab() {
  const health = useResource((signal) => automationApi.health({ signal }), 'automation-health');
  const [target, setTarget] = useState(null);
  if (health.status === 'error')
    return <LoadError error={health.error} onRetry={health.reload} what="automation health" />;
  if (!health.data) return <LoadingState label="Loading automation health" />;
  const { control, snapshots, schedules, live, attention } = health.data;
  const channelRows = ['email', 'whatsapp'].map((c) => ({ id: c, ...control.channels[c] }));
  return (
    <div className="space-y-5">
      <Card aria-labelledby="controls-heading" className="p-4 sm:p-5">
        <CardHeader
          id="controls-heading"
          title="Can messages go out now?"
          description={`Delivery by ${control.deliveryOwner === 'n8n' ? 'n8n' : 'the RentFlow worker'}; events routed by ${control.eventRouting === 'n8n' ? 'n8n' : 'RentFlow'}. Changing these is an administrator task.`}
          className="mb-4"
        />
        {control.paused && (
          <Notice tone="warning" icon={PauseCircle} title="All delivery is paused">
            {control.pauseReason ?? 'No reason given.'}
          </Notice>
        )}
        <ul className="mt-3 divide-y divide-line text-sm" aria-label="Channels">
          {channelRows.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-ink">{CHANNEL_LABELS[c.id]}</span>
                <StatusBadge tone={c.deliverable ? 'positive' : 'warning'}>
                  {c.deliverable ? 'Deliverable' : (BLOCK_LABELS[c.blockedReason] ?? 'Blocked')}
                </StatusBadge>
              </span>
              <Button
                size="sm"
                variant="secondary"
                aria-haspopup="dialog"
                onClick={() => setTarget({ channel: c.id, paused: c.paused && !control.paused })}
                disabled={control.paused}
              >
                {c.paused && !control.paused ? 'Resume' : 'Pause'}
              </Button>
            </li>
          ))}
          <li className="flex flex-wrap items-center justify-between gap-3 py-3">
            <span className="font-medium text-ink">Everything</span>
            <Button
              size="sm"
              variant={control.paused ? 'primary' : 'secondary'}
              aria-haspopup="dialog"
              onClick={() => setTarget({ channel: 'all', paused: control.paused })}
            >
              {control.paused ? (
                <>
                  <PlayCircle aria-hidden="true" className="size-4" /> Resume all
                </>
              ) : (
                <>
                  <PauseCircle aria-hidden="true" className="size-4" /> Pause all
                </>
              )}
            </Button>
          </li>
        </ul>
        <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-ink-soft">WhatsApp quiet hours (Pakistan time)</dt>
            <dd className="font-medium text-ink">
              {control.quietHours.enabled
                ? `${control.quietHours.start}–${control.quietHours.end}${control.quietHours.active ? ' · now' : ''}`
                : 'Off'}
            </dd>
          </div>
          <div>
            <dt className="text-ink-soft">WhatsApp pacing</dt>
            <dd className="font-medium text-ink">
              One message per {control.pacing.whatsapp.minIntervalSeconds} s, at most{' '}
              {control.pacing.whatsapp.maxPerHour} an hour and {control.pacing.whatsapp.maxPerDay} a
              day
            </dd>
          </div>
          <div>
            <dt className="text-ink-soft">Per customer each day</dt>
            <dd className="font-medium text-ink">
              {control.recipientLimits.email.perDay} emails,{' '}
              {control.recipientLimits.whatsapp.perDay} WhatsApp messages
            </dd>
          </div>
          <div>
            <dt className="text-ink-soft">Live sending through n8n</dt>
            <dd className="font-medium text-ink">
              Email{' '}
              {live.email.enabled ? `on (${live.email.testRecipients} test addresses)` : 'off'}
              {' · '}WhatsApp{' '}
              {live.whatsapp.enabled ? `on (${live.whatsapp.testRecipients} test numbers)` : 'off'}
            </dd>
          </div>
          <div>
            <dt className="text-ink-soft">Reminders run by</dt>
            <dd className="font-medium text-ink">{SCHEDULE_LABELS[schedules.reminders]}</dd>
          </div>
          <div>
            <dt className="text-ink-soft">Waitlist checks run by</dt>
            <dd className="font-medium text-ink">{SCHEDULE_LABELS[schedules.waitlist]}</dd>
          </div>
          <div>
            <dt className="text-ink-soft">Needing a person</dt>
            <dd className="font-medium text-ink">
              {attention.failed ?? 0} failed · {attention.uncertain ?? 0} uncertain ·{' '}
              {attention.deferred ?? 0} deferred
            </dd>
          </div>
        </dl>
      </Card>
      <Card className="overflow-hidden">
        <DataTable
          caption="Provider and workflow reports"
          variant="card"
          minWidth="40rem"
          stackBelow="lg"
          rows={snapshots.map((s) => ({ id: `${s.kind}:${s.name}`, ...s }))}
          empty="Nothing has reported yet. Reports come from n8n (providers and its workflows)."
          columns={[
            {
              key: 'name',
              header: 'Reported by',
              render: (s) => `${s.kind === 'provider' ? 'Provider' : 'Workflow'} · ${s.name}`,
            },
            {
              key: 'state',
              header: 'State',
              render: (s) => (
                <StatusBadge tone={s.stale ? 'neutral' : (HEALTH_TONES[s.state] ?? 'neutral')}>
                  {s.stale ? `${s.state} (out of date)` : s.state}
                </StatusBadge>
              ),
            },
            { key: 'detail', header: 'Detail', render: (s) => s.detail ?? '—' },
            { key: 'at', header: 'Checked', render: (s) => formatDateTime(s.checkedAt) },
          ]}
        />
      </Card>
      {target && (
        <PauseDialog
          target={target}
          onClose={() => setTarget(null)}
          onDone={() => {
            setTarget(null);
            health.reload();
          }}
        />
      )}
    </div>
  );
}

const REASON_LABELS = {
  hard_bounce: 'Address does not exist (bounced)',
  invalid: 'Invalid address',
  blocked: 'Blocked by the provider',
  spam: 'Marked as spam',
  unsubscribed: 'Unsubscribed',
};

export function SuppressedTab() {
  const [page, setPage] = useState(1);
  const list = useResource(
    (signal) => automationApi.suppressions({ page, limit: 25 }, { signal }),
    `suppressions:${page}`,
  );
  if (list.status === 'error')
    return <LoadError error={list.error} onRetry={list.reload} what="suppressed addresses" />;
  if (!list.data) return <LoadingState label="Loading suppressed addresses" />;
  return (
    <div className="space-y-4">
      <Notice icon={Info}>
        RentFlow stops messaging an address automatically after a bounce, block or complaint. This
        is separate from the customer’s own choices (consent), which only they can change.
      </Notice>
      <Card className="overflow-hidden">
        <DataTable
          caption="Suppressed addresses"
          variant="card"
          minWidth="36rem"
          stackBelow="lg"
          rows={list.data.items}
          empty="No suppressed addresses."
          columns={[
            { key: 'customer', header: 'Customer', render: (s) => s.customer?.name ?? '—' },
            { key: 'channel', header: 'Channel', render: (s) => CHANNEL_LABELS[s.channel] },
            { key: 'reason', header: 'Reason', render: (s) => REASON_LABELS[s.reason] ?? s.reason },
            { key: 'since', header: 'Since', render: (s) => formatDateTime(s.since) },
          ]}
        />
        {list.data.items.length > 0 && (
          <div className="border-t border-line px-4">
            <Pagination
              pagination={list.data.pagination}
              label="addresses"
              onPageChange={setPage}
            />
          </div>
        )}
      </Card>
    </div>
  );
}

const ACTION_LABELS = {
  account_registered: 'Account created',
  email_verification_requested: 'Email confirmation sent',
  email_verification_throttled: 'Email confirmation refused (too many requests)',
  email_verified: 'Email confirmed',
  email_verification_failed: 'Email confirmation failed',
  email_change_requested: 'Email change requested',
  email_changed: 'Email changed',
  password_reset_requested: 'Password reset requested',
  password_reset_throttled: 'Password reset refused (too many requests)',
  password_reset_completed: 'Password reset',
  password_reset_failed: 'Password reset failed',
  password_changed: 'Password changed',
  phone_changed: 'Mobile number changed',
  phone_verification_requested: 'WhatsApp code sent',
  phone_verification_throttled: 'WhatsApp code refused',
  phone_verified: 'Mobile number confirmed',
  phone_verification_failed: 'WhatsApp code failed',
  whatsapp_consent_granted: 'WhatsApp consent given',
  whatsapp_consent_withdrawn: 'WhatsApp consent withdrawn',
  whatsapp_marketing_changed: 'WhatsApp offers choice changed',
  security_delivery_suppressed: 'Security message not sent',
};

export function AuditTab() {
  const [kind, setKind] = useState('control');
  const [page, setPage] = useState(1);
  const list = useResource(
    (signal) => automationApi.audit({ kind, page, limit: 25 }, { signal }),
    `audit:${kind}:${page}`,
  );
  return (
    <Card className="overflow-hidden">
      <div className="border-b border-line px-4">
        <FilterTabs
          label="Audit trail"
          items={[
            { value: 'control', label: 'Delivery controls' },
            { value: 'security', label: 'Account security' },
          ]}
          value={kind}
          onChange={(v) => {
            setKind(v);
            setPage(1);
          }}
        />
      </div>
      {list.status === 'error' ? (
        <div className="p-4">
          <LoadError error={list.error} onRetry={list.reload} what="the audit trail" />
        </div>
      ) : !list.data ? (
        <div className="p-4">
          <LoadingState label="Loading the audit trail" />
        </div>
      ) : kind === 'control' ? (
        <DataTable
          caption="Delivery control changes"
          variant="card"
          minWidth="36rem"
          stackBelow="lg"
          rows={list.data.items.map((h) => ({ id: String(h.version), ...h }))}
          empty="No changes recorded."
          columns={[
            { key: 'at', header: 'When', render: (h) => formatDateTime(h.at) },
            { key: 'change', header: 'Changed', render: (h) => h.change },
            { key: 'by', header: 'By', render: (h) => h.by },
          ]}
        />
      ) : (
        <DataTable
          caption="Account security activity"
          variant="card"
          minWidth="40rem"
          stackBelow="lg"
          rows={list.data.items}
          empty="No account security activity yet."
          columns={[
            { key: 'at', header: 'When', render: (e) => formatDateTime(e.at) },
            {
              key: 'action',
              header: 'What',
              render: (e) => (
                <span className="flex items-center gap-1.5">
                  <ShieldCheck aria-hidden="true" className="size-3.5 text-muted" />
                  {ACTION_LABELS[e.action] ?? e.action}
                </span>
              ),
            },
            { key: 'customer', header: 'Account', render: (e) => e.customer?.name ?? '—' },
            {
              key: 'outcome',
              header: 'Result',
              render: (e) => (e.reason ? `${e.outcome} · ${e.reason}` : e.outcome),
            },
          ]}
        />
      )}
      {list.data && list.data.items.length > 0 && (
        <div className="border-t border-line px-4">
          <Pagination pagination={list.data.pagination} label="entries" onPageChange={setPage} />
        </div>
      )}
    </Card>
  );
}
