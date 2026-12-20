import {
  ArrowLeft,
  CircleAlert,
  CircleCheck,
  LifeBuoy,
  QrCode,
  Receipt,
  TimerReset,
  Star,
} from 'lucide-react';
import { useState } from 'react';
import { useLocation, useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmDialog from '../../components/ui/ConfirmDialog.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import {
  formatPKR,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { STICKY_PANEL_CLASS, useStickyPanel } from '../../lib/useStickyPanel.js';
import AssistantEntry from '../assistant/AssistantEntry.jsx';
import ContactShopButton from '../messaging/ContactShopButton.jsx';
import { customerOperationsApi } from '../operations/operations.api.js';
import RentalActivity from '../operations/RentalActivity.jsx';
import RentalDocuments from '../operations/RentalDocuments.jsx';
import CustomerExtension from './CustomerExtension.jsx';
import HandoverPass from './HandoverPass.jsx';
import HandoverReview from './HandoverReview.jsx';
import OnlinePayment from './OnlinePayment.jsx';
import CustomerFinance from './CustomerFinance.jsx';
import QuoteBreakdown from './QuoteBreakdown.jsx';
import { rentalApi } from './rental.api.js';
import RentalTimeline from './RentalTimeline.jsx';
import { CUSTOMER_PAYMENT_STAGE, PAYMENT_OPEN } from './paymentStage.js';
import { CUSTOMER_STATUS, HAS_MONEY } from './reservationStatus.js';
import StatusHistory from './StatusHistory.jsx';

// Statuses where a pickup or return code can be shown (the server decides the purpose).
const HANDOVER_STATUSES = new Set(['ready_for_pickup', 'active', 'partially_returned', 'overdue']);

function Deadlines({ r }) {
  const extended = r.originalEndAt && r.originalEndAt !== r.endAt;
  return (
    <dl className="grid gap-x-8 gap-y-3 text-sm min-[480px]:grid-cols-2">
      <div>
        <dt className="type-caption text-muted">Pickup</dt>
        <dd className="mt-0.5 font-medium tabular-nums">{formatDateTime(r.startAt)} PKT</dd>
      </div>
      <div>
        <dt className="type-caption text-muted">{extended ? 'Return (extended)' : 'Return'}</dt>
        <dd
          className={`mt-0.5 font-medium tabular-nums ${r.status === 'overdue' ? 'text-danger-ink' : ''}`}
        >
          {formatDateTime(r.endAt)} PKT
        </dd>
        {extended && (
          <dd className="text-xs text-muted tabular-nums">
            Originally {formatDateTime(r.originalEndAt)}
          </dd>
        )}
      </div>
    </dl>
  );
}

/** Equipment out with the customer vs returned, per line (no unit ids or asset codes). */
function EquipmentStatus({ r }) {
  return (
    <section aria-labelledby="your-rental-heading" className="rf-panel">
      <h2 id="your-rental-heading" className="type-section">
        Your rental
      </h2>
      <p className="mt-1 text-sm text-ink-soft">
        Picked up {formatDateTime(r.lifecycle.checkedOutAt)}.
      </p>
      <ul className="mt-3 divide-y divide-line border-t border-line text-sm">
        {r.lifecycle.lines.map((line, index) => (
          <li
            key={index}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3"
          >
            <Link
              to={`/equipment/${line.equipment.slug}`}
              className="font-medium underline-offset-4 hover:underline"
            >
              {line.quantity} × {line.equipment.name}
            </Link>
            <span
              className={`tabular-nums ${
                line.withCustomer > 0 && r.status === 'overdue'
                  ? 'font-medium text-danger-ink'
                  : 'text-ink-soft'
              }`}
            >
              {[
                line.withCustomer > 0 && `${line.withCustomer} with you`,
                line.returned > 0 && `${line.returned} returned`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </li>
        ))}
      </ul>
      {r.extensions.length > 0 && (
        <ul className="mt-3 space-y-1 text-xs text-ink-soft">
          {r.extensions.map((e, index) => (
            <li key={index} className="tabular-nums">
              Extended to {formatDateTime(e.toEndAt)} ({formatPKR(e.charge)})
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** `/account/reservations/:reference` — also the confirmation screen after submitting. */
export default function ReservationDetailPage() {
  const { reference } = useParams({ strict: false });
  const location = useLocation();
  const [actionError, setActionError] = useState('');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const resource = useResource(
    (signal) => rentalApi.myReservation(reference, { signal }).then((r) => r.reservation),
    `my-reservation:${reference}`,
  );
  const progressRef = useStickyPanel(Boolean(resource.data));

  // Payment confirmation refreshes this resource from inside the page. Keep the current
  // rental mounted so the confirmed payment does not trigger a new refresh on every mount.
  if (resource.status === 'loading' && resource.data?.reference !== reference) {
    return <LoadingState label="Loading reservation" />;
  }
  if (resource.status === 'error') {
    return (
      <div className="space-y-4">
        <LoadError error={resource.error} onRetry={resource.reload} what="this reservation" />
        <Link
          to="/account/reservations"
          className="inline-flex min-h-10 items-center gap-1.5 text-sm underline"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          My rentals
        </Link>
      </div>
    );
  }
  const r = resource.data;
  const stage = PAYMENT_OPEN.has(r?.payment?.stage)
    ? CUSTOMER_PAYMENT_STAGE[r.payment.stage]
    : null;
  const meta = CUSTOMER_STATUS[r.status];
  const started = Boolean(r.lifecycle?.checkedOutAt);
  const hasMoney = HAS_MONEY.has(r.status);

  async function cancel() {
    setActionError('');
    try {
      const { reservation } = await rentalApi.cancelMyReservation(r.reference, '');
      resource.setData(reservation);
    } catch (error) {
      setActionError(error.message);
      resource.reload();
      throw error; // keeps the dialog open with the server's message
    }
  }

  return (
    <article>
      <Link
        to="/account/reservations"
        className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        My rentals
      </Link>

      {stage && r.status === 'pending_confirmation' && (
        // Prepaid checkout: the booking is confirmed by the advance payment.
        <div
          role="status"
          className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-forest px-5 py-4 text-on-brand"
        >
          <p className="min-w-0 text-sm">
            <span className="font-semibold">{stage.label}.</span>{' '}
            <span className="text-sf-on-dark">
              {r.payment.stage === 'awaiting_payment'
                ? `Pay before ${formatTime(r.holdExpiresAt)} PKT to confirm this booking.`
                : stage.detail}
            </span>
          </p>
          <Link
            to={`/checkout/${r.reference}`}
            className="inline-flex min-h-10 items-center rounded-lg bg-sf-lime px-4 text-sm font-semibold text-forest transition-colors hover:bg-sf-lime-hover"
          >
            {stage.action}
          </Link>
        </div>
      )}

      {location.state?.justCreated && !r.payment && r.status === 'pending_confirmation' && (
        // Phase 9B submission result: accurate "pending" wording — never "confirmed".
        <div
          role="status"
          className="mt-4 flex gap-4 border border-line border-l-4 border-l-ink bg-surface px-5 py-5"
        >
          <CircleCheck aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-ink" />
          <div className="min-w-0 text-sm">
            <p className="type-section">Reservation request received</p>
            <p className="mt-1 text-ink-soft">
              Reference <span className="font-mono font-medium text-ink">{r.reference}</span> ·{' '}
              <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
                {RESERVATION_STATUS_LABELS[r.status]}
              </StatusBadge>
            </p>
            <p className="mt-2 max-w-reading text-ink-soft">
              It is not confirmed yet: the rental team reviews it and you will get a notification
              when it is confirmed. Nothing has been charged online. You can follow its status on
              this page.
            </p>
          </div>
        </div>
      )}

      {/* 1–3: status, next action, deadlines */}
      <div className="rf-panel mt-4">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="font-mono text-sm font-medium tracking-wide text-ink-soft break-all">
            {r.reference}
          </h1>
          {!location.state?.justCreated && (
            <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
              {RESERVATION_STATUS_LABELS[r.status]}
            </StatusBadge>
          )}
        </div>
        <h2 className="mt-3 font-display text-[1.75rem] leading-tight font-semibold tracking-tight sm:text-[2.125rem]">
          {meta?.headline}
        </h2>
        <p
          className={`mt-2 max-w-reading ${r.status === 'overdue' ? 'font-medium text-danger-ink' : 'text-ink-soft'}`}
        >
          {meta?.detail(r)}
        </p>
        <div className="mt-5 rounded-xl bg-canvas px-4 py-3.5">
          <Deadlines r={r} />
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-5">
          {r.canExtend && (
            <a href="#extend" className={buttonClass('primary')}>
              <TimerReset aria-hidden="true" />
              Request extension
            </a>
          )}
          {HANDOVER_STATUSES.has(r.status) && (
            <a href="#handover" className={buttonClass(r.canExtend ? 'secondary' : 'primary')}>
              <QrCode aria-hidden="true" />
              {r.status === 'ready_for_pickup' ? 'Pickup code' : 'Return code'}
            </a>
          )}
          {hasMoney && (
            <a href="#charges" className={buttonClass('secondary')}>
              <Receipt aria-hidden="true" />
              View charges
            </a>
          )}
          <AssistantEntry
            prompt={`Help me with my rental ${r.reference}: what is its status, return time and what do I owe?`}
            context={{ intent: 'rental', reference: r.reference }}
            variant="secondary"
          >
            Get rental support
          </AssistantEntry>
          <ContactShopButton
            context={{ kind: 'rental', reference: r.reference }}
            about={`rental ${r.reference}`}
          />
          {r.status === 'completed' && (
            <Link to="/account/reviews" className={`${buttonClass('secondary')} gap-1.5`}>
              <Star aria-hidden="true" />
              Review this rental
            </Link>
          )}
          <Link to="/account/support" className={`${buttonClass('ghost')} gap-1.5`}>
            <LifeBuoy aria-hidden="true" />
            Contact the shop
          </Link>
          {r.canCancel && (
            <Button variant="danger" onClick={() => setConfirmCancel(true)}>
              Cancel reservation
            </Button>
          )}
        </div>
        {actionError && (
          <div className="mt-3">
            <FormMessage>{actionError}</FormMessage>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmCancel}
        onClose={() => setConfirmCancel(false)}
        onConfirm={cancel}
        title={`Cancel reservation ${r.reference}?`}
        confirmLabel="Yes, cancel"
        busyLabel="Cancelling…"
        tone="danger"
      >
        The equipment is released for other customers. This cannot be undone — you would need to
        submit a new request.
      </ConfirmDialog>

      <div className="grid gap-5 pt-5 lg:grid-cols-[minmax(0,1fr)_17rem] xl:gap-6">
        <div className="min-w-0 space-y-5">
          {r.status === 'overdue' && (
            <p
              role="alert"
              className="flex gap-2 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger-ink"
            >
              <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              This rental is overdue. Please return the equipment or contact the shop — overdue
              rentals cannot be extended online.
            </p>
          )}

          {/* 4: equipment */}
          {started && <EquipmentStatus r={r} />}

          {r.canAcknowledgeHandover && <HandoverReview reservation={r} />}

          {HANDOVER_STATUSES.has(r.status) && <HandoverPass reservation={r} />}

          {r.canPayOnline && <OnlinePayment reservation={r} onPaid={resource.reload} />}

          {started && <CustomerExtension reservation={r} onDone={resource.setData} />}

          <section aria-labelledby="price-heading" className="rf-panel">
            <h2 id="price-heading" className="type-section">
              Equipment and agreed price
            </h2>
            <div className="mt-3">
              <QuoteBreakdown lines={r.items} pricing={r.pricing} />
            </div>
            <p className="mt-3 text-xs text-muted">
              Prices are fixed at the time of the request. Amounts still owed can be paid online
              below or at the shop.
            </p>
          </section>

          {/* 6: money */}
          {hasMoney && (
            <section
              id="charges"
              aria-labelledby="charges-heading"
              className="rf-panel scroll-mt-24"
            >
              <h2 id="charges-heading" className="type-section">
                Charges and deposit
              </h2>
              <div className="mt-4">
                <CustomerFinance reservation={r} />
              </div>
            </section>
          )}

          {hasMoney && (
            <section
              id="documents"
              aria-labelledby="documents-heading"
              className="rf-panel scroll-mt-24"
            >
              <h2 id="documents-heading" className="type-section">
                Invoices and receipts
              </h2>
              <p className="mt-1 text-sm text-ink-soft">
                Records of what was charged and paid. They are not tax invoices.
              </p>
              <div className="mt-4">
                <RentalDocuments
                  load={(options) => customerOperationsApi.documents(r.reference, options)}
                  urlFor={(number) => customerOperationsApi.documentUrl(r.reference, number)}
                  cacheKey={[r.reference, r.status, r.endAt]}
                />
              </div>
            </section>
          )}

          <section aria-labelledby="activity-heading" className="rf-panel">
            <h2 id="activity-heading" className="type-section">
              Rental activity
            </h2>
            <div className="mt-4">
              <RentalActivity
                load={(options) => customerOperationsApi.timeline(r.reference, options)}
                cacheKey={[r.reference, r.status, r.endAt]}
              />
            </div>
          </section>

          {r.customerNotes && (
            <section aria-labelledby="notes-heading" className="rf-panel">
              <h2 id="notes-heading" className="type-section">
                Your notes
              </h2>
              <p className="mt-2 text-sm whitespace-pre-line text-ink-soft">{r.customerNotes}</p>
            </section>
          )}
        </div>

        {/* 5: progress (and the raw history) */}
        <aside
          ref={progressRef}
          aria-label="Progress"
          className={`rf-panel min-w-0 space-y-6 ${STICKY_PANEL_CLASS}`}
        >
          <section aria-labelledby="progress-heading">
            <h2 id="progress-heading" className="type-overline text-muted">
              Progress
            </h2>
            <div className="mt-4">
              <RentalTimeline reservation={r} />
            </div>
          </section>
          <details className="border-t border-line pt-3">
            <summary className="flex min-h-10 cursor-pointer items-center text-sm font-medium">
              Status history
            </summary>
            <div className="mt-3">
              <StatusHistory entries={r.statusHistory} actorKey="by" />
            </div>
          </details>
        </aside>
      </div>
    </article>
  );
}
