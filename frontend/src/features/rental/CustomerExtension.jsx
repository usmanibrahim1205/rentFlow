import { ArrowRight, CircleX } from 'lucide-react';
import { useState } from 'react';
import DateTimeField from '../../components/form/DateTimeField.jsx';
import Button from '../../components/ui/Button.jsx';
import { useToast } from '../../components/ui/toast.js';
import { formatPKR } from '../../lib/format.js';
import { durationLabel, formatDateTime, localInputToIso, toLocalInput } from '../../lib/time.js';
import { OperationError } from '../operations/shared.jsx';
import { useOperation } from '../operations/operations.utils.js';
import { customerOperationsApi } from '../operations/operations.api.js';

/**
 * Customer extension request (Phase 9C). Two explicit steps: an authoritative
 * quote from the server (`extension-quote`), then "Confirm extension" with that
 * quote's version and an idempotency key. Charges, availability, buffers and
 * overdue rules are all decided by the server; nothing is calculated here and
 * nothing is promised before the server accepts it.
 */
export default function CustomerExtension({ reservation, onDone }) {
  const toast = useToast();
  const [end, setEnd] = useState(() =>
    toLocalInput(new Date(new Date(reservation.endAt).getTime() + 24 * 60 * 60 * 1000)),
  );
  const [quote, setQuote] = useState(null);
  const op = useOperation((doc) => {
    setQuote(null);
    toast.show({
      title: 'Rental extended',
      message: `New return time ${formatDateTime(doc.endAt)}`,
    });
    onDone(doc);
  });

  async function getQuote(event) {
    event.preventDefault();
    const iso = localInputToIso(end);
    if (!iso) return op.setError(new Error('Choose a valid date and time'));
    const result = await op.run(() =>
      customerOperationsApi.extensionQuote(reservation.reference, iso),
    );
    if (result) setQuote(result.quote);
    return null;
  }

  return (
    <section id="extend" aria-labelledby="extension-heading" className="scroll-mt-24">
      <h2 id="extension-heading" className="type-section">
        Need it longer?
      </h2>
      <p className="mt-1 text-sm text-ink-soft">
        Current return time:{' '}
        <strong className="font-medium text-ink tabular-nums">
          {formatDateTime(reservation.endAt)} PKT
        </strong>
        . Check the price for a later return time; the rental team’s rules (availability, turnaround
        time) are checked when you ask.
      </p>

      <form
        aria-label="Need it longer?"
        className="mt-4 flex flex-wrap items-end gap-3"
        onSubmit={getQuote}
      >
        <DateTimeField
          label="New return time (PKT)"
          hint={null}
          className="min-w-0 flex-[1_1_14rem]"
          value={end}
          onChange={(event) => {
            setEnd(event.target.value);
            setQuote(null);
          }}
        />
        <Button
          type="submit"
          variant="secondary"
          loading={op.busy && !quote}
          loadingLabel="Checking…"
        >
          Check price
        </Button>
      </form>
      <div className="mt-3">
        <OperationError error={op.error} />
      </div>

      {quote && (
        <div
          role="status"
          className="mt-4 border border-line bg-surface p-4 text-sm"
          data-testid="extension-quote"
        >
          <p className="flex flex-wrap items-center gap-x-2 tabular-nums">
            <span>{formatDateTime(quote.fromEndAt ?? reservation.endAt)}</span>
            <ArrowRight aria-label="to" className="size-3.5" />
            <span className="font-medium">{formatDateTime(quote.toEndAt)}</span>
            <span className="text-muted">(+{durationLabel(quote.additionalHours)})</span>
          </p>
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {quote.lines.map((line, index) => (
              <li key={index} className="flex justify-between gap-3 py-2 text-ink-soft">
                <span>
                  {line.quantity} × {line.equipment.name}
                </span>
                <span className="shrink-0 tabular-nums">{formatPKR(line.charge)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 font-semibold tabular-nums">
            Additional charge: {formatPKR(quote.totalCharge)}
          </p>
          <p className="mt-1 text-xs text-muted">
            Added to your rental charges. Your refundable deposit does not change. Late fees apply
            only after the new return time.
          </p>
          {quote.available === false ? (
            <p className="mt-3 flex gap-2 font-medium text-danger-ink">
              <CircleX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              This extension cannot be accommodated for that time. Try an earlier return time or
              contact the shop.
            </p>
          ) : (
            <Button
              className="mt-4"
              loading={op.busy}
              loadingLabel="Extending…"
              onClick={() =>
                op.run(() =>
                  customerOperationsApi.extend(
                    reservation.reference,
                    { endAt: localInputToIso(end), quoteVersion: quote.quoteVersion },
                    op.key(),
                  ),
                )
              }
            >
              Confirm extension
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
