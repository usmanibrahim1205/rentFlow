import {
  CalendarRange,
  CircleCheck,
  CircleDot,
  Clock,
  History,
  Inbox,
  MessageSquareReply,
  MessagesSquare,
  RotateCcw,
  Sparkles,
  Tag,
  UserRound,
} from 'lucide-react';
import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import LoadingState, { Skeleton } from '../../components/feedback/LoadingState.jsx';
import CheckboxField from '../../components/form/CheckboxField.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import FilterTabs from '../../components/ui/FilterTabs.jsx';
import IconTile from '../../components/ui/IconTile.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import KpiCard from '../../components/ui/KpiCard.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { KeyValueList } from '../inventory/ui.jsx';
import {
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_STATUS_LABELS,
  SUPPORT_STATUS_TONES,
  vendorSupportApi,
} from './assistant.api.js';

function Status({ status }) {
  return (
    <StatusBadge tone={SUPPORT_STATUS_TONES[status]}>
      {SUPPORT_STATUS_LABELS[status] ?? status}
    </StatusBadge>
  );
}

/** Open requests nobody has answered yet: the one attention signal the data supports. */
const awaitingReply = (i) => i.status !== 'resolved' && (i.responses?.length ?? 0) === 0;

const STATUS_OPTIONS = [
  { value: 'active', label: 'Open and in progress' },
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'all', label: 'All' },
];
const STATUS_TABS = [
  { value: 'active', label: 'Needs handling' },
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'resolved', label: 'Resolved' },
  { value: 'all', label: 'All' },
];

export default function VendorSupportPage() {
  const { reference } = useParams({ strict: false });
  return reference ? <IssueDetail reference={reference} /> : <IssueQueue />;
}

// ---- queue --------------------------------------------------------------------------------

function useTotal(status) {
  return useResource(
    (signal) => vendorSupportApi.list({ status, limit: 1 }, { signal }),
    `vendor-support-total-${status}`,
  );
}

/** Whole-queue counts per status (list totals from limit=1, never the visible page). */
function KpiRow() {
  const open = useTotal('open');
  const working = useTotal('in_progress');
  const resolved = useTotal('resolved');
  const total = (r) => (r.status === 'error' ? '—' : (r.data?.pagination?.total ?? '—'));
  const loading = (r) => !r.data && r.status !== 'error';
  const openCount = open.data?.pagination?.total ?? 0;
  const card = (key, props, hint) => (
    <KpiCard key={key} {...props}>
      {hint}
    </KpiCard>
  );
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
      {card(
        'open',
        {
          icon: CircleDot,
          iconTone: openCount > 0 ? 'warning' : 'neutral',
          label: 'Open',
          value: total(open),
          loading: loading(open),
          testId: 'kpi-open',
        },
        open.status === 'error'
          ? 'Unavailable right now'
          : openCount > 0
            ? 'Not picked up yet'
            : 'Nothing waiting to be picked up',
      )}
      {card(
        'in_progress',
        {
          icon: MessagesSquare,
          iconTone: 'lime',
          label: 'In progress',
          value: total(working),
          loading: loading(working),
          testId: 'kpi-in-progress',
        },
        working.status === 'error' ? 'Unavailable right now' : 'Being handled by the shop',
      )}
      {card(
        'resolved',
        {
          icon: CircleCheck,
          label: 'Resolved',
          value: total(resolved),
          loading: loading(resolved),
          testId: 'kpi-resolved',
        },
        resolved.status === 'error' ? 'Unavailable right now' : 'All time',
      )}
    </div>
  );
}

