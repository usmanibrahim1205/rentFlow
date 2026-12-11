import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { MESSAGE_REPORT_REASONS } from '../messaging/messaging.api.js';
import { moderationApi, REVIEW_REPORT_REASONS, TARGET_LABELS } from './reviews.api.js';
import { Stars } from './StarRating.jsx';

const SUBJECTS = { review: 'Review', conversation: 'Conversation', message: 'Message' };
const reasonLabel = (r) =>
  r.subjectType === 'review' ? REVIEW_REPORT_REASONS[r.reason] : MESSAGE_REPORT_REASONS[r.reason];

/** Runs one moderation action and reports its error inline. */
function useAction(onDone) {
  const [state, setState] = useState({ busy: false, error: null });
  const run = async (fn) => {
    setState({ busy: true, error: null });
    try {
      await fn();
      setState({ busy: false, error: null });
      onDone?.();
    } catch (error) {
      setState({ busy: false, error });
    }
  };
  return [state, run];
}

function ReviewCase({ id, onChanged }) {
  const [version, setVersion] = useState(0);
  const detail = useResource(
    (signal) => moderationApi.review(id, { signal }),
    ['moderation-review', id, version],
  );
  const [reason, setReason] = useState('offensive');
  const [note, setNote] = useState('');
  const [state, run] = useAction(() => {
    setVersion((v) => v + 1);
    onChanged();
  });
  if (detail.status === 'error') return <LoadError error={detail.error} what="this review" />;
  if (!detail.data) return <p className="text-sm text-muted">Loading…</p>;
  const { review, reports, history } = detail.data;
  return (
    <div className="space-y-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <Stars value={review.rating} />
          <span className="text-sm font-semibold">
            {review.targetType === 'shop' ? 'Shop service' : review.target.name}
          </span>
          <span className="text-xs text-muted">
            {TARGET_LABELS[review.targetType]} · {review.displayName}
          </span>
          {review.hidden && <StatusBadge tone="warning">Hidden</StatusBadge>}
        </div>
        <p className="mt-2 rounded-md bg-sunken px-3 py-2 text-sm break-words whitespace-pre-line">
          {review.body}
        </p>
      </div>
      <div>
        <h3 className="text-sm font-semibold">Reports</h3>
        <ul className="mt-1 space-y-1 text-sm">
          {reports.map((r) => (
            <li key={r.id}>
              {REVIEW_REPORT_REASONS[r.reason]} · {r.reporterRole} · {r.status}
              {r.note && <span className="block text-xs text-muted">“{r.note}”</span>}
            </li>
          ))}
        </ul>
      </div>
      {review.hidden ? (
        <Button
          size="sm"
          loading={state.busy}
          onClick={() => run(() => moderationApi.restoreReview(id, note.trim()))}
        >
          Restore review
        </Button>
      ) : (
        <div className="space-y-2">
          <SelectField
            label="Hide because"
            options={Object.entries(REVIEW_REPORT_REASONS).map(([value, label]) => ({
              value,
              label,
            }))}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <TextAreaField
            label="Note for the audit log (optional)"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            hint="Hide a review for what it says, never for its rating."
          />
          <Button
            size="sm"
            variant="danger"
            loading={state.busy}
            onClick={() => run(() => moderationApi.hideReview(id, { reason, note: note.trim() }))}
          >
            Hide review
          </Button>
        </div>
      )}
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
      {history.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">History</h3>
          <ul className="mt-1 space-y-0.5 text-xs text-muted">
            {history.map((h, i) => (
              <li key={i}>
                {formatDateTime(h.at)} · {h.action.replaceAll('_', ' ')} ({h.actorRole})
                {h.reason && ` · ${h.reason}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ConversationCase({ id }) {
  const [reason, setReason] = useState('');
  const [view, setView] = useState(null);
  const [actionReason, setActionReason] = useState('');
  const [state, run] = useAction();
  const open = () =>
    run(async () => setView(await moderationApi.conversation(id, { reason: reason.trim() })));
  const reload = () => moderationApi.conversation(id, { reason: reason.trim() }).then(setView);

  if (!view) {
    return (
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          open();
        }}
      >
        <p className="text-sm text-ink-soft">
          Conversations are private. Opening this one is recorded with your name and the reason you
          give.
        </p>
        <TextAreaField
          label="Why are you opening it?"
          rows={2}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {state.error && <FormMessage>{state.error.message}</FormMessage>}
        <Button type="submit" size="sm" loading={state.busy} disabled={reason.trim().length < 3}>
          Open conversation
        </Button>
      </form>
    );
  }
  const locked = view.conversation.status === 'locked';
  return (
    <div className="space-y-3">
      <p className="text-sm">
        {view.conversation.customer.name} · {view.conversation.context.label}{' '}
        {locked && <StatusBadge tone="warning">Locked</StatusBadge>}
      </p>
      <ol className="max-h-80 space-y-2 overflow-y-auto rounded-md border border-line p-2 text-sm">
        {view.items.map((m) => (
          <li key={m.id} className="flex items-start justify-between gap-2">
            <span className="min-w-0 break-words whitespace-pre-line">
              <span className="text-xs font-semibold text-muted">
                {m.senderRole === 'vendor' ? 'Shop' : 'Customer'} · {formatDateTime(m.createdAt)}
              </span>
              <br />
              {m.hidden ? <em className="text-muted">Hidden</em> : m.body}
            </span>
            {!m.hidden && (
              <Button
                size="sm"
                variant="ghost"
                disabled={actionReason.trim().length < 3}
                onClick={() =>
                  run(async () => {
                    await moderationApi.hideMessage(m.id, actionReason.trim());
                    await reload();
                  })
                }
              >
                Hide
              </Button>
            )}
          </li>
        ))}
      </ol>
      <TextAreaField
        label="Reason for an action (required)"
        rows={2}
        maxLength={500}
        value={actionReason}
        onChange={(e) => setActionReason(e.target.value)}
      />
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
      <Button
        size="sm"
        variant={locked ? 'secondary' : 'danger'}
        loading={state.busy}
        disabled={actionReason.trim().length < 3}
        onClick={() =>
          run(async () => {
            await (locked ? moderationApi.unlock : moderationApi.lock)(id, actionReason.trim());
            await reload();
          })
        }
      >
        {locked ? 'Reopen conversation' : 'Lock conversation'}
      </Button>
    </div>
  );
}

/**
 * `/vendor/moderation`: only for staff granted the moderator capability (by an operator,
 * from the command line). Every action is audited on the server.
 */
export default function ModerationPage() {
  const access = useResource((signal) => moderationApi.access({ signal }), 'moderation-access');
  const [status, setStatus] = useState('open');
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState(null);
  const [dismissing, run] = useAction(() => setVersion((v) => v + 1));
  const allowed = access.status === 'success' && access.data?.moderator;
  const reports = useResource(
    (signal) => (allowed ? moderationApi.reports({ status, page }, { signal }) : null),
    ['moderation-reports', allowed, status, page, version],
  );

  if (access.status === 'error') {
    return (
      <div>
        <WorkspaceHeader title="Moderation" />
        <div className="mt-6">
          <EmptyState title="Moderation is not available" icon={ShieldCheck}>
            Your account does not have the moderator capability. An operator grants it from the
            server command line.
          </EmptyState>
        </div>
      </div>
    );
  }

  return (
    <div>
      <WorkspaceHeader
        title="Moderation"
        description="Reported reviews and conversations. Every view and action is recorded."
      />
      <div className="mt-4 w-48">
        <SelectField
          label="Show"
          options={[
            { value: 'open', label: 'Open reports' },
            { value: 'actioned', label: 'Actioned' },
            { value: 'dismissed', label: 'Dismissed' },
            { value: 'all', label: 'All' },
          ]}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
        />
      </div>
      <div className="mt-3">
        {reports.status === 'error' ? (
          <LoadError error={reports.error} onRetry={reports.reload} what="reports" />
        ) : !reports.data ? (
          <p className="text-sm text-muted" role="status">
            Loading…
          </p>
        ) : reports.data.items.length === 0 ? (
          <EmptyState title="No reports" compact icon={ShieldCheck}>
            Nothing is waiting for moderation.
          </EmptyState>
        ) : (
          <>
            <ul className="divide-y divide-line border-y border-line">
              {reports.data.items.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                  <div className="min-w-0 text-sm">
                    <p className="font-semibold">
                      {SUBJECTS[r.subjectType]} · {reasonLabel(r) ?? r.reason}
                    </p>
                    <p className="text-xs text-muted">
                      Reported by a {r.reporterRole === 'vendor' ? 'staff member' : 'customer'} ·{' '}
                      {formatDateTime(r.createdAt)} · {r.status}
                    </p>
                    {r.note && (
                      <p className="mt-0.5 text-xs break-words text-ink-soft">“{r.note}”</p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <Button size="sm" variant="secondary" onClick={() => setSelected(r)}>
                      Review case
                    </Button>
                    {r.status === 'open' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={dismissing.busy}
                        onClick={() => run(() => moderationApi.dismiss(r.id, ''))}
                      >
                        Dismiss
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            {dismissing.error && <FormMessage>{dismissing.error.message}</FormMessage>}
            <Pagination
              pagination={reports.data.pagination}
              onPageChange={setPage}
              label="reports"
            />
          </>
        )}
      </div>
      <Dialog
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected ? `${SUBJECTS[selected.subjectType]} report` : ''}
        size="lg"
      >
        {selected &&
          (selected.subjectType === 'review' ? (
            <ReviewCase id={selected.subject} onChanged={() => setVersion((v) => v + 1)} />
          ) : (
            <ConversationCase id={selected.conversation ?? selected.subject} />
          ))}
      </Dialog>
    </div>
  );
}
