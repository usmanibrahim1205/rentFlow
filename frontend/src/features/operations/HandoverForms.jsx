import { TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import SelectField from '../../components/form/SelectField.jsx';
import TextField from '../../components/form/TextField.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formatPKR, parseRupees, PAYMENT_METHOD_LABELS } from '../../lib/format.js';
import { durationLabel, formatDateTime, localInputToIso, toLocalInput } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { operationsApi } from './operations.api.js';
import { OperationError, Panel } from './shared.jsx';
import { CONDITION_OPTIONS, fromList, toList, useOperation } from './operations.utils.js';

const METHOD_OPTIONS = Object.entries(PAYMENT_METHOD_LABELS).map(([value, label]) => ({
  value,
  label,
}));

/** Optional money received at the counter: amount + method + receipt reference. */
function MoneyFields({ legend, value, onChange, hint }) {
  const set = (field) => (event) => onChange({ ...value, [field]: event.target.value });
  return (
    <fieldset className="grid gap-3 sm:grid-cols-3">
      <legend className="mb-1 text-sm font-medium">{legend}</legend>
      <TextField
        label={`${legend} amount (Rs)`}
        inputMode="numeric"
        value={value.amount}
        hint={hint}
        onChange={set('amount')}
      />
      <SelectField
        label={`${legend} method`}
        value={value.method}
        onChange={set('method')}
        options={METHOD_OPTIONS}
      />
      <TextField
        label={`${legend} receipt / reference`}
        hint="Never a card number"
        value={value.reference}
        onChange={set('reference')}
      />
    </fieldset>
  );
}

function moneyBody(value) {
  const amount = parseRupees(value.amount);
  return amount ? { amount, method: value.method, reference: value.reference.trim() } : undefined;
}

/**
 * Hand every unit to the customer in one step (vendor). Phase 4: the form is prefilled
 * from the server's checkout draft (preparation results, unit condition, accessories) and
 * shows only what is still owed. Staff change a unit only when something differs; a
 * current digital acknowledgement from the customer replaces the in-person checkbox.
 */
export function CheckoutForm({ reservation, onDone, handover }) {
  const r = reservation;
  const draftQuery = useResource(
    (signal) => operationsApi.checkoutDraft(r.id, { signal }),
    `checkout-draft:${r.id}:${r.updatedAt}`,
  );
  const draft = draftQuery.data?.draft ?? null;
  if (draftQuery.status === 'error') {
    return (
      <Panel title="Checkout" id="checkout-heading">
        <OperationError error={draftQuery.error} />
      </Panel>
    );
  }
  if (!draft) {
    return (
      <Panel title="Checkout" id="checkout-heading">
        <p className="text-sm text-muted">Loading the handover details…</p>
      </Panel>
    );
  }
  return (
    <CheckoutDraftForm
      key={draft.snapshotHash}
      r={r}
      draft={draft}
      onDone={onDone}
      handover={handover}
    />
  );
}

function CheckoutDraftForm({ r, draft, onDone, handover }) {
  const initial = Object.fromEntries(
    draft.units.map((u) => [
      u.unit,
      {
        conditionGrade: u.conditionGrade,
        conditionNotes: u.conditionNotes,
        accessories: fromList(u.accessories),
      },
    ]),
  );
  const [units, setUnits] = useState(initial);
  const [editing, setEditing] = useState(() => new Set());
  const [ack, setAck] = useState(false);
  const [notes, setNotes] = useState('');
  const [exceptionReason, setExceptionReason] = useState('');
  const [payment, setPayment] = useState({
    amount: draft.money.rentalDue ? String(draft.money.rentalDue) : '',
    method: 'cash',
    reference: '',
  });
  const [deposit, setDeposit] = useState({
    amount: draft.money.depositDue ? String(draft.money.depositDue) : '',
    method: 'cash',
    reference: '',
  });
  const op = useOperation(onDone);
  const setUnit = (unitId, field) => (event) =>
    setUnits((all) => ({ ...all, [unitId]: { ...all[unitId], [field]: event.target.value } }));
  const toggleEdit = (unitId) =>
    setEditing((s) => {
      const next = new Set(s);
      if (next.has(unitId)) {
        next.delete(unitId);
        setUnits((all) => ({ ...all, [unitId]: initial[unitId] }));
      } else next.add(unitId);
      return next;
    });
  const digital = draft.acknowledgement?.current && editing.size === 0;
  const unmet = draft.unmetRequirements ?? [];
  const paysNow = (parseRupees(payment.amount) ?? 0) >= draft.money.rentalDue;
  const depositsNow = (parseRupees(deposit.amount) ?? 0) >= draft.money.depositDue;
  const stillUnmet = unmet.filter(
    (k) => !(k === 'rentalPaid' && paysNow) && !(k === 'depositCollected' && depositsNow),
  );
  const canSubmit =
    (digital || ack) && (stillUnmet.length === 0 || exceptionReason.trim().length >= 10);

  return (
    <Panel
      title="Checkout"
      id="checkout-heading"
      description="Prefilled from preparation. Change a unit only if something differs — the checkout time is recorded by the server."
    >
      <form
        aria-label="Checkout"
        className="space-y-5"
        onSubmit={(event) => {
          event.preventDefault();
          op.run(() =>
            operationsApi.checkout(
              r.id,
              {
                // Only units that differ from the prepared state are sent (discrepancies).
                units: draft.units
                  .filter((u) => editing.has(u.unit))
                  .map((u) => ({
                    unit: u.unit,
                    conditionGrade: units[u.unit].conditionGrade,
                    conditionNotes: units[u.unit].conditionNotes.trim(),
                    accessories: toList(units[u.unit].accessories),
                  })),
                customerAcknowledged: digital ? false : ack,
                notes: notes.trim(),
                payment: moneyBody(payment),
                deposit: moneyBody(deposit),
                ...(stillUnmet.length > 0 && { exception: { reason: exceptionReason.trim() } }),
                ...(handover && { handover: handover.proof }),
              },
              op.key(),
            ),
          );
        }}
      >
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          <div className="rounded-md bg-hover px-3 py-2">
            <dt className="text-muted">Rental still due</dt>
            <dd className="font-medium tabular-nums">{formatPKR(draft.money.rentalDue)}</dd>
          </div>
          <div className="rounded-md bg-hover px-3 py-2">
            <dt className="text-muted">Deposit still due (refundable)</dt>
            <dd className="font-medium tabular-nums">{formatPKR(draft.money.depositDue)}</dd>
          </div>
          <div className="rounded-md bg-hover px-3 py-2">
            <dt className="text-muted">Already paid online</dt>
            <dd className="font-medium tabular-nums">
              {formatPKR(draft.onlinePayments.reduce((sum, p) => sum + p.amount, 0))}
            </dd>
          </div>
        </dl>
        <div className="divide-y divide-line rounded-lg border border-line">
          {draft.units.map((u) => (
            <fieldset key={u.unit} className="grid min-w-0 gap-3 px-3 py-3 sm:grid-cols-3 sm:px-4">
              <legend className="float-left mb-1 flex w-full flex-wrap items-center justify-between gap-2 sm:col-span-3">
                <span className="font-mono text-sm font-medium">
                  {u.assetCode}
                  <span className="ml-2 font-sans font-normal text-muted">{u.equipmentName}</span>
                </span>
                <button
                  type="button"
                  className="text-xs font-medium text-ink-soft underline underline-offset-2"
                  onClick={() => toggleEdit(u.unit)}
                >
                  {editing.has(u.unit) ? 'Keep as prepared' : 'Something differs'}
                </button>
              </legend>
              {editing.has(u.unit) ? (
                <>
                  <SelectField
                    label={`Condition of ${u.assetCode}`}
                    value={units[u.unit].conditionGrade}
                    onChange={setUnit(u.unit, 'conditionGrade')}
                    options={CONDITION_OPTIONS}
                  />
                  <TextField
                    label="Accessories handed over"
                    hint="Comma separated"
                    value={units[u.unit].accessories}
                    onChange={setUnit(u.unit, 'accessories')}
                  />
                  <TextField
                    label="Condition notes"
                    value={units[u.unit].conditionNotes}
                    onChange={setUnit(u.unit, 'conditionNotes')}
                  />
                </>
              ) : (
                <p className="text-sm text-ink-soft sm:col-span-3">
                  {CONDITION_OPTIONS.find((o) => o.value === u.conditionGrade)?.label ??
                    u.conditionGrade}
                  {u.accessories.length ? ` · ${u.accessories.join(', ')}` : ''}
                  {u.conditionNotes ? ` · ${u.conditionNotes}` : ''}
                </p>
              )}
            </fieldset>
          ))}
        </div>
        <MoneyFields
          legend="Payment"
          value={payment}
          onChange={setPayment}
          hint={draft.money.rentalDue ? `Rs ${draft.money.rentalDue} still due` : 'Nothing due'}
        />
        <MoneyFields
          legend="Deposit"
          value={deposit}
          onChange={setDeposit}
          hint={`Refundable — Rs ${draft.money.depositDue} still to collect`}
        />
        {stillUnmet.length > 0 ? (
          <div className="space-y-2 rounded-md bg-warning-soft px-3 py-2 text-[0.8125rem] text-warning-ink">
            <p className="flex items-start gap-2">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>
                Shop policy requires{' '}
                {stillUnmet
                  .map((k) => (k === 'rentalPaid' ? 'the rental paid' : 'the deposit collected'))
                  .join(' and ')}{' '}
                before handover. Collect it above, or record an authorised exception.
              </span>
            </p>
            <TextField
              label="Exception reason (audited)"
              value={exceptionReason}
              onChange={(e) => setExceptionReason(e.target.value)}
            />
          </div>
        ) : null}
        <TextField
          label="Checkout notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
        />
        {digital ? (
          <p className="rounded-md bg-success-soft px-3 py-2 text-sm text-success-ink">
            The customer reviewed and accepted the condition, accessories, terms and amounts on
            their phone ({formatDateTime(draft.acknowledgement.at)}).
          </p>
        ) : (
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-carbon"
              checked={ack}
              onChange={(e) => setAck(e.target.checked)}
            />
            The customer checked the equipment and accepts its recorded condition and the amounts
            due.
          </label>
        )}
        <OperationError error={op.error} />
        <div className="flex justify-end">
          <button type="submit" className={buttonClass('primary')} disabled={op.busy || !canSubmit}>
            {op.busy ? 'Checking out…' : 'Complete checkout'}
          </button>
        </div>
      </form>
    </Panel>
  );
}

/** Record the return of some or all units still with the customer (vendor). */
export function ReturnForm({ reservation, onDone, handover }) {
  const out = reservation.allocations.filter((a) => a.state === 'checked_out');
  const [selected, setSelected] = useState(() => new Set(out.map((a) => a.unit.id)));
  const [details, setDetails] = useState(() =>
    Object.fromEntries(
      out.map((a) => [
        a.unit.id,
        { accessories: fromList(a.outgoingCondition?.accessories), issues: '', notes: '' },
      ]),
    ),
  );
  const op = useOperation(onDone);
  const toggle = (id) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const set = (id, field) => (event) =>
    setDetails((all) => ({ ...all, [id]: { ...all[id], [field]: event.target.value } }));

  if (out.length === 0) return null;
  return (
    <Panel
      title="Record return"
      id="return-heading"
      description={`Expected back ${formatDateTime(reservation.endAt)} PKT. Tick the units coming back now — leave a unit unticked for a partial return.`}
      actions={
        <p className="text-xs text-muted tabular-nums">
          {selected.size} of {out.length} unit{out.length === 1 ? '' : 's'} selected
        </p>
      }
    >
      <form
        aria-label="Record return"
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          op.run(() =>
            operationsApi.recordReturn(
              reservation.id,
              {
                units: out
                  .filter((a) => selected.has(a.unit.id))
                  .map((a) => ({
                    unit: a.unit.id,
                    returnedAccessories: toList(details[a.unit.id].accessories),
                    customerReportedIssues: details[a.unit.id].issues.trim(),
                    notes: details[a.unit.id].notes.trim(),
                  })),
                ...(handover && { handover: handover.proof }),
              },
              op.key(),
            ),
          );
        }}
      >
        <p className="flex items-start gap-2 rounded-md bg-warning-soft px-3 py-2 text-[0.8125rem] text-warning-ink">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            Accessories not listed are recorded as missing. The return time and any late fee are
            calculated by the server.
          </span>
        </p>
        <div className="divide-y divide-line rounded-lg border border-line">
          {out.map((a) => (
            <fieldset key={a.unit.id} className="min-w-0 px-3 py-3 sm:px-4">
              <legend className="w-full">
                <label className="flex w-fit items-center gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    className="size-4 accent-carbon"
                    checked={selected.has(a.unit.id)}
                    onChange={() => toggle(a.unit.id)}
                    aria-label={`Returning ${a.unit.assetCode}`}
                  />
                  <span className="font-mono font-medium">{a.unit.assetCode}</span>
                  <span className="text-muted">
                    {reservation.items[a.itemIndex]?.equipment.name ?? ''}
                  </span>
                </label>
              </legend>
              {selected.has(a.unit.id) && (
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <TextField
                    label={`Accessories returned with ${a.unit.assetCode}`}
                    value={details[a.unit.id].accessories}
                    onChange={set(a.unit.id, 'accessories')}
                  />
                  <TextField
                    label="Issues reported by customer"
                    value={details[a.unit.id].issues}
                    onChange={set(a.unit.id, 'issues')}
                  />
                  <TextField
                    label="Notes"
                    value={details[a.unit.id].notes}
                    onChange={set(a.unit.id, 'notes')}
                  />
                </div>
              )}
            </fieldset>
          ))}
        </div>
        <OperationError error={op.error} />
        <div className="flex flex-wrap items-center justify-end gap-3">
          {selected.size > 0 && selected.size < out.length && (
            <p className="text-xs text-muted">
              Partial return — the other units stay with the customer.
            </p>
          )}
          <button
            type="submit"
            className={buttonClass('primary')}
            disabled={op.busy || selected.size === 0}
          >
            {op.busy
              ? 'Recording…'
              : selected.size === out.length
                ? 'Record full return'
                : `Record return of ${selected.size} unit(s)`}
          </button>
        </div>
      </form>
    </Panel>
  );
}

