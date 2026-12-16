import {
  ArrowDown,
  ArrowLeft,
  Flag,
  Lock,
  MessageCircle,
  RotateCw,
  Search,
  SendHorizontal,
} from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import AccountHeader from '../account/AccountHeader.jsx';
import { formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { useAuth } from '../auth/AuthContext.js';
import {
  MESSAGE_REPORT_REASONS,
  messagingApi,
  newClientId,
  notifyMessagesChanged,
} from './messaging.api.js';
import { useMessageStream } from './useMessaging.js';

const KIND_LABELS = {
  equipment: 'Equipment inquiry',
  package: 'Package inquiry',
  rental: 'Rental',
};
const NEAR_BOTTOM_PX = 96;

/** Where the conversation's context lives, for this portal. */
function contextLink(context, portal) {
  if (context.kind === 'equipment' && context.slug) return `/equipment/${context.slug}`;
  if (context.kind === 'package' && context.slug) return `/packages/${context.slug}`;
  if (context.kind === 'rental') {
    if (portal === 'vendor' && context.id) return `/vendor/reservations/${context.id}`;
    if (portal === 'customer' && context.reference)
      return `/account/reservations/${context.reference}`;
  }
  return null;
}

const base = (portal) => (portal === 'vendor' ? '/vendor/messages' : '/account/messages');

// ---- conversation list -----------------------------------------------------------------

function ConversationList({ portal, selectedId, filters, setFilters, list }) {
  const items = list.data?.items ?? [];
  return (
    <div className="flex min-h-0 flex-col">
      <div className="space-y-2 border-b border-line p-3">
        {portal === 'vendor' && (
          <label className="flex items-center gap-2 rounded-md border border-line bg-surface px-2.5">
            <Search aria-hidden="true" className="size-4 text-muted" />
            <span className="sr-only">Search conversations</span>
            <input
              type="search"
              value={filters.q}
              maxLength={80}
              placeholder="Customer or listing"
              onChange={(e) => setFilters({ ...filters, q: e.target.value })}
              className="min-h-9 w-full bg-transparent text-sm outline-none"
            />
          </label>
        )}
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="inline-flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={filters.unread}
              onChange={(e) => setFilters({ ...filters, unread: e.target.checked })}
            />
            Unread only
          </label>
          {portal === 'vendor' && (
            <select
              aria-label="Conversation type"
              value={filters.kind}
              onChange={(e) => setFilters({ ...filters, kind: e.target.value })}
              className="min-h-8 rounded-md border border-line bg-surface px-2 text-sm"
            >
              <option value="">All types</option>
              <option value="equipment">Equipment inquiries</option>
              <option value="package">Package inquiries</option>
              <option value="rental">Rentals</option>
            </select>
          )}
        </div>
      </div>
      {list.status === 'error' ? (
        <div className="p-3">
          <LoadError error={list.error} onRetry={list.reload} what="conversations" />
        </div>
      ) : list.status === 'loading' && !list.data ? (
        <p className="p-4 text-sm text-muted" role="status">
          Loading conversations…
        </p>
      ) : items.length === 0 ? (
        <div className="p-3">
          <EmptyState title="No conversations" compact icon={MessageCircle}>
            {portal === 'vendor'
              ? 'Customer questions about listings and rentals appear here.'
              : 'Ask the shop a question from any equipment, package or rental page.'}
          </EmptyState>
        </div>
      ) : (
        <ul className="min-h-0 flex-1 overflow-y-auto" aria-label="Conversations">
          {items.map((c) => (
            <li key={c.id}>
              <Link
                to={`${base(portal)}/$conversationId`}
                params={{ conversationId: c.id }}
                aria-current={c.id === selectedId ? 'page' : undefined}
                className={`block border-b border-line px-3 py-2.5 hover:bg-hover ${
                  c.id === selectedId ? 'bg-selected' : ''
                }`}
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span
                    className={`truncate text-sm ${c.unread ? 'font-semibold text-ink' : 'text-ink'}`}
                  >
                    {portal === 'vendor' ? c.customer?.name : c.context.label}
                  </span>
                  <span className="shrink-0 text-xs text-muted">{formatTime(c.lastMessageAt)}</span>
                </span>
                <span className="mt-0.5 block truncate text-xs text-muted">
                  {KIND_LABELS[c.context.kind]}
                  {portal === 'vendor' && ` · ${c.context.label}`}
                  {c.status === 'locked' && ' · closed'}
                </span>
                <span className="mt-0.5 flex items-center justify-between gap-2">
                  <span className="truncate text-[0.8125rem] text-ink-soft">
                    {c.lastSenderRole === (portal === 'vendor' ? 'vendor' : 'customer')
                      ? 'You: '
                      : ''}
                    {c.preview}
                  </span>
                  {c.unread > 0 && (
                    <span
                      className="shrink-0 rounded-xs bg-brand px-1.5 text-[11px] leading-5 font-semibold text-on-brand tabular-nums"
                      aria-label={`${c.unread} unread`}
                    >
                      {c.unread}
                    </span>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ---- thread -----------------------------------------------------------------------------------

function mergeMessages(current, incoming) {
  const bySeq = new Map(current.map((m) => [m.seq, m]));
  for (const m of incoming) bySeq.set(m.seq, m);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function ReportConversationDialog({ open, onClose, api, conversationId, message }) {
  const [reason, setReason] = useState('harassment');
  const [note, setNote] = useState('');
  const [state, setState] = useState({ busy: false, error: null, done: false });
  const close = () => {
    setState({ busy: false, error: null, done: false });
    onClose();
  };
  async function submit(event) {
    event.preventDefault();
    setState({ busy: true, error: null, done: false });
    try {
      await api.report(conversationId, {
        reason,
        note: note.trim(),
        ...(message && { message: message.id }),
      });
      setState({ busy: false, error: null, done: true });
    } catch (error) {
      setState({ busy: false, error, done: false });
    }
  }
  return (
    <Dialog
      open={open}
      onClose={close}
      title={message ? 'Report this message' : 'Report this conversation'}
      size="sm"
    >
      {state.done ? (
        <div className="space-y-4">
          <FormMessage tone="success">Thank you. A moderator will review it.</FormMessage>
          <Button onClick={close}>Close</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-ink-soft">
            A moderator can read this conversation only because it was reported. Every access is
            recorded.
          </p>
          <SelectField
            label="Reason"
            options={Object.entries(MESSAGE_REPORT_REASONS).map(([value, label]) => ({
              value,
              label,
            }))}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <TextAreaField
            label="Details (optional)"
            rows={3}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          {state.error && <FormMessage>{state.error.message}</FormMessage>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" loading={state.busy} loadingLabel="Sending…">
              Send report
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function Bubble({ message, portal, otherLastReadSeq, onRetry, onReport }) {
  const mine = message.mine;
  return (
    <li className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <div
        className={`max-w-[85%] sm:max-w-[70%] ${mine ? 'items-end' : 'items-start'} flex flex-col`}
      >
        <div
          className={`rounded-lg px-3 py-2 text-[0.9375rem] leading-relaxed break-words whitespace-pre-line ${
            message.hidden
              ? 'border border-dashed border-line-strong text-muted italic'
              : mine
                ? 'bg-ink text-on-primary'
                : 'border border-line bg-surface text-ink'
          } ${message.pending === 'failed' ? 'opacity-70' : ''}`}
        >
          {message.hidden ? 'This message was removed by a moderator.' : message.body}
        </div>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[0.6875rem] text-muted">
          {!mine && <span>{message.senderName}</span>}
          {message.pending === 'sending' ? (
            <span role="status">Sending…</span>
          ) : message.pending === 'failed' ? (
            <>
              <span className="text-danger-ink" role="alert">
                Not sent
              </span>
              <button
                type="button"
                onClick={() => onRetry(message)}
                className="inline-flex min-h-6 items-center gap-1 font-medium text-ink underline underline-offset-2"
              >
                <RotateCw aria-hidden="true" className="size-3" />
                Retry
              </button>
            </>
          ) : (
            <time dateTime={message.createdAt} title={formatDateTime(message.createdAt)}>
              {formatTime(message.createdAt)}
            </time>
          )}
          {mine && !message.pending && message.seq <= otherLastReadSeq && <span>· Seen</span>}
          {!mine && !message.hidden && portal && (
            <button
              type="button"
              onClick={() => onReport(message)}
              className="inline-flex min-h-6 items-center gap-0.5 hover:text-ink"
              aria-label="Report this message"
            >
              <Flag aria-hidden="true" className="size-3" />
            </button>
          )}
        </p>
      </div>
    </li>
  );
}

/**
 * One conversation. Messages are held by sequence number (deduplicated), older pages are
 * prepended without moving what the reader is looking at, and the view follows new
 * messages only while the reader is already at the bottom.
 */
function Thread({ portal, conversationId, liveTick, onChanged }) {
  const api = useMemo(() => messagingApi(portal), [portal]);
  const [conversation, setConversation] = useState(null);
  const [messages, setMessages] = useState([]);
  const [pending, setPending] = useState([]);
  const [state, setState] = useState({ status: 'loading', error: null, hasMore: false });
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [draft, setDraft] = useState('');
  const [showJump, setShowJump] = useState(false);
  const [reporting, setReporting] = useState(null);
  const scroller = useRef(null);
  const anchor = useRef(null); // scroll restoration after prepending
  const stick = useRef(true); // follow new messages only when already at the bottom
  const lastSeq = messages.at(-1)?.seq ?? 0;
  const lastSeqRef = useRef(0);
  useLayoutEffect(() => {
    lastSeqRef.current = lastSeq;
  }, [lastSeq]);

  const atBottom = () => {
    const el = scroller.current;
    return !el || el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
  };

  // Initial page.
  useEffect(() => {
    const controller = new AbortController();
    api
      .messages(conversationId, { limit: 30 }, { signal: controller.signal })
      .then((res) => {
        setConversation(res.conversation);
        setMessages(res.items);
        setState({ status: 'ready', error: null, hasMore: res.hasMore });
        stick.current = true;
      })
      .catch((error) => {
        if (!controller.signal.aborted) setState({ status: 'error', error, hasMore: false });
      });
    return () => controller.abort();
  }, [api, conversationId]);

  // Catch up after a live hint or a reconnect: everything after the last seq we hold.
  const catchUp = useCallback(async () => {
    try {
      let after = lastSeqRef.current;
      for (let i = 0; i < 5; i += 1) {
        const res = await api.messages(conversationId, { after, limit: 100 });
        setConversation(res.conversation);
        if (res.items.length) {
          if (!atBottom()) setShowJump(true);
          else stick.current = true;
          setMessages((current) => mergeMessages(current, res.items));
          after = res.items.at(-1).seq;
        }
        if (!res.hasMore) break;
      }
    } catch {
      // The next hint or reconnect tries again.
    }
  }, [api, conversationId]);

  useEffect(() => {
    if (liveTick > 0 && state.status === 'ready') catchUp();
  }, [liveTick, catchUp, state.status]);

  // Keep the view where the reader is.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (anchor.current) {
      el.scrollTop = el.scrollHeight - anchor.current.height + anchor.current.top;
      anchor.current = null;
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, pending]);

  // Mark as read while the thread is on screen and the reader is at the bottom.
  const theirLast = useMemo(() => messages.filter((m) => !m.mine).at(-1)?.seq ?? 0, [messages]);
  useEffect(() => {
    if (!conversation || theirLast <= (conversation.lastReadSeq ?? 0)) return undefined;
    const timer = setTimeout(() => {
      if (document.visibilityState === 'hidden' || !atBottom()) return;
      api
        .read(conversationId, theirLast)
        .then((res) => {
          setConversation(res.conversation);
          notifyMessagesChanged();
          onChanged();
        })
        .catch(() => {});
    }, 400);
    return () => clearTimeout(timer);
  }, [api, conversation, conversationId, theirLast, onChanged]);

  async function loadOlder() {
    const el = scroller.current;
    setLoadingOlder(true);
    try {
      const res = await api.messages(conversationId, { before: messages[0]?.seq, limit: 30 });
      if (el) anchor.current = { height: el.scrollHeight, top: el.scrollTop };
      stick.current = false;
      setMessages((current) => mergeMessages(current, res.items));
      setState((s) => ({ ...s, hasMore: res.hasMore }));
    } catch (error) {
      setState((s) => ({ ...s, error }));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function deliver(item) {
    setPending((list) =>
      list.map((p) => (p.clientId === item.clientId ? { ...p, pending: 'sending' } : p)),
    );
    try {
      const res = await api.send(conversationId, { body: item.body, clientId: item.clientId });
      setPending((list) => list.filter((p) => p.clientId !== item.clientId));
      setConversation(res.conversation);
      stick.current = true;
      setMessages((current) => mergeMessages(current, [res.message]));
      onChanged();
    } catch (error) {
      setPending((list) =>
        list.map((p) => (p.clientId === item.clientId ? { ...p, pending: 'failed', error } : p)),
      );
    }
  }

  function submit(event) {
    event?.preventDefault();
    const body = draft.trim();
    if (!body || conversation?.status === 'locked') return;
    const item = {
      id: `pending-${Date.now()}`,
      clientId: newClientId(),
      body,
      mine: true,
      pending: 'sending',
      seq: Number.MAX_SAFE_INTEGER,
    };
    setDraft('');
    stick.current = true;
    setPending((list) => [...list, item]);
    deliver(item);
  }

  if (state.status === 'error') {
    return (
      <div className="p-4">
        <LoadError error={state.error} what="this conversation" />
      </div>
    );
  }
  if (state.status === 'loading' || !conversation) {
    return (
      <p className="p-4 text-sm text-muted" role="status">
        Loading conversation…
      </p>
    );
  }

  const link = contextLink(conversation.context, portal);
  const locked = conversation.status === 'locked';
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <Link
            to={base(portal)}
            className="mb-1 inline-flex items-center gap-1 text-xs text-muted hover:text-ink md:hidden"
          >
            <ArrowLeft aria-hidden="true" className="size-3.5" />
            All conversations
          </Link>
          <h2 className="truncate text-base font-semibold text-ink">
            {portal === 'vendor' ? conversation.customer?.name : 'Rental team'}
          </h2>
          <p className="truncate text-xs text-muted">
            {KIND_LABELS[conversation.context.kind]}:{' '}
            {link ? (
              <Link to={link} className="underline underline-offset-2 hover:text-ink">
                {conversation.context.label}
              </Link>
            ) : (
              conversation.context.label
            )}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          icon={Flag}
          onClick={() => setReporting({ message: null })}
        >
          Report
        </Button>
      </header>

      <div
        ref={scroller}
        onScroll={() => {
          if (atBottom()) setShowJump(false);
        }}
        className="relative min-h-0 flex-1 overflow-y-auto px-4 py-3"
        tabIndex={0}
        aria-label="Messages"
      >
        {state.hasMore && (
          <div className="mb-3 text-center">
            <Button variant="secondary" size="sm" onClick={loadOlder} loading={loadingOlder}>
              Load earlier messages
            </Button>
          </div>
        )}
        <ol className="space-y-3" aria-live="polite" aria-relevant="additions">
          {[...messages, ...pending].map((m) => (
            <Bubble
              key={m.id}
              message={m}
              portal={portal}
              otherLastReadSeq={conversation.otherLastReadSeq ?? 0}
              onRetry={deliver}
              onReport={(message) => setReporting({ message })}
            />
          ))}
        </ol>
      </div>
      {showJump && (
        <div className="relative">
          <button
            type="button"
            onClick={() => {
              const el = scroller.current;
              if (el) el.scrollTop = el.scrollHeight;
              setShowJump(false);
            }}
            className="absolute -top-11 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-full bg-ink px-3 py-1.5 text-xs font-medium text-on-primary shadow"
          >
            <ArrowDown aria-hidden="true" className="size-3.5" />
            New messages
          </button>
        </div>
      )}

      {locked ? (
        <p
          className="flex items-center gap-2 border-t border-line px-4 py-3 text-sm text-ink-soft"
          role="status"
        >
          <Lock aria-hidden="true" className="size-4" />
          This conversation was closed by a moderator. New messages cannot be sent.
        </p>
      ) : (
        <form
          onSubmit={submit}
          className="flex items-end gap-2 border-t border-line p-3 [[data-workspace=customer]_&]:bg-canvas/40"
        >
          <label className="min-w-0 flex-1">
            <span className="sr-only">Message</span>
            <textarea
              value={draft}
              maxLength={2000}
              rows={2}
              placeholder="Write a message… (Enter to send, Shift+Enter for a new line)"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              className="block max-h-40 min-h-11 w-full resize-y rounded-md border border-line bg-surface px-3 py-2 text-[0.9375rem] focus:outline-2 focus:outline-focus [[data-workspace=customer]_&]:rounded-2xl [[data-workspace=customer]_&]:px-4 [[data-workspace=customer]_&]:py-2.5"
            />
          </label>
          <Button
            type="submit"
            icon={SendHorizontal}
            disabled={!draft.trim()}
            aria-label="Send message"
          >
            <span className="max-sm:sr-only">Send</span>
          </Button>
        </form>
      )}
      <ReportConversationDialog
        open={Boolean(reporting)}
        onClose={() => setReporting(null)}
        api={api}
        conversationId={conversationId}
        message={reporting?.message}
      />
    </div>
  );
}

// ---- page ---------------------------------------------------------------------------------------

/**
 * Messages inbox for customers (`/account/messages`) and shop staff (`/vendor/messages`).
 * Human conversations only — Flo AI chats live elsewhere and are never mixed in here.
 */
export default function MessagesPage({ portal }) {
  const { user } = useAuth();
  const params = useParams({ strict: false });
  const selectedId = params.conversationId ?? null;
  const queryClient = useQueryClient();
  const api = useMemo(() => messagingApi(portal), [portal]);
  const [filters, setFilters] = useState({ unread: false, kind: '', q: '' });
  const [query, setQuery] = useState(filters);
  const [liveTick, setLiveTick] = useState(0);

  // Debounce typing in the search box.
  useEffect(() => {
    const timer = setTimeout(() => setQuery(filters), 300);
    return () => clearTimeout(timer);
  }, [filters]);

  const listKey = ['conversations', portal, user?.id, query.unread, query.kind, query.q];
  const list = useResource(
    (signal) =>
      api.list(
        {
          limit: 30,
          ...(query.unread && { unread: 'true' }),
          ...(query.kind && { kind: query.kind }),
          ...(query.q.trim() && { q: query.q.trim() }),
        },
        { signal },
      ),
    listKey,
  );
  const refreshList = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['resource', 'conversations', portal] }),
    [queryClient, portal],
  );

  const mode = useMessageStream(portal, {
    onEvent: (type, data) => {
      refreshList();
      notifyMessagesChanged();
      if (data?.conversation === selectedId) setLiveTick((n) => n + 1);
    },
    onResync: () => {
      refreshList();
      notifyMessagesChanged();
      setLiveTick((n) => n + 1);
    },
  });

  const pollingNote =
    mode === 'polling' ? ' Live updates are unavailable; refreshing every 20 seconds.' : '';
  return (
    <div className={portal === 'vendor' ? '' : 'pb-4'}>
      {portal === 'vendor' ? (
        <WorkspaceHeader
          title="Messages"
          description={`Customer questions about listings and rentals. Replies are sent as the shop.${pollingNote}`}
        />
      ) : (
        <AccountHeader
          overline="Account"
          title="Messages"
          description={`Your conversations with the rental team. They are private to you and the shop (not end-to-end encrypted).${pollingNote}`}
        />
      )}
      <div className="mt-5" />
      {/* Customer workspace: the conversation workspace is one defined surface (list | thread). */}
      <div className="grid h-[min(72vh,44rem)] min-h-[26rem] overflow-hidden rounded-lg border border-line bg-canvas md:grid-cols-[18rem_minmax(0,1fr)] [[data-workspace=customer]_&]:rounded-2xl [[data-workspace=customer]_&]:bg-surface [[data-workspace=customer]_&]:shadow-card">
        <div
          className={`min-h-0 border-line md:flex md:flex-col md:border-r [[data-workspace=customer]_&]:bg-canvas/50 ${selectedId ? 'max-md:hidden' : 'flex flex-col'}`}
        >
          <ConversationList
            portal={portal}
            selectedId={selectedId}
            filters={filters}
            setFilters={setFilters}
            list={list}
          />
        </div>
        <div className={`min-h-0 flex-col ${selectedId ? 'flex' : 'max-md:hidden md:flex'}`}>
          {selectedId ? (
            <Thread
              key={`${user?.id}:${selectedId}`}
              portal={portal}
              conversationId={selectedId}
              liveTick={liveTick}
              onChanged={refreshList}
            />
          ) : (
            <div className="m-auto max-w-xs p-6 text-center">
              <span
                aria-hidden="true"
                className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-sf-tint text-forest"
              >
                <MessageCircle strokeWidth={1.5} className="size-6" />
              </span>
              <p className="font-display text-base font-semibold text-ink">Select a conversation</p>
              <p className="mt-1 text-sm text-muted">
                Choose a conversation on the left to read it and reply to the rental team.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
