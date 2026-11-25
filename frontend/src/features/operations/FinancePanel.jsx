import { useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextField from '../../components/form/TextField.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
import {
  formatPKR,
  LEDGER_TYPE_LABELS,
  parseRupees,
  PAYMENT_METHOD_LABELS,
} from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { operationsApi } from './operations.api.js';
import { OperationError, Panel } from './shared.jsx';
import { useOperation } from './operations.utils.js';

const MANUAL_TYPES = [
  'rental_payment',
  'deposit_collected',
  'deposit_deduction',
  'deposit_refund',
  'refund',
  'adjustment_charge',
  'adjustment_credit',
];
const NEEDS_METHOD = new Set(['rental_payment', 'deposit_collected', 'deposit_refund', 'refund']);

function Row({ label, value, strong, tone }) {
  return (
    <div className="flex justify-between gap-4 py-1">
      <dt className="text-ink-soft">{label}</dt>
      <dd className={`tabular-nums ${strong ? 'font-semibold' : ''} ${tone ?? ''}`}>{value}</dd>
    </div>
  );
}

function EntryForm({ reservationId, onDone }) {
  const [form, setForm] = useState({
    type: 'rental_payment',
    amount: '',
    method: 'cash',
    reference: '',
    reason: '',
  });
  const op = useOperation((doc) => {
    setForm((f) => ({ ...f, amount: '', reference: '', reason: '' }));
    onDone(doc);
  });
  const set = (field) => (event) => setForm((f) => ({ ...f, [field]: event.target.value }));

  return (
    <form
      aria-label="Record payment or adjustment"
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        op.run(() =>
          operationsApi.recordEntry(
            reservationId,
            {
              type: form.type,
              amount: parseRupees(form.amount) ?? -1,
              ...(NEEDS_METHOD.has(form.type) && { method: form.method }),
              reference: form.reference.trim(),
              reason: form.reason.trim(),
            },
            op.key(),
          ),
        );
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Entry"
          value={form.type}
          onChange={set('type')}
          options={MANUAL_TYPES.map((value) => ({ value, label: LEDGER_TYPE_LABELS[value] }))}
        />
        <TextField
          label="Amount (Rs)"
          inputMode="numeric"
          value={form.amount}
          onChange={set('amount')}
        />
        {NEEDS_METHOD.has(form.type) && (
          <SelectField
            label="Method"
            value={form.method}
            onChange={set('method')}
            options={Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        )}
        <TextField label="Receipt / reference" value={form.reference} onChange={set('reference')} />
      </div>
      <TextField
        label="Reason"
        hint={form.type.startsWith('adjustment') ? 'Required for adjustments' : 'Optional'}
        value={form.reason}
        onChange={set('reason')}
      />
      <OperationError error={op.error} />
      <button type="submit" className={buttonStyles.secondary} disabled={op.busy}>
        Record entry
      </button>
    </form>
  );
}

function ChargeDecision({ reservationId, inspection, onDone }) {
  const [damage, setDamage] = useState('');
  const [missing, setMissing] = useState('');
  const [reason, setReason] = useState('');
  const op = useOperation(onDone);
  const decide = (decision) =>
    op.run(() =>
      operationsApi.decideCharges(reservationId, inspection.id, {
        decision,
        reason: reason.trim(),
        ...(decision === 'charged' && {
          ...(parseRupees(damage) && { damageAmount: parseRupees(damage) }),
          ...(parseRupees(missing) && { missingAccessoryAmount: parseRupees(missing) }),
        }),
      }),
    );
  const hasDamage = inspection.result === 'fail' || inspection.damageDescription;

  return (
    <div className="space-y-2 rounded-md border border-accent/40 p-3 text-sm">
      <p className="font-medium">Charge decision needed</p>
      <p className="text-ink-soft">
        {inspection.damageDescription && `Damage: ${inspection.damageDescription}. `}
        {inspection.faultDescription && `Fault: ${inspection.faultDescription}. `}
        {inspection.missingAccessories.length > 0 &&
          `Missing: ${inspection.missingAccessories.join(', ')}.`}
      </p>
      <div className="grid gap-3 sm:grid-cols-3">
        {hasDamage && (
          <TextField
            label="Damage charge (Rs)"
            inputMode="numeric"
            value={damage}
            onChange={(e) => setDamage(e.target.value)}
          />
        )}
        {inspection.missingAccessories.length > 0 && (
          <TextField
            label="Missing accessory charge (Rs)"
            inputMode="numeric"
            value={missing}
            onChange={(e) => setMissing(e.target.value)}
          />
        )}
        <TextField
          label="Decision reason"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <OperationError error={op.error} />
      <div className="flex gap-2">
        <button
          type="button"
          className={buttonStyles.primary}
          disabled={op.busy}
          onClick={() => decide('charged')}
        >
          Charge customer
        </button>
        <button
          type="button"
          className={buttonStyles.secondary}
          disabled={op.busy}
          onClick={() => decide('waived')}
        >
          Waive
        </button>
      </div>
    </div>
  );
}

function CompleteForm({ reservation, summary, onDone }) {
  const [note, setNote] = useState('');
  const [acknowledge, setAcknowledge] = useState(false);
  const op = useOperation(onDone);
  return (
    <form
      aria-label="Complete rental"
      className="space-y-3 border-t border-line pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        op.run(() =>
          operationsApi.complete(reservation.id, {
            note: note.trim(),
            acknowledgeOutstanding: acknowledge,
          }),
        );
      }}
    >
      {summary.balance > 0 && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={acknowledge}
            onChange={(e) => setAcknowledge(e.target.checked)}
          />
          Close with {formatPKR(summary.balance)} still unpaid (explain in the note)
        </label>
      )}
      <TextField label="Completion note" value={note} onChange={(e) => setNote(e.target.value)} />
      <OperationError error={op.error} />
      <button type="submit" className={buttonStyles.primary} disabled={op.busy}>
        Complete rental
      </button>
    </form>
  );
}

