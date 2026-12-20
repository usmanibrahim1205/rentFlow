import { CircleCheck, Pause, Play, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { TabPanel, Tabs } from '../../components/ui/Tabs.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import { formatPKR, PAYMENT_METHOD_LABELS } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useUrlSearchParams } from '../../lib/routing.js';
import { useResource } from '../../lib/useResource.js';
import { operationsApi } from './operations.api.js';
import { OperationError } from './shared.jsx';

const SEVERITY_TONE = { high: 'negative', medium: 'warning', low: 'neutral' };
const GROUP_LABELS = {
  payments: 'Payments',
  inventory: 'Inventory',
  overdue: 'Overdue',
  pickup: 'Pickup',
  preparation: 'Preparation',
  inspection: 'Inspection',
  damage: 'Damage & charges',
  extensions: 'Extensions',
  refunds: 'Refunds',
  communication: 'Notifications',
  other: 'Other',
};

function linkFor(item) {
  if (item.kind === 'payment_review' && item.payment) return `/vendor/payments/${item.payment.id}`;
  if (item.kind === 'refund_due') return null;
  return item.reservation?.id ? `/vendor/reservations/${item.reservation.id}` : null;
}

function Exceptions({ onRefund }) {
  const queue = useResource((signal) => operationsApi.exceptions({ signal }), 'exceptions');
  const [group, setGroup] = useState('all');
  if (queue.status === 'error')
    return <LoadError error={queue.error} onRetry={queue.reload} what="the queue" />;
  if (!queue.data) return <Skeleton className="h-40" />;
  const { items, counts, paused } = queue.data;
  const shown = group === 'all' ? items : items.filter((i) => i.group === group);
  return (
    <div className="space-y-4">
      {paused && (
        <Notice tone="warning" icon={Pause} title="Automation is paused">
          Nothing advances automatically until you resume it in Lifecycle controls.
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setGroup('all')}
          className={`rounded-full border px-3 py-1 text-sm ${group === 'all' ? 'border-ink bg-selected' : 'border-line'}`}
        >
          All · {items.length}
        </button>
        {Object.entries(counts).map(([g, n]) => (
          <button
            key={g}
            type="button"
            onClick={() => setGroup(g)}
            className={`rounded-full border px-3 py-1 text-sm ${group === g ? 'border-ink bg-selected' : 'border-line'}`}
          >
            {GROUP_LABELS[g] ?? g} · {n}
          </button>
        ))}
        <Button
          variant="ghost"
          size="sm"
          icon={RefreshCw}
          onClick={queue.reload}
          className="ml-auto"
        >
          Refresh
        </Button>
      </div>
      {shown.length === 0 ? (
        <EmptyState icon={CircleCheck} title="Nothing needs you right now">
          Routine rentals are moving on their own. New exceptions appear here.
        </EmptyState>
      ) : (
        <Card>
          <ul className="divide-y divide-line">
            {shown.map((item, index) => {
              const to = linkFor(item);
              return (
                <li
                  key={`${item.kind}-${item.reservation?.id ?? item.payment?.id ?? item.refundTask ?? index}-${index}`}
                  className="flex flex-wrap items-start justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge tone={SEVERITY_TONE[item.severity]}>
                        {GROUP_LABELS[item.group] ?? item.group}
                      </StatusBadge>
                      <span className="text-sm font-medium">{item.title}</span>
                    </div>
                    {item.detail && <p className="mt-0.5 text-sm text-ink-soft">{item.detail}</p>}
                    <p className="mt-0.5 text-xs text-muted">
                      {item.reservation?.reference && (
                        <span className="font-mono">{item.reservation.reference}</span>
                      )}
                      {item.reservation?.customerName ? ` · ${item.reservation.customerName}` : ''}
                      {item.since ? ` · since ${formatDateTime(item.since)}` : ''}
                      {item.autoResolves ? ' · clears by itself when resolved' : ''}
                    </p>
                  </div>
                  {item.kind === 'refund_due' ? (
                    <Button size="sm" variant="secondary" onClick={() => onRefund(item.refundTask)}>
                      Record refund
                    </Button>
                  ) : to ? (
                    <Link to={to} className="text-sm font-medium underline underline-offset-4">
                      Open
                    </Link>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}

const METHODS = ['bank_transfer', 'nayapay', 'mobile_wallet', 'cash', 'other'].map((value) => ({
  value,
  label: PAYMENT_METHOD_LABELS[value],
}));

function RefundForm({ id, onDone }) {
  const detail = useResource((signal) => operationsApi.refund(id, { signal }), `refund:${id}`);
  const [form, setForm] = useState({
    method: 'bank_transfer',
    reference: '',
    note: '',
    sent: false,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  if (detail.status === 'error')
    return <LoadError error={detail.error} onRetry={detail.reload} what="the refund" />;
  const refund = detail.data?.refund;
  if (!refund) return <Skeleton className="h-32" />;
  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  return (
    <form
      className="space-y-3"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError(null);
        try {
          await operationsApi.recordRefundTransfer(id, {
            amount: refund.total,
            method: form.method,
            reference: form.reference.trim(),
            note: form.note.trim(),
            confirmTransferSent: form.sent,
          });
          onDone();
        } catch (caught) {
          setError(caught);
          detail.reload();
        } finally {
          setBusy(false);
        }
      }}
    >
      <dl className="grid gap-1 text-sm">
        <div className="flex justify-between">
          <dt className="text-ink-soft">Booking</dt>
          <dd className="font-mono">{refund.reference}</dd>
        </div>
        {refund.deposit > 0 && (
          <div className="flex justify-between">
            <dt className="text-ink-soft">Deposit to return</dt>
            <dd className="tabular-nums">{formatPKR(refund.deposit)}</dd>
          </div>
        )}
        {refund.overpayment > 0 && (
          <div className="flex justify-between">
            <dt className="text-ink-soft">Overpayment</dt>
            <dd className="tabular-nums">{formatPKR(refund.overpayment)}</dd>
          </div>
        )}
        <div className="flex justify-between font-medium">
          <dt>Send</dt>
          <dd className="tabular-nums">{formatPKR(refund.total)}</dd>
        </div>
        <div className="flex justify-between">
          <dt className="text-ink-soft">Customer</dt>
          <dd>
            {refund.context?.customer.name}
            {refund.context?.customer.email ? ` · ${refund.context.customer.email}` : ''}
          </dd>
        </div>
      </dl>
      {refund.context?.paidFrom?.length > 0 && (
        <div className="rounded-md bg-sunken/60 p-3 text-sm">
          <p className="font-medium">Paid online from</p>
          {refund.context.paidFrom.map((p, i) => (
            <p key={i} className="text-ink-soft">
              {p.accountTitle || 'Unknown'} {p.account ? `· ${p.account}` : ''}{' '}
              {p.institution ? `· ${p.institution}` : ''} · {formatPKR(p.amount)}
            </p>
          ))}
        </div>
      )}
      <p className="text-xs text-muted">
        Send the transfer from the shop’s own banking or NayaPay app first. RentFlow never sends
        money — it records the transfer you made.
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Sent by"
          value={form.method}
          onChange={set('method')}
          options={METHODS}
        />
        <TextField label="Transfer reference" value={form.reference} onChange={set('reference')} />
      </div>
      <TextField label="Note (optional)" value={form.note} onChange={set('note')} />
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-0.5 size-4 accent-carbon"
          checked={form.sent}
          onChange={(e) => setForm((f) => ({ ...f, sent: e.target.checked }))}
        />
        I have sent {formatPKR(refund.total)} to the customer.
      </label>
      <OperationError error={error} />
      <Button type="submit" disabled={busy || !form.sent || form.reference.trim().length < 4}>
        {busy ? 'Recording…' : 'Record refund sent'}
      </Button>
    </form>
  );
}

function Refunds({ onRefund, refreshKey }) {
  const [status, setStatus] = useState('due');
  const list = useResource(
    (signal) => operationsApi.refunds(status, { signal }),
    `refunds:${status}:${refreshKey}`,
  );
  return (
    <Card>
      <CardHeader
        title="Refunds"
        description="One task per booking: deposit and any overpayment, computed from the ledger."
        actions={
          <SelectField
            label="Show"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={[
              { value: 'due', label: 'To send' },
              { value: 'paid', label: 'Sent' },
              { value: 'all', label: 'All' },
            ]}
          />
        }
      />
      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="refunds" />
      ) : !list.data ? (
        <Skeleton className="m-4 h-24" />
      ) : list.data.items.length === 0 ? (
        <div className="p-4">
          <EmptyState
            compact
            title={status === 'due' ? 'No refunds to send' : 'Nothing here yet'}
          />
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {list.data.items.map((t) => (
            <li
              key={t.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm"
            >
              <div>
                <p>
                  <span className="font-mono">{t.reference}</span>
                  {t.reservation?.customerName ? ` · ${t.reservation.customerName}` : ''}
                </p>
                <p className="text-xs text-muted">
                  {formatPKR(t.total)} · {t.reason} · {formatDateTime(t.createdAt)}
                  {t.transfer ? ` · sent, ref ${t.transfer.reference}` : ''}
                </p>
              </div>
              {t.status === 'due' && (
                <Button size="sm" variant="secondary" onClick={() => onRefund(t.id)}>
                  Record refund
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const TOGGLES = [
  ['preparation', 'autoStart', 'Start preparation automatically before pickup'],
  ['preparation', 'autoReady', 'Mark ready for pickup when every unit is prepared'],
  [
    'preparation',
    'autoSubstitute',
    'Substitute an equivalent unit when the allocated one is unavailable',
  ],
  ['handover', 'digitalAcknowledgement', 'Let customers accept the handover on their phone'],
  ['handover', 'requireRentalPaid', 'Require the rental to be paid before handover'],
  ['handover', 'requireDepositCollected', 'Require the deposit before handover'],
  ['extensions', 'autoApprove', 'Approve available, unchanged extension requests once paid'],
  [
    'settlement',
    'autoChargeMissingAccessories',
    'Charge missing accessories at their replacement price',
  ],
  ['settlement', 'applyDepositToCharges', 'Apply the held deposit to amounts owed'],
  ['settlement', 'createRefundTasks', 'Create refund tasks for deposits and overpayments'],
  ['settlement', 'autoComplete', 'Complete rentals when everything is back, inspected and decided'],
  [
    'settlement',
    'completeWithOutstanding',
    'Complete even when a balance is still owed (stays payable)',
  ],
  ['noShow', 'autoCancel', 'Cancel bookings not collected after the no-show time (off by default)'],
];
const NUMBERS = [
  ['preparation', 'leadHours', 'Start preparation this many hours before pickup', 1, 168],
  [
    'extensions',
    'paymentHoldMinutes',
    'Hold extra time for an extension payment (minutes)',
    10,
    240,
  ],
  ['monitoring', 'overdueEscalationHours', 'Escalate an overdue rental after (hours)', 1, 240],
  ['monitoring', 'maxRepeatReminders', 'Most repeat overdue / balance reminders', 1, 30],
  ['noShow', 'cancelAfterMinutes', 'No-show after (minutes past the start)', 60, 4320],
];

function Controls() {
  const resource = useResource(
    (signal) => operationsApi.lifecyclePolicy({ signal }),
    'lifecycle-policy',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [ran, setRan] = useState(null);
  if (resource.status === 'error')
    return <LoadError error={resource.error} onRetry={resource.reload} what="the controls" />;
  const policy = resource.data?.policy;
  if (!policy) return <Skeleton className="h-48" />;

  async function save(patch) {
    setBusy(true);
    setError(null);
    try {
      resource.setData(
        await operationsApi.updateLifecyclePolicy({ version: policy.version, ...patch }),
      );
    } catch (caught) {
      setError(caught);
      resource.reload();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="type-section">
              {policy.paused ? 'Automation is paused' : 'Automation is running'}
            </h2>
            <p className="text-sm text-ink-soft">
              The emergency pause stops automatic preparation, substitution, extensions, no-shows
              and settlement. Payment verification and staff actions keep working.
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant={policy.paused ? 'primary' : 'danger'}
              icon={policy.paused ? Play : Pause}
              disabled={busy}
              onClick={() => save({ paused: !policy.paused })}
            >
              {policy.paused ? 'Resume' : 'Pause all'}
            </Button>
            <Button
              variant="secondary"
              disabled={busy || policy.paused}
              onClick={async () => setRan((await operationsApi.runLifecycle()).report)}
            >
              Run now
            </Button>
          </div>
        </div>
        {ran && (
          <p role="status" className="mt-2 text-xs text-muted">
            Done at {formatDateTime(new Date())}.
          </p>
        )}
      </Card>
      <OperationError error={error} />
      <Card className="p-4 sm:p-5">
        <h2 className="type-section">Policies</h2>
        <ul className="mt-3 space-y-2 text-sm">
          {TOGGLES.map(([section, key, label]) => (
            <li key={`${section}.${key}`}>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-carbon"
                  checked={Boolean(policy[section]?.[key])}
                  disabled={busy}
                  onChange={(e) => save({ [section]: { [key]: e.target.checked } })}
                />
                {label}
              </label>
            </li>
          ))}
        </ul>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {NUMBERS.map(([section, key, label, min, max]) => (
            <NumberSetting
              key={`${section}.${key}-${policy.version}`}
              label={label}
              value={policy[section]?.[key]}
              min={min}
              max={max}
              disabled={busy}
              onSave={(value) => save({ [section]: { [key]: value } })}
            />
          ))}
        </div>
        <p className="mt-3 text-xs text-muted">
          Fees and charges are never invented: late fees follow your operations settings, damage is
          always valued by staff, and nothing is cancelled unless enabled above.
        </p>
      </Card>
    </div>
  );
}

function NumberSetting({ label, value, min, max, disabled, onSave }) {
  const [text, setText] = useState(String(value ?? ''));
  const parsed = Number.parseInt(text, 10);
  const valid = Number.isInteger(parsed) && parsed >= min && parsed <= max;
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && parsed !== value) onSave(parsed);
      }}
    >
      <TextField
        label={label}
        inputMode="numeric"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <Button
        type="submit"
        size="sm"
        variant="secondary"
        disabled={disabled || !valid || parsed === value}
      >
        Save
      </Button>
    </form>
  );
}

/** Phase 8: the exception-driven workspace for the automated rental lifecycle. */
export default function AutopilotPage() {
  const [params, setParams] = useUrlSearchParams();
  const tab = ['refunds', 'controls'].includes(params.get('tab'))
    ? params.get('tab')
    : 'exceptions';
  const [refund, setRefund] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Needs attention"
        description="Rentals advance on their own. Only physical work, money that needs a person, judgement calls and failures appear here."
      />
      <div>
        <Tabs
          idBase="autopilot"
          label="Automation views"
          value={tab}
          onChange={(id) => setParams(id === 'exceptions' ? {} : { tab: id })}
          items={[
            { id: 'exceptions', label: 'Exceptions' },
            { id: 'refunds', label: 'Refunds' },
            { id: 'controls', label: 'Lifecycle controls' },
          ]}
        />
        <TabPanel idBase="autopilot" id={tab} className="pt-5">
          {tab === 'exceptions' && <Exceptions key={refreshKey} onRefund={setRefund} />}
          {tab === 'refunds' && <Refunds onRefund={setRefund} refreshKey={refreshKey} />}
          {tab === 'controls' && <Controls />}
        </TabPanel>
      </div>
      <Dialog
        open={Boolean(refund)}
        onClose={() => setRefund(null)}
        title="Record a refund"
        description="Confirm the transfer you sent; the ledger is updated only then."
      >
        {refund && (
          <RefundForm
            id={refund}
            onDone={() => {
              setRefund(null);
              setRefreshKey((k) => k + 1);
            }}
          />
        )}
      </Dialog>
    </div>
  );
}
