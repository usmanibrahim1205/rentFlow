import { ArrowRight, CircleX, Send } from 'lucide-react';
import { useLocation } from '@tanstack/react-router';
import { useState } from 'react';
import DateTimeField from '../../components/form/DateTimeField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmDialog from '../../components/ui/ConfirmDialog.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { useToast } from '../../components/ui/toast.js';
import { formatPKR } from '../../lib/format.js';
import { durationLabel, formatDateTime, localInputToIso, toLocalInput } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import {
  OPEN_REQUEST,
  requestStatusLabel,
  requestStatusTone,
} from '../operations/extensionRequestStatus.js';
import { customerOperationsApi } from '../operations/operations.api.js';
import { rentalApi } from './rental.api.js';
import { useOperation } from '../operations/operations.utils.js';
import { OperationError } from '../operations/shared.jsx';

/** The quoted terms of an extension (server figures only — nothing is computed here). */
export function ExtensionTerms({ quote, fromEndAt, testId }) {
  return (
    <div data-testid={testId}>
      <p className="flex flex-wrap items-center gap-x-2 tabular-nums">
        <span>{formatDateTime(quote.fromEndAt ?? fromEndAt)}</span>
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
      {quote.lateFees?.total > 0 && (
        <p className="mt-1 tabular-nums text-ink-soft">
          Late fees so far: {formatPKR(quote.lateFees.total)} · total{' '}
          {formatPKR(quote.totalDue ?? quote.totalCharge)}
        </p>
      )}
      <p className="mt-1 text-xs text-muted">
        Your refundable deposit does not change. Late fees apply only after the new return time.
      </p>
    </div>
  );
}

function RequestCard({ request, reservation, onChanged }) {
  const toast = useToast();
  const [withdrawing, setWithdrawing] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const reference = reservation.reference;
  const open = OPEN_REQUEST.has(request.status);

  return (
    <li
      className="rounded-xl border border-line bg-canvas p-4 text-sm"
      data-testid="extension-request"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-medium tabular-nums">
          Return at {formatDateTime(request.requestedEndAt)} PKT
        </p>
        <StatusBadge tone={requestStatusTone(request.status)}>
          {requestStatusLabel(request.status, 'customer')}
        </StatusBadge>
      </div>
      <p className="mt-1 text-xs text-muted">Requested {formatDateTime(request.createdAt)}</p>

      {request.status === 'pending' && request.payment && (
        <Notice tone="info" title="Pay to confirm your extension" className="mt-3">
          The extra time is held for you. Pay {formatPKR(request.payment.amount)} online in “Pay
          online” on this page by {formatDateTime(request.payment.dueAt)} PKT — the extension is
          approved automatically once the payment is verified.
        </Notice>
      )}
      {request.status === 'pending' && !request.payment && (
        <p className="mt-3 text-ink-soft">
          Quoted additional charge {formatPKR(request.quote.totalDue)}. Your return time stays{' '}
          {formatDateTime(reservation.endAt)} until the rental team approves.
        </p>
      )}
      {request.status === 'applied' && request.automatic && (
        <p className="mt-3 text-ink-soft">Approved automatically.</p>
      )}
      {request.status === 'awaiting_customer' && request.revisedQuote && (
        <div className="mt-3 space-y-3">
          <Notice tone="info" title="The terms changed since you asked">
            The rental team can extend your rental, but the price is now different. Your rental is
            not extended until you accept.
          </Notice>
          <ExtensionTerms quote={request.revisedQuote} testId="revised-terms" />
        </div>
      )}
      {request.status === 'rejected' && request.reason && (
        <p className="mt-3 text-ink-soft">Reason: {request.reason}</p>
      )}
      {request.status === 'expired' && request.reason && (
        <p className="mt-3 text-ink-soft">{request.reason}</p>
      )}
      {request.status === 'approved' && (
        <p className="mt-3 text-ink-soft">
          Approved {formatDateTime(request.appliedAt ?? request.decidedAt)}. Additional charge{' '}
          {formatPKR((request.revisedQuote ?? request.quote).totalDue)}.
        </p>
      )}

      {open && (
        <div className="mt-4 flex flex-wrap gap-2">
          {request.canAccept && (
            <Button size="sm" onClick={() => setAccepting(true)}>
              Accept new terms
            </Button>
          )}
          {request.canWithdraw && (
            <Button size="sm" variant="secondary" onClick={() => setWithdrawing(true)}>
              Withdraw request
            </Button>
          )}
        </div>
      )}

      {request.history.length > 1 && (
        <details className="mt-3">
          <summary className="cursor-pointer text-xs font-medium text-muted">History</summary>
          <ol className="mt-2 space-y-1 text-xs text-ink-soft">
            {request.history.map((h, index) => (
              <li key={index} className="tabular-nums">
                {formatDateTime(h.at)} — {requestStatusLabel(h.status, 'customer')}
                {h.note ? ` · ${h.note}` : ''}
              </li>
            ))}
          </ol>
        </details>
      )}

      <ConfirmDialog
        open={withdrawing}
        onClose={() => setWithdrawing(false)}
        title="Withdraw this extension request?"
        confirmLabel="Withdraw"
        busyLabel="Withdrawing…"
        onConfirm={async () => {
          await customerOperationsApi.withdrawExtensionRequest(reference, request.id);
          toast.show({ title: 'Extension request withdrawn' });
          onChanged();
        }}
      >
        Your return time stays {formatDateTime(reservation.endAt)} PKT. You can send a new request
        later.
      </ConfirmDialog>
      {request.revisedQuote && (
        <ConfirmDialog
          open={accepting}
          onClose={() => setAccepting(false)}
          title="Accept the new extension terms?"
          confirmLabel={`Accept and extend (${formatPKR(request.revisedQuote.totalDue)})`}
          busyLabel="Extending…"
          onConfirm={async () => {
            try {
              const result = await customerOperationsApi.acceptRevisedExtension(
                reference,
                request.id,
                request.revisedQuote.quoteVersion,
              );
              toast.show({
                title: 'Rental extended',
                message: `New return time ${formatDateTime(result.reservation?.endAt ?? request.requestedEndAt)}`,
              });
              onChanged(result.reservation);
            } catch (error) {
              onChanged();
              throw error;
            }
          }}
        >
          Your return time moves to {formatDateTime(request.revisedQuote.toEndAt)} PKT and{' '}
          {formatPKR(request.revisedQuote.totalDue)} is added to your rental charges.
        </ConfirmDialog>
      )}
    </li>
  );
}

