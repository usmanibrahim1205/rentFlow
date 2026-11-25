import { useState } from 'react';
import { useParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, inputStyles } from '../../components/ui/styles.js';
import { RESERVATION_STATUS_LABELS, RESERVATION_STATUS_TONES } from '../../lib/format.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import QuoteBreakdown from '../rental/QuoteBreakdown.jsx';
import StatusHistory from '../rental/StatusHistory.jsx';
import FinancePanel from '../operations/FinancePanel.jsx';
import { CheckoutForm, ExtensionForm, ReturnForm } from '../operations/HandoverForms.jsx';
import { operationsApi } from '../operations/operations.api.js';
import UnitsPanel from '../operations/UnitsPanel.jsx';
import { vendorReservationsApi } from './vendorReservations.api.js';

/** Inline action needing a reason (reject / cancel). */
function ReasonAction({ label, confirmLabel, onSubmit }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <button type="button" className={buttonStyles.danger} onClick={() => setOpen(true)}>
        {label}
      </button>
    );
  }
  return (
    <form
      className="flex w-full flex-wrap items-end gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        try {
          await onSubmit(reason.trim());
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="min-w-[14rem] flex-1 text-sm">
        <span className="block font-medium">Reason (shown to the customer)</span>
        <input
          className={`${inputStyles} mt-1.5`}
          value={reason}
          minLength={3}
          required
          onChange={(event) => setReason(event.target.value)}
        />
      </label>
      <button
        type="submit"
        className={buttonStyles.danger}
        disabled={busy || reason.trim().length < 3}
      >
        {busy ? 'Working…' : confirmLabel}
      </button>
      <button type="button" className={buttonStyles.ghost} onClick={() => setOpen(false)}>
        Back
      </button>
    </form>
  );
}

export default function VendorReservationDetailPage() {
  const { reservationId } = useParams();
  const [actionError, setActionError] = useState(null);
  const [notes, setNotes] = useState(null);
  const [notesSaved, setNotesSaved] = useState(false);
  const resource = useResource(
    (signal) => vendorReservationsApi.get(reservationId, { signal }).then((r) => r.reservation),
    `vendor-reservation:${reservationId}`,
  );

  if (resource.status === 'loading') return <LoadingState label="Loading reservation" />;
  if (resource.status === 'error') {
    return (
      <div className="py-8">
        <LoadError error={resource.error} onRetry={resource.reload} what="this reservation" />
      </div>
    );
  }
  const r = resource.data;
  const openFlags = r.attention.filter((flag) => !flag.resolvedAt);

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

  return (
    <div className="pb-12">
      <PageHeader
        back={{ to: '/vendor/reservations', label: 'Reservations' }}
        title={<span className="font-mono">{r.reference}</span>}
        meta={
          <>
            <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
              {RESERVATION_STATUS_LABELS[r.status]}
            </StatusBadge>
            <span>
              {formatDateTime(r.startAt)} → {formatDateTime(r.endAt)} PKT
            </span>
            {r.originalEndAt && r.originalEndAt !== r.endAt && (
              <span className="text-xs text-muted">
                (originally until {formatDateTime(r.originalEndAt)})
              </span>
            )}
          </>
        }
      />

      {r.status === 'pending_confirmation' && (
        <p className="mb-4 border-l-2 border-accent pl-3 text-sm text-ink-soft">
          Units are held until {formatTime(r.holdExpiresAt)}. Confirm before then, or the request
          expires automatically.
        </p>
      )}

      <div className="space-y-3">
        <FormMessage>{actionError}</FormMessage>
        <div className="flex flex-wrap items-center gap-3">
          {r.allowedActions.confirm && (
            <button
              type="button"
              className={buttonStyles.primary}
              onClick={() => act(() => vendorReservationsApi.confirm(r.id))}
            >
              Confirm reservation
            </button>
          )}
          {r.allowedActions.startPreparation && (
            <button
              type="button"
              className={buttonStyles.primary}
              onClick={() => act(() => operationsApi.startPreparation(r.id))}
            >
              Start preparation
            </button>
          )}
          {r.status === 'preparing' && (
            <button
              type="button"
              className={buttonStyles.primary}
              disabled={!r.allowedActions.markReady}
              title={r.allowedActions.markReady ? undefined : 'Prepare every unit first'}
              onClick={() => act(() => operationsApi.markReady(r.id))}
            >
              Mark ready for pickup
            </button>
          )}
          {r.allowedActions.reject && (
            <ReasonAction
              label="Reject"
              confirmLabel="Reject reservation"
              onSubmit={(reason) => act(() => vendorReservationsApi.reject(r.id, reason))}
            />
          )}
          {r.allowedActions.cancel && (
            <ReasonAction
              label="Cancel"
              confirmLabel="Cancel reservation"
              onSubmit={(reason) => act(() => vendorReservationsApi.cancel(r.id, reason))}
            />
          )}
        </div>
      </div>

      <div className="mt-8 grid gap-10 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="space-y-8">
          {openFlags.length > 0 && (
            <section
              aria-label="Needs attention"
              className="rounded-md border border-danger/30 bg-danger/5 p-4 text-sm"
            >
              <h2 className="font-semibold text-danger">Needs attention</h2>
              <ul className="mt-2 list-disc space-y-1 pl-5">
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

          <UnitsPanel reservation={r} onChange={resource.setData} />
          {r.allowedActions.checkout && <CheckoutForm reservation={r} onDone={resource.setData} />}
          {r.allowedActions.recordReturn && (
            <ReturnForm key={r.updatedAt} reservation={r} onDone={resource.setData} />
          )}
          {r.allowedActions.extend && (
            <ExtensionForm
              reservation={r}
              title="Extend rental"
              quote={(endAt) => operationsApi.extensionQuote(r.id, endAt)}
              extend={(body, key) => operationsApi.extend(r.id, body, key)}
              onDone={resource.setData}
            />
          )}
          {!['pending_confirmation', 'rejected', 'expired'].includes(r.status) && (
            <FinancePanel reservation={r} onChange={resource.setData} />
          )}

          <section className="border-t border-line pt-6">
            <h2 className="mb-3 text-base font-semibold">Pricing (fixed at booking)</h2>
            <QuoteBreakdown lines={r.items} pricing={r.pricing} />
          </section>
        </div>

        <aside className="space-y-8">
          <section className="border-t border-line pt-6 text-sm">
            <h2 className="mb-2 text-base font-semibold">Customer</h2>
            <p>{r.customer.fullName}</p>
            <a
              href={`mailto:${r.customer.email}`}
              className="text-accent underline-offset-4 hover:underline"
            >
              {r.customer.email}
            </a>
            {r.customerNotes && (
              <p className="mt-3 whitespace-pre-line text-ink-soft">“{r.customerNotes}”</p>
            )}
          </section>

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
                <button type="submit" className={buttonStyles.small}>
                  Save notes
                </button>
                {notesSaved && <span className="text-xs text-success">Saved</span>}
              </div>
            </form>
          </section>

          <section className="border-t border-line pt-6">
            <h2 className="mb-3 text-base font-semibold">Status history</h2>
            <StatusHistory entries={r.statusHistory} />
          </section>
        </aside>
      </div>
    </div>
  );
}
