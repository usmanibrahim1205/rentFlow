import { Check, CircleAlert, ReceiptText, ShieldCheck, Wallet } from 'lucide-react';
import { useState } from 'react';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Card, { CardHeader, CountBadge } from '../../components/ui/Card.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import IconTile from '../../components/ui/IconTile.jsx';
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
import { formatDateTime, formatTimestampsIn } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { operationsApi } from './operations.api.js';
import { OperationError } from './shared.jsx';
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

const ROW_TINTS = {
  'text-danger-ink': 'bg-danger-soft/55',
  'text-success-ink': 'bg-success-soft/55',
};

/**
 * One summary line. A `strong` line is the category's headline figure: it sits
 * on a soft tint — the tone's own (danger / success) or `tint` — so the eye
 * lands on it first.
 */
function Row({ label, value, strong, tone, tint }) {
  const bg = tint ?? ROW_TINTS[tone] ?? 'bg-sunken/70';
  return (
    <div
      className={`flex justify-between gap-4 ${strong ? `-mx-2 my-1 rounded-md px-2 py-1.5 ${bg}` : 'py-1'}`}
    >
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
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-1">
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
    <section
      aria-label="Charge decision"
      className="space-y-3 rounded-xl border border-warning/40 bg-warning-soft p-4 text-sm sm:p-5"
    >
      <p className="flex items-center gap-2 font-semibold text-warning-ink">
        <CircleAlert aria-hidden="true" className="size-4" />
        Charge decision needed
      </p>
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
    </section>
  );
}

