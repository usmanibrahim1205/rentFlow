import {
  ArrowUpDown,
  CalendarClock,
  CalendarDays,
  ClipboardList,
  PackageCheck,
  RotateCcw,
  SearchX,
  TriangleAlert,
} from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { linkTo, useUrlSearchParams } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card from '../../components/ui/Card.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import FilterTabs from '../../components/ui/FilterTabs.jsx';
import InlineDate from '../../components/ui/InlineDate.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import KpiCard from '../../components/ui/KpiCard.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import {
  formatPKR,
  QUEUE_LABELS,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { queueHref } from '../operations/dashboard/dashboardData.js';
import { operationsApi } from '../operations/operations.api.js';
import { PAYMENT_STAGE } from '../payments/paymentLabels.js';
import { vendorReservationsApi } from './vendorReservations.api.js';

const DEFAULTS = {
  status: 'open',
  queue: '',
  payment: '',
  search: '',
  from: '',
  to: '',
  sort: 'start',
  page: '1',
};

// Every status the API filters on — the full selector keeps them all reachable.
const STATUS_OPTIONS = [
  { value: 'open', label: 'Open (holding equipment)' },
  { value: 'all', label: 'All statuses' },
  ...Object.entries(RESERVATION_STATUS_LABELS).map(([value, label]) => ({ value, label })),
];
// The quick strip: the states staff open most. Others stay in the selector.
const STATUS_TABS = [
  { value: 'open', label: 'Open' },
  { value: 'pending_confirmation', label: 'Awaiting confirmation' },
  { value: 'ready_for_pickup', label: 'Ready for pickup' },
  { value: 'active', label: 'Active' },
  { value: 'overdue', label: 'Overdue' },
  { value: 'completed', label: 'Completed' },
  { value: 'all', label: 'All' },
];
const QUEUE_OPTIONS = [
  { value: '', label: 'Any queue' },
  ...Object.entries(QUEUE_LABELS).map(([value, label]) => ({ value, label })),
];
// Prepaid bookings confirm themselves once paid; only `approval` needs the shop's decision.
const PAYMENT_OPTIONS = [
  { value: '', label: 'Any payment stage' },
  { value: 'approval', label: 'Needs your approval' },
  { value: 'awaiting_payment', label: 'Awaiting payment' },
  { value: 'verifying', label: 'Verifying payment' },
  { value: 'needs_review', label: 'Payment in review' },
];
const SORT_OPTIONS = [
  { value: 'start', label: 'Pickup time' },
  { value: 'newest', label: 'Newest requests' },
];

function equipmentSummary(items) {
  return items.map((i) => `${i.quantity} × ${i.equipment.name}`).join(', ');
}

const COLUMNS = [
  {
    key: 'reference',
    header: 'Reference',
    width: '9.5rem',
    render: (r) => (
      <Link
        to={`/vendor/reservations/${r.id}`}
        className="font-mono text-[0.8125rem] font-semibold tracking-tight text-ink underline-offset-4 hover:underline"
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
        <p className="font-medium break-words text-ink">{r.customer.fullName}</p>
        <p className="text-xs break-all text-muted">{r.customer.email}</p>
      </>
    ),
  },
  {
    key: 'period',
    header: 'Rental period (PKT)',
    render: (r) => (
      <p className="text-xs leading-5 whitespace-nowrap text-ink-soft tabular-nums">
        <span className="block text-ink">{formatDateTime(r.startAt)}</span>
        <span className="block">
          <span aria-hidden="true">→ </span>
          <span className="sr-only">until </span>
          {formatDateTime(r.endAt)}
        </span>
      </p>
    ),
  },
  {
    key: 'items',
    header: 'Equipment',
    render: (r) => {
      const text = equipmentSummary(r.items);
      return (
        <p className="line-clamp-2 max-w-[22rem] text-xs leading-5 text-ink-soft" title={text}>
          {text}
        </p>
      );
    },
  },
  {
    key: 'total',
    header: 'Total',
    numeric: true,
    render: (r) => (
      <span className="font-medium whitespace-nowrap text-ink">
        {formatPKR(r.pricing.totalPayable)}
      </span>
    ),
  },
  {
    key: 'status',
    header: 'Status',
    render: (r) => (
      <>
        <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
          {RESERVATION_STATUS_LABELS[r.status]}
        </StatusBadge>
        {r.payment?.stage && PAYMENT_STAGE[r.payment.stage] && (
          <p className="mt-1 text-xs text-ink-soft">{PAYMENT_STAGE[r.payment.stage].label}</p>
        )}
        {r.status === 'pending_confirmation' && (
          <p className="mt-1 text-xs text-muted tabular-nums">
            Hold until {formatTime(r.holdExpiresAt)}
          </p>
        )}
      </>
    ),
  },
];

// ---- KPI row --------------------------------------------------------------------------

/**
 * Four counts, each from a source that covers its whole scope (never the visible
 * page): the dashboard's queue counts and the list total across every status.
 */
function KpiRow({ dashboard, total }) {
  const c = dashboard.data?.counts;
  const failed = dashboard.status === 'error';
  const totalCount = total.data?.pagination?.total;
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-4 xl:grid-cols-4">
      <KpiCard
        icon={ClipboardList}
        label="Total reservations"
        value={total.status === 'error' ? '—' : (totalCount ?? '—')}
        loading={!total.data && total.status !== 'error'}
        to="/vendor/reservations?status=all"
        testId="kpi-total"
      >
        {total.status === 'error' ? 'Unavailable right now' : 'All time, every status'}
      </KpiCard>
      <KpiCard
        icon={PackageCheck}
        iconTone="lime"
        label="Active rentals"
        value={c ? c.returns : '—'}
        loading={!c && !failed}
        to={queueHref('returns')}
        testId="kpi-active"
      >
        {failed && 'Unavailable right now'}
        {c &&
          (c.returnsDueToday > 0
            ? `${c.returnsDueToday} due back today`
            : c.returns > 0
              ? 'None due back today'
              : 'No equipment out with customers')}
      </KpiCard>
      <KpiCard
        icon={CalendarClock}
        iconTone={c?.pending > 0 ? 'warning' : 'neutral'}
        label="Needs your approval"
        value={c ? c.pending : '—'}
        loading={!c && !failed}
        to="/vendor/reservations?payment=approval"
        testId="kpi-pending"
      >
        {failed && 'Unavailable right now'}
        {c &&
          (c.pending > 0 ? (
            <span className="font-medium text-warning-ink">Confirm before the hold expires</span>
          ) : (c.awaitingPayment ?? 0) + (c.verifyingPayment ?? 0) > 0 ? (
            `${c.awaitingPayment + c.verifyingPayment} prepaid awaiting payment`
          ) : (
            'No requests waiting'
          ))}
      </KpiCard>
      <KpiCard
        icon={TriangleAlert}
        iconTone={c?.overdue > 0 ? 'danger' : 'neutral'}
        label="Overdue rentals"
        value={c ? c.overdue : '—'}
        loading={!c && !failed}
        to={queueHref('overdue')}
        testId="kpi-overdue"
      >
        {failed && 'Unavailable right now'}
        {c &&
          (c.overdue > 0 ? (
            <span className="font-medium text-danger-ink">Past their return time</span>
          ) : (
            'Everything is back on time'
          ))}
      </KpiCard>
    </div>
  );
}

