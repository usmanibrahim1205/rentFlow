import { Link, useSearchParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import {
  formatPKR,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { rentalApi } from './rental.api.js';

/** `/account/reservations`: the signed-in customer's reservations. */
export default function MyReservationsPage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'all';
  const page = params.get('page') ?? '1';
  const list = useResource(
    (signal) => rentalApi.myReservations({ status, page, limit: 10 }, { signal }),
    `my-reservations:${status}:${page}`,
  );

  return (
    <section className="py-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">My reservations</h1>
        <select
          aria-label="Status"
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
      </div>

      <div className="mt-6">
        {list.status === 'error' ? (
          <LoadError error={list.error} onRetry={list.reload} what="your reservations" />
        ) : !list.data ? (
          <LoadingState label="Loading reservations" />
        ) : list.data.items.length === 0 ? (
          <EmptyState
            title="No reservations here"
            action={
              <Link to="/equipment" className={buttonStyles.primary}>
                Browse equipment
              </Link>
            }
          />
        ) : (
          <>
            <ul className="divide-y divide-line border-y border-line">
              {list.data.items.map((r) => (
                <li key={r.reference}>
                  <Link
                    to={`/account/reservations/${r.reference}`}
                    className="flex flex-wrap items-center justify-between gap-3 py-4 hover:bg-surface"
                  >
                    <div className="min-w-0">
                      <p className="font-mono text-sm font-medium">{r.reference}</p>
                      <p className="mt-0.5 text-sm text-ink-soft">
                        {formatDateTime(r.startAt)} → {formatDateTime(r.endAt)}
                      </p>
                      <p className="text-xs text-muted">
                        {r.items.map((i) => `${i.quantity} × ${i.equipment.name}`).join(', ')}
                      </p>
                    </div>
                    <div className="text-right">
                      <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
                        {RESERVATION_STATUS_LABELS[r.status]}
                      </StatusBadge>
                      <p className="mt-1 text-sm font-medium tabular-nums">
                        {formatPKR(r.pricing.totalPayable)}
                      </p>
                    </div>
                  </Link>
                </li>
              ))}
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
    </section>
  );
}
