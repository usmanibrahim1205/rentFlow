import {
  ArrowRight,
  ArrowUp,
  CircleAlert,
  History,
  Maximize2,
  Minus,
  Plus,
  RotateCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useLocation, useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmDialog from '../../components/ui/ConfirmDialog.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import { linkTo } from '../../lib/routing.js';
import { useResource } from '../../lib/useResource.js';
import AssistantAvatar from '../assistant/AssistantAvatar.jsx';
import { useVisualViewport } from '../../lib/useVisualViewport.js';
import {
  canRetry,
  friendlyError,
  useOutgoingMessage,
} from '../assistant/chat/useOutgoingMessage.js';
import BusinessBlocks from './BusinessBlocks.jsx';
import VendorActionCard from './VendorActionCard.jsx';
import { BUSINESS_KEYS, businessAiApi } from './businessAi.api.js';
import { groupByDate, safeLink } from './format.js';
import { isBusinessWorkspace, resolveVendorPageContext } from './vendorPageContext.js';
import { useVendorFloSelection } from './vendorFloSelection.js';

/**
 * Flo for Business (Batch AI-2): the vendor portal's business assistant. Answers come from
 * RentFlow's own records through read-only tools; figures, charts and tables are built and
 * verified on the server. Conversations belong to the signed-in staff member.
 */

// Each suggestion SENDS a real question (not a canned answer).
const SUGGESTIONS = [
  'How is my business performing this month?',
  'What needs my attention today?',
  'Which equipment generates the most revenue?',
  'Show my outstanding payments.',
  'What rentals are scheduled for tomorrow?',
  'Compare this month with last month.',
];

const THINKING = ['Reading your records…', 'Working out the figures…', 'Checking the numbers…'];

function useDebounced(value, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// ---- history -------------------------------------------------------------------------------------

function HistoryPanel({ activeId, onSelect, onNew, onDelete, search, setSearch, list }) {
  const groups = useMemo(() => groupByDate(list.data?.items ?? []), [list.data]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-3 px-3 pt-4 pb-3">
        <Button variant="primary" icon={Plus} onClick={onNew} className="w-full !rounded-full">
          New conversation
        </Button>
        <label className="relative block">
          <span className="sr-only">Search conversations</span>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search conversations"
            maxLength={80}
            className="h-9 w-full rounded-full border border-line bg-surface pr-3 pl-9 text-sm text-ink placeholder:text-muted focus-visible:border-forest focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-forest/30"
          />
        </label>
      </div>
      <nav
        aria-label="Conversation history"
        className="scrollbar-subtle min-h-0 flex-1 overflow-y-auto px-2 pb-4"
      >
        {list.status === 'loading' && (
          <div className="space-y-2 px-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-4/5" />
          </div>
        )}
        {list.status === 'error' && (
          <LoadError error={list.error} onRetry={list.reload} what="your conversations" />
        )}
        {list.status === 'success' && groups.length === 0 && (
          <p className="px-3 py-2 text-sm text-muted">
            {search
              ? 'No conversations match your search.'
              : 'Your conversations will appear here.'}
          </p>
        )}
        {groups.map((g) => (
          <div key={g.label} className="mb-3">
            <h3 className="px-3 pb-1 text-[0.6875rem] font-semibold tracking-wide text-muted uppercase">
              {g.label}
            </h3>
            <ul>
              {g.items.map((c) => {
                const active = c.id === activeId;
                return (
                  <li key={c.id} className="group relative">
                    <button
                      type="button"
                      onClick={() => onSelect(c.id)}
                      aria-current={active ? 'page' : undefined}
                      className={`block w-full truncate rounded-full py-2 pr-9 pl-3 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-forest motion-reduce:transition-none ${active ? 'bg-sf-lime-soft font-medium text-forest' : 'text-ink-soft hover:bg-sf-hover'}`}
                    >
                      {c.title}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(c)}
                      aria-label={`Delete conversation “${c.title}”`}
                      className="absolute top-1/2 right-1.5 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-muted opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-surface hover:text-danger-ink focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-forest [@media(hover:none)]:opacity-100"
                    >
                      <Trash2 aria-hidden="true" className="size-3.5" />
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
    </div>
  );
}

// ---- messages -----------------------------------------------------------------------------------

function MessageText({ text }) {
  const paragraphs = String(text ?? '').split(/\n{2,}/);
  return (
    <div className="space-y-2 text-[0.9375rem] leading-7 text-ink">
      {paragraphs.map((p, i) => {
        const lines = p.split('\n');
        if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
          return (
            <ul key={i} className="list-disc space-y-1 pl-5 marker:text-sage">
              {lines.map((l, j) => (
                <li key={j}>{l.replace(/^\s*[-•]\s+/, '')}</li>
              ))}
            </ul>
          );
        }
        return (
          <p key={i} className="whitespace-pre-line">
            {p}
          </p>
        );
      })}
    </div>
  );
}

/**
 * Flo's pose for a vendor answer, from the answer's real state only: errors, then the
 * strongest action-card state (executing → processing, executed → success), then
 * figures or cards being explained.
 */
function vendorMascotState(message, liveStatuses) {
  if (message.status === 'error') return 'error';
  const actions = message.structured?.actions ?? [];
  const statuses = new Map(actions.filter(Boolean).map((action) => [action.id, action.status]));
  for (const [id, status] of liveStatuses) statuses.set(id, status);
  const values = new Set(statuses.values());
  if (values.has('executing')) return 'processing';
  if (values.has('failed') || values.has('stale')) return 'error';
  if (values.has('executed')) return 'success';
  if (actions.length > 0 || message.structured?.blocks?.length > 0) return 'explaining';
  return 'idle';
}

/** The period an answer's figures cover: the answer's own "stamp". */
function PeriodStamp({ context }) {
  const period = context?.period;
  if (!period?.label) return null;
  return (
    <p className="mb-2 inline-flex flex-wrap items-center gap-x-1.5 rounded-full bg-sf-tint px-3 py-1 text-xs font-medium text-forest">
      <span>{period.label}</span>
      {context.comparedWith?.label && (
        <span className="font-normal text-ink-soft">vs {context.comparedWith.label}</span>
      )}
    </p>
  );
}

function AssistantAnswer({ message, last, onFollowUp, onRefine, busy }) {
  const [liveStatuses, setLiveStatuses] = useState(() => new Map());
  const onActionStatus = useCallback((id, status) => {
    setLiveStatuses((current) => {
      if (current.get(id) === status) return current;
      const next = new Map(current);
      if (status === undefined) next.delete(id);
      else next.set(id, status);
      return next;
    });
  }, []);
  const s = message.structured ?? {};
  const blockLinks = new Set(
    (s.blocks ?? [])
      .flatMap((b) => [...(b.links ?? []), ...(b.rows ?? []).map((r) => r.link)])
      .filter(Boolean)
      .map((l) => l.to),
  );
  const links = (s.links ?? []).map(safeLink).filter((l) => l && !blockLinks.has(l.to));
  return (
    <li className="rf-chat-msg flex gap-3">
      <AssistantAvatar
        variant="business"
        size="md"
        state={vendorMascotState(message, liveStatuses)}
        className="mt-0.5 hidden @md:inline-flex"
      />
      <div className="min-w-0 flex-1">
        <PeriodStamp context={s.context} />
        <MessageText text={message.text} />
        {message.status === 'degraded' && (
          <p className="mt-2 text-xs text-muted">
            Flo could not verify a written summary, so only the checked figures are shown.
          </p>
        )}
        <BusinessBlocks blocks={s.blocks} />
        {s.actions?.length > 0 && (
          <div className="mt-3 space-y-3">
            {s.actions
              .filter((a) => a && a.preview)
              .map((a) => (
                <VendorActionCard
                  key={a.id}
                  action={a}
                  onRefine={onRefine}
                  busy={busy}
                  onActionStatus={onActionStatus}
                />
              ))}
          </div>
        )}
        {s.limitations?.length > 0 && (
          <ul className="mt-3 space-y-1 border-l-2 border-sage pl-3 text-sm text-ink-soft">
            {s.limitations.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
        )}
        {links.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {links.map((l) => (
              <Link
                key={l.to}
                {...linkTo(l.to)}
                className="inline-flex h-9 items-center gap-1.5 rounded-full border border-forest/25 bg-surface px-4 text-sm font-medium text-forest hover:border-forest hover:bg-sf-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
              >
                {l.label}
                <ArrowRight aria-hidden="true" className="size-3.5" />
              </Link>
            ))}
          </div>
        )}
        {last && s.followUps?.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2" aria-label="Suggested follow-up questions">
            {s.followUps.map((f) => (
              <button
                key={f}
                type="button"
                disabled={busy}
                onClick={() => onFollowUp(f)}
                className="rounded-full bg-sf-lime-soft px-3.5 py-1.5 text-left text-sm text-forest transition-colors hover:bg-sf-lime focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest disabled:opacity-50 motion-reduce:transition-none"
              >
                {f}
              </button>
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

function UserMessage({ text, failure, onRetry, onDismiss }) {
  return (
    <li className="rf-chat-msg flex flex-col items-end">
      <p className="max-w-[85%] rounded-3xl rounded-br-lg bg-forest px-4 py-2.5 text-[0.9375rem] leading-6 whitespace-pre-line text-ivory">
        {text}
      </p>
      {failure && (
        <div
          role="alert"
          className="mt-2 flex max-w-[85%] items-start gap-2 text-sm text-danger-ink"
        >
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <div>
            <p>{friendlyError(failure.error)}</p>
            <div className="mt-1.5 flex gap-2">
              {canRetry(failure.error) && (
                <Button
                  variant="secondary"
                  size="sm"
                  icon={RotateCw}
                  onClick={onRetry}
                  className="!rounded-full"
                >
                  Try again
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                icon={X}
                onClick={onDismiss}
                className="!rounded-full"
              >
                Dismiss
              </Button>
            </div>
          </div>
        </div>
      )}
    </li>
  );
}

function Thinking({ startedAt }) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 2500);
    return () => clearInterval(t);
  }, [startedAt]);
  const label = THINKING[Math.min(tick, THINKING.length - 1)];
  return (
    <li className="rf-chat-msg flex items-center gap-3">
      <AssistantAvatar variant="business" size="md" state="thinking" />
      <span className="inline-flex h-10 items-center gap-2.5 rounded-full border border-line bg-surface px-4 text-sm text-muted">
        <span className="rf-typing inline-flex gap-1" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        {label}
      </span>
    </li>
  );
}

// ---- composer ----------------------------------------------------------------------------------------

function Composer({ onSend, disabled, busy, maxChars, draft }) {
  const [text, setText] = useState('');
  const ref = useRef(null);
  // "Refine" on an action card: start a message the vendor completes.
  const [seenDraft, setSeenDraft] = useState(draft);
  if (draft !== seenDraft) {
    setSeenDraft(draft);
    if (draft) setText(draft.text);
  }
  useEffect(() => {
    if (!draft) return;
    const el = ref.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(draft.text.length, draft.text.length);
  }, [draft]);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 176)}px`;
  }, [text]);
  const send = () => {
    if (busy || disabled || !text.trim()) return;
    if (onSend(text)) setText('');
  };
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      className="flex items-end gap-2 rounded-[1.75rem] border border-line bg-surface p-1.5 pl-4 shadow-[0_1px_2px_rgb(21_61_43/0.06),0_8px_24px_-12px_rgb(21_61_43/0.18)] focus-within:border-forest/60"
    >
      <label htmlFor="business-composer" className="sr-only">
        Ask Flo about your business
      </label>
      <textarea
        id="business-composer"
        ref={ref}
        rows={1}
        value={text}
        maxLength={maxChars}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            send();
          }
        }}
        placeholder={
          disabled
            ? 'Flo for Business is not available right now'
            : 'Ask about revenue, rentals, equipment or customers…'
        }
        className="max-h-44 min-h-10 min-w-0 flex-1 resize-none bg-transparent py-2 text-[0.9375rem] leading-6 text-ink placeholder:text-muted focus:outline-none disabled:cursor-not-allowed max-sm:max-h-[min(8rem,25dvh)]"
      />
      <button
        type="submit"
        disabled={disabled || busy || !text.trim()}
        aria-label="Send"
        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-forest text-ivory transition-colors hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest disabled:bg-sunken disabled:text-muted motion-reduce:transition-none max-sm:size-11"
      >
        <ArrowUp aria-hidden="true" className="size-4.5" />
      </button>
    </form>
  );
}

// ---- page ------------------------------------------------------------------------------------------------

export default function BusinessAssistantPage() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { pathname, searchStr } = useLocation();
  const full = isBusinessWorkspace(pathname);
  const { open, setOpen, selection, clear } = useVendorFloSelection();
  const visible = full || open;
  const page = resolveVendorPageContext(pathname, searchStr, selection);
  const [contextEnabled, setContextEnabled] = useState(true);
  const urlId = full ? new URLSearchParams(searchStr).get('c') : null;
  const [activeId, setActiveId] = useState(urlId);
  const [seenUrlId, setSeenUrlId] = useState(urlId);
  if (urlId !== seenUrlId) {
    setSeenUrlId(urlId);
    if (urlId) setActiveId(urlId);
  }
  const activate = (id, { replace = false } = {}) => {
    setActiveId(id);
    if (isBusinessWorkspace(router.latestLocation.pathname)) {
      router.navigate({ to: '/vendor/flo', search: id ? { c: id } : {}, replace });
    }
  };
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [draft, setDraft] = useState(null);
  const [composerVersion, setComposerVersion] = useState(0);
  const panel = useRef(null);
  useVisualViewport(panel, open && !full, '(max-width: 1023px)');
  const scroller = useRef(null);
  const followEnd = useRef(true);
  const launcher = useRef(null);
  const heading = useRef(null);

  useEffect(() => {
    if (open && !full) heading.current?.focus({ preventScroll: true });
  }, [open, full]);

  useEffect(() => {
    if (full && activeId && !urlId) {
      router.navigate({ to: '/vendor/flo', search: { c: activeId }, replace: true });
    }
  }, [activeId, full, router, urlId]);

  const hide = (close = false) => {
    if (close) clear();
    setOpen(false);
    setHistoryOpen(false);
    requestAnimationFrame(() => launcher.current?.focus({ preventScroll: true }));
  };

  const status = useResource((signal) => businessAiApi.status({ signal }), BUSINESS_KEYS.status, {
    enabled: visible,
  });
  const list = useResource(
    (signal) => businessAiApi.list({ q: q || undefined, limit: 50 }, { signal }),
    BUSINESS_KEYS.list(q),
    { enabled: full || (open && historyOpen) },
  );
  const conversation = useResource(
    (signal) => (activeId ? businessAiApi.get(activeId, { signal }) : null),
    BUSINESS_KEYS.conversation(activeId),
    { enabled: Boolean(activeId) },
  );

  const enabled = status.data?.status?.enabled !== false;
  // Pages can deploy before the API. Earlier API builds reject extra message fields.
  const contextAvailable = page && status.data?.status?.supportsPageContext === true;
  const contextLoading = page && status.status === 'loading';
  const pageContext = contextAvailable && contextEnabled ? page.context : undefined;
  const maxChars = status.data?.status?.maxMessageChars ?? 2000;
  const messages =
    conversation.data?.conversation?.id === activeId ? (conversation.data.messages ?? []) : [];

  const refreshList = () =>
    queryClient.invalidateQueries({ queryKey: ['resource', 'business-ai', 'conversations'] });

  const outgoing = useOutgoingMessage(async (text, request) => {
    let id = request.id;
    if (!id) {
      const created = await businessAiApi.create({});
      id = created.conversation.id;
      request.id = id;
      queryClient.setQueryData(['resource', ...BUSINESS_KEYS.conversation(id)], {
        conversation: created.conversation,
        messages: [],
      });
      activate(id, { replace: true });
    }
    const res = await businessAiApi.send(id, {
      text,
      ...(request.pageContext && { pageContext: request.pageContext }),
    });
    const queryKey = ['resource', ...BUSINESS_KEYS.conversation(id)];
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, (previous) => ({
      conversation: res.conversation,
      messages: [
        ...new Map(
          [...(previous?.messages ?? []), ...res.messages].map((message) => [message.id, message]),
        ).values(),
      ],
    }));
    queryClient.invalidateQueries({ queryKey });
    refreshList();
  });

  const submit = (text) => outgoing.submit(text, { id: activeId, pageContext });

  // Keep the newest message in view.
  useEffect(() => {
    const el = scroller.current;
    if (visible && el?.scrollTo)
      el.scrollTo({
        top: el.scrollHeight,
        behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
          ? 'auto'
          : 'smooth',
      });
  }, [messages.length, outgoing.pending, outgoing.failure, visible, full]);

  useEffect(() => {
    const el = scroller.current;
    if (!visible || !el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      if (followEnd.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible]);

  const select = (id) => {
    if (outgoing.pending) return;
    outgoing.reset();
    setDraft(null);
    setComposerVersion((version) => version + 1);
    activate(id);
    setHistoryOpen(false);
  };
  const busy = Boolean(outgoing.pending);
  const suggestions =
    contextAvailable && contextEnabled && page.suggestions ? page.suggestions : SUGGESTIONS;
  const Heading = full ? 'h1' : 'h2';
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const title =
    conversation.data?.conversation?.id === activeId ? conversation.data.conversation.title : null;
  const empty = messages.length === 0 && !outgoing.pending && !outgoing.failure;

  const history = (
    <HistoryPanel
      activeId={activeId}
      onSelect={select}
      onNew={() => select(null)}
      onDelete={setDeleting}
      search={search}
      setSearch={setSearch}
      list={list}
    />
  );

  return (
    <>
      {!visible && (
        <button
          ref={launcher}
          type="button"
          aria-label="Open Flo for Business"
          aria-controls="flo-business-panel"
          aria-expanded={false}
          data-flo-mini
          onClick={() => setOpen(true)}
          className="fixed right-[max(1rem,env(safe-area-inset-right))] bottom-[max(1rem,env(safe-area-inset-bottom))] z-30 inline-flex size-14 items-center justify-center rounded-full bg-forest shadow-lg hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest"
        >
          <AssistantAvatar variant="business" size="lg" className="!rounded-full" />
        </button>
      )}
      <div
        id="flo-business-panel"
        ref={panel}
        hidden={!visible}
        data-vendor-chat={full ? 'flo' : undefined}
        data-flo-mini={full ? undefined : open ? 'open' : 'closed'}
        className={
          full
            ? 'flex bg-sf-canvas max-lg:min-h-0 max-lg:flex-1 lg:-mx-8 lg:-mb-12 lg:h-[calc(100dvh-4rem)] lg:min-h-[32rem]'
            : open
              ? 'fixed inset-x-0 bottom-[max(0px,calc(100dvh-var(--rf-vv-h,100dvh)-var(--rf-vv-top,0px)))] z-40 flex overflow-hidden border border-line bg-sf-canvas shadow-xl max-sm:h-[var(--rf-vv-h,100dvh)] sm:inset-x-auto sm:right-5 sm:bottom-[max(1.25rem,calc(100dvh-var(--rf-vv-h,100dvh)-var(--rf-vv-top,0px)))] sm:h-[min(42rem,calc(var(--rf-vv-h,100dvh)-4rem))] sm:w-[min(29rem,calc(100vw-2.5rem))] sm:max-h-[calc(100dvh-6rem)] sm:rounded-2xl'
              : 'hidden'
        }
      >
        {full && (
          <aside
            aria-label="Flo for Business conversations"
            className="hidden w-72 shrink-0 border-r border-line bg-sf-canvas lg:block"
          >
            {history}
          </aside>
        )}

        <section
          aria-labelledby="flo-business-title"
          onKeyDown={(event) => {
            if (!full && event.key === 'Escape' && !event.defaultPrevented) hide();
          }}
          className="@container flex min-w-0 flex-1 flex-col bg-ivory font-sans"
        >
          <header
            className={`flex h-14 shrink-0 items-center border-b border-line bg-surface/80 ${
              full ? 'gap-3 px-4 sm:px-6' : 'gap-2 px-3'
            }`}
          >
            <div className={full ? 'lg:hidden' : ''}>
              <IconButton
                icon={History}
                label="Conversation history"
                size={full ? 'md' : 'sm'}
                onClick={() => setHistoryOpen(true)}
              />
            </div>
            <AssistantAvatar
              variant="business"
              size="sm"
              state={busy ? 'thinking' : outgoing.failure ? 'error' : 'idle'}
            />
            <div className="min-w-0 flex-1">
              <Heading
                ref={heading}
                tabIndex={-1}
                id="flo-business-title"
                className="font-display text-[0.9375rem] leading-5 font-semibold text-ink"
              >
                Flo for Business
              </Heading>
              <p className="truncate text-xs text-muted">
                {title ?? 'Answers from your RentFlow records'}
              </p>
            </div>
            {full && activeId && (
              <Button
                variant="secondary"
                size="sm"
                icon={Plus}
                onClick={() => select(null)}
                disabled={busy}
                className="!rounded-full"
              >
                <span className="hidden sm:inline">New conversation</span>
                <span className="sm:hidden">New</span>
              </Button>
            )}
            {!full && (
              <div className="flex shrink-0 items-center">
                <IconButton
                  icon={Plus}
                  label="New chat"
                  size="sm"
                  onClick={() => select(null)}
                  disabled={busy}
                />
                <IconButton
                  icon={Maximize2}
                  size="sm"
                  label="Expand Flo for Business"
                  onClick={() => {
                    router.navigate({ to: '/vendor/flo', search: activeId ? { c: activeId } : {} });
                    setOpen(false);
                  }}
                />
                <IconButton
                  icon={Minus}
                  label="Minimize Flo for Business"
                  size="sm"
                  onClick={() => hide()}
                />
                <IconButton
                  icon={X}
                  label="Close Flo for Business"
                  size="sm"
                  onClick={() => hide(true)}
                />
              </div>
            )}
          </header>

          <div
            ref={scroller}
            className="scrollbar-subtle relative min-h-0 flex-1 overflow-y-auto overscroll-contain"
            onScroll={(event) => {
              const el = event.currentTarget;
              followEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
            }}
          >
            <div className="mx-auto w-full max-w-3xl px-4 py-6 sm:px-6">
              {!enabled && (
                <p
                  role="status"
                  className="mb-4 rounded-2xl border border-line bg-surface px-4 py-3 text-sm text-ink-soft"
                >
                  Flo for Business is not enabled. Every other page of the vendor portal works as
                  usual.
                </p>
              )}
              {activeId && conversation.status === 'error' && (
                <LoadError
                  error={conversation.error}
                  onRetry={conversation.reload}
                  what="this conversation"
                />
              )}
              {activeId && conversation.status === 'loading' && (
                <div className="space-y-3">
                  <Skeleton className="ml-auto h-10 w-2/5 rounded-3xl" />
                  <Skeleton className="h-24 w-full rounded-2xl" />
                </div>
              )}
              {empty && (!activeId || conversation.status === 'success') && (
                <div
                  className={
                    full
                      ? 'flex flex-col items-start pt-[min(10vh,4rem)]'
                      : 'flex flex-col items-start'
                  }
                >
                  <AssistantAvatar
                    variant="business"
                    size="xl"
                    state="welcome"
                    className={`rounded-none! bg-transparent! ${
                      full ? 'size-28! sm:size-32!' : 'size-24! self-center'
                    }`}
                  />
                  <h2 className="mt-5 font-display text-2xl font-semibold tracking-tight text-ink">
                    What would you like to know?
                  </h2>
                  <p className="mt-1.5 max-w-xl text-[0.9375rem] leading-6 text-ink-soft">
                    {full
                      ? 'Ask about revenue, payments, rentals, equipment, customers or reviews. Figures come straight from your records. Flo can also prepare changes such as approvals, preparation, prices and payments.'
                      : 'Ask about this page or your business.'}
                  </p>
                  <ul className="mt-5 grid w-full gap-2 @lg:grid-cols-2">
                    {(full ? suggestions : suggestions.slice(0, 3)).map((s) => (
                      <li key={s}>
                        <button
                          type="button"
                          disabled={!enabled || busy || Boolean(contextLoading)}
                          onClick={() => submit(s)}
                          className="flex w-full items-center justify-between gap-3 rounded-full border border-line bg-surface px-4 py-2.5 text-left text-sm text-ink transition-colors hover:border-forest/40 hover:bg-sf-tint focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest disabled:opacity-50 motion-reduce:transition-none"
                        >
                          {s}
                          <ArrowRight aria-hidden="true" className="size-4 shrink-0 text-forest" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <ol aria-label="Conversation" aria-live="polite" className="space-y-6">
                {messages.map((m) =>
                  m.role === 'user' ? (
                    <UserMessage key={m.id} text={m.text} />
                  ) : (
                    <AssistantAnswer
                      key={m.id}
                      message={m}
                      last={m === lastAssistant && !busy}
                      onFollowUp={submit}
                      onRefine={(text) => setDraft({ text, at: Date.now() })}
                      busy={busy}
                    />
                  ),
                )}
                {outgoing.pending && <UserMessage text={outgoing.pending.text} />}
                {outgoing.failure && (
                  <UserMessage
                    text={outgoing.failure.text}
                    failure={outgoing.failure}
                    onRetry={outgoing.retry}
                    onDismiss={outgoing.dismissFailure}
                  />
                )}
                {outgoing.pending && <Thinking startedAt={outgoing.pending.startedAt} />}
              </ol>
              <p className="sr-only" role="status">
                {busy ? 'Flo is preparing an answer.' : ''}
              </p>
            </div>
          </div>

          <div className="shrink-0 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] sm:px-6">
            <div className="mx-auto max-w-3xl">
              {contextAvailable && (
                <div className="mb-2 flex items-center gap-2 text-xs text-forest">
                  <span
                    className="truncate rounded-full bg-sf-lime-soft px-2.5 py-1"
                    aria-live="polite"
                  >
                    {contextEnabled ? `Context · ${page.label}` : 'Page context off'}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 rounded-full border border-line bg-surface px-2.5 py-1 hover:bg-sf-tint focus-visible:outline-2 focus-visible:outline-forest max-sm:min-h-9"
                    onClick={() => setContextEnabled((enabled) => !enabled)}
                  >
                    {contextEnabled ? 'Clear context' : 'Use this page'}
                  </button>
                </div>
              )}
              <Composer
                key={composerVersion}
                onSend={submit}
                disabled={!enabled}
                busy={busy || Boolean(contextLoading)}
                maxChars={maxChars}
                draft={draft}
              />
              {full && (
                <p className="mt-2 px-1 text-center text-[0.6875rem] text-muted sm:px-4">
                  Changes happen only when you confirm a card. Check important figures on the
                  analytics and reservation pages.
                </p>
              )}
            </div>
          </div>
        </section>

        <Dialog
          open={visible && historyOpen}
          onClose={() => setHistoryOpen(false)}
          title="Conversations"
          placement="right"
          size="sm"
        >
          <div className="-mx-4 -my-2 h-[70dvh]">{history}</div>
        </Dialog>

        <ConfirmDialog
          open={visible && Boolean(deleting)}
          onClose={() => setDeleting(null)}
          title="Delete this conversation?"
          confirmLabel="Delete conversation"
          busyLabel="Deleting…"
          tone="danger"
          onConfirm={async () => {
            await businessAiApi.remove(deleting.id);
            queryClient.removeQueries({
              queryKey: ['resource', ...BUSINESS_KEYS.conversation(deleting.id)],
            });
            if (deleting.id === activeId) select(null);
            refreshList();
          }}
        >
          “{deleting?.title}” and its answers will be removed from your history. This cannot be
          undone.
        </ConfirmDialog>
      </div>
    </>
  );
}
