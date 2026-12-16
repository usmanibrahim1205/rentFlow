import {
  ArrowRight,
  ArrowUp,
  CircleAlert,
  History,
  Plus,
  RotateCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmDialog from '../../components/ui/ConfirmDialog.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import { linkTo, useUrlSearchParams } from '../../lib/routing.js';
import { useResource } from '../../lib/useResource.js';
import AssistantAvatar from '../assistant/AssistantAvatar.jsx';
import {
  canRetry,
  friendlyError,
  useOutgoingMessage,
} from '../assistant/chat/useOutgoingMessage.js';
import BusinessBlocks from './BusinessBlocks.jsx';
import VendorActionCard from './VendorActionCard.jsx';
import { BUSINESS_KEYS, businessAiApi } from './businessAi.api.js';
import { groupByDate, safeLink } from './format.js';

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
        size="md"
        state={vendorMascotState(message, liveStatuses)}
        className="mt-0.5 hidden sm:inline-flex"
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
      <AssistantAvatar size="md" state="thinking" />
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
    el?.focus();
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
        className="max-h-44 min-h-10 flex-1 resize-none bg-transparent py-2 text-[0.9375rem] leading-6 text-ink placeholder:text-muted focus:outline-none disabled:cursor-not-allowed"
      />
      <button
        type="submit"
        disabled={disabled || busy || !text.trim()}
        aria-label="Send"
        className="flex size-10 shrink-0 items-center justify-center rounded-full bg-forest text-ivory transition-colors hover:bg-brand-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-forest disabled:bg-sunken disabled:text-muted motion-reduce:transition-none"
      >
        <ArrowUp aria-hidden="true" className="size-4.5" />
      </button>
    </form>
  );
}

// ---- page ------------------------------------------------------------------------------------------------

export default function BusinessAssistantPage() {
  const queryClient = useQueryClient();
  const [params, setParams] = useUrlSearchParams();
  const activeId = params.get('c');
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [draft, setDraft] = useState(null);
  const scroller = useRef(null);

  const status = useResource((signal) => businessAiApi.status({ signal }), BUSINESS_KEYS.status);
  const list = useResource(
    (signal) => businessAiApi.list({ q: q || undefined, limit: 50 }, { signal }),
    BUSINESS_KEYS.list(q),
  );
  const conversation = useResource(
    (signal) => (activeId ? businessAiApi.get(activeId, { signal }) : null),
    BUSINESS_KEYS.conversation(activeId),
  );

  const enabled = status.data?.status?.enabled !== false;
  const maxChars = status.data?.status?.maxMessageChars ?? 2000;
  const messages = activeId ? (conversation.data?.messages ?? []) : [];

  const refreshList = () =>
    queryClient.invalidateQueries({ queryKey: ['resource', 'business-ai', 'conversations'] });

  const outgoing = useOutgoingMessage(async (text) => {
    let id = activeId;
    if (!id) {
      const created = await businessAiApi.create({});
      id = created.conversation.id;
      queryClient.setQueryData(['resource', ...BUSINESS_KEYS.conversation(id)], {
        conversation: created.conversation,
        messages: [],
      });
      setParams({ c: id }, { replace: true });
    }
    const res = await businessAiApi.send(id, { text });
    queryClient.setQueryData(['resource', ...BUSINESS_KEYS.conversation(id)], (prev) => ({
      conversation: res.conversation,
      messages: [...(prev?.messages ?? []), ...res.messages],
    }));
    // The server's copy is the truth (a load started before the answer may be older).
    queryClient.invalidateQueries({ queryKey: ['resource', ...BUSINESS_KEYS.conversation(id)] });
    refreshList();
  });

  // A different conversation: forget anything on its way.
  const { reset } = outgoing;
  useEffect(() => {
    if (!outgoing.pending) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // Keep the newest message in view.
  useEffect(() => {
    const el = scroller.current;
    if (el)
      el.scrollTo({
        top: el.scrollHeight,
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
  }, [messages.length, outgoing.pending, outgoing.failure]);

  const select = (id) => {
    setParams(id ? { c: id } : {});
    setHistoryOpen(false);
  };
  const busy = Boolean(outgoing.pending);
  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const title = activeId ? conversation.data?.conversation?.title : null;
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
    <div className="-mx-4 -mb-12 flex h-[calc(100dvh-4rem)] min-h-[32rem] bg-sf-canvas sm:-mx-6 lg:-mx-8">
      <aside
        aria-label="Flo for Business conversations"
        className="hidden w-72 shrink-0 border-r border-line bg-sf-canvas lg:block"
      >
        {history}
      </aside>

      <section
        aria-labelledby="flo-business-title"
        className="flex min-w-0 flex-1 flex-col bg-ivory"
      >
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface/80 px-4 sm:px-6">
          <div className="lg:hidden">
            <IconButton
              icon={History}
              label="Conversation history"
              onClick={() => setHistoryOpen(true)}
            />
          </div>
          <AssistantAvatar size="sm" state={busy ? 'thinking' : 'idle'} />
          <div className="min-w-0 flex-1">
            <h1
              id="flo-business-title"
              className="font-display text-[0.9375rem] leading-5 font-semibold text-ink"
            >
              Flo for Business
            </h1>
            <p className="truncate text-xs text-muted">
              {title ?? 'Answers from your RentFlow records'}
            </p>
          </div>
          {activeId && (
            <Button
              variant="secondary"
              size="sm"
              icon={Plus}
              onClick={() => select(null)}
              className="!rounded-full"
            >
              <span className="hidden sm:inline">New conversation</span>
              <span className="sm:hidden">New</span>
            </Button>
          )}
        </header>

        <div ref={scroller} className="scrollbar-subtle relative min-h-0 flex-1 overflow-y-auto">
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
              <div className="flex flex-col items-start pt-[min(10vh,4rem)]">
                <AssistantAvatar size="xl" state="welcome" />
                <h2 className="mt-5 font-display text-2xl font-semibold tracking-tight text-ink">
                  What would you like to know?
                </h2>
                <p className="mt-1.5 max-w-xl text-[0.9375rem] leading-6 text-ink-soft">
                  Ask about revenue, payments, rentals, equipment, customers or reviews. Figures
                  come straight from your records. Flo can also prepare changes such as approvals,
                  preparation, prices and payments; nothing changes until you confirm the card.
                </p>
                <ul className="mt-6 grid w-full gap-2 sm:grid-cols-2">
                  {SUGGESTIONS.map((s) => (
                    <li key={s}>
                      <button
                        type="button"
                        disabled={!enabled || busy}
                        onClick={() => outgoing.submit(s)}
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
                    onFollowUp={outgoing.submit}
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

        <div className="shrink-0 px-4 pt-2 pb-4 sm:px-6">
          <div className="mx-auto max-w-3xl">
            <Composer
              onSend={outgoing.submit}
              disabled={!enabled}
              busy={busy}
              maxChars={maxChars}
              draft={draft}
            />
            <p className="mt-2 px-4 text-center text-[0.6875rem] text-muted">
              Changes happen only when you confirm a card. Check important figures on the analytics
              and reservation pages.
            </p>
          </div>
        </div>
      </section>

      <Dialog
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        title="Conversations"
        placement="right"
        size="sm"
      >
        <div className="-mx-4 -my-2 h-[70dvh]">{history}</div>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleting)}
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
  );
}
