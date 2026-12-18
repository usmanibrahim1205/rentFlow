import {
  ArrowDown,
  ArrowLeft,
  CheckCheck,
  Flag,
  Lock,
  MessageCircle,
  RotateCw,
  Search,
  SendHorizontal,
  SlidersHorizontal,
} from 'lucide-react';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocation, useMatches, useNavigate } from '@tanstack/react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import { formatDateTime, formatDay, formatTime, toLocalInput } from '../../lib/time.js';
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
  support: 'General support',
};
const NEAR_BOTTOM_PX = 96;
const chatDay = (date) => toLocalInput(new Date(date)).slice(0, 10);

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

function ConversationList({ portal, selectedId, filters, setFilters, list, polling }) {
  const items = list.data?.items ?? [];
  const [today] = useState(() => chatDay(Date.now()));
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 space-y-2 border-b border-line bg-surface px-4 py-3">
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-forest">Conversations</h2>
          <button
            type="button"
            aria-pressed={filters.unread}
            onClick={() => setFilters({ ...filters, unread: !filters.unread })}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs font-semibold text-forest ring-1 ring-line hover:bg-sf-tint aria-pressed:bg-sf-sidebar"
          >
            <SlidersHorizontal aria-hidden="true" className="size-3.5" />
            Unread only
          </button>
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
              <option value="support">General support</option>
            </select>
          )}
        </div>
        {polling && <p className="text-xs text-muted">Refreshes every 20 seconds</p>}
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
            {filters.unread
              ? 'You’re caught up.'
              : portal === 'vendor'
                ? 'Customer questions about listings and rentals appear here.'
                : 'Message the shop from a listing or rental, or start a chat from Contact Us.'}
          </EmptyState>
        </div>
      ) : (
        <ul
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
          aria-label="Conversations"
        >
          {items.map((c) => (
            <li key={c.id}>
              <Link
                to={`${base(portal)}/$conversationId`}
                params={{ conversationId: c.id }}
                resetScroll={false}
                aria-current={c.id === selectedId ? 'page' : undefined}
                className={`my-0.5 block rounded-xl px-3 py-3 hover:bg-sf-tint ${
                  c.id === selectedId ? 'bg-sf-sidebar ring-1 ring-inset ring-sage' : ''
                }`}
              >
                <span className="flex items-baseline justify-between gap-2">
                  <span
                    className={`min-w-0 text-sm leading-snug text-forest ${c.unread ? 'font-bold' : 'font-semibold'}`}
                  >
                    {portal === 'vendor'
                      ? c.customer?.name
                      : c.context.kind === 'support'
                        ? 'RentFlow Support'
                        : c.context.label}
                  </span>
                  {c.lastSeq > 0 && c.lastMessageAt && (
                    <time
                      dateTime={c.lastMessageAt}
                      title={formatDateTime(c.lastMessageAt)}
                      className="shrink-0 text-xs text-muted"
                    >
                      {chatDay(c.lastMessageAt) === today
                        ? formatTime(c.lastMessageAt)
                        : formatDay(c.lastMessageAt)}
                    </time>
                  )}
                </span>
                <span className="mt-0.5 block truncate text-xs text-muted">
                  {portal === 'vendor' ? c.context.label : KIND_LABELS[c.context.kind]}
                  {c.status === 'locked' && ' · closed'}
                </span>
                <span className="mt-0.5 flex items-center justify-between gap-2">
                  <span
                    className={`truncate text-[0.8125rem] ${c.unread ? 'font-medium text-ink' : 'text-muted'}`}
                  >
                    {c.lastSenderRole === (portal === 'vendor' ? 'vendor' : 'customer')
                      ? 'You: '
                      : ''}
                    {c.preview || (c.lastSeq === 0 ? 'Start the conversation' : '')}
                  </span>
                  {c.unread > 0 && (
                    <span
                      className="min-w-5 shrink-0 rounded-full bg-forest px-1.5 text-center text-[11px] leading-5 font-semibold text-ivory tabular-nums"
                      aria-label={`${c.unread} unread`}
                    >
                      {c.unread > 99 ? '99+' : c.unread}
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
          className={`rounded-2xl px-3.5 py-2.5 text-[0.9375rem] leading-relaxed wrap-anywhere whitespace-pre-wrap ${
            message.hidden
              ? 'border border-dashed border-line-strong text-muted italic'
              : mine
                ? 'rounded-br-sm bg-forest text-ivory'
                : 'rounded-bl-sm border border-line bg-surface text-ink'
          } ${message.pending === 'failed' ? 'opacity-70' : ''}`}
        >
          {message.hidden ? 'This message was removed by a moderator.' : message.body}
        </div>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 px-1 text-xs text-muted">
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
          {mine && !message.pending && message.seq <= otherLastReadSeq && (
            <span className="inline-flex items-center gap-1 text-forest">
              <CheckCheck aria-hidden="true" className="size-3.5" /> Seen
            </span>
          )}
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
  const [nearBottom, setNearBottom] = useState(true);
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

  // Keep the latest message in view when the keyboard changes the history height.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [state.status]);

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
  }, [api, conversation, conversationId, theirLast, onChanged, nearBottom]);

  async function loadOlder() {
    const el = scroller.current;
    setLoadingOlder(true);
    try {
      const res = await api.messages(conversationId, { before: messages[0]?.seq, limit: 30 });
      if (el) anchor.current = { height: el.scrollHeight, top: el.scrollTop };
      stick.current = false;
      setMessages((current) => mergeMessages(current, res.items));
      setState((s) => ({ ...s, error: null, hasMore: res.hasMore }));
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
      notifyMessagesChanged();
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
    const clientId = newClientId();
    const item = {
      id: clientId,
      clientId,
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

  const back = (
    <Link
      to={base(portal)}
      resetScroll={false}
      aria-label="All conversations"
      className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-sf-sidebar text-forest hover:bg-sf-tint md:hidden"
    >
      <ArrowLeft aria-hidden="true" className="size-5" />
    </Link>
  );
  if (state.status !== 'ready' || !conversation) {
    return (
      <div className="p-4">
        {back}
        {state.status === 'error' ? (
          <LoadError error={state.error} what="this conversation" />
        ) : (
          <p className="mt-2 text-sm text-muted" role="status">
            Loading conversation…
          </p>
        )}
      </div>
    );
  }

  const link = contextLink(conversation.context, portal);
  const locked = conversation.status === 'locked';
  const support = conversation.context.kind === 'support';
  const reference = link ? (
    <Link
      to={link}
      className="underline decoration-sage underline-offset-2 hover:decoration-current"
    >
      {conversation.context.label}
    </Link>
  ) : (
    conversation.context.label
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-line bg-surface px-4 py-3 sm:px-6">
        {back}
        <div className="min-w-0 flex-1">
          <h2 className="text-base leading-snug font-semibold text-forest">
            {portal === 'vendor'
              ? conversation.customer?.name
              : support
                ? 'RentFlow Support'
                : reference}
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            {portal === 'vendor' ? reference : KIND_LABELS[conversation.context.kind]}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          icon={Flag}
          onClick={() => setReporting({ message: null })}
          className="shrink-0"
          aria-label="Report conversation"
        >
          <span className="max-sm:sr-only">Report</span>
        </Button>
      </header>

      <div
        ref={scroller}
        onScroll={() => {
          const bottom = atBottom();
          stick.current = bottom;
          setNearBottom(bottom);
          if (bottom) setShowJump(false);
        }}
        className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#F5F7F2] px-4 py-4 [overflow-anchor:none] sm:px-6"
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
        {state.error && <LoadError error={state.error} what="earlier messages" />}
        {messages.length === 0 && pending.length === 0 && (
          <p className="py-6 text-center text-sm text-muted">
            Send a message to start the conversation.
          </p>
        )}
        <ol className="space-y-3" aria-live="polite" aria-relevant="additions">
          {[
            ...messages,
            ...pending.filter((p) => !messages.some((m) => m.clientId === p.clientId)),
          ].map((m, index) => {
            const previous = messages[index - 1]?.createdAt;
            const day = m.createdAt ? chatDay(m.createdAt) : null;
            return (
              <Fragment key={m.id}>
                {day && (!previous || chatDay(previous) !== day) && (
                  <li className="text-center">
                    <time
                      dateTime={day}
                      className="inline-block rounded-full bg-sf-sidebar px-3 py-1 text-xs font-medium text-forest"
                    >
                      {formatDay(m.createdAt)}
                    </time>
                  </li>
                )}
                <Bubble
                  message={m}
                  portal={portal}
                  otherLastReadSeq={conversation.otherLastReadSeq ?? 0}
                  onRetry={deliver}
                  onReport={(message) => setReporting({ message })}
                />
              </Fragment>
            );
          })}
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
            className="absolute -top-12 left-1/2 inline-flex min-h-9 -translate-x-1/2 items-center gap-1 rounded-full bg-forest px-4 text-xs font-medium text-ivory shadow"
          >
            <ArrowDown aria-hidden="true" className="size-3.5" />
            New messages
          </button>
        </div>
      )}

      {locked ? (
        <p
          className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] text-sm text-ink-soft"
          role="status"
        >
          <Lock aria-hidden="true" className="size-4" />
          This conversation was closed by a moderator. New messages cannot be sent.
        </p>
      ) : (
        <form
          onSubmit={submit}
          className="flex shrink-0 items-end gap-2 border-t border-line bg-surface px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6"
        >
          <label className="min-w-0 flex-1">
            <span className="sr-only">Message</span>
            <textarea
              value={draft}
              maxLength={2000}
              rows={1}
              enterKeyHint="send"
              placeholder="Write a message…"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  submit();
                }
              }}
              className="block max-h-32 min-h-11 w-full resize-none rounded-2xl border border-line bg-canvas px-4 py-2.5 text-base field-sizing-content focus:outline-2 focus:outline-focus"
            />
          </label>
          <Button
            type="submit"
            icon={SendHorizontal}
            disabled={!draft.trim()}
            aria-label="Send message"
            className="min-h-11 rounded-full bg-forest px-4 text-ivory hover:bg-pine"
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

function OpenSupportConversation({ api, onOpened }) {
  const navigate = useNavigate();
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    api
      .start({ context: { kind: 'support' } }, { signal: controller.signal })
      .then(({ conversation }) => {
        if (controller.signal.aborted) return;
        onOpened();
        navigate({
          to: '/account/messages/$conversationId',
          params: { conversationId: conversation.id },
          search: {},
          replace: true,
        });
      })
      .catch((failure) => {
        if (!controller.signal.aborted) setError(failure);
      });
    return () => controller.abort();
  }, [api, attempt, navigate, onOpened]);

  return (
    <div className="mx-auto w-full max-w-md p-4">
      {error ? (
        <LoadError
          error={error}
          what="the support chat"
          onRetry={() => {
            setError(null);
            setAttempt((value) => value + 1);
          }}
        />
      ) : (
        <p role="status" className="text-sm text-muted">
          Opening support chat…
        </p>
      )}
      <Link
        to="/account/messages"
        replace
        className="mt-3 inline-block text-sm text-forest underline"
      >
        All conversations
      </Link>
    </div>
  );
}

/**
 * Messages inbox for customers (`/account/messages`) and shop staff (`/vendor/messages`).
 * Human conversations only — Flo AI chats live elsewhere and are never mixed in here.
 */
export default function MessagesPage({ portal }) {
  const { user } = useAuth();
  const selectedId = useMatches({ select: (matches) => matches.at(-1)?.params.conversationId });
  const startSupport = useLocation({ select: (location) => location.search.start === 'support' });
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

  if (portal === 'customer' && !selectedId && startSupport) {
    return <OpenSupportConversation key={user?.id} api={api} onOpened={refreshList} />;
  }

  return (
    <div className={portal === 'vendor' ? '' : 'flex min-h-0 flex-1 flex-col'}>
      {portal === 'vendor' && (
        <WorkspaceHeader
          title="Messages"
          description="Customer questions and support conversations. Replies are sent as the shop."
        />
      )}
      <div
        className={`grid overflow-hidden bg-surface md:grid-cols-[minmax(17rem,28%)_minmax(0,1fr)] ${
          portal === 'vendor'
            ? 'mt-5 h-[min(72vh,44rem)] min-h-[26rem] rounded-lg border border-line'
            : 'min-h-0 flex-1'
        }`}
      >
        <div
          className={`min-h-0 min-w-0 border-line md:flex md:flex-col md:border-r ${selectedId ? 'max-md:hidden' : 'flex flex-col'}`}
        >
          <ConversationList
            portal={portal}
            selectedId={selectedId}
            filters={filters}
            setFilters={setFilters}
            list={list}
            polling={mode === 'polling'}
          />
        </div>
        <div
          className={`min-h-0 min-w-0 flex-col bg-[#F5F7F2] ${selectedId ? 'flex' : 'max-md:hidden md:flex'}`}
        >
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
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
