import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import CheckboxField from '../../components/form/CheckboxField.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import SectionHeader from '../../components/ui/SectionHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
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

export default function VendorSupportPage() {
  const { reference } = useParams({ strict: false });
  return reference ? <IssueDetail reference={reference} /> : <IssueQueue />;
}

function IssueQueue() {
  const [status, setStatus] = useState('active');
  const [page, setPage] = useState(1);
  const issues = useResource(
    (signal) => vendorSupportApi.list({ status, page, limit: 50 }, { signal }),
    `vendor-support-${status}-${page}`,
  );
  const columns = [
    {
      key: 'reference',
      header: 'Request',
      width: '34%',
      render: (i) => (
        <div className="min-w-0 space-y-0.5">
          <Link
            to={`/vendor/support/${i.reference}`}
            className="font-mono font-medium underline-offset-4 hover:underline"
          >
            {i.reference}
          </Link>
          <p className="line-clamp-2 break-words text-ink-soft">{i.description}</p>
        </div>
      ),
    },
    { key: 'customer', header: 'Customer', render: (i) => i.customer.name },
    {
      key: 'category',
      header: 'Category',
      render: (i) => SUPPORT_CATEGORY_LABELS[i.category] ?? i.category,
    },
    {
      key: 'reservation',
      header: 'Reservation',
      render: (i) =>
        i.reservation ? <span className="font-mono">{i.reservation}</span> : <span>—</span>,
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
    { key: 'opened', header: 'Opened', render: (i) => formatDateTime(i.createdAt) },
    { key: 'updated', header: 'Updated', render: (i) => formatDateTime(i.updatedAt) },
  ];
  return (
    <div className="space-y-4 pb-10">
      <PageHeader
        title="Support requests"
        meta={
          <span>
            Questions customers sent to the shop. Replies appear in the customer’s account; there is
            no live chat and no automatic AI reply.
          </span>
        }
      />
      <SelectField
        label="Show"
        className="w-full sm:w-56"
        value={status}
        onChange={(e) => {
          setStatus(e.target.value);
          setPage(1);
        }}
        options={[
          { value: 'active', label: 'Open and in progress' },
          { value: 'open', label: 'Open' },
          { value: 'in_progress', label: 'In progress' },
          { value: 'resolved', label: 'Resolved' },
          { value: 'all', label: 'All' },
        ]}
      />
      {issues.status === 'error' ? (
        <LoadError error={issues.error} onRetry={issues.reload} what="support requests" />
      ) : !issues.data ? (
        <LoadingState label="Loading support requests" />
      ) : (
        <>
          <DataTable
            caption="Support requests"
            columns={columns}
            rows={issues.data.items}
            getRowKey={(i) => i.reference}
            minWidth="52rem"
            empty="Nothing waiting. New support requests appear here."
          />
          <Pagination pagination={issues.data.pagination} label="requests" onPageChange={setPage} />
        </>
      )}
    </div>
  );
}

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
    return <LoadError error={issue.error} onRetry={issue.reload} what="this request" />;
  if (!issue.data) return <LoadingState label="Loading support request" />;
  const i = issue.data;
  const facts = [
    ['Status', <Status key="s" status={i.status} />],
    ['Category', SUPPORT_CATEGORY_LABELS[i.category] ?? i.category],
    ['Customer', i.customer.name],
    [
      'Reservation',
      i.reservationId ? (
        <Link
          key="r"
          to={`/vendor/reservations/${i.reservationId}`}
          className="font-mono underline underline-offset-4"
        >
          {i.reservation}
        </Link>
      ) : (
        'None'
      ),
    ],
    ['Opened', formatDateTime(i.createdAt)],
    ['Last update', formatDateTime(i.updatedAt)],
    ['Resolved', formatDateTime(i.resolvedAt)],
  ];

  return (
    <div className="pb-10">
      <PageHeader
        back={{ to: '/vendor/support', label: 'Support requests' }}
        title={`Support request ${i.reference}`}
        meta={
          <>
            <Status status={i.status} />
            {awaitingReply(i) && <StatusBadge tone="warning">No reply yet</StatusBadge>}
            <span>{SUPPORT_CATEGORY_LABELS[i.category]}</span>
            <span>{i.customer.name}</span>
          </>
        }
      />
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-8">
          <section aria-labelledby="desc-heading">
            <SectionHeader id="desc-heading" title="Customer’s description" rule={false} />
            <p className="max-w-reading text-sm break-words whitespace-pre-line">{i.description}</p>
            {i.aiSummary && (
              <div className="mt-4 max-w-reading border-l-2 border-info bg-info-soft/40 py-2 pr-3 pl-4 text-sm">
                <p className="type-caption font-semibold text-info-ink">
                  Assistant-prepared summary (reviewed by the customer)
                </p>
                <p className="mt-1 break-words text-ink-soft">{i.aiSummary}</p>
              </div>
            )}
          </section>

          <section aria-labelledby="responses-heading">
            <SectionHeader id="responses-heading" title="Shop responses" />
            {i.responses.length === 0 ? (
              <p className="text-sm text-muted">No response yet.</p>
            ) : (
              <ol className="space-y-4 border-l border-line pl-4">
                {i.responses.map((r) => (
                  <li key={r.at} className="text-sm">
                    <p className="break-words whitespace-pre-line">{r.message}</p>
                    <p className="mt-1 type-caption text-muted">
                      {r.by} · {formatDateTime(r.at)}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <form
            aria-label="Reply"
            className="space-y-3 border-t border-line pt-6"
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
            {i.status !== 'resolved' && (
              <CheckboxField
                label="Mark as resolved"
                checked={resolve}
                onChange={(e) => setResolve(e.target.checked)}
              />
            )}
            <Button type="submit" loading={state.busy} disabled={!message.trim()}>
              Send reply
            </Button>
          </form>
          {state.error && <FormMessage>{state.error.message}</FormMessage>}
        </div>

        <aside className="min-w-0 space-y-6" aria-label="Request details">
          <dl className="divide-y divide-line border-y border-line text-sm">
            {facts.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 py-2">
                <dt className="text-ink-soft">{k}</dt>
                <dd className="text-right">{v}</dd>
              </div>
            ))}
          </dl>
          <div className="flex flex-wrap gap-2">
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
                disabled={state.busy}
                onClick={() =>
                  run(() => vendorSupportApi.setStatus(i.reference, { status: 'open' }))
                }
              >
                Reopen
              </Button>
            )}
          </div>
          <section aria-labelledby="history-heading">
            <h2 id="history-heading" className="type-label text-ink">
              Status history
            </h2>
            <ol className="mt-2 space-y-2 border-l border-line pl-3 type-caption text-ink-soft">
              {i.statusHistory.map((h) => (
                <li key={`${h.to}-${h.at}`}>
                  <p className="text-ink">
                    {h.from ? `${SUPPORT_STATUS_LABELS[h.from]} → ` : ''}
                    {SUPPORT_STATUS_LABELS[h.to]}
                  </p>
                  <p>
                    {formatDateTime(h.at)} · {h.by}
                    {h.note ? ` · ${h.note}` : ''}
                  </p>
                </li>
              ))}
            </ol>
          </section>
        </aside>
      </div>
    </div>
  );
}