/**
 * Extension: choose a new end, review the server quotation (incremental
 * charge, availability), then confirm. Used by both portals through `api`.
 */
export function ExtensionForm({
  reservation,
  quote: requestQuote,
  extend,
  onDone,
  title = 'Extend rental',
  description,
}) {
  const [end, setEnd] = useState(() =>
    toLocalInput(new Date(new Date(reservation.endAt).getTime() + 24 * 60 * 60 * 1000)),
  );
  const [quote, setQuote] = useState(null);
  const op = useOperation((doc) => {
    setQuote(null);
    onDone(doc);
  });

  async function getQuote(event) {
    event.preventDefault();
    const iso = localInputToIso(end);
    if (!iso) return op.setError(new Error('Choose a valid date and time'));
    const result = await op.run(() => requestQuote(iso));
    if (result) setQuote(result.quote);
    return null;
  }

  return (
    <Panel title={title} id="extension-heading" description={description}>
      <form aria-label={title} className="flex flex-wrap items-end gap-3" onSubmit={getQuote}>
        <TextField
          label="New return time (PKT)"
          type="datetime-local"
          value={end}
          onChange={(event) => {
            setEnd(event.target.value);
            setQuote(null);
          }}
        />
        <button type="submit" className={buttonClass('secondary')} disabled={op.busy}>
          Check price
        </button>
      </form>
      <div className="mt-3">
        <OperationError error={op.error} />
      </div>
      {quote && (
        <div
          className="mt-3 space-y-2 border border-line bg-surface p-4 text-sm"
          data-testid="extension-quote"
        >
          <p>
            +{durationLabel(quote.additionalHours)} until {formatDateTime(quote.toEndAt)}
          </p>
          <ul className="text-ink-soft">
            {quote.lines.map((line, index) => (
              <li key={index}>
                {line.quantity} × {line.equipment.name}: {formatPKR(line.charge)}
              </li>
            ))}
          </ul>
          {quote.overdue ? (
            <>
              <p>
                Extension rent from {formatDateTime(quote.rentFrom)} (approval time — the overdue
                time is not rented again): {formatPKR(quote.totalCharge)}
              </p>
              <p>
                Late fees for the overdue time so far
                {quote.lateFees?.units > 1 ? ` (${quote.lateFees.units} units)` : ''}:{' '}
                {formatPKR(quote.lateFees?.total ?? 0)}
                {quote.lateFees?.withinGrace ? ' — within the grace period' : ''}. Finalised when
                you confirm.
              </p>
              <p className="font-medium">Total added: {formatPKR(quote.totalDue)}</p>
            </>
          ) : (
            <p className="font-medium">Additional charge: {formatPKR(quote.totalCharge)}</p>
          )}
          {quote.available === false ? (
            <p className="text-danger-ink">
              This extension cannot be accommodated — the units are not free for the extra time
              (booked, under maintenance or inside the turnaround buffer).
            </p>
          ) : (
            <button
              type="button"
              className={buttonClass('primary')}
              disabled={op.busy}
              onClick={() =>
                op.run(() =>
                  extend(
                    { endAt: localInputToIso(end), quoteVersion: quote.quoteVersion },
                    op.key(),
                  ),
                )
              }
            >
              Confirm extension
            </button>
          )}
        </div>
      )}
    </Panel>
  );
}