function CompleteForm({ reservation, summary, onDone }) {
  const [note, setNote] = useState('');
  const [acknowledge, setAcknowledge] = useState(false);
  const op = useOperation(onDone);
  return (
    <form
      aria-label="Complete rental"
      className="space-y-3"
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
      <h2 className="text-base leading-6 font-semibold text-ink">Complete rental</h2>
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

function Category({ icon, tone, title, note, children }) {
  return (
    <div className="min-w-0 px-4 py-4 sm:px-5">
      <div className="flex items-center gap-2.5">
        <IconTile icon={icon} tone={tone} size="sm" />
        <h3 className="text-sm font-semibold text-ink">{title}</h3>
      </div>
      <dl className="mt-3 divide-y divide-line text-sm">{children}</dl>
      {note && <p className="mt-2 text-xs text-muted">{note}</p>}
    </div>
  );
}

function LedgerEntryDescription({ entry }) {
  return (
    <>
      {LEDGER_TYPE_LABELS[entry.type]}
      {entry.method && <span className="text-muted"> · {PAYMENT_METHOD_LABELS[entry.method]}</span>}
      {entry.reason && (
        <span className="block text-xs text-ink-soft">{formatTimestampsIn(entry.reason)}</span>
      )}
    </>
  );
}

function LedgerKind({ type }) {
  return (
    <StatusBadge tone={ENTRY_KIND[type]?.[1]} marker={false}>
      {ENTRY_KIND[type]?.[0] ?? type}
    </StatusBadge>
  );
}

function Ledger({ entries }) {
  if (entries.length === 0) {
    return (
      <EmptyState compact icon={ReceiptText} title="No ledger entries yet">
        Charges are posted at checkout; payments and deposits appear here as they are recorded.
      </EmptyState>
    );
  }
  return (
    <div
      role="region"
      aria-label="Ledger (chronological, append-only)"
      tabIndex={0}
      className="-mx-4 overflow-x-auto sm:-mx-5"
    >
      <ol
        aria-label="Ledger entries"
        className="divide-y divide-line border-y border-line sm:hidden"
      >
        {entries.map((entry) => (
          <li key={entry.id} className="px-4 py-3">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <LedgerKind type={entry.type} />
              <span className="font-semibold text-forest tabular-nums">
                {formatPKR(entry.amount)}
              </span>
            </div>
            <p className="mt-1.5 text-sm wrap-anywhere">
              <LedgerEntryDescription entry={entry} />
            </p>
            <time dateTime={entry.at} className="mt-1 block text-xs text-muted tabular-nums">
              {formatDateTime(entry.at)}
            </time>
          </li>
        ))}
      </ol>
      <table className="hidden w-full min-w-[34rem] text-left text-table sm:table">
        <caption className="sr-only">Ledger</caption>
        <thead className="border-y border-line bg-sunken/60 text-xs text-ink-soft uppercase">
          <tr>
            <th className="py-2 pr-3 pl-4 font-semibold sm:pl-5">When</th>
            <th className="py-2 pr-3 font-semibold">Kind</th>
            <th className="py-2 pr-3 font-semibold">Entry</th>
            <th className="py-2 pr-4 text-right font-semibold sm:pr-5">Amount</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {entries.map((e) => (
            <tr key={e.id} className="align-top hover:bg-hover">
              <td className="py-2 pr-3 pl-4 text-xs whitespace-nowrap text-muted tabular-nums sm:pl-5">
                {formatDateTime(e.at)}
              </td>
              <td className="py-2 pr-3">
                <LedgerKind type={e.type} />
              </td>
              <td className="py-2 pr-3">
                <LedgerEntryDescription entry={e} />
              </td>
              <td className="py-2 pr-4 text-right font-medium tabular-nums sm:pr-5">
                {formatPKR(e.amount)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Ledger-derived money position, entries, charge decisions and completion
 * (vendor). Phase R3: rendered as the cards of the "Charges & settlement" tab —
 * charges, payments and the refundable deposit as three separate categories.
 * Every figure comes from the finance API; nothing is recalculated here.
 */
export default function FinancePanel({ reservation, onChange }) {
  const finance = useResource(
    (signal) => operationsApi.finance(reservation.id, { signal }),
    `finance:${reservation.id}:${reservation.updatedAt}`,
  );
  const r = reservation;

  if (finance.status === 'error') {
    return (
      <Card className="p-4 sm:p-5">
        <LoadError error={finance.error} onRetry={finance.reload} what="the charges" />
      </Card>
    );
  }
  if (!finance.data) {
    return (
      <Card className="p-4 sm:p-5">
        <LoadingState label="Loading charges" />
      </Card>
    );
  }
  const { summary, lateFees, entries, inspections } = finance.data;

  return (
    <div className="space-y-4">
      <Card aria-labelledby="finance-heading">
        <CardHeader
          id="finance-heading"
          title="Charges and settlement"
          description="From the append-only ledger. Estimates are shown separately and are not in any total."
          className="px-4 pt-4 sm:px-5 sm:pt-5"
        />
        <div
          data-testid="finance-summary"
          className="mt-2 grid divide-y divide-line border-t border-line md:grid-cols-3 md:divide-x md:divide-y-0"
        >
          <Category
            icon={ReceiptText}
            tone="neutral"
            title="Charges"
            note={
              lateFees.estimated > 0
                ? 'Estimates are not in the totals until the return is recorded.'
                : undefined
            }
          >
            <Row label="Total charges" value={formatPKR(summary.charges)} strong />
            <Row label="Late fees — finalised" value={formatPKR(lateFees.finalized)} />
            {lateFees.estimated > 0 && (
              <Row
                label={`Late fees — estimated if returned now (${lateFees.overdueMinutes} min late)`}
                value={formatPKR(lateFees.estimated)}
                tone="text-danger-ink"
              />
            )}
          </Category>
          <Category icon={Wallet} tone="success" title="Payments and balance">
            <Row label="Payments received" value={formatPKR(summary.paid)} />
            <Row
              label={summary.balance < 0 ? 'Refund due' : 'Balance due'}
              value={formatPKR(Math.abs(summary.balance))}
              strong
              tone={summary.balance !== 0 ? 'text-danger-ink' : 'text-success-ink'}
            />
            {!summary.rentalChargePosted && (
              <Row label="Expected at pickup" value={formatPKR(summary.expectedBalance)} />
            )}
          </Category>
          <Category
            icon={ShieldCheck}
            tone="info"
            title="Security deposit"
            note="Refundable — never counted as revenue."
          >
            <Row
              label="Deposit held (refundable)"
              value={formatPKR(summary.depositHeld)}
              strong
              tint="bg-info-soft/55"
            />
            <Row label="Deposit required" value={formatPKR(summary.depositRequired)} />
          </Category>
        </div>
      </Card>

      {inspections
        .filter((i) => i.needsChargeDecision)
        .map((inspection) => (
          <ChargeDecision
            key={inspection.id}
            reservationId={r.id}
            inspection={inspection}
            onDone={onChange}
          />
        ))}

      <div
        className={`grid gap-4 ${
          r.allowedActions.recordPayment ? 'xl:grid-cols-[minmax(0,1fr)_22rem]' : ''
        }`}
      >
        <Card aria-labelledby="ledger-heading" className="p-4 sm:p-5">
          <CardHeader
            id="ledger-heading"
            title="Transaction ledger"
            description="Chronological and append-only — corrections are new entries."
            badge={entries.length > 0 && <CountBadge count={entries.length} label="entries" />}
            className="mb-4"
          />
          <Ledger entries={entries} />
        </Card>
        {r.allowedActions.recordPayment && (
          <Card aria-labelledby="entry-heading" className="p-4 sm:p-5">
            <CardHeader
              id="entry-heading"
              title="Record an entry"
              description="Payment, deposit movement, refund or adjustment."
              className="mb-4"
            />
            <EntryForm reservationId={r.id} onDone={onChange} />
          </Card>
        )}
      </div>

      {r.allowedActions.complete && (
        <Card className="p-4 sm:p-5">
          <CompleteForm reservation={r} summary={summary} onDone={onChange} />
        </Card>
      )}
      {r.completion && (
        <Card className="flex items-start gap-3 p-4 text-sm sm:p-5">
          <IconTile icon={Check} tone="success" size="sm" />
          <p className="pt-1.5">
            Completed {formatDateTime(r.completion.at)}
            {r.completion.actorType === 'system' ? ' automatically' : ''} —{' '}
            {{
              settled: 'settled',
              outstanding: 'balance outstanding',
              refund_due: 'refund due (see Needs attention → Refunds)',
            }[r.completion.financialStatus] ?? 'settled'}
            {r.completion.note && `: “${r.completion.note}”`}
          </p>
        </Card>
      )}
    </div>
  );
}
