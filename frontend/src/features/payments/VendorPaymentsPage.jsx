import { BadgeCheck, CircleAlert, Clock, RotateCcw, SearchX, Undo2, Wallet } from 'lucide-react';
import { useState } from 'react';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import SearchField from '../../components/form/SearchField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card from '../../components/ui/Card.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import FilterTabs from '../../components/ui/FilterTabs.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import KpiCard from '../../components/ui/KpiCard.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formatPKR } from '../../lib/format.js';
import { useUrlSearchParams } from '../../lib/routing.js';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { CASE_STATUS, CASE_VIEWS, CATEGORY_LABELS } from './paymentLabels.js';
import { paymentsApi } from './payments.api.js';

const DEFAULTS = { view: 'review', search: '', page: '1' };

/** Who paid, from the authenticated NayaPay email (never from the receipt). */
function Sender({ sender }) {
  return (
    <>
      <p className="font-medium break-words text-ink">{sender.name ?? 'Sender not shown'}</p>
      <p className="text-xs break-words text-muted">
        {[sender.institution, sender.account].filter(Boolean).join(' · ') || '—'}
      </p>
    </>
  );
}

function Reasons({ reasons }) {
  if (!reasons.length) return <span className="text-xs text-muted">—</span>;
  return (
    <ul className="space-y-0.5 text-xs leading-5 text-ink-soft">
      {reasons.slice(0, 2).map((r) => (
        <li key={r.code} className="break-words">
          {r.label}
        </li>
      ))}
      {reasons.length > 2 && <li className="text-muted">+{reasons.length - 2} more</li>}
    </ul>
  );
}

const COLUMNS = [
  {
    key: 'amount',
    header: 'Amount',
    width: '8rem',
    render: (p) => (
      <Link
        to={`/vendor/payments/${p.id}`}
        className="font-semibold whitespace-nowrap text-ink tabular-nums underline-offset-4 hover:underline"
      >
        {formatPKR(p.amount)}
      </Link>
    ),
  },
  { key: 'sender', header: 'Paid by (NayaPay)', render: (p) => <Sender sender={p.sender} /> },
  {
    key: 'booking',
    header: 'Booking',
    render: (p) =>
      p.booking ? (
        <>
          <Link
            to={`/vendor/reservations/${p.booking.id}`}
            className="font-mono text-[0.8125rem] font-semibold text-ink underline-offset-4 hover:underline"
          >
            {p.booking.reference}
          </Link>
          <p className="text-xs break-words text-muted">{p.booking.customer.name}</p>
        </>
      ) : (
        <span className="text-xs text-muted">No booking linked</span>
      ),
  },
  {
    key: 'time',
    header: 'Paid at (PKT)',
    render: (p) => (
      <p className="text-xs leading-5 whitespace-nowrap text-ink-soft tabular-nums">
        {p.transactionAt ? formatDateTime(p.transactionAt) : 'Time not shown'}
        <span className="block text-muted">Email {formatDateTime(p.receivedAt)}</span>
      </p>
    ),
  },
  { key: 'reasons', header: 'Why it is here', render: (p) => <Reasons reasons={p.reasons} /> },
  {
    key: 'status',
    header: 'Status',
    render: (p) => (
      <>
        <StatusBadge tone={CASE_STATUS[p.status]?.tone}>
          {CASE_STATUS[p.status]?.label ?? p.status}
        </StatusBadge>
        {CATEGORY_LABELS[p.category] &&
          CATEGORY_LABELS[p.category] !== CASE_STATUS[p.status]?.label && (
            <p className="mt-1 text-xs text-muted">{CATEGORY_LABELS[p.category]}</p>
          )}
        {!p.authenticated && <p className="mt-1 text-xs text-danger-ink">Not authenticated</p>}
        {p.holdWarning && (
          <p className="mt-1 text-xs font-semibold text-danger-ink">
            Hold ends {formatTime(p.holdWarning.endsAt)} ({p.holdWarning.minutesLeft} min)
          </p>
        )}
      </>
    ),
  },
];

const EMAIL_COLUMNS = [
  {
    key: 'subject',
    header: 'Email',
    render: (e) => (
      <>
        <p className="font-medium break-words text-ink">{e.subject || '(no subject)'}</p>
        <p className="text-xs break-all text-muted">{e.from}</p>
      </>
    ),
  },
  {
    key: 'received',
    header: 'Received (PKT)',
    render: (e) => <span className="text-xs tabular-nums">{formatDateTime(e.receivedAt)}</span>,
  },
  {
    key: 'reasons',
    header: 'Why it was set aside',
    render: (e) => <Reasons reasons={e.reasons} />,
  },
];

