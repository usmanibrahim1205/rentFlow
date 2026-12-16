import {
  ArrowUp,
  Columns2,
  History,
  LifeBuoy,
  PackagePlus,
  PartyPopper,
  Plus,
  Replace,
  Search,
  CalendarPlus,
  Trash2,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '../auth/AuthContext.js';
import { useLocation, useNavigate } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmDialog from '../../components/ui/ConfirmDialog.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { useResource } from '../../lib/useResource.js';
import { aiApi } from './assistant.api.js';
import AssistantAvatar from './AssistantAvatar.jsx';
import { AssistantMessage, HandoffNotice, ThinkingRow, UserBubble } from './MessageParts.jsx';
import { pausedUntil, useLiveSupport } from './chat/useLiveSupport.js';
import { useAssistantChat } from './chat/AssistantChatContext.js';
import {
  conversationActivated,
  conversationDeleted,
  isConversationDeleted,
  isConversationGone,
  retireSupersededCards,
} from './chat/conversationLifecycle.js';
import { canRetry, friendlyError, useOutgoingMessage } from './chat/useOutgoingMessage.js';

// Starter prompts only PREFILL the composer (the customer reviews and sends).
// Each maps to an existing assistant capability; nothing here is AI output.
const STARTERS = [
  {
    icon: Search,
    label: 'Help me choose equipment',
    prompt: 'Help me choose a camera for a wedding. My budget is about 8000 per day.',
  },
  {
    icon: PackagePlus,
    label: 'Build a rental package',
    prompt: 'Build a package for filming a two-person interview.',
    context: { intent: 'package' },
  },
  {
    icon: PartyPopper,
    label: 'Plan an event',
    prompt: 'Help me plan the equipment for my event: ',
    context: { intent: 'event' },
  },
  {
    icon: Columns2,
    label: 'Compare equipment',
    prompt: 'Compare two cameras for interview work and tell me the trade-offs.',
    context: { intent: 'compare' },
  },
  {
    icon: Replace,
    label: 'Find alternatives',
    prompt: 'Find alternatives to the lighting I wanted — it is booked for my dates.',
    context: { intent: 'alternatives' },
  },
  {
    icon: CalendarPlus,
    label: 'Request a rental',
    prompt: 'I want to rent ',
  },
  {
    icon: LifeBuoy,
    label: 'Get help with my rental',
    prompt: 'What is the status of my reservations?',
    context: { intent: 'rental' },
  },
];

const CONTEXT_LABELS = {
  package: 'package builder',
  event: 'event planner',
  missing_essentials: 'your rental cart',
  compare: 'equipment comparison',
  alternatives: 'alternatives',
  rental: 'your reservation',
  support: 'support',
  concierge: 'recommendations',
};

function describeContext(context) {
  if (!context) return null;
  const parts = [];
  if (context.intent) parts.push(CONTEXT_LABELS[context.intent] ?? context.intent);
  if (context.equipment?.length)
    parts.push(`${context.equipment.length} item${context.equipment.length === 1 ? '' : 's'}`);
  if (context.selection?.items?.length)
    parts.push(`${context.selection.items.length} cart item(s)`);
  if (context.selection?.startAt) parts.push('rental dates');
  if (context.reference) parts.push(context.reference);
  return parts.join(' · ');
}

/** Conversation list (desktop sidebar and phone drawer share it). */
function ConversationList({ conversations, activeId, onOpen, onDelete, onNew }) {
  return (
    <div className="space-y-3">
      <Button icon={Plus} className="w-full rounded-full" onClick={onNew}>
        New conversation
      </Button>
      <h2 className="px-1 pt-1 text-[0.6875rem] font-bold tracking-[0.14em] text-muted uppercase">
        Recent
      </h2>
      {conversations.status === 'error' ? (
        <LoadError
          error={conversations.error}
          onRetry={conversations.reload}
          what="conversations"
        />
      ) : !conversations.data ? (
        <div aria-busy="true" className="space-y-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-4/5" />
        </div>
      ) : conversations.data.length === 0 ? (
        <p className="text-sm text-muted">No conversations yet.</p>
      ) : (
        <ul className="space-y-0.5" aria-label="Conversations">
          {conversations.data.map((c) => {
            const active = c.id === activeId;
            return (
              <li key={c.id} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onOpen(c.id)}
                  aria-current={active ? 'true' : undefined}
                  title={c.title}
                  className={`min-h-9 min-w-0 flex-1 truncate rounded-md px-3 text-left text-sm transition-colors ${
                    active
                      ? 'bg-sf-lime-soft font-semibold text-forest'
                      : 'text-ink-soft hover:bg-sf-hover hover:text-ink'
                  }`}
                >
                  {c.title}
                </button>
                <IconButton
                  icon={Trash2}
                  size="sm"
                  label={`Delete conversation ${c.title}`}
                  onClick={() => onDelete(c)}
                />
              </li>
            );
          })}
        </ul>
      )}
      <p className="text-xs text-muted">
        Deleting removes the conversation from RentFlow. It does not delete records the AI provider
        may keep under its own terms.
      </p>
    </div>
  );
}

