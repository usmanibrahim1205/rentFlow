import { Check, CircleAlert } from 'lucide-react';
import { useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextField from '../../components/form/TextField.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import Button from '../../components/ui/Button.jsx';
import { buttonClass } from '../../components/ui/styles.js';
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
// What each ledger entry is, so deposits are never read as revenue (append-only; no edit/delete).
const ENTRY_KIND = {
  rental_charge: ['Charge', 'neutral'],
  extension_charge: ['Charge', 'neutral'],
  late_fee: ['Charge', 'warning'],
  damage_charge: ['Charge', 'warning'],
  missing_accessory_charge: ['Charge', 'warning'],
  adjustment_charge: ['Charge', 'neutral'],
  adjustment_credit: ['Credit', 'info'],
  rental_payment: ['Payment', 'positive'],
  refund: ['Refund', 'info'],
  deposit_collected: ['Deposit', 'accent'],
  deposit_deduction: ['Deposit', 'accent'],
  deposit_refund: ['Deposit', 'accent'],
};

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
      <button type="submit" className={buttonClass('secondary')} disabled={op.busy}>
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
    <div className="space-y-2 border-l-2 border-warning bg-warning-soft p-4 text-sm">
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
          className={buttonClass('primary')}
          disabled={op.busy}
          onClick={() => decide('charged')}
        >
          Charge customer
        </button>
        <button
          type="button"
          className={buttonClass('secondary')}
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
      <h3 className="type-section">Complete rental</h3>
      <ul className="space-y-1 text-sm" aria-label="Before completing">
        {[
          [
            reservation.allocations.every((x) => x.state === 'inspected'),
            'Every unit returned and inspected',
          ],
          [
            summary.depositHeld === 0,
            summary.depositHeld === 0
              ? 'Deposit settled (nothing held)'
              : `Deposit still held: ${formatPKR(summary.depositHeld)} — refund or apply it first`,
          ],
          [
            summary.balance <= 0,
            summary.balance <= 0
              ? 'No balance owed'
              : `${formatPKR(summary.balance)} unpaid — completing records it as outstanding`,
          ],
        ].map(([ok, text]) => (
          <li
            key={text}
            className={`flex items-start gap-2 ${ok ? 'text-ink-soft' : 'text-warning-ink'}`}
          >
            {ok ? (
              <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            ) : (
              <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            )}
            <span>
              <span className="sr-only">{ok ? 'Done: ' : 'Open: '}</span>
              {text}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted">
        Completing closes the rental operationally. It is not the same as being paid: a completed
        rental can still have an outstanding balance.
      </p>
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
      <Button type="submit" loading={op.busy} loadingLabel="Completing…">
        Complete rental
      </Button>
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
          <div data-testid="finance-summary" className="grid gap-6 md:grid-cols-3">
            <div>
              <h3 className="type-overline text-muted">Charges</h3>
              <dl className="mt-1 divide-y divide-line border-y border-line">
                <Row label="Charges (revenue)" value={formatPKR(finance.data.summary.charges)} />
                <Row
                  label="Late fees — finalised"
                  value={formatPKR(finance.data.lateFees.finalized)}
                />
                {finance.data.lateFees.estimated > 0 && (
                  <Row
                    label={`Late fees — estimated if returned now (${finance.data.lateFees.overdueMinutes} min late)`}
                    value={formatPKR(finance.data.lateFees.estimated)}
                    tone="text-danger-ink"
                  />
                )}
              </dl>
              {finance.data.lateFees.estimated > 0 && (
                <p className="mt-1 text-xs text-muted">
                  Estimates are not in the totals until the return is recorded.
                </p>
              )}
            </div>
            <div>
              <h3 className="type-overline text-muted">Payments and balance</h3>
              <dl className="mt-1 divide-y divide-line border-y border-line">
                <Row label="Paid" value={formatPKR(finance.data.summary.paid)} />
                <Row
                  label={finance.data.summary.balance < 0 ? 'Refund due' : 'Balance due'}
                  value={formatPKR(Math.abs(finance.data.summary.balance))}
                  strong
                  tone={finance.data.summary.balance !== 0 ? 'text-danger-ink' : 'text-success-ink'}
                />
                {!finance.data.summary.rentalChargePosted && (
                  <Row
                    label="Expected at pickup"
                    value={formatPKR(finance.data.summary.expectedBalance)}
                  />
                )}
              </dl>
            </div>
            <div>
              <h3 className="type-overline text-muted">Security deposit</h3>
              <dl className="mt-1 divide-y divide-line border-y border-line">
                <Row
                  label="Deposit held (refundable)"
                  value={`${formatPKR(finance.data.summary.depositHeld)} of ${formatPKR(finance.data.summary.depositRequired)}`}
                />
              </dl>
              <p className="mt-1 text-xs text-muted">Refundable — never counted as revenue.</p>
            </div>
          </div>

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
            <div
              role="region"
              aria-label="Ledger (chronological, append-only)"
              tabIndex={0}
              className="overflow-x-auto"
            >
              <h3 className="type-overline text-muted">Ledger</h3>
              <table className="mt-1 w-full min-w-[30rem] text-left text-table">
                <caption className="sr-only">Ledger</caption>
                <thead className="border-b border-ink text-xs text-ink-soft uppercase">
                  <tr>
                    <th className="py-1.5 pr-3 font-semibold">When</th>
                    <th className="py-1.5 pr-3 font-semibold">Kind</th>
                    <th className="py-1.5 pr-3 font-semibold">Entry</th>
                    <th className="py-1.5 text-right font-semibold">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {finance.data.entries.map((e) => (
                    <tr key={e.id}>
                      <td className="py-1.5 pr-3 text-xs whitespace-nowrap text-muted tabular-nums">
                        {formatDateTime(e.at)}
                      </td>
                      <td className="py-1.5 pr-3">
                        <StatusBadge tone={ENTRY_KIND[e.type]?.[1]} marker={false}>
                          {ENTRY_KIND[e.type]?.[0] ?? e.type}
                        </StatusBadge>
                      </td>
                      <td className="py-1.5 pr-3">
                        {LEDGER_TYPE_LABELS[e.type]}
                        {e.method && (
                          <span className="text-muted"> · {PAYMENT_METHOD_LABELS[e.method]}</span>
                        )}
                        {e.reason && (
                          <span className="block text-xs text-ink-soft">{e.reason}</span>
                        )}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{formatPKR(e.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
