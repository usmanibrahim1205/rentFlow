import { useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { RESERVATION_STATUS_LABELS, RESERVATION_STATUS_TONES } from '../../lib/format.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import QuoteBreakdown from './QuoteBreakdown.jsx';
import { rentalApi } from './rental.api.js';
import RentalProgress from './RentalProgress.jsx';
import StatusHistory from './StatusHistory.jsx';
import AssistantEntry from '../assistant/AssistantEntry.jsx';

const STATUS_MESSAGES = {
  pending_confirmation: (r) =>
    `Your equipment is held until ${formatTime(r.holdExpiresAt)} PKT while the rental team confirms your request.`,
  confirmed: () => 'Your reservation is confirmed. See you at pickup.',
  preparing: () => 'We are preparing your equipment.',
  ready_for_pickup: () => 'Your equipment is ready for pickup.',
  active: (r) => `Enjoy your rental. Please return everything by ${formatDateTime(r.endAt)} PKT.`,
  partially_returned: (r) =>
    `Thanks — part of your rental is back. The rest is due by ${formatDateTime(r.endAt)} PKT.`,
  overdue: (r) => `Your return was due at ${formatDateTime(r.endAt)} PKT. Late fees apply.`,
  awaiting_inspection: () => 'Everything is back. We are checking the equipment.',
  completed: (r) =>
    r.completion?.financialStatus === 'outstanding'
      ? 'Rental closed. A balance is still owed — see charges below.'
      : 'Rental completed. Thank you!',
  rejected: (r) =>
    `The rental team could not accept this request.${r.statusReason ? ` Reason: ${r.statusReason}` : ''}`,
  cancelled: (r) =>
    `This reservation was cancelled.${r.statusReason ? ` Reason: ${r.statusReason}` : ''}`,
  expired: () =>
    'This request was not confirmed in time, so the equipment was released. You can submit a new request.',
};

/** `/account/reservations/:reference` — also the confirmation screen after submitting. */
export default function ReservationDetailPage() {
  const { reference } = useParams();
  const location = useLocation();
  const [actionError, setActionError] = useState('');
  const resource = useResource(
    (signal) => rentalApi.myReservation(reference, { signal }).then((r) => r.reservation),
    `my-reservation:${reference}`,
  );

  if (resource.status === 'loading') return <LoadingState label="Loading reservation" />;
  if (resource.status === 'error') {
    return (
      <div className="py-8">
        <LoadError error={resource.error} onRetry={resource.reload} what="this reservation" />
        <Link to="/account/reservations" className="mt-4 inline-block text-sm underline">
          ← My reservations
        </Link>
      </div>
    );
  }
  const r = resource.data;

  async function cancel() {
    setActionError('');
    try {
      const { reservation } = await rentalApi.cancelMyReservation(r.reference, '');
      resource.setData(reservation);
    } catch (error) {
      setActionError(error.message);
      resource.reload();
    }
  }

  return (
    <article className="py-8">
      <Link
        to="/account/reservations"
        className="text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
      >
        ← My reservations
      </Link>

      {location.state?.justCreated && r.status === 'pending_confirmation' && (
        <div role="status" className="mt-4 border-l-2 border-success bg-surface px-4 py-3 text-sm">
          <p className="font-medium">Reservation request received</p>
          <p className="text-ink-soft">
            We will confirm it shortly. You can follow its status here.
          </p>
        </div>
      )}

      <header className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-mono text-2xl font-semibold tracking-tight">{r.reference}</h1>
          <p className="mt-1 text-sm text-ink-soft">
            {formatDateTime(r.startAt)} → {formatDateTime(r.endAt)} (PKT)
          </p>
        </div>
        <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
          {RESERVATION_STATUS_LABELS[r.status]}
        </StatusBadge>
      </header>

      <p className="mt-4 max-w-2xl text-sm text-ink-soft">{STATUS_MESSAGES[r.status]?.(r)}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <AssistantEntry
          prompt={`Help me with my rental ${r.reference}: what is its status, return time and what do I owe?`}
          context={{ intent: 'rental', reference: r.reference }}
        >
          Get rental support
        </AssistantEntry>
        <Link
          to="/account/support"
          className="text-sm text-muted underline-offset-4 hover:underline"
        >
          Contact the shop
        </Link>
      </div>

      {r.canCancel && (
        <div className="mt-4 space-y-2">
          <FormMessage>{actionError}</FormMessage>
          <ConfirmButton
            variant="danger"
            prompt="Cancel this reservation?"
            confirmLabel="Yes, cancel"
            onConfirm={cancel}
          >
            Cancel reservation
          </ConfirmButton>
        </div>
      )}

      <RentalProgress reservation={r} onChange={resource.setData} />

      <section className="mt-8 border-t border-line pt-6">
        <h2 className="mb-3 text-base font-semibold">Equipment and agreed price</h2>
        <QuoteBreakdown lines={r.items} pricing={r.pricing} />
        <p className="mt-3 text-xs text-muted">
          Prices are fixed at the time of the request. No payment is taken online.
        </p>
      </section>

      {r.customerNotes && (
        <section className="mt-8 border-t border-line pt-6">
          <h2 className="text-base font-semibold">Your notes</h2>
          <p className="mt-2 whitespace-pre-line text-sm text-ink-soft">{r.customerNotes}</p>
        </section>
      )}

      <section className="mt-8 border-t border-line pt-6">
        <h2 className="mb-3 text-base font-semibold">History</h2>
        <StatusHistory entries={r.statusHistory} actorKey="by" />
      </section>
    </article>
  );
}