function Kpis({ summary }) {
  const s = summary.data;
  const loading = !s && summary.status !== 'error';
  const failed = summary.status === 'error';
  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-4 xl:grid-cols-4">
      <KpiCard
        icon={BadgeCheck}
        iconTone="lime"
        label="Verified advances"
        value={s ? formatPKR(s.verified.amount) : '—'}
        loading={loading}
        to="/vendor/payments?view=verified"
      >
        {failed
          ? 'Unavailable right now'
          : s && `${s.verified.count} verified NayaPay payments, posted as refundable deposits`}
      </KpiCard>
      <KpiCard
        icon={CircleAlert}
        iconTone={s?.review > 0 ? 'warning' : 'neutral'}
        label="Needs review"
        value={s ? s.review : '—'}
        loading={loading}
        to="/vendor/payments?view=review"
      >
        {s &&
          (s.review > 0 ? (
            <span className="font-medium text-warning-ink">Decide before holds end</span>
          ) : (
            'Nothing waiting'
          ))}
      </KpiCard>
      <KpiCard
        icon={Wallet}
        iconTone={s?.unmatched > 0 ? 'warning' : 'neutral'}
        label="Unmatched payments"
        value={s ? s.unmatched : '—'}
        loading={loading}
        to="/vendor/payments?view=unmatched"
      >
        {s && `${s.pending} waiting for a receipt`}
      </KpiCard>
      <KpiCard
        icon={Undo2}
        iconTone={s?.refundsDue.count > 0 ? 'danger' : 'neutral'}
        label="Refunds due"
        value={s ? formatPKR(s.refundsDue.amount + s.depositsToReturn.amount) : '—'}
        loading={loading}
        to="/vendor/payments?view=refunds"
      >
        {s &&
          `${s.refundsDue.count} payment${s.refundsDue.count === 1 ? '' : 's'}, ${s.depositsToReturn.count} cancelled booking${s.depositsToReturn.count === 1 ? '' : 's'}`}
      </KpiCard>
    </div>
  );
}

/**
 * Payments still under review whose booking hold is about to end. Holds are never extended
 * automatically: decide before then, or only a refund or a replacement booking remains.
 */
