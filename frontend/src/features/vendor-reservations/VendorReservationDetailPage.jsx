import { ArrowLeft, CircleAlert, Clock } from 'lucide-react';
import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import {
  formatPKR,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import QuoteBreakdown from '../rental/QuoteBreakdown.jsx';
import StatusHistory from '../rental/StatusHistory.jsx';
import FinancePanel from '../operations/FinancePanel.jsx';
import { CheckoutForm, ExtensionForm, ReturnForm } from '../operations/HandoverForms.jsx';
import { operationsApi } from '../operations/operations.api.js';
import UnitsPanel from '../operations/UnitsPanel.jsx';
import { vendorReservationsApi } from './vendorReservations.api.js';

/** Reject / cancel: a dialog with the required reason (shown to the customer). */
function ReasonAction({ label, confirmLabel, title, effect, onSubmit }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  return (
    <>
      <Button variant="danger" size="sm" onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog
        open={open}
        onClose={() => !busy && setOpen(false)}
        title={title}
        size="sm"
        dismissible={!busy}
      >
        {open && (
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setError(null);
              try {
                await onSubmit(reason.trim());
                setOpen(false);
              } catch (caught) {
                setError(caught.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <p className="text-ink-soft">{effect}</p>
            <TextField
              label="Reason (shown to the customer)"
              value={reason}
              minLength={3}
              required
              data-autofocus
              onChange={(event) => setReason(event.target.value)}
            />
            {error && <FormMessage>{error}</FormMessage>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
                Back
              </Button>
              <Button
                type="submit"
                variant="danger"
                loading={busy}
                loadingLabel="Working…"
                disabled={reason.trim().length < 3}
              >
                {confirmLabel}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}

/**
 * `/vendor/reservations/:id` (Phase 9D). Order: reference + status, customer
 * and period, attention, the next permitted action (only what the server's
 * `allowedActions` allows), equipment and units, the current workflow step,
 * money, then pricing and history. Business rules stay on the server.
 */
export default function VendorReservationDetailPage() {
  const { reservationId } = useParams({ strict: false });
  const [actionError, setActionError] = useState(null);
  const [notes, setNotes] = useState(null);
  const [notesSaved, setNotesSaved] = useState(false);
  const resource = useResource(
    (signal) => vendorReservationsApi.get(reservationId, { signal }).then((r) => r.reservation),
    `vendor-reservation:${reservationId}`,
  );

  // Full-page loading only on first load: a background reload (e.g. after a failed
  // action) must keep the page — and any open dialog with its error — mounted.
  if (!resource.data && resource.status === 'loading')
    return <LoadingState label="Loading reservation" />;
  if (!resource.data && resource.status === 'error') {
    return (
      <div className="py-8">
        <LoadError error={resource.error} onRetry={resource.reload} what="this reservation" />
      </div>
    );
  }
  const r = resource.data;
  const openFlags = r.attention.filter((flag) => !flag.resolvedAt);
  const a = r.allowedActions;

  async function act(action) {
    setActionError(null);
    try {
      const { reservation } = await action();
      resource.setData(reservation);
    } catch (error) {
      setActionError(error.message);
      resource.reload();
    }
  }
  // For dialogs: keep the error inside the dialog (rethrow after reloading).
  async function actOrThrow(action) {
    setActionError(null);
    try {
      const { reservation } = await action();
      resource.setData(reservation);
    } catch (error) {
      resource.reload();
      throw error;
    }
  }

  const hasNextStep =
    a.confirm || a.startPreparation || r.status === 'preparing' || a.reject || a.cancel;

  return (
    <div className="pt-4 sm:pt-6">
      <Link
        to="/vendor/reservations"
        className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Reservations
      </Link>

      {/* 1–2: reference, status, customer, period */}
      <div className="mt-2 flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b border-line pb-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="font-mono text-2xl font-semibold tracking-tight break-all">
              {r.reference}
            </h1>
            <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
              {RESERVATION_STATUS_LABELS[r.status]}
            </StatusBadge>
          </div>
          <p className="mt-1.5 text-sm break-words text-ink">
            {r.customer.fullName}
            <span className="text-muted"> · </span>
            <a
              href={`mailto:${r.customer.email}`}
              className="break-all text-ink-soft underline underline-offset-2"
            >
              {r.customer.email}
            </a>
          </p>
          <p className="mt-1 text-sm text-ink-soft tabular-nums">
            {formatDateTime(r.startAt)} → {formatDateTime(r.endAt)} PKT
            {r.originalEndAt && r.originalEndAt !== r.endAt && (
              <span className="text-xs text-muted">
                {' '}
                (originally until {formatDateTime(r.originalEndAt)})
              </span>
            )}
          </p>
        </div>
        <p className="text-right text-sm">
          <span className="block type-caption text-muted">Total (agreed)</span>
          <span className="text-lg font-semibold tabular-nums">
            {formatPKR(r.pricing.totalPayable)}
          </span>
        </p>
      </div>

      {/* 3: attention */}
      {openFlags.length > 0 && (
        <section
          aria-label="Needs attention"
          className="mt-5 border-l-2 border-danger bg-danger-soft px-4 py-3 text-sm"
        >
          <h2 className="flex items-center gap-2 font-semibold text-danger-ink">
            <CircleAlert aria-hidden="true" className="size-4" />
            Needs attention
          </h2>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-ink">
            {openFlags.map((flag) => (
              <li key={flag.id}>{flag.message}</li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ink-soft">
            Nothing was changed automatically. Replace the unit below, contact the customer, or
            cancel the reservation.
          </p>
        </section>
      )}

      {/* 4: next permitted action */}
      {hasNextStep && (
        <section aria-label="Next step" className="mt-5 bg-surface px-4 py-4 sm:px-5">
          {r.status === 'pending_confirmation' && (
            <p className="mb-3 flex items-center gap-2 text-sm text-warning-ink">
              <Clock aria-hidden="true" className="size-4 shrink-0" />
              Units are held until {formatTime(r.holdExpiresAt)}. Confirm before then, or the
              request expires automatically.
            </p>
          )}
          {r.status === 'preparing' && !a.markReady && (
            <p className="mb-3 text-sm text-ink-soft">
              Prepare every unit below; then the rental can be marked ready for pickup.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {a.confirm && (
              <Button onClick={() => act(() => vendorReservationsApi.confirm(r.id))}>
                Confirm reservation
              </Button>
            )}
            {a.startPreparation && (
              <Button onClick={() => act(() => operationsApi.startPreparation(r.id))}>
                Start preparation
              </Button>
            )}
            {r.status === 'preparing' && (
              <Button
                disabled={!a.markReady}
                title={a.markReady ? undefined : 'Prepare every unit first'}
                onClick={() => act(() => operationsApi.markReady(r.id))}
              >
                Mark ready for pickup
              </Button>
            )}
            <span className="flex-1" />
            {a.reject && (
              <ReasonAction
                label="Reject"
                confirmLabel="Reject reservation"
                title={`Reject ${r.reference}?`}
                effect="The held units are released and the customer is told the reason."
                onSubmit={(reason) => actOrThrow(() => vendorReservationsApi.reject(r.id, reason))}
              />
            )}
            {a.cancel && (
              <ReasonAction
                label="Cancel"
                confirmLabel="Cancel reservation"
                title={`Cancel ${r.reference}?`}
                effect="The reservation is cancelled, its units are released, and the customer is told the reason."
                onSubmit={(reason) => actOrThrow(() => vendorReservationsApi.cancel(r.id, reason))}
              />
            )}
          </div>
          {actionError && (
            <div className="mt-3">
              <FormMessage>{actionError}</FormMessage>
            </div>
          )}
        </section>
      )}
      {!hasNextStep && actionError && (
        <div className="mt-4">
          <FormMessage>{actionError}</FormMessage>
        </div>
      )}

      <div className="mt-8 grid gap-10 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-10">
          {/* 5–6: equipment, units and the workflow step that applies now */}
          <UnitsPanel reservation={r} onChange={resource.setData} />
          {a.checkout && <CheckoutForm reservation={r} onDone={resource.setData} />}
          {a.recordReturn && (
            <ReturnForm key={r.updatedAt} reservation={r} onDone={resource.setData} />
          )}
          {a.extend && (
            <ExtensionForm
              reservation={r}
              title="Extend rental"
              quote={(endAt) => operationsApi.extensionQuote(r.id, endAt)}
              extend={(body, key) => operationsApi.extend(r.id, body, key)}
              onDone={resource.setData}
            />
          )}
          {/* 7: money */}
          {!['pending_confirmation', 'rejected', 'expired'].includes(r.status) && (
            <FinancePanel reservation={r} onChange={resource.setData} />
          )}
          <section className="border-t border-line pt-6">
            <h2 className="mb-3 type-section">Pricing (fixed at booking)</h2>
            <QuoteBreakdown lines={r.items} pricing={r.pricing} />
          </section>
        </div>

        {/* 8: context and history */}
        <aside aria-label="Reservation context" className="min-w-0 space-y-8">
          {r.customerNotes && (
            <section className="border-t border-line pt-6 text-sm">
              <h2 className="type-overline text-muted">Customer notes</h2>
              <p className="mt-2 whitespace-pre-line text-ink-soft">“{r.customerNotes}”</p>
            </section>
          )}
          <section className="border-t border-line pt-6">
            <form
              className="space-y-3"
              onSubmit={async (event) => {
                event.preventDefault();
                setNotesSaved(false);
                await act(() => vendorReservationsApi.updateNotes(r.id, notes ?? r.vendorNotes));
                setNotesSaved(true);
              }}
            >
              <TextAreaField
                label="Internal notes"
                hint="Visible to staff only."
                rows={3}
                value={notes ?? r.vendorNotes}
                onChange={(event) => setNotes(event.target.value)}
              />
              <div className="flex items-center gap-3">
                <Button type="submit" variant="secondary" size="sm">
                  Save notes
                </Button>
                {notesSaved && (
                  <span role="status" className="text-xs text-success-ink">
                    Saved
                  </span>
                )}
              </div>
            </form>
          </section>
          <section className="border-t border-line pt-6">
            <h2 className="mb-3 type-overline text-muted">Status history</h2>
            <StatusHistory entries={r.statusHistory} />
          </section>
        </aside>
      </div>
    </div>
  );
}