function IssueQueue() {
  const [status, setStatus] = useState('active');
  const [page, setPage] = useState(1);
  const issues = useResource(
    (signal) => vendorSupportApi.list({ status, page, limit: 50 }, { signal }),
    `vendor-support-${status}-${page}`,
  );
  const show = (value) => {
    setStatus(value);
    setPage(1);
  };
  const items = issues.data?.items ?? [];
  const columns = [
    {
      key: 'reference',
      header: 'Request',
      width: '34%',
      render: (i) => (
        <div className="min-w-0 space-y-0.5">
          <Link
            to={`/vendor/support/${i.reference}`}
            className="font-mono text-[0.8125rem] font-semibold text-ink underline-offset-4 hover:underline"
          >
            {i.reference}
          </Link>
          <p className="line-clamp-2 text-xs leading-5 break-words text-ink-soft">
            {i.description}
          </p>
        </div>
      ),
    },
    {
      key: 'customer',
      header: 'Customer',
      render: (i) => <span className="font-medium text-ink">{i.customer.name}</span>,
    },
    {
      key: 'category',
      header: 'Category',
      render: (i) => SUPPORT_CATEGORY_LABELS[i.category] ?? i.category,
    },
    {
      key: 'reservation',
      header: 'Reservation',
      render: (i) =>
        i.reservation ? (
          <span className="font-mono text-xs">{i.reservation}</span>
        ) : (
          <span className="text-muted">—</span>
        ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (i) => (
        <div className="flex flex-wrap gap-1">
          <Status status={i.status} />
          {awaitingReply(i) && <StatusBadge tone="warning">No reply yet</StatusBadge>}
        </div>
      ),
    },
    {
      key: 'opened',
      header: 'Opened (PKT)',
      render: (i) => (
        <span className="text-xs whitespace-nowrap text-ink-soft tabular-nums">
          {formatDateTime(i.createdAt)}
        </span>
      ),
    },
    {
      key: 'updated',
      header: 'Updated',
      render: (i) => (
        <span className="text-xs whitespace-nowrap text-ink-soft tabular-nums">
          {formatDateTime(i.updatedAt)}
        </span>
      ),
    },
  ];
  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Support requests"
        description="Questions customers sent to the shop. Replies appear in the customer’s account; there is no live chat and no automatic AI reply."
      />
      <KpiRow />
      <Card aria-labelledby="support-results" className="overflow-hidden">
        <h2 id="support-results" className="sr-only">
          Support requests
        </h2>
        <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-line px-4">
          <FilterTabs
            label="Quick status filter"
            items={STATUS_TABS}
            value={status}
            onChange={show}
            className="min-w-0 max-sm:hidden"
          />
          <div className="flex w-full items-center gap-3 py-2 sm:w-auto">
            <p
              className="hidden text-[0.8125rem] text-muted tabular-nums md:block"
              aria-live="polite"
            >
              {issues.data &&
                `${issues.data.pagination.total} request${issues.data.pagination.total === 1 ? '' : 's'}`}
            </p>
            <InlineSelect
              label="Show"
              prefix="Show"
              value={status}
              onChange={show}
              options={STATUS_OPTIONS}
              className="w-full sm:w-64"
            />
          </div>
        </div>
        {issues.status === 'error' ? (
          <div className="p-4">
            <LoadError error={issues.error} onRetry={issues.reload} what="support requests" />
          </div>
        ) : !issues.data ? (
          <div aria-busy="true" className="space-y-2 p-4">
            <p role="status" className="sr-only">
              Loading support requests…
            </p>
            {[0, 1, 2, 3].map((n) => (
              <Skeleton key={n} className="h-12 w-full" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="p-4">
            <EmptyState compact icon={Inbox} title="Nothing waiting">
              New support requests appear here as soon as customers send them.
            </EmptyState>
          </div>
        ) : (
          <>
            <DataTable
              caption="Support requests"
              columns={columns}
              rows={items}
              getRowKey={(i) => i.reference}
              minWidth="56rem"
              stackBelow="lg"
              density="comfortable"
              variant="card"
            />
            <div className="border-t border-line px-4">
              <Pagination
                pagination={issues.data.pagination}
                label="requests"
                onPageChange={setPage}
              />
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

// ---- one request --------------------------------------------------------------------------

function IssueDetail({ reference }) {
  const issue = useResource(
    (signal) => vendorSupportApi.get(reference, { signal }).then((r) => r.issue),
    `vendor-issue-${reference}`,
  );
  const [message, setMessage] = useState('');
  const [resolve, setResolve] = useState(false);
  const [state, setState] = useState({ busy: false, error: null });

  async function run(action) {
    setState({ busy: true, error: null });
    try {
      const result = await action();
      issue.setData(result.issue);
      setState({ busy: false, error: null });
      return true;
    } catch (error) {
      setState({ busy: false, error });
      return false;
    }
  }

  if (!issue.data && issue.status === 'error')
    return (
      <div className="pt-6">
        <LoadError error={issue.error} onRetry={issue.reload} what="this request" />
      </div>
    );
  if (!issue.data) return <LoadingState label="Loading support request" />;
  const i = issue.data;
  const facts = [
    { label: 'Status', icon: CircleDot, value: <Status status={i.status} /> },
    { label: 'Category', icon: Tag, value: SUPPORT_CATEGORY_LABELS[i.category] ?? i.category },
    { label: 'Customer', icon: UserRound, value: i.customer.name },
    {
      label: 'Reservation',
      icon: CalendarRange,
      value: i.reservationId ? (
        <Link
          to={`/vendor/reservations/${i.reservationId}`}
          className="font-mono underline underline-offset-4"
        >
          {i.reservation}
        </Link>
      ) : (
        'None'
      ),
    },
    { label: 'Opened', icon: Clock, value: formatDateTime(i.createdAt) },
    { label: 'Last update', icon: History, value: formatDateTime(i.updatedAt) },
    { label: 'Resolved', icon: CircleCheck, value: formatDateTime(i.resolvedAt) },
  ];
  const statusHint =
    i.status === 'open'
      ? 'Mark it in progress when you start on it, so the customer sees it is being handled.'
      : i.status === 'in_progress'
        ? 'Mark it resolved once the customer has what they need.'
        : 'Reopen it if the customer still needs help.';

  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        back={{ to: '/vendor/support', label: 'Support requests' }}
        title={`Support request ${i.reference}`}
      >
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-soft">
          <Status status={i.status} />
          {awaitingReply(i) && <StatusBadge tone="warning">No reply yet</StatusBadge>}
          <span>{SUPPORT_CATEGORY_LABELS[i.category]}</span>
          <span aria-hidden="true">·</span>
          <span>{i.customer.name}</span>
        </div>
      </WorkspaceHeader>

      <div className="flex flex-wrap gap-2 lg:hidden">
        <a href="#support-reply" className={buttonClass('secondary', 'md')}>
          Reply
        </a>
        <a href="#support-details" className={buttonClass('ghost', 'md')}>
          Request details
        </a>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card className="min-w-0 p-4 sm:p-5" aria-label="Conversation">
          <section aria-labelledby="desc-heading">
            <div className="flex items-start gap-3">
              <IconTile icon={UserRound} size="sm" />
              <div className="min-w-0 flex-1">
                <h2 id="desc-heading" className="text-sm font-semibold text-ink">
                  Customer’s description
                </h2>
                <p className="text-xs text-muted tabular-nums">
                  {i.customer.name} · {formatDateTime(i.createdAt)}
                </p>
                <p className="mt-2 max-w-reading text-sm break-words whitespace-pre-line text-ink">
                  {i.description}
                </p>
              </div>
            </div>
            {i.aiSummary && (
              <div className="mt-4 max-w-reading rounded-lg border border-info/20 bg-info-soft/40 px-3 py-2.5 text-sm sm:ml-11">
                <p className="inline-flex items-center gap-1.5 type-caption font-semibold text-info-ink">
                  <Sparkles aria-hidden="true" className="size-3.5" />
                  Assistant-prepared summary (reviewed by the customer)
                </p>
                <p className="mt-1 break-words text-ink-soft">{i.aiSummary}</p>
              </div>
            )}
          </section>

          <section aria-labelledby="responses-heading" className="mt-6 border-t border-line pt-5">
            <h2 id="responses-heading" className="text-sm font-semibold text-ink">
              Shop responses
            </h2>
            {i.responses.length === 0 ? (
              <p className="mt-1 text-sm text-muted">
                No response yet. The customer is waiting for a reply.
              </p>
            ) : (
              <ol className="mt-3 space-y-4">
                {i.responses.map((r) => (
                  <li key={r.at} className="flex items-start gap-3 text-sm">
                    <IconTile icon={MessageSquareReply} tone="lime" size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs text-muted tabular-nums">
                        <span className="font-medium text-ink">{r.by}</span> ·{' '}
                        {formatDateTime(r.at)}
                      </p>
                      <p className="mt-1 break-words whitespace-pre-line text-ink">{r.message}</p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <form
            id="support-reply"
            aria-label="Reply"
            className="mt-6 scroll-mt-20 space-y-3 rounded-lg bg-sunken/60 p-3 sm:p-4"
            onSubmit={async (e) => {
              e.preventDefault();
              const ok = await run(() =>
                vendorSupportApi.respond(i.reference, {
                  message,
                  ...(resolve && { status: 'resolved' }),
                }),
              );
              if (ok) {
                setMessage('');
                setResolve(false);
              }
            }}
          >
            <TextAreaField
              label="Reply to the customer"
              hint="The customer sees this reply in their account and is notified in RentFlow."
              rows={5}
              maxLength={3000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              {i.status !== 'resolved' ? (
                <CheckboxField
                  label="Mark as resolved"
                  checked={resolve}
                  onChange={(e) => setResolve(e.target.checked)}
                />
              ) : (
                <span />
              )}
              <Button
                type="submit"
                icon={MessageSquareReply}
                loading={state.busy}
                disabled={!message.trim()}
                className="max-sm:min-h-11 max-sm:w-full"
              >
                Send reply
              </Button>
            </div>
          </form>
          {state.error && (
            <div className="mt-3">
              <FormMessage>{state.error.message}</FormMessage>
            </div>
          )}
        </Card>

        <aside
          id="support-details"
          className="min-w-0 scroll-mt-20 space-y-5"
          aria-label="Request details"
        >
          <Card className="p-4 sm:p-5" aria-labelledby="details-heading">
            <CardHeader id="details-heading" as="h2" title="Details" className="mb-1" />
            <KeyValueList items={facts} />
            <div className="mt-4 border-t border-line pt-4">
              <p className="text-[0.8125rem] leading-5 text-muted">{statusHint}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {i.status === 'open' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={state.busy}
                    onClick={() =>
                      run(() => vendorSupportApi.setStatus(i.reference, { status: 'in_progress' }))
                    }
                  >
                    Mark in progress
                  </Button>
                )}
                {i.status !== 'resolved' ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={CircleCheck}
                    disabled={state.busy}
                    onClick={() =>
                      run(() => vendorSupportApi.setStatus(i.reference, { status: 'resolved' }))
                    }
                  >
                    Mark resolved
                  </Button>
                ) : (
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={RotateCcw}
                    disabled={state.busy}
                    onClick={() =>
                      run(() => vendorSupportApi.setStatus(i.reference, { status: 'open' }))
                    }
                  >
                    Reopen
                  </Button>
                )}
              </div>
            </div>
          </Card>
          <Card className="p-4 sm:p-5" aria-labelledby="history-heading">
            <CardHeader id="history-heading" as="h2" title="Status history" className="mb-3" />
            <ol className="space-y-3 border-l border-line pl-4 text-xs text-ink-soft">
              {i.statusHistory.map((h, index) => (
                <li key={`${h.to}-${h.at}`} className="relative">
                  <span
                    aria-hidden="true"
                    className={`absolute top-1 -left-[1.3125rem] size-2 rounded-full ${
                      index === i.statusHistory.length - 1
                        ? 'bg-brand ring-1 ring-carbon'
                        : 'bg-line-strong'
                    }`}
                  />
                  <p className="text-sm font-medium text-ink">
                    {h.from ? `${SUPPORT_STATUS_LABELS[h.from]} → ` : ''}
                    {SUPPORT_STATUS_LABELS[h.to]}
                  </p>
                  <p className="tabular-nums">
                    {formatDateTime(h.at)} · {h.by}
                    {h.note ? ` · ${h.note}` : ''}
                  </p>
                </li>
              ))}
            </ol>
          </Card>
        </aside>
      </div>
    </div>
  );
}