/** Ledger-derived money position, entries, charge decisions and completion (vendor). */
export default function FinancePanel({ reservation, onChange }) {
  const finance = useResource(
    (signal) => operationsApi.finance(reservation.id, { signal }),
    `finance:${reservation.id}:${reservation.updatedAt}`,
  );
  const r = reservation;

  return (
    <Panel title="Charges and settlement" id="finance-heading">
      {finance.status === 'error' ? (
        <LoadError error={finance.error} onRetry={finance.reload} what="the charges" />
      ) : !finance.data ? (
        <LoadingState label="Loading charges" />
      ) : (
        <div className="space-y-5 text-sm">
          <dl className="divide-y divide-line" data-testid="finance-summary">
            <Row label="Charges (revenue)" value={formatPKR(finance.data.summary.charges)} />
            <Row label="Paid" value={formatPKR(finance.data.summary.paid)} />
            <Row
              label={finance.data.summary.balance < 0 ? 'Refund due' : 'Balance due'}
              value={formatPKR(Math.abs(finance.data.summary.balance))}
              strong
              tone={finance.data.summary.balance !== 0 ? 'text-danger' : 'text-success'}
            />
            {!finance.data.summary.rentalChargePosted && (
              <Row
                label="Expected at pickup"
                value={formatPKR(finance.data.summary.expectedBalance)}
              />
            )}
            <Row
              label="Deposit held (refundable)"
              value={`${formatPKR(finance.data.summary.depositHeld)} of ${formatPKR(finance.data.summary.depositRequired)}`}
            />
            <Row label="Late fees — finalised" value={formatPKR(finance.data.lateFees.finalized)} />
            {finance.data.lateFees.estimated > 0 && (
              <Row
                label={`Late fees — estimated if returned now (${finance.data.lateFees.overdueMinutes} min late)`}
                value={formatPKR(finance.data.lateFees.estimated)}
                tone="text-danger"
              />
            )}
          </dl>

          {finance.data.inspections
            .filter((i) => i.needsChargeDecision)
            .map((inspection) => (
              <ChargeDecision
                key={inspection.id}
                reservationId={r.id}
                inspection={inspection}
                onDone={onChange}
              />
            ))}

          {finance.data.entries.length > 0 && (
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Ledger</caption>
              <thead className="text-xs text-muted">
                <tr>
                  <th className="py-1 font-normal">When</th>
                  <th className="py-1 font-normal">Entry</th>
                  <th className="py-1 text-right font-normal">Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {finance.data.entries.map((e) => (
                  <tr key={e.id}>
                    <td className="py-1.5 text-xs text-muted">{formatDateTime(e.at)}</td>
                    <td className="py-1.5">
                      {LEDGER_TYPE_LABELS[e.type]}
                      {e.method && (
                        <span className="text-muted"> · {PAYMENT_METHOD_LABELS[e.method]}</span>
                      )}
                      {e.reason && <span className="block text-xs text-ink-soft">{e.reason}</span>}
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{formatPKR(e.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {r.allowedActions.recordPayment && <EntryForm reservationId={r.id} onDone={onChange} />}
          {r.allowedActions.complete && (
            <CompleteForm reservation={r} summary={finance.data.summary} onDone={onChange} />
          )}
          {r.completion && (
            <p className="text-sm">
              Completed {formatDateTime(r.completion.at)} —{' '}
              {r.completion.financialStatus === 'settled' ? 'settled' : 'balance outstanding'}
              {r.completion.note && `: “${r.completion.note}”`}
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}