// ---- page -----------------------------------------------------------------------------

/** `/vendor/reservations`: server-side filtered, paginated list (filters live in the URL). */
export default function VendorReservationsPage() {
  const [params, setParams] = useUrlSearchParams();
  const query = Object.fromEntries(
    Object.entries(DEFAULTS).map(([key, fallback]) => [key, params.get(key) ?? fallback]),
  );
  const [searchText, setSearchText] = useState(query.search);
  // Keep the box in step when the URL changes from elsewhere (KPI links, reset).
  const [seenSearch, setSeenSearch] = useState(query.search);
  if (seenSearch !== query.search) {
    setSeenSearch(query.search);
    setSearchText(query.search);
  }

  // Whole-scope figures for the KPI row: the list total across every status, and
  // the dashboard counts (same cache entry as the Overview page).
  const total = useResource(
    (signal) => vendorReservationsApi.list({ status: 'all', limit: 1 }, { signal }),
    'vendor-reservations-total',
  );
  const dashboard = useResource((signal) => operationsApi.dashboard({ signal }), 'dashboard');
  const list = useResource(
    (signal) => vendorReservationsApi.list(query, { signal }),
    ['vendor-reservations', params.toString()],
  );

  function update(changes) {
    const next = { ...query, page: '1', ...changes };
    setParams(new URLSearchParams(Object.entries(next).filter(([k, v]) => v && v !== DEFAULTS[k])));
  }

  const items = list.data?.items ?? [];
  const pagination = list.data?.pagination;
  const pending = dashboard.data?.counts?.pending ?? 0;
  const filtered = Boolean(
    query.search ||
    query.queue ||
    query.payment ||
    query.from ||
    query.to ||
    query.status !== DEFAULTS.status ||
    query.sort !== DEFAULTS.sort,
  );

  function reset() {
    setSearchText('');
    setParams(new URLSearchParams());
  }

  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[1.625rem] leading-8 font-semibold tracking-[-0.02em] text-ink sm:text-[1.75rem] sm:leading-9">
            Reservations
          </h1>
          <p className="mt-1 text-sm text-ink-soft">
            Approve shop-confirmed requests before their hold expires (prepaid bookings confirm
            themselves once paid), then follow each rental through pickup, return and settlement.
          </p>
        </div>
        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <Link
            to="/vendor/calendar"
            className={`${buttonClass('secondary', 'md')} min-h-9 flex-1 sm:flex-none`}
          >
            <CalendarDays aria-hidden="true" />
            View calendar
          </Link>
          <Link
            {...linkTo('/vendor/reservations?payment=approval')}
            className={`${buttonClass(pending > 0 ? 'accent' : 'secondary', 'md')} min-h-9 flex-1 sm:flex-none`}
          >
            <CalendarClock aria-hidden="true" />
            {pending > 0
              ? `Review ${pending} request${pending === 1 ? '' : 's'}`
              : 'Review requests'}
          </Link>
        </div>
      </div>

      <KpiRow dashboard={dashboard} total={total} />

      {/* Toolbar */}
      <Card className="p-3 sm:p-4">
        <div className="flex flex-wrap items-center gap-2">
          <form
            role="search"
            className="flex min-w-0 flex-[1_1_20rem] gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              update({ search: searchText.trim() });
            }}
          >
            <SearchField
              label="Search reservations"
              placeholder="Search by reference, customer name or email"
              className="min-w-0 flex-1"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              onClear={() => {
                setSearchText('');
                if (query.search) update({ search: '' });
              }}
            />
            <Button type="submit" variant="secondary" className="max-sm:min-h-11">
              Search
            </Button>
          </form>
          <Button
            variant="ghost"
            icon={RotateCcw}
            onClick={reset}
            disabled={!filtered}
            className="max-sm:min-h-11"
          >
            Reset filters
          </Button>
          <p
            className="ml-auto hidden text-[0.8125rem] text-muted tabular-nums md:block"
            aria-live="polite"
          >
            {pagination && `${pagination.total} reservation${pagination.total === 1 ? '' : 's'}`}
          </p>
        </div>
        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:flex lg:flex-wrap">
          <InlineSelect
            label="Status"
            prefix="Status"
            value={query.status}
            onChange={(v) => update({ status: v })}
            options={STATUS_OPTIONS}
            className="lg:w-64"
          />
          <InlineSelect
            label="Work queue"
            prefix="Queue"
            value={query.queue}
            onChange={(v) => update({ queue: v, status: v ? 'all' : query.status })}
            options={QUEUE_OPTIONS}
            className="lg:w-56"
          />
          <InlineSelect
            label="Payment stage"
            prefix="Payment"
            value={query.payment}
            onChange={(v) => update({ payment: v, status: v ? 'all' : query.status })}
            options={PAYMENT_OPTIONS}
            className="lg:w-64"
          />
          <InlineDate
            label="From date"
            prefix="From"
            value={query.from}
            onChange={(v) => update({ from: v })}
            className="lg:w-44"
          />
          <InlineDate
            label="To date"
            prefix="To"
            value={query.to}
            onChange={(v) => update({ to: v })}
            className="lg:w-44"
          />
          <InlineSelect
            label="Sort"
            prefix="Sort by"
            icon={ArrowUpDown}
            value={query.sort}
            onChange={(v) => update({ sort: v })}
            options={SORT_OPTIONS}
            className="lg:w-60"
          />
        </div>
      </Card>

      {/* Results */}
      <Card aria-labelledby="reservations-results" className="overflow-hidden">
        <h2 id="reservations-results" className="sr-only">
          Reservations
        </h2>
        <FilterTabs
          label="Quick status filter"
          items={STATUS_TABS}
          value={query.status}
          onChange={(v) => update({ status: v })}
          className="border-b border-line px-4 max-sm:hidden"
        />
        {list.status === 'error' ? (
          <div className="p-4">
            <LoadError error={list.error} onRetry={list.reload} what="reservations" />
          </div>
        ) : !list.data ? (
          <div aria-busy="true" className="space-y-2 p-4">
            <p role="status" className="sr-only">
              Loading reservations…
            </p>
            {[0, 1, 2, 3, 4].map((n) => (
              <Skeleton key={n} className="h-12 w-full" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-4">
            <EmptyState
              compact
              icon={SearchX}
              title="No reservations match these filters"
              action={
                filtered && (
                  <Button variant="secondary" size="sm" icon={RotateCcw} onClick={reset}>
                    Reset filters
                  </Button>
                )
              }
            >
              {filtered
                ? 'Try another status, queue or date range.'
                : 'Open reservations appear here as soon as customers book.'}
            </EmptyState>
          </div>
        ) : (
          <div
            className={`transition-opacity ${list.status === 'loading' ? 'opacity-60' : ''}`}
            aria-busy={list.status === 'loading'}
          >
            <DataTable
              caption="Reservations"
              columns={COLUMNS}
              rows={items}
              minWidth="56rem"
              stackBelow="lg"
              density="comfortable"
              variant="card"
            />
          </div>
        )}
        {list.data && items.length > 0 && (
          <div className="border-t border-line px-4">
            <Pagination
              pagination={pagination}
              label="reservations"
              onPageChange={(page) => update({ page: String(page) })}
            />
          </div>
        )}
      </Card>
    </div>
  );
}