/**
 * Dedicated AI assistant workspace (Phase 9C). Conversations are private to
 * the customer; the assistant only reads catalogue data and the customer's
 * own records and never reserves, cancels, extends or pays for anything.
 * Answers arrive complete (no simulated streaming); the page only scrolls to
 * a new answer when the reader is already at the bottom.
 */
export default function AssistantPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const incoming = location.state?.assistant ?? null;
  const { user } = useAuth();
  const uid = user?.id ?? 'anon';
  const queryClient = useQueryClient();
  const chat = useAssistantChat();
  // The floating chat's "Open full view" hands over its conversation; otherwise the page
  // continues the mini chat's current one. Never a deleted conversation.
  const [activeId, setActiveId] = useState(() => {
    const id = incoming?.conversationId ?? chat?.conversationId ?? null;
    return id && !isConversationDeleted(id) ? id : null;
  });
  const [draft, setDraft] = useState(incoming?.prompt ?? '');
  const [context, setContext] = useState(incoming?.context ?? null);
  const [thread, setThread] = useState({ id: null, messages: [] });
  const [listVersion, setListVersion] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const endRef = useRef(null);
  const composerRef = useRef(null);
  const scroller = useRef(null);
  const atBottom = useRef(true);
  const [unseen, setUnseen] = useState(false);

  const status = useResource(
    (signal) => aiApi.status({ signal }).then((r) => r.status),
    'ai-status',
  );
  // Keys carry the account: cached data can never be shown to another account.
  const conversations = useResource(
    (signal) => aiApi.list({ limit: 30 }, { signal }).then((r) => r.items),
    `ai-conversations-${uid}-${listVersion}`,
  );
  const history = useResource(
    (signal) =>
      activeId
        ? aiApi.get(activeId, { signal }).catch((error) => {
            // Deleted elsewhere (another tab or window): forget it in both interfaces.
            if (!isConversationGone(error)) throw error;
            conversationDeleted(activeId, { userId: user?.id });
            conversations.reload();
            return { gone: activeId };
          })
        : Promise.resolve(null),
    `ai-history-${uid}-${activeId}`,
  );
  // The conversation shown: never one that turned out to be deleted.
  const shownId = activeId && history.data?.gone !== activeId ? activeId : null;

  // The mini chat follows the conversation open here (one shared lifecycle).
  useEffect(() => {
    conversationActivated(activeId);
  }, [activeId]);

  function forget(id) {
    conversationDeleted(id, { userId: user?.id });
    queryClient.removeQueries({ queryKey: ['resource', `ai-history-${uid}-${id}`] });
  }

  // Consume the router state once so a reload does not re-prefill.
  useEffect(() => {
    if (incoming) navigate({ to: location.pathname, replace: true, state: {} });
  }, [incoming, navigate, location.pathname]);

  // Remember whether the reader is at the bottom, so new answers never yank
  // someone who scrolled up to read older messages. Below lg the whole page
  // scrolls; at lg the message column scrolls on its own (see `scroller`).
  useEffect(() => {
    const onWindowScroll = () => {
      const doc = document.documentElement;
      atBottom.current = window.innerHeight + window.scrollY >= doc.scrollHeight - 160;
      if (atBottom.current) setUnseen(false);
    };
    const onColumnScroll = () => {
      const el = scroller.current;
      if (!el) return;
      atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 160;
      if (atBottom.current) setUnseen(false);
    };
    const el = scroller.current;
    window.addEventListener('scroll', onWindowScroll, { passive: true });
    el?.addEventListener('scroll', onColumnScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onWindowScroll);
      el?.removeEventListener('scroll', onColumnScroll);
    };
  }, []);

  // Messages shown: the loaded history, or what this page received since
  // (whichever is newer — a slow history load never hides a fresh answer).
  const loaded = shownId && history.data?.conversation?.id === shownId ? history.data.messages : [];
  const local = shownId && thread.id === shownId ? thread.messages : [];
  const messages = local.length >= loaded.length ? local : loaded;

  // The same outgoing-message logic as the mini chat: optimistic, one at a time,
  // failures kept on the message with Retry (see chat/useOutgoingMessage.js).
  const deliverRef = useRef(null);
  const outgoing = useOutgoingMessage((text, ctx) => deliverRef.current(text, ctx));
  const { pending, failure, submit, retry, dismissFailure } = outgoing;

  // Live support (Chatwoot): a team member's replies appear here without a reload.
  const live = useLiveSupport({
    conversationId: shownId,
    count: messages.length,
    busy: Boolean(pending),
    supported: Boolean(status.data?.liveSupport),
    onMessages: (id, list) => {
      if (isConversationDeleted(id)) return;
      setThread({ id, messages: list });
      conversationActivated(id, list);
    },
  });
  const noteHandoff = live.note;
  const historyHandoff =
    shownId && history.data?.conversation?.id === shownId ? history.data.handoff : null;
  useEffect(() => {
    if (historyHandoff) noteHandoff(shownId, historyHandoff);
  }, [historyHandoff, shownId, noteHandoff]);

  useEffect(() => {
    if (atBottom.current) endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
    else if (messages.length) {
      const id = requestAnimationFrame(() => setUnseen(true));
      return () => cancelAnimationFrame(id);
    }
  }, [messages.length, pending, failure]);

  const enabled = status.data?.enabled;
  const maxChars = status.data?.maxMessageChars ?? 2000;
  const activeTitle = shownId ? conversations.data?.find((c) => c.id === shownId)?.title : null;

  async function deliver(clean, ctx) {
    let id = activeId && !isConversationDeleted(activeId) ? activeId : null;
    let base = id ? messages : [];
    let result;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (!id) {
        const created = await aiApi.create({});
        id = created.conversation.id;
        setThread({ id, messages: [] });
        setActiveId(id);
      }
      try {
        result = await aiApi.send(id, { text: clean, ...(ctx && { context: ctx }) });
        break;
      } catch (error) {
        // Deleted meanwhile (another tab): forget it and use a new conversation.
        if (attempt === 0 && isConversationGone(error)) {
          forget(id);
          id = null;
          base = [];
          continue;
        }
        setAnnouncement('Your message was not sent.');
        throw error;
      }
    }
    // A late answer for a conversation deleted while it was on its way is dropped.
    if (isConversationDeleted(id)) return;
    retireSupersededCards(base, result.messages);
    const next = [...base, ...result.messages];
    setThread({ id, messages: next });
    conversationActivated(id, next);
    noteHandoff(id, result.handoff);
    setListVersion((v) => v + 1);
    // Announce once, briefly — never the whole conversation.
    setAnnouncement('The RentFlow assistant replied.');
  }
  useLayoutEffect(() => {
    deliverRef.current = deliver;
  });

  /**
   * Sends the composer's message: it appears in the conversation at once, the
   * composer clears and keeps focus, and the customer can type the next message
   * while Flo answers (it is sent once the answer arrives).
   */
  function send() {
    if (!submit(draft, context)) return;
    setDraft('');
    setContext(null);
    setAnnouncement('Message sent. Flo is thinking…');
    atBottom.current = true;
    composerRef.current?.focus({ preventScroll: true });
  }

  function open(id) {
    dismissFailure();
    setActiveId(id);
    setDrawer(false);
  }

  function startNew() {
    setActiveId(null);
    setThread({ id: null, messages: [] });
    dismissFailure();
    setDraft('');
    setContext(null);
    setDrawer(false);
    composerRef.current?.focus();
  }

  async function remove(conversation) {
    try {
      await aiApi.remove(conversation.id);
    } catch (error) {
      if (!isConversationGone(error)) throw error; // already gone: still forget it
    }
    // Both interfaces drop it at once: cached history, remembered id, mini chat state.
    forget(conversation.id);
    if (conversation.id === activeId) startNew();
    setListVersion((v) => v + 1);
  }

  function onKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      send();
    }
  }

  if (status.status === 'error') {
    return (
      <div className="py-10">
        <LoadError error={status.error} onRetry={status.reload} what="the assistant" />
      </div>
    );
  }
  if (!status.data) return <LoadingState label="Loading the assistant" />;

  const list = (
    <ConversationList
      conversations={conversations}
      activeId={shownId}
      onOpen={open}
      onDelete={setToDelete}
      onNew={startNew}
    />
  );

  return (
    <div
      className={`grid gap-6 pt-4 pb-4 sm:pt-6 lg:gap-8 lg:items-start ${enabled ? 'lg:grid-cols-[17rem_minmax(0,1fr)]' : ''}`}
    >
      {/* With the provider unavailable, no conversation controls are offered. The intro
          (what Flo is, what it can do) lives only in the centre welcome screen now — this
          sidebar is just new chat + chat records, and scrolls on its own. */}
      {enabled && (
        <nav
          aria-label="Conversation history"
          className="rf-scrollbar-hidden hidden lg:sticky lg:top-[calc(var(--sf-header-h)+1.5rem)] lg:block lg:max-h-[calc(100dvh-var(--sf-header-h)-3rem)] lg:self-start lg:overflow-y-auto lg:overscroll-contain"
        >
          <div className="rounded-2xl border border-line bg-surface p-4 shadow-card">{list}</div>
        </nav>
      )}

      <section
        aria-labelledby="assistant-heading"
        className="flex min-h-[calc(100dvh-var(--sf-header-h)-3rem)] min-w-0 flex-col lg:h-[calc(100dvh-var(--sf-header-h)-3rem)] lg:overflow-hidden"
      >
        <h1 id="assistant-heading" className="sr-only">
          Ask RentFlow
        </h1>
        {/* Phones and tablets: a compact header instead of the intro panel. */}
        <div className="flex items-center justify-between gap-3 border-b border-linen pb-3 lg:hidden">
          <div className="flex min-w-0 items-center gap-3">
            <AssistantAvatar className="rounded-full! border-2 border-sf-lime-soft" />
            <div className="min-w-0">
              <p
                aria-hidden="true"
                className="font-manrope text-lg leading-tight font-bold text-ink"
              >
                Flo
              </p>
              {activeTitle ? (
                <p className="truncate text-xs text-ink-soft" title={activeTitle}>
                  {activeTitle}
                </p>
              ) : (
                <p className="text-xs text-muted">Your RentFlow Assistant</p>
              )}
            </div>
          </div>
          {enabled && (
            <Button
              variant="secondary"
              size="sm"
              icon={History}
              className="min-h-10 rounded-lg border-linen bg-porcelain"
              aria-haspopup="dialog"
              onClick={() => setDrawer(true)}
            >
              Conversations
            </Button>
          )}
        </div>
        {activeTitle && (
          <p
            className="hidden truncate border-b border-linen pb-3 text-sm font-semibold text-ink lg:block"
            title={activeTitle}
          >
            {activeTitle}
          </p>
        )}
        {enabled && !status.data.isRealAi && (
          <p className="mt-3 rounded-md bg-warning-soft px-3 py-2 text-xs text-warning-ink">
            Test mode: answers come from a deterministic mock assistant, not a real AI model.
          </p>
        )}

        {!enabled ? (
          <div
            role="status"
            className="mt-6 rounded-xl border border-dashed border-linen bg-porcelain p-6 text-sm"
          >
            <p className="font-semibold">The assistant is not available right now.</p>
            <p className="mt-1 text-ink-soft">
              Everything else works as usual — you can{' '}
              <Link
                to="/equipment"
                className="font-semibold text-forest underline underline-offset-2"
              >
                browse equipment
              </Link>{' '}
              and{' '}
              <Link
                to="/account/reservations"
                className="font-semibold text-forest underline underline-offset-2"
              >
                manage your reservations
              </Link>
              .
            </p>
          </div>
        ) : (
          <>
            <p className="sr-only" aria-live="polite" aria-atomic="true">
              {announcement}
            </p>
            <div ref={scroller} className="min-h-0 flex-1 lg:overflow-y-auto lg:overscroll-contain">
              <ol className="mt-5 space-y-6" aria-label="Messages">
                {shownId && history.status === 'loading' && messages.length === 0 && !pending && (
                  <li aria-busy="true" className="space-y-4">
                    <p role="status" className="sr-only">
                      Loading conversation…
                    </p>
                    <Skeleton className="ml-auto h-11 w-1/2 rounded-2xl bg-sf-skeleton" />
                    <Skeleton className="h-28 w-4/5 rounded-2xl bg-sf-skeleton" />
                  </li>
                )}
                {shownId && history.status === 'error' && messages.length === 0 && (
                  <li>
                    <LoadError
                      error={history.error}
                      onRetry={history.reload}
                      what="this conversation"
                    />
                  </li>
                )}
                {!shownId && messages.length === 0 && !pending && (
                  <li className="rf-chat-msg">
                    <div className="flex items-center gap-3">
                      <span className="relative inline-flex size-14 shrink-0 items-center justify-center">
                        <span
                          aria-hidden="true"
                          className="absolute inset-0 rounded-full bg-[radial-gradient(circle,var(--color-sf-lime-wash)_0%,transparent_72%)]"
                        />
                        <AssistantAvatar
                          size="lg"
                          state="welcome"
                          className="relative z-10 size-14! rounded-full! bg-transparent! [&_svg]:size-6!"
                        />
                      </span>
                      <h2 className="font-manrope text-[1.5rem] leading-tight font-bold tracking-[-0.015em] text-ink sm:text-[1.75rem]">
                        Hey! I’m Flo.
                      </h2>
                    </div>
                    <p className="mt-3 max-w-reading text-sm text-ink-soft">
                      Describe your shoot, dates and budget, or pick a starting point — it fills in
                      a message you can edit before sending. English, Roman Urdu and اردو all work.
                    </p>
                    <ul className="mt-5 grid gap-2.5 sm:grid-cols-2" aria-label="Starting points">
                      {STARTERS.map(({ icon: Icon, ...s }) => (
                        <li key={s.label}>
                          <button
                            type="button"
                            className="group flex min-h-16 w-full items-start gap-3 rounded-xl border border-linen bg-porcelain px-4 py-3 text-left text-sm transition-[border-color,background-color,box-shadow] duration-200 hover:border-sf-line-hover hover:bg-white hover:shadow-card"
                            onClick={() => {
                              setDraft(s.prompt);
                              setContext(s.context ?? null);
                              composerRef.current?.focus();
                            }}
                          >
                            <span
                              aria-hidden="true"
                              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-sf-lime-soft text-forest transition-colors duration-200 group-hover:bg-sf-lime"
                            >
                              <Icon strokeWidth={1.8} className="size-4" />
                            </span>
                            <span>
                              <span className="block font-semibold text-ink">{s.label}</span>
                              <span className="mt-0.5 block text-xs text-muted">{s.prompt}</span>
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </li>
                )}
                {messages.map((m) => (
                  <AssistantMessage
                    key={m.id}
                    message={m}
                    onFollowUp={(q) => {
                      setDraft(q.endsWith('?') ? '' : q);
                      composerRef.current?.focus();
                    }}
                  />
                ))}
                {live.handoff.active && (
                  <li>
                    <HandoffNotice handoff={live.handoff} until={pausedUntil(live.handoff)} />
                  </li>
                )}
                {pending && (
                  <>
                    <UserBubble text={pending.text} status="sending" />
                    {/* Flo is paused while the support team has the conversation. */}
                    {!live.handoff.active && <ThinkingRow label="Flo is thinking…" />}
                  </>
                )}
                {failure && (
                  <UserBubble
                    text={failure.text}
                    status="failed"
                    error={friendlyError(failure.error)}
                    onRetry={canRetry(failure.error) ? retry : undefined}
                    onDismiss={dismissFailure}
                  />
                )}
                <li ref={endRef} aria-hidden="true" />
              </ol>
            </div>

            <form
              className="sticky bottom-0 z-10 -mx-4 mt-6 shrink-0 bg-ivory/95 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-[2px] sm:mx-0 sm:px-0 lg:static lg:mx-0 lg:mt-0 lg:border-t lg:border-linen lg:bg-ivory lg:px-0 lg:pt-4 lg:pb-0 lg:backdrop-blur-none"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              {unseen && (
                <button
                  type="button"
                  onClick={() => {
                    endRef.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' });
                    setUnseen(false);
                  }}
                  className="absolute -top-11 left-1/2 inline-flex min-h-9 -translate-x-1/2 items-center gap-1.5 rounded-full border border-linen bg-porcelain px-3.5 text-xs font-semibold text-forest shadow-card-hover"
                >
                  <ArrowUp aria-hidden="true" className="size-3.5 rotate-180" />
                  New reply
                </button>
              )}
              {context && (
                <p className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
                  Using context: {describeContext(context)}
                  <button
                    type="button"
                    className="min-h-8 text-xs font-semibold text-forest underline underline-offset-2"
                    onClick={() => setContext(null)}
                  >
                    Remove
                  </button>
                </p>
              )}
              <label htmlFor="assistant-input" className="sr-only">
                Message the assistant
              </label>
              <div
                className="flex items-end gap-2 rounded-xl border border-linen bg-porcelain p-1.5 pl-3.5 shadow-card transition-[border-color,box-shadow] duration-200 focus-within:border-forest/50 focus-within:shadow-[0_0_0_3px_rgb(23_56_45/0.08)] has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-forest"
                data-focus-ring
              >
                <textarea
                  id="assistant-input"
                  ref={composerRef}
                  rows={1}
                  dir="auto"
                  maxLength={maxChars}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onKeyDown}
                  placeholder="Ask anything about rentals — gear, dates, budget…"
                  className="block max-h-48 min-h-10 w-full resize-y bg-transparent py-2.5 text-[0.9375rem] leading-5 text-ink outline-none placeholder:text-muted/80"
                />
                <Button
                  type="submit"
                  aria-label="Send"
                  className="size-10 shrink-0 rounded-lg px-0!"
                  disabled={!draft.trim() || Boolean(pending)}
                >
                  <ArrowUp aria-hidden="true" className="size-5!" />
                </Button>
              </div>
              <p className="mt-1.5 px-1 text-xs text-muted tabular-nums">
                {pending && draft.trim()
                  ? 'Flo is still answering — send this when the reply arrives.'
                  : `${draft.length}/${maxChars} · Enter to send, Shift+Enter for a new line`}
              </p>
            </form>
          </>
        )}
      </section>

      <Dialog
        open={drawer}
        onClose={() => setDrawer(false)}
        title="Conversations"
        placement="right"
      >
        {drawer && list}
      </Dialog>
      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => remove(toDelete)}
        title="Delete this conversation?"
        confirmLabel="Delete"
        busyLabel="Deleting…"
        tone="danger"
      >
        “{toDelete?.title}” is removed from RentFlow. This cannot be undone.
      </ConfirmDialog>
    </div>
  );
}