function HoldsEndingSoon({ summary }) {
  const items = summary.data?.holdsEndingSoon ?? [];
  if (!items.length) return null;
  return (
    <Notice tone="danger" icon={Clock} title="Decide these payments before their holds end">
      <p className="mt-0.5">
        After a hold ends the booking cannot be confirmed: only a refund or a replacement booking
        (if the equipment is still free) remains.
      </p>
      <ul className="mt-2 space-y-1">
        {items.map((h) => (
          <li key={h.reservationId} className="flex flex-wrap items-baseline gap-x-2">
            <Link
              to={
                h.caseId
                  ? `/vendor/payments/${h.caseId}`
                  : `/vendor/reservations/${h.reservationId}`
              }
              className="font-mono text-[0.8125rem] font-semibold underline underline-offset-2"
            >
              {h.reference}
            </Link>
            <span className="tabular-nums">
              hold ends {formatTime(h.holdExpiresAt)} PKT ({h.minutesLeft} min left)
            </span>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/** Verified deposits still held on prepaid bookings that were cancelled (refunded in Finance). */
function DepositsToReturn({ summary }) {
  const items = summary.data?.depositsToReturn.items ?? [];
  if (!items.length) return null;
  return (
    <Card aria-labelledby="deposits-to-return" className="p-4 sm:p-5">
      <h2 id="deposits-to-return" className="text-base font-semibold text-ink">
        Deposits to return on cancelled bookings
      </h2>
      <p className="mt-0.5 text-[0.8125rem] text-muted">
        Record each refund under the booking&rsquo;s Charges &amp; settlement.
      </p>
      <ul className="mt-3 divide-y divide-line">
        {items.map((item) => (
          <li
            key={item.reservationId}
            className="flex flex-wrap items-center justify-between gap-2 py-2.5"
          >
            <span className="min-w-0">
              <Link
                to={`/vendor/reservations/${item.reservationId}?tab=finance`}
                className="font-mono text-[0.8125rem] font-semibold text-ink underline-offset-4 hover:underline"
              >
                {item.reference}
              </Link>
              <span className="ml-2 text-sm break-words text-ink-soft">{item.customer}</span>
            </span>
            <span className="font-semibold text-ink tabular-nums">{formatPKR(item.held)}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** `/vendor/payments`: verified NayaPay money and the cases a person must decide. */
export default function VendorPaymentsPage() {
  const [params, setParams] = useUrlSearchParams();
  const query = Object.fromEntries(
    Object.entries(DEFAULTS).map(([key, fallback]) => [key, params.get(key) ?? fallback]),
  );
  const [searchText, setSearchText] = useState(query.search);
  const [seenSearch, setSeenSearch] = useState(query.search);
  if (seenSearch !== query.search) {
    setSeenSearch(query.search);
    setSearchText(query.search);
  }
  const summary = useResource((signal) => paymentsApi.summary({ signal }), 'payments-summary');
  const list = useResource(
    (signal) => paymentsApi.list(query, { signal }),
    ['payments', params.toString()],
  );
  function update(changes) {
    const next = { ...query, page: '1', ...changes };
    setParams(new URLSearchParams(Object.entries(next).filter(([k, v]) => v && v !== DEFAULTS[k])));
  }
  const items = list.data?.items ?? [];
  const emails = query.view === 'emails';
  const filtered = Boolean(query.search) || query.view !== DEFAULTS.view;

  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <div className="min-w-0">
        <h1 className="text-[1.625rem] leading-8 font-semibold tracking-[-0.02em] text-ink sm:text-[1.75rem] sm:leading-9">
          Payments
        </h1>
        <p className="mt-1 max-w-3xl text-sm text-ink-soft">
          Advance payments confirmed by NayaPay&rsquo;s own emails. Bookings confirm themselves when
          the money and the receipt agree; anything uncertain waits here for your decision.
        </p>
      </div>

      <HoldsEndingSoon summary={summary} />
      <Kpis summary={summary} />
      {query.view === 'refunds' && <DepositsToReturn summary={summary} />}

      <Card aria-labelledby="payments-results" className="overflow-hidden">
        <h2 id="payments-results" className="sr-only">
          Payments
        </h2>
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3 sm:p-4">
          <form
            role="search"
            className="flex min-w-0 flex-[1_1_18rem] gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              update({ search: searchText.trim() });
            }}
          >
            <SearchField
              label="Search payments"
              placeholder="Reference, customer, sender, amount or transaction ID"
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
          <InlineSelect
            label="Show"
            prefix="Show"
            value={query.view}
            onChange={(v) => update({ view: v })}
            options={CASE_VIEWS}
            className="w-full sm:w-60 lg:hidden"
          />
          <Button
            variant="ghost"
            icon={RotateCcw}
            onClick={() => {
              setSearchText('');
              setParams(new URLSearchParams());
            }}
            disabled={!filtered}
            className="max-sm:min-h-11"
          >
            Reset
          </Button>
        </div>
        <FilterTabs
          label="Payment views"
          items={CASE_VIEWS}
          value={query.view}
          onChange={(v) => update({ view: v })}
          className="border-b border-line px-4 max-lg:hidden"
        />
        {list.status === 'error' ? (
          <div className="p-4">
            <LoadError error={list.error} onRetry={list.reload} what="payments" />
          </div>
        ) : !list.data ? (
          <div aria-busy="true" className="space-y-2 p-4">
            <p role="status" className="sr-only">
              Loading payments…
            </p>
            {[0, 1, 2, 3].map((n) => (
              <Skeleton key={n} className="h-12 w-full" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-4">
            <EmptyState compact icon={SearchX} title="Nothing here">
              {query.search
                ? 'No payment matches this search in this view.'
                : 'No payments are in this view right now.'}
            </EmptyState>
          </div>
        ) : (
          <div className={`transition-opacity ${list.status === 'loading' ? 'opacity-60' : ''}`}>
            <DataTable
              caption={emails ? 'Unverified payment emails' : 'Payments'}
              columns={emails ? EMAIL_COLUMNS : COLUMNS}
              rows={items}
              minWidth="52rem"
              stackBelow="lg"
              density="comfortable"
              variant="card"
            />
          </div>
        )}
        {list.data && items.length > 0 && (
          <div className="border-t border-line px-4">
            <Pagination
              pagination={list.data.pagination}
              label="payments"
              onPageChange={(page) => update({ page: String(page) })}
            />
          </div>
        )}
      </Card>
    </div>
  );
}
