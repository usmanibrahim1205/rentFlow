import { CalendarDays } from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import Button from '../../components/ui/Button.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass, filterSelectStyles } from '../../components/ui/styles.js';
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

function SelectFilter({ label, value, onChange, children }) {
  return (
    <label className="min-w-0 text-xs text-muted">
      {label}
      <select
        className={`${filterSelectStyles} mt-1 block w-full`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {children}
      </select>
    </label>
  );
}

function DateFilter({ label, value, onChange }) {
  return (
    <label className="min-w-0 text-xs text-muted">
      {label.replace(' date', '')}
      <input
        type="date"
        aria-label={label}
        className={`${filterSelectStyles} mt-1 block w-full tabular-nums`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

const COLUMNS = [
  {
    key: 'reference',
    header: 'Reference',
    render: (r) => (
      <Link
        to={`/vendor/reservations/${r.id}`}
        className="font-mono text-[0.8125rem] font-medium underline-offset-4 hover:underline"
      >
        {r.reference}
      </Link>
    ),
  },
  {
    key: 'customer',
    header: 'Customer',
    render: (r) => (
      <>
        <p className="break-words">{r.customer.fullName}</p>
        <p className="text-xs break-all text-muted">{r.customer.email}</p>
      </>
    ),
  },
  {
    key: 'period',
    header: 'Period (PKT)',
    render: (r) => (
      <span className="text-xs whitespace-nowrap tabular-nums">
        {formatDateTime(r.startAt)}
        <br />→ {formatDateTime(r.endAt)}
      </span>
    ),
  },
  {
    key: 'items',
    header: 'Equipment',
    render: (r) => (
      <span className="text-xs text-ink-soft">
        {r.items.map((i) => `${i.quantity} × ${i.equipment.name}`).join(', ')}
      </span>
    ),
  },
  {
    key: 'total',
    header: 'Total',
    numeric: true,
    render: (r) => formatPKR(r.pricing.totalPayable),
  },
  {
    key: 'status',
    header: 'Status',
    render: (r) => (
      <>
        <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
          {RESERVATION_STATUS_LABELS[r.status]}
        </StatusBadge>
        {r.status === 'pending_confirmation' && (
          <p className="mt-1 text-xs text-muted tabular-nums">
            Hold until {formatTime(r.holdExpiresAt)}
          </p>
        )}
      </>
    ),
  },
];

/** `/vendor/reservations`: server-side filtered, paginated list (filters live in the URL). */
export default function VendorReservationsPage() {
  const [params, setParams] = useUrlSearchParams();
  const query = Object.fromEntries(
    Object.entries(DEFAULTS).map(([key, fallback]) => [key, params.get(key) ?? fallback]),
  );
  const [searchText, setSearchText] = useState(query.search);
  const list = useResource(
    (signal) => vendorReservationsApi.list(query, { signal }),
    ['vendor-reservations', params.toString()],
  );

  function update(changes) {
    const next = { ...query, page: '1', ...changes };
    setParams(new URLSearchParams(Object.entries(next).filter(([k, v]) => v && v !== DEFAULTS[k])));
  }

  const items = list.data?.items ?? [];
  const filtered = Boolean(
    query.search || query.queue || query.from || query.to || query.status !== 'open',
  );

  return (
    <div className="pt-6 sm:pt-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="type-title">Reservations</h1>
          <p className="mt-1 text-sm text-ink-soft">Confirm requests before their hold expires.</p>
        </div>
        <Link to="/vendor/calendar" className={buttonClass('secondary', 'sm')}>
          <CalendarDays aria-hidden="true" />
          Calendar
        </Link>
      </div>

      <div className="mt-6 space-y-3 border-y border-line py-4">
        <form
          role="search"
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            update({ search: searchText.trim() });
          }}
        >
          <SearchField
            label="Search reservations"
            placeholder="Reference, customer name or email"
            className="min-w-0 flex-1"
            value={searchText}
            onChange={(event) => setSearchText(event.target.value)}
            onClear={() => {
              setSearchText('');
              if (query.search) update({ search: '' });
            }}
          />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </form>
        <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:items-end">
          <SelectFilter label="Status" value={query.status} onChange={(v) => update({ status: v })}>
            <option value="open">Open (holding equipment)</option>
            <option value="all">All statuses</option>
            {Object.entries(RESERVATION_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </SelectFilter>
          <SelectFilter
            label="Work queue"
            value={query.queue}
            onChange={(v) => update({ queue: v, status: v ? 'all' : query.status })}
          >
            <option value="">Any queue</option>
            {Object.entries(QUEUE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </SelectFilter>
          <DateFilter label="From date" value={query.from} onChange={(v) => update({ from: v })} />
          <DateFilter label="To date" value={query.to} onChange={(v) => update({ to: v })} />
          <SelectFilter label="Sort" value={query.sort} onChange={(v) => update({ sort: v })}>
            <option value="start">Pickup time</option>
            <option value="newest">Newest requests</option>
          </SelectFilter>
          {filtered && (
            <button
              type="button"
              className="col-span-2 min-h-10 text-left text-sm font-medium underline underline-offset-4 sm:col-span-1"
              onClick={() => {
                setSearchText('');
                setParams(new URLSearchParams());
              }}
            >
              Reset filters
            </button>
          )}
        </div>
      </div>

      <div className="pt-4">
        {list.status === 'error' ? (
          <LoadError error={list.error} onRetry={list.reload} what="reservations" />
        ) : !list.data ? (
          <div aria-busy="true" className="space-y-2">
            <p role="status" className="sr-only">
              Loading reservations…
            </p>
            {[0, 1, 2, 3].map((n) => (
              <Skeleton key={n} className="h-10 w-full" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <EmptyState title="No reservations match these filters" />
        ) : (
          <div
            className={`transition-opacity ${list.status === 'loading' ? 'opacity-60' : ''}`}
            aria-busy={list.status === 'loading'}
          >
            <p className="mb-2 text-xs text-muted tabular-nums" aria-live="polite">
              {list.data.pagination.total} reservation
              {list.data.pagination.total === 1 ? '' : 's'}
            </p>
            {/* Wide table scrolls inside its own region on phones, never the page. */}
            <DataTable caption="Reservations" columns={COLUMNS} rows={items} minWidth="52rem" />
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
    </div>
  );
}
