import LoadingState from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { formatPKR, LEDGER_TYPE_LABELS, PAYMENT_METHOD_LABELS } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { ExtensionForm } from '../operations/HandoverForms.jsx';
import { customerOperationsApi } from '../operations/operations.api.js';

const HAS_MONEY = new Set([
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
  'awaiting_inspection',
  'completed',
  'cancelled',
]);

function Line({ label, value, strong, tone }) {
  return (
    <div className="flex justify-between gap-4 py-1">
      <dt className="text-ink-soft">{label}</dt>
      <dd className={`tabular-nums ${strong ? 'font-semibold' : ''} ${tone ?? ''}`}>{value}</dd>
    </div>
  );
}

/** Customer's own charges, payments, late fees and deposit (no internal notes). */
function Charges({ reservation }) {
  const charges = useResource(
    (signal) => customerOperationsApi.charges(reservation.reference, { signal }),
    `charges:${reservation.reference}:${reservation.status}:${reservation.endAt}`,
  );
  if (charges.status === 'error') {
    return <LoadError error={charges.error} onRetry={charges.reload} what="your charges" />;
  }
  if (!charges.data) return <LoadingState label="Loading charges" />;
  const { summary, lateFees, entries } = charges.data;
  const c = summary.charges;
  return (
    <div className="space-y-4 text-sm" data-testid="customer-charges">
      <dl className="divide-y divide-line">
        <Line label="Rental" value={formatPKR(c.rental)} />
        {c.extensions > 0 && <Line label="Extensions" value={formatPKR(c.extensions)} />}
        {c.lateFees > 0 && <Line label="Late fees (final)" value={formatPKR(c.lateFees)} />}
        {c.damage > 0 && <Line label="Damage" value={formatPKR(c.damage)} />}
        {c.missingAccessories > 0 && (
          <Line label="Missing accessories" value={formatPKR(c.missingAccessories)} />
        )}
        {c.adjustments !== 0 && <Line label="Adjustments" value={formatPKR(c.adjustments)} />}
        <Line label="Total charges" value={formatPKR(c.total)} strong />
        <Line label="Paid" value={formatPKR(summary.paid)} />
        {summary.paidFromDeposit > 0 && (
          <Line label="Paid from your deposit" value={formatPKR(summary.paidFromDeposit)} />
        )}
        {summary.refunded > 0 && (
          <Line label="Refunded to you" value={formatPKR(summary.refunded)} />
        )}
        <Line
          label={summary.expectedBalance < 0 ? 'Refund due to you' : 'Balance to pay'}
          value={formatPKR(Math.abs(summary.expectedBalance))}
          strong
        />
      </dl>
      {lateFees.estimated > 0 && (
        <p
          role="alert"
          className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-danger"
        >
          This rental is {lateFees.overdueMinutes} minutes late. If returned now, late fees would be
          about {formatPKR(lateFees.estimated)} (estimate — the final amount is set at return).
        </p>
      )}
      {lateFees.policy && (
        <p className="text-xs text-muted">
          Late returns: {lateFees.policy.graceMinutes} minutes grace, then{' '}
          {formatPKR(lateFees.policy.hourlyFeePerUnit)} per started hour per item.
        </p>
      )}
      <div>
        <h3 className="font-medium">Security deposit (refundable)</h3>
        <dl className="divide-y divide-line">
          <Line label="Required" value={formatPKR(summary.deposit.required)} />
          <Line label="Paid" value={formatPKR(summary.deposit.collected)} />
          {summary.deposit.deducted > 0 && (
            <Line label="Used for charges" value={formatPKR(summary.deposit.deducted)} />
          )}
          {summary.deposit.refunded > 0 && (
            <Line label="Returned to you" value={formatPKR(summary.deposit.refunded)} />
          )}
          <Line label="Held by the shop" value={formatPKR(summary.deposit.held)} />
        </dl>
      </div>
      {entries.length > 0 && (
        <ul className="divide-y divide-line">
          {entries.map((e, index) => (
            <li key={index} className="flex justify-between gap-3 py-1.5">
              <span>
                {LEDGER_TYPE_LABELS[e.type]}
                {e.method && (
                  <span className="text-muted"> · {PAYMENT_METHOD_LABELS[e.method]}</span>
                )}
                {e.reason && <span className="block text-xs text-ink-soft">{e.reason}</span>}
                <span className="block text-xs text-muted">{formatDateTime(e.at)}</span>
              </span>
              <span className="tabular-nums">{formatPKR(e.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted">
        Payments are made at the shop. No card details are stored.
      </p>
    </div>
  );
}

/** Rental progress, extension and charges on the customer's reservation page. */
export default function RentalProgress({ reservation, onChange }) {
  const r = reservation;
  const started = Boolean(r.lifecycle?.checkedOutAt);
  return (
    <>
      {started && (
        <section className="mt-8 border-t border-line pt-6">
          <h2 className="mb-3 text-base font-semibold">Your rental</h2>
          <p className="text-sm text-ink-soft">
            Picked up {formatDateTime(r.lifecycle.checkedOutAt)}.
          </p>
          <ul className="mt-2 divide-y divide-line text-sm">
            {r.lifecycle.lines.map((line, index) => (
              <li key={index} className="flex flex-wrap justify-between gap-3 py-2">
                <span>
                  {line.quantity} × {line.equipment.name}
                </span>
                <span className="text-ink-soft">
                  {line.withCustomer > 0 && `${line.withCustomer} with you`}
                  {line.withCustomer > 0 && line.returned > 0 && ' · '}
                  {line.returned > 0 && `${line.returned} returned`}
                </span>
              </li>
            ))}
          </ul>
          {r.extensions.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-ink-soft">
              {r.extensions.map((e, index) => (
                <li key={index}>
                  Extended to {formatDateTime(e.toEndAt)} ({formatPKR(e.charge)})
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {r.canExtend && (
        <div className="mt-8">
          <ExtensionForm
            reservation={r}
            title="Need it longer?"
            quote={(endAt) => customerOperationsApi.extensionQuote(r.reference, endAt)}
            extend={(body, key) => customerOperationsApi.extend(r.reference, body, key)}
            onDone={onChange}
          />
        </div>
      )}
      {r.status === 'overdue' && (
        <p role="alert" className="mt-6 text-sm text-danger">
          This rental is overdue. Please return the equipment or contact the shop — overdue rentals
          cannot be extended online.
        </p>
      )}

      {HAS_MONEY.has(r.status) && (
        <section className="mt-8 border-t border-line pt-6">
          <h2 className="mb-3 text-base font-semibold">Charges and deposit</h2>
          <Charges reservation={r} />
        </section>
      )}
    </>
  );
}
