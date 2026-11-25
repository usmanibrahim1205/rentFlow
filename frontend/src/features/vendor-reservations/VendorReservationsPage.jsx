import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles, inputStyles } from '../../components/ui/styles.js';
import {
  formatPKR,
  QUEUE_LABELS,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { vendorReservationsApi } from './vendorReservations.api.js';

const DEFAULTS = {
  status: 'open',
  queue: '',
  search: '',
  from: '',
  to: '',
  sort: 'start',
  page: '1',
};

/** `/vendor/reservations`: server-side filtered, paginated list. */
export default function VendorReservationsPage() {
  const [params, setParams] = useSearchParams();
  const query = Object.fromEntries(
    Object.entries(DEFAULTS).map(([key, fallback]) => [key, params.get(key) ?? fallback]),
  );
  const [searchText, setSearchText] = useState(query.search);
  const list = useResource(
    (signal) => vendorReservationsApi.list(query, { signal }),
    params.toString(),
  );

  function update(changes) {
    const next = { ...query, page: '1', ...changes };
    setParams(new URLSearchParams(Object.entries(next).filter(([k, v]) => v && v !== DEFAULTS[k])));
  }

  const items = list.data?.items ?? [];

  return (
    <div>
      <PageHeader
        title="Reservations"
        meta={<span>Confirm requests before their hold expires.</span>}
        actions={
          <Link to="/vendor/calendar" className={buttonStyles.secondary}>
            Calendar
          </Link>
        }
      />

      <div className="flex flex-wrap items-end gap-3 border-y border-line py-4">
        <form
          role="search"
          className="flex min-w-[14rem] flex-1 gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            update({ search: searchText.trim() });
          }}
        >
          <input
            type="search"
            aria-label="Search reservations"
            placeholder="Reference, customer name or email"
            className={inputStyles}
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
          />
          <button type="submit" className={buttonStyles.secondary}>
            Search
          </button>
        </form>
        <select
          aria-label="Status"
          className={filterSelectStyles}
          value={query.status}
          onChange={(event) => update({ status: event.target.value })}
        >
          <option value="open">Open (holding equipment)</option>
          <option value="all">All statuses</option>
          {Object.entries(RESERVATION_STATUS_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="Work queue"
          className={filterSelectStyles}
          value={query.queue}
          onChange={(event) =>
            update({ queue: event.target.value, status: event.target.value ? 'all' : query.status })
          }
        >
          <option value="">Any queue</option>
          {Object.entries(QUEUE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <label className="text-xs text-muted">
          From
          <input
            type="date"
            aria-label="From date"
            className={`${filterSelectStyles} mt-1 block`}
            value={query.from}
            onChange={(event) => update({ from: event.target.value })}
          />
        </label>
        <label className="text-xs text-muted">
          To
          <input
            type="date"
            aria-label="To date"
            className={`${filterSelectStyles} mt-1 block`}
            value={query.to}
            onChange={(event) => update({ to: event.target.value })}
          />
        </label>
        <select
          aria-label="Sort"
          className={filterSelectStyles}
          value={query.sort}
          onChange={(event) => update({ sort: event.target.value })}
        >
          <option value="start">Pickup time</option>
          <option value="newest">Newest requests</option>
        </select>
      </div>

      {list.status === 'error' ? (
        <div className="py-6">
          <LoadError error={list.error} onRetry={list.reload} what="reservations" />
        </div>
      ) : !list.data ? (
        <LoadingState label="Loading reservations" />
      ) : items.length === 0 ? (
        <div className="py-6">
          <EmptyState title="No reservations match these filters" />
        </div>
      ) : (
        <div
          className={`overflow-x-auto ${list.status === 'loading' ? 'opacity-60' : ''}`}
          aria-busy={list.status === 'loading'}
        >
          <table className="w-full min-w-[48rem] text-left text-sm">
            <thead className="border-b border-line text-xs text-muted">
              <tr>
                <th scope="col" className="py-3 pr-4 font-medium">
                  Reference
                </th>
                <th scope="col" className="py-3 pr-4 font-medium">
                  Customer
                </th>
                <th scope="col" className="py-3 pr-4 font-medium">
                  Period (PKT)
                </th>
                <th scope="col" className="py-3 pr-4 font-medium">
                  Items
                </th>
                <th scope="col" className="py-3 pr-4 text-right font-medium">
                  Total
                </th>
                <th scope="col" className="py-3 font-medium">
                  Status
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {items.map((r) => (
                <tr key={r.id}>
                  <td className="py-3 pr-4">
                    <Link
                      to={`/vendor/reservations/${r.id}`}
                      className="font-mono text-xs font-medium underline-offset-4 hover:underline"
                    >
                      {r.reference}
                    </Link>
                  </td>
                  <td className="py-3 pr-4">
                    <p>{r.customer.fullName}</p>
                    <p className="text-xs text-muted">{r.customer.email}</p>
                  </td>
                  <td className="py-3 pr-4 text-xs">
                    {formatDateTime(r.startAt)}
                    <br />→ {formatDateTime(r.endAt)}
                  </td>
                  <td className="py-3 pr-4 text-xs text-ink-soft">
                    {r.items.map((i) => `${i.quantity} × ${i.equipment.name}`).join(', ')}
                  </td>
                  <td className="py-3 pr-4 text-right tabular-nums">
                    {formatPKR(r.pricing.totalPayable)}
                  </td>
                  <td className="py-3">
                    <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
                      {RESERVATION_STATUS_LABELS[r.status]}
                    </StatusBadge>
                    {r.status === 'pending_confirmation' && (
                      <p className="mt-1 text-xs text-muted">
                        Hold until {formatTime(r.holdExpiresAt)}
                      </p>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {list.data && items.length > 0 && (
        <Pagination
          pagination={list.data.pagination}
          label="reservations"
          onPageChange={(page) => update({ page: String(page) })}
        />
      )}
    </div>
  );
}
