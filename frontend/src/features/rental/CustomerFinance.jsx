import { CircleAlert } from 'lucide-react';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { formatPKR, LEDGER_TYPE_LABELS, PAYMENT_METHOD_LABELS } from '../../lib/format.js';
import { formatDateTime, formatTimestampsIn } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { customerOperationsApi } from '../operations/operations.api.js';

function Line({ label, value, strong, hint }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className={strong ? 'font-semibold text-ink' : 'text-ink-soft'}>
        {label}
        {hint && <span className="block text-xs font-normal text-muted">{hint}</span>}
      </dt>
      <dd className={`shrink-0 tabular-nums ${strong ? 'font-semibold' : ''}`}>{value}</dd>
    </div>
  );
}

function Group({ title, children, id }) {
  return (
    <div>
      <h3 id={id} className="type-overline text-muted">
        {title}
      </h3>
      <dl className="mt-1 divide-y divide-line border-y border-line text-sm">{children}</dl>
    </div>
  );
}

/**
 * The customer's own money for one reservation, exactly as the API reports it
 * (`/customer/reservations/:ref/charges`): charges, payments, the balance, the
 * refundable deposit and the ledger history. Estimated late fees are labelled
 * as estimates and never added to the totals. No payment controls.
 */
export default function CustomerFinance({ reservation }) {
  const charges = useResource(
    (signal) => customerOperationsApi.charges(reservation.reference, { signal }),
    `charges:${reservation.reference}:${reservation.status}:${reservation.endAt}:${reservation.updatedAt ?? ''}`,
  );
  if (charges.status === 'error') {
    return <LoadError error={charges.error} onRetry={charges.reload} what="your charges" />;
  }
  if (!charges.data) {
    return (
      <div aria-busy="true" className="space-y-2">
        <p role="status" className="sr-only">
          Loading charges…
        </p>
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );
  }
  const { summary, lateFees, entries } = charges.data;
  const c = summary.charges;
  const owed = summary.expectedBalance;
  const agreedRentPending = owed - summary.balance;

  return (
    <div className="space-y-8 text-sm" data-testid="customer-charges">
      {lateFees.estimated > 0 && (
        <p
          role="alert"
          className="flex gap-2 border-l-2 border-danger bg-danger-soft px-3 py-2 text-danger-ink"
        >
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>
            This rental is {lateFees.overdueMinutes} minutes late. If returned now, late fees would
            be about {formatPKR(lateFees.estimated)} (estimate — the final amount is set at return).
          </span>
        </p>
      )}

      <div className="grid gap-8 md:grid-cols-2">
        <Group title="Rental charges">
          <Line
            label="Rental"
            hint="Agreed when you reserved"
            value={formatPKR(c.rental + agreedRentPending)}
          />
          {c.extensions > 0 && <Line label="Extensions" value={formatPKR(c.extensions)} />}
          {c.lateFees > 0 && <Line label="Late fees (final)" value={formatPKR(c.lateFees)} />}
          {c.damage > 0 && <Line label="Damage" value={formatPKR(c.damage)} />}
          {c.missingAccessories > 0 && (
            <Line label="Missing accessories" value={formatPKR(c.missingAccessories)} />
          )}
          {c.adjustments !== 0 && <Line label="Adjustments" value={formatPKR(c.adjustments)} />}
          <Line label="Total charges" value={formatPKR(c.total + agreedRentPending)} strong />
        </Group>

        <Group title="Security deposit (refundable)">
          <Line label="Required" value={formatPKR(summary.deposit.required)} />
          <Line label="Paid" value={formatPKR(summary.deposit.collected)} />
          {summary.deposit.deducted > 0 && (
            <Line label="Used for charges" value={formatPKR(summary.deposit.deducted)} />
          )}
          {summary.deposit.refunded > 0 && (
            <Line label="Returned to you" value={formatPKR(summary.deposit.refunded)} />
          )}
          <Line label="Held by the shop" value={formatPKR(summary.deposit.held)} strong />
        </Group>
      </div>

      <Group title="Payments and balance">
        <Line label="Paid" value={formatPKR(summary.paid)} />
        {summary.paidFromDeposit > 0 && (
          <Line label="Paid from your deposit" value={formatPKR(summary.paidFromDeposit)} />
        )}
        {summary.refunded > 0 && (
          <Line label="Refunded to you" value={formatPKR(summary.refunded)} />
        )}
        <Line
          label={owed < 0 ? 'Refund due to you' : 'Balance to pay'}
          value={formatPKR(Math.abs(owed))}
          strong
        />
      </Group>

      {lateFees.policy && (
        <p className="text-xs text-muted">
          Late returns: {lateFees.policy.graceMinutes} minutes grace, then{' '}
          {formatPKR(lateFees.policy.hourlyFeePerUnit)} per started hour per item.
        </p>
      )}

      {entries.length > 0 && (
        <details className="group border-t border-line pt-3">
          <summary className="flex min-h-10 cursor-pointer items-center text-sm font-medium">
            Payment and charge history ({entries.length})
          </summary>
          <ul className="mt-1 divide-y divide-line">
            {entries.map((e, index) => (
              <li key={index} className="flex justify-between gap-3 py-2">
                <span className="min-w-0">
                  {LEDGER_TYPE_LABELS[e.type]}
                  {e.method && (
                    <span className="text-muted"> · {PAYMENT_METHOD_LABELS[e.method]}</span>
                  )}
                  {e.reason && (
                    <span className="block text-xs text-ink-soft">
                      {formatTimestampsIn(e.reason)}
                    </span>
                  )}
                  <span className="block text-xs text-muted tabular-nums">
                    {formatDateTime(e.at)}
                  </span>
                </span>
                <span className="shrink-0 tabular-nums">{formatPKR(e.amount)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
