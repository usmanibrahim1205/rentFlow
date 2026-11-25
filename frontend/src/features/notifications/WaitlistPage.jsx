import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import { formatDateTime, toLocalInput } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { useRentalCart } from '../rental/RentalCartContext.js';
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

/** `/account/waitlist` — the customer's own waitlist entries. */
export default function WaitlistPage() {
  const [params, setParams] = useSearchParams();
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
    navigate('/rental');
  }

  return (
    <div className="pb-12">
      <div className="flex flex-wrap items-end justify-between gap-3 pt-8 pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Waitlist</h1>
          <p className="mt-1 text-sm text-ink-soft">
            We tell you when everything you asked for becomes available. A notification is not a
            reservation — submit one to secure the equipment.
          </p>
        </div>
        <select
          aria-label="Waitlist status"
          className={filterSelectStyles}
          value={status}
          onChange={(e) => setParams({ status: e.target.value })}
        >
          <option value="active">Active</option>
          <option value="all">All</option>
        </select>
      </div>
      <ActionError error={error} />
      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="your waitlist" />
      ) : !list.data ? (
        <LoadingState label="Loading waitlist" />
      ) : list.data.items.length === 0 ? (
        <EmptyState
          title="You are not waiting for anything"
          action={
            <Link to="/equipment" className={buttonStyles.secondary}>
              Browse equipment
            </Link>
          }
        >
          When equipment is booked for your dates, choose “Join waitlist”.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {list.data.items.map((entry) => (
            <li key={entry.id} className="py-4 text-sm" data-testid="waitlist-entry">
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
                        entry.status === 'notified' ? buttonStyles.primary : buttonStyles.secondary
                      }
                      onClick={() => restore(entry)}
                    >
                      Restore selection to rental
                    </button>
                    <ConfirmButton
                      variant="danger"
                      prompt="Leave the waitlist?"
                      confirmLabel="Yes, leave"
                      onConfirm={() => cancel(entry.id)}
                    >
                      Cancel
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
      {list.data && (
        <Pagination
          pagination={list.data.pagination}
          label="entries"
          onPageChange={(p) => setParams({ status, page: String(p) })}
        />
      )}
    </div>
  );
}
