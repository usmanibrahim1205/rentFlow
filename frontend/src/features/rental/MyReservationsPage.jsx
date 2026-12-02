import { ChevronRight } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass, filterSelectStyles } from '../../components/ui/styles.js';
import {
  formatPKR,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import AccountHeader from '../account/AccountHeader.jsx';
import { rentalApi } from './rental.api.js';
import { CUSTOMER_STATUS } from './reservationStatus.js';

// Statuses that need the customer's attention get a stronger row marker.
const ATTENTION = new Set(['overdue', 'ready_for_pickup', 'partially_returned']);

/**
 * `/account/reservations` ("My rentals"): the signed-in customer's
 * reservations, filtered server-side by ONE status (or all) and paginated by
 * the API — so no client-side grouping can misrepresent other pages.
 * Reservation data carries no equipment photos, so rows are text-first.
 */
export default function MyReservationsPage() {
  const [params, setParams] = useUrlSearchParams();
  const status = params.get('status') ?? 'all';
  const page = params.get('page') ?? '1';
  const list = useResource(
    (signal) => rentalApi.myReservations({ status, page, limit: 10 }, { signal }),
    `my-reservations:${status}:${page}`,
  );

  return (
    <div>
      <AccountHeader
        overline="Account"
        title="My rentals"
        description="Every reservation request and rental, newest first."
        actions={
          <>
            <label htmlFor="reservation-status" className="sr-only">
              Status
            </label>
            <select
              id="reservation-status"
              className={filterSelectStyles}
              value={status}
              onChange={(event) =>
                setParams(event.target.value === 'all' ? {} : { status: event.target.value })
              }
            >
              <option value="all">All reservations</option>
              {Object.entries(RESERVATION_STATUS_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </>
        }
      />

      <div className="pt-2">
        {list.status === 'error' ? (
          <div className="mt-6">
            <LoadError error={list.error} onRetry={list.reload} what="your reservations" />
          </div>
        ) : !list.data ? (
          <div aria-busy="true" className="divide-y divide-line">
            <p role="status" className="sr-only">
              Loading reservations…
            </p>
            {[0, 1, 2].map((n) => (
              <div key={n} className="space-y-2 py-5">
                <Skeleton className="h-4 w-32" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ))}
          </div>
        ) : list.data.items.length === 0 ? (
          <div className="mt-6">
            <EmptyState
              title={status === 'all' ? 'No rentals yet' : 'No reservations with this status'}
              action={
                <Link to="/equipment" className={buttonClass('primary')}>
                  Browse equipment
                </Link>
              }
            >
              {status === 'all'
                ? 'When you send a reservation request, it appears here with its status.'
                : 'Choose “All reservations” to see everything.'}
            </EmptyState>
          </div>
        ) : (
          <>
            <ul className="divide-y divide-line border-b border-line" aria-label="Reservations">
              {list.data.items.map((r) => {
                const meta = CUSTOMER_STATUS[r.status];
                const units = r.items.reduce((sum, i) => sum + i.quantity, 0);
                return (
                  <li
                    key={r.reference}
                    className={`group relative ${ATTENTION.has(r.status) ? 'border-l-2 border-l-ink pl-3' : ''}`}
                  >
                    <div className="grid gap-x-6 gap-y-2 py-5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <Link
                            to={`/account/reservations/${r.reference}`}
                            className="font-mono text-sm font-medium break-all after:absolute after:inset-0 group-hover:underline group-hover:underline-offset-4"
                          >
                            {r.reference}
                          </Link>
                          <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
                            {RESERVATION_STATUS_LABELS[r.status]}
                          </StatusBadge>
                        </div>
                        <p className="mt-1.5 font-medium break-words text-ink">
                          {r.items.map((i) => `${i.quantity} × ${i.equipment.name}`).join(', ')}
                        </p>
                        <p className="mt-0.5 text-sm text-ink-soft tabular-nums">
                          {formatDateTime(r.startAt)} → {formatDateTime(r.endAt)}
                          <span className="text-muted">
                            {' '}
                            · {units} item{units === 1 ? '' : 's'}
                          </span>
                        </p>
                        {meta && (
                          <p
                            className={`mt-1 text-sm ${r.status === 'overdue' ? 'font-medium text-danger-ink' : 'text-ink-soft'}`}
                          >
                            {meta.next(r)}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center justify-between gap-3 sm:justify-end">
                        <p className="text-sm font-medium tabular-nums">
                          {formatPKR(r.pricing.totalPayable)}
                        </p>
                        <ChevronRight
                          aria-hidden="true"
                          className="size-4 text-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                        />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
            <Pagination
              pagination={list.data.pagination}
              label="reservations"
              onPageChange={(n) =>
                setParams({ ...(status !== 'all' && { status }), page: String(n) })
              }
            />
          </>
        )}
      </div>
    </div>
  );
}
