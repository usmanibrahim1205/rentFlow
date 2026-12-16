import { BellRing } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass, filterSelectStyles } from '../../components/ui/styles.js';
import { formatDateTime, toLocalInput } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { useRentalCart } from '../rental/RentalCartContext.js';
import AccountHeader from '../account/AccountHeader.jsx';
import { waitlistApi } from './notifications.api.js';

const WAITLIST_LABELS = {
  waiting: 'Waiting',
  notified: 'Available — reserve now',
  fulfilled: 'Reserved',
  cancelled: 'Cancelled',
  expired: 'Expired',
};
const TONES = {
  waiting: 'warning',
  notified: 'positive',
  fulfilled: 'neutral',
  cancelled: 'neutral',
  expired: 'neutral',
};

// What each status means for availability — a waitlist entry never reserves anything.
const STATUS_NOTES = {
  waiting: 'Not available for these dates when last checked. Nothing is held.',
  notified:
    'Everything was available when we checked. It is not held — submit a reservation request to secure it.',
  fulfilled: 'You reserved this selection.',
  expired: 'This alert ended without a reservation.',
};

/** How this alert reaches the customer (null = the account's notification settings). */
function channelText(channels) {
  if (!channels) return 'In-app, plus email / WhatsApp per your notification settings';
  const extra = [channels.email && 'email', channels.whatsapp && 'WhatsApp'].filter(Boolean);
  return extra.length ? `In-app and ${extra.join(' and ')}` : 'In-app only';
}

/** `/account/waitlist` — the customer's own availability alerts (built on the waitlist). */
export default function WaitlistPage() {
  const [params, setParams] = useUrlSearchParams();
  const status = params.get('status') ?? 'active';
  const page = params.get('page') ?? '1';
  const list = useResource(
    (signal) => waitlistApi.list({ status, page, limit: 10 }, { signal }),
    `waitlist:${status}:${page}`,
  );
  const [error, setError] = useState(null);
  const cart = useRentalCart();
  const navigate = useNavigate();

  async function cancel(id) {
    setError(null);
    try {
      await waitlistApi.cancel(id);
      list.reload();
    } catch (caught) {
      setError(caught);
    }
  }

  /** Puts the original selection back in the rental cart; prices are re-quoted there. */
  function restore(entry) {
    const names = new Map(entry.items.map((i) => [i.slug, i.name]));
    const packageNames = new Map(entry.packages.map((p) => [p.slug, p.name]));
    cart.restore({
      period: {
        start: toLocalInput(new Date(entry.startAt)),
        end: toLocalInput(new Date(entry.endAt)),
      },
      items: entry.selection.items.map((i) => ({
        slug: i.equipment,
        name: names.get(i.equipment) ?? i.equipment,
        quantity: i.quantity,
      })),
      packages: entry.selection.packages.map((p) => ({
        slug: p.package,
        name: packageNames.get(p.package) ?? p.package,
        quantity: p.quantity,
      })),
    });
    navigate({ to: '/rental' });
  }

  return (
    <div className="pb-4">
      <AccountHeader
        overline="Account"
        title="Availability alerts"
        description="We tell you when everything you asked for becomes available for your dates."
        actions={
          <>
            <label htmlFor="waitlist-status" className="sr-only">
              Alert status
            </label>
            <select
              id="waitlist-status"
              className={filterSelectStyles}
              value={status}
              onChange={(e) => setParams({ status: e.target.value })}
            >
              <option value="active">Active</option>
              <option value="all">All</option>
            </select>
          </>
        }
      />
      {/* Joining, being notified and reserving are three different things. */}
      <ol
        className="rf-panel my-6 grid gap-4 text-sm sm:grid-cols-3 sm:gap-6"
        aria-label="How availability alerts work"
      >
        {[
          ['1', 'You set an alert', 'Nothing is held or paid — you are simply on the list.'],
          [
            '2',
            'We notify you',
            'When everything is free for your dates. Others may be notified too.',
          ],
          ['3', 'You reserve', 'Only a submitted reservation request secures the equipment.'],
        ].map(([n, title, text]) => (
          <li key={n} className="flex gap-3">
            <span
              aria-hidden="true"
              className="flex size-7 shrink-0 items-center justify-center rounded-full bg-sf-tint text-xs font-bold text-forest tabular-nums"
            >
              {n}
            </span>
            <div>
              <p className="font-display font-semibold text-ink">{title}</p>
              <p className="mt-0.5 text-xs leading-5 text-ink-soft">{text}</p>
            </div>
          </li>
        ))}
      </ol>
      <ActionError error={error} />
      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="your alerts" />
      ) : !list.data ? (
        <LoadingState label="Loading alerts" />
      ) : list.data.items.length === 0 ? (
        <EmptyState
          icon={BellRing}
          title="You have no availability alerts"
          action={
            <Link to="/equipment" className={buttonClass('secondary')}>
              Browse equipment
            </Link>
          }
        >
          When equipment is booked for your dates, choose “Notify me when available”.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {list.data.items.map((entry) => (
            <li
              key={entry.id}
              className="rf-panel text-sm transition-[box-shadow,border-color] duration-300 hover:border-sf-line-hover hover:shadow-card-hover"
              data-testid="waitlist-entry"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-medium">
                    {entry.items.map((i) => `${i.quantity} × ${i.name}`).join(', ')}
                  </p>
                  {entry.packages.length > 0 && (
                    <p className="text-xs text-muted">
                      Package: {entry.packages.map((p) => `${p.quantity} × ${p.name}`).join(', ')}
                    </p>
                  )}
                  <p className="mt-1 text-ink-soft">
                    {formatDateTime(entry.startAt)} → {formatDateTime(entry.endAt)} PKT
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {channelText(entry.channels)}
                    {['waiting', 'notified'].includes(entry.status) &&
                      ` · ends ${formatDateTime(entry.expiresAt ?? entry.startAt)} PKT`}
                    {` · set ${formatDateTime(entry.createdAt)}`}
                  </p>
                  {STATUS_NOTES[entry.status] && (
                    <p className="mt-1 text-xs text-muted">{STATUS_NOTES[entry.status]}</p>
                  )}
                </div>
                <StatusBadge tone={TONES[entry.status]}>
                  {WAITLIST_LABELS[entry.status]}
                </StatusBadge>
              </div>
              {entry.history.length > 1 && (
                <ol className="mt-2 space-y-0.5 text-xs text-muted">
                  {entry.history.map((h, i) => (
                    <li key={i}>
                      {formatDateTime(h.at)} — {h.note}
                    </li>
                  ))}
                </ol>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {['waiting', 'notified'].includes(entry.status) && (
                  <>
                    <button
                      type="button"
                      className={
                        entry.status === 'notified'
                          ? buttonClass('primary')
                          : buttonClass('secondary')
                      }
                      onClick={() => restore(entry)}
                    >
                      Restore selection to rental
                    </button>
                    <ConfirmButton
                      variant="danger"
                      prompt="Cancel this alert?"
                      confirmLabel="Yes, cancel alert"
                      onConfirm={() => cancel(entry.id)}
                    >
                      Cancel alert
                    </ConfirmButton>
                  </>
                )}
                {entry.fulfilledBy && (
                  <Link to={`/account/reservations/${entry.fulfilledBy}`} className="underline">
                    Reservation {entry.fulfilledBy}
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {list.data && list.data.items.length > 0 && (
        <Pagination
          pagination={list.data.pagination}
          label="alerts"
          onPageChange={(p) => setParams({ status, page: String(p) })}
        />
      )}
    </div>
  );
}