/**
 * Customer extension requests (Batch B). Two explicit steps: an authoritative
 * quote from the server, then "Send request" with that quote's version and an
 * idempotency key. Sending a request changes nothing yet: the rental team
 * approves or rejects it, and the return time moves only on approval.
 */
export default function CustomerExtension({ reservation, onDone }) {
  const toast = useToast();
  const reference = reservation.reference;
  const requests = useResource(
    (signal) => customerOperationsApi.extensionRequests(reference, { signal }).then((r) => r.items),
    ['extension-requests', reference],
  );
  // A Flo WhatsApp estimate links here with `?extendTo=<ISO>`: it only fills in the
  // date. Nothing is requested until the customer gets a quote and sends it here.
  const { search } = useLocation();
  const [end, setEnd] = useState(() => {
    const suggested = typeof search?.extendTo === 'string' ? new Date(search.extendTo) : null;
    const usable =
      suggested && !Number.isNaN(suggested.getTime()) && suggested > new Date(reservation.endAt);
    return toLocalInput(
      usable ? suggested : new Date(new Date(reservation.endAt).getTime() + 24 * 60 * 60 * 1000),
    );
  });
  const [note, setNote] = useState('');
  const [quote, setQuote] = useState(null);
  const op = useOperation();

  const items = requests.data ?? [];
  const openRequest = items.find((r) => OPEN_REQUEST.has(r.status));
  if (!reservation.canExtend && items.length === 0) return null;

  function changed(updatedReservation) {
    requests.reload();
    if (updatedReservation) onDone(updatedReservation);
  }

  async function getQuote(event) {
    event.preventDefault();
    const iso = localInputToIso(end);
    if (!iso) return op.setError(new Error('Choose a valid date and time'));
    const result = await op.run(() => customerOperationsApi.extensionQuote(reference, iso));
    if (result) setQuote(result.quote);
    return null;
  }

  async function send() {
    const result = await op.run(() =>
      customerOperationsApi.requestExtension(
        reference,
        { endAt: localInputToIso(end), quoteVersion: quote.quoteVersion, note: note.trim() },
        op.key(),
      ),
    );
    if (result) {
      setQuote(null);
      setNote('');
      const r = result.request;
      toast.show(
        r?.status === 'applied'
          ? { title: 'Extension approved', message: 'Your new return time is confirmed.' }
          : r?.payment
            ? {
                title: 'Extra time held',
                message: 'Pay online on this page to confirm the extension automatically.',
              }
            : {
                title: 'Extension request sent',
                message: 'The rental team will review it. Your return time has not changed yet.',
              },
      );
      requests.reload();
      // The return time or the amount to pay changed: refresh the rental page.
      if (r?.status === 'applied' || r?.payment) {
        rentalApi
          .myReservation(reference)
          .then((res) => res.reservation && onDone(res.reservation))
          .catch(() => {});
      }
    }
  }

  return (
    <section id="extend" aria-labelledby="extension-heading" className="rf-panel scroll-mt-24">
      <h2 id="extension-heading" className="type-section">
        Need it longer?
      </h2>
      <p className="mt-1 text-sm text-ink-soft">
        Current return time:{' '}
        <strong className="font-medium text-ink tabular-nums">
          {formatDateTime(reservation.endAt)} PKT
        </strong>
        . Check the price for a later return time. If the equipment is free, the extension is
        approved automatically (after an online payment when there is an extra charge); otherwise
        the rental team decides.
      </p>

      {requests.status === 'error' && (
        <div className="mt-4">
          <LoadError
            error={requests.error}
            onRetry={requests.reload}
            what="your extension requests"
          />
        </div>
      )}
      {items.length > 0 && (
        <ul className="mt-4 space-y-3" aria-label="Extension requests">
          {items.map((request) => (
            <RequestCard
              key={request.id}
              request={request}
              reservation={reservation}
              onChanged={changed}
            />
          ))}
        </ul>
      )}

      {reservation.canExtend && !openRequest && requests.status === 'success' && (
        <>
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
              className="mt-4 rounded-2xl border border-line bg-surface p-4 text-sm"
              data-testid="extension-quote"
            >
              <ExtensionTerms quote={quote} fromEndAt={reservation.endAt} />
              {quote.available === false ? (
                <p className="mt-3 flex gap-2 font-medium text-danger-ink">
                  <CircleX aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                  This extension cannot be accommodated for that time. Try an earlier return time or
                  contact the shop.
                </p>
              ) : (
                <>
                  <TextAreaField
                    className="mt-4"
                    label="Note for the rental team (optional)"
                    rows={2}
                    maxLength={500}
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                  />
                  <p className="mt-3 text-xs text-muted">
                    Your rental is extended only once it is approved — automatically when the time
                    is free and the price unchanged, otherwise by the rental team.
                  </p>
                  <Button
                    className="mt-3"
                    icon={Send}
                    loading={op.busy}
                    loadingLabel="Sending…"
                    onClick={send}
                  >
                    Send extension request
                  </Button>
                </>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
