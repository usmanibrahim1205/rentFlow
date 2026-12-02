import {
  ArrowUp,
  CalendarClock,
  Columns2,
  History,
  LifeBuoy,
  PackagePlus,
  Plus,
  Replace,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmDialog from '../../components/ui/ConfirmDialog.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { controlStyles } from '../../components/ui/styles.js';
import { useResource } from '../../lib/useResource.js';
import { aiApi, SOURCE_LABELS } from './assistant.api.js';
import StructuredAnswer from './StructuredAnswer.jsx';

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
    icon: LifeBuoy,
    label: 'Get help with my rental',
    prompt: 'What is the status of my reservations?',
    context: { intent: 'rental' },
  },
];

const CONTEXT_LABELS = {
  package: 'package builder',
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

/** Small monochrome assistant mark (a lime dot on carbon) — no orbs or gradients. */
function AssistantMark() {
  return (
    <span
      aria-hidden="true"
      className="hidden size-7 shrink-0 items-center justify-center rounded-sm bg-carbon font-display text-sm font-semibold text-on-inverse sm:flex"
    >
      r<span className="text-lime">.</span>
    </span>
  );
}

function Message({ message, onFollowUp }) {
  if (message.role === 'user') {
    return (
      <li className="flex justify-end">
        <div
          dir="auto"
          className="max-w-[min(85%,36rem)] rounded-lg bg-sunken px-4 py-2.5 text-[0.9375rem] break-words whitespace-pre-line text-ink"
        >
          <span className="sr-only">You: </span>
          {message.text}
        </div>
      </li>
    );
  }
  return (
    <li className="flex max-w-full gap-3">
      <AssistantMark />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className="font-medium text-ink">RentFlow assistant</span>
          {message.source && (
            <StatusBadge tone={message.source === 'gemini' ? 'neutral' : 'warning'} wrap>
              {SOURCE_LABELS[message.source] ?? message.source}
            </StatusBadge>
          )}
          {message.status === 'degraded' && (
            <StatusBadge tone="neutral" wrap>
              Unverified answer withheld
            </StatusBadge>
          )}
        </div>
        <p
          dir="auto"
          className="mt-1.5 max-w-reading text-[0.9375rem] leading-relaxed break-words whitespace-pre-line"
        >
          {message.text}
        </p>
        <StructuredAnswer answer={message} onFollowUp={onFollowUp} />
      </div>
    </li>
  );
}

/** Conversation list (desktop sidebar and phone drawer share it). */
function ConversationList({ conversations, activeId, onOpen, onDelete, onNew }) {
  return (
    <div className="space-y-4">
      <Button icon={Plus} className="w-full" onClick={onNew}>
        New conversation
      </Button>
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
                  className={`min-h-9 min-w-0 flex-1 truncate border-l-2 px-2.5 text-left text-sm ${
                    active
                      ? 'border-ink bg-surface font-medium text-ink'
                      : 'border-transparent text-ink-soft hover:bg-hover hover:text-ink'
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
  const [activeId, setActiveId] = useState(null);
  const [draft, setDraft] = useState(incoming?.prompt ?? '');
  const [context, setContext] = useState(incoming?.context ?? null);
  const [pending, setPending] = useState(null); // { text } while waiting
  const [failure, setFailure] = useState(null); // { error, text, context }
  const [thread, setThread] = useState({ id: null, messages: [] });
  const [listVersion, setListVersion] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const [toDelete, setToDelete] = useState(null);
  const [announcement, setAnnouncement] = useState('');
  const endRef = useRef(null);
  const composerRef = useRef(null);
  const atBottom = useRef(true);

  const status = useResource(
    (signal) => aiApi.status({ signal }).then((r) => r.status),
    'ai-status',
  );
  const conversations = useResource(
    (signal) => aiApi.list({ limit: 30 }, { signal }).then((r) => r.items),
    `ai-conversations-${listVersion}`,
  );
  const history = useResource(
    (signal) => (activeId ? aiApi.get(activeId, { signal }) : Promise.resolve(null)),
    `ai-history-${activeId}`,
  );

  // Consume the router state once so a reload does not re-prefill.
  useEffect(() => {
    if (incoming) navigate({ to: location.pathname, replace: true, state: {} });
  }, [incoming, navigate, location.pathname]);

  // Remember whether the reader is at the bottom, so new answers never yank
  // someone who scrolled up to read older messages.
  useEffect(() => {
    const onScroll = () => {
      const doc = document.documentElement;
      atBottom.current = window.innerHeight + window.scrollY >= doc.scrollHeight - 160;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Messages shown: the loaded history, or what this page received since
  // (whichever is newer — a slow history load never hides a fresh answer).
  const loaded =
    history.data && history.data.conversation.id === activeId ? history.data.messages : [];
  const local = thread.id === activeId ? thread.messages : [];
  const messages = local.length >= loaded.length ? local : loaded;

  useEffect(() => {
    if (atBottom.current) endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, pending]);

  const enabled = status.data?.enabled;
  const maxChars = status.data?.maxMessageChars ?? 2000;
  const activeTitle = conversations.data?.find((c) => c.id === activeId)?.title;

  async function send(text = draft, ctx = context) {
    const clean = text.trim();
    if (!clean || pending) return; // one request at a time: no duplicate sends
    setFailure(null);
    setPending({ text: clean });
    setAnnouncement('The assistant is checking the catalogue…');
    atBottom.current = true;
    try {
      let id = activeId;
      if (!id) {
        const created = await aiApi.create({});
        id = created.conversation.id;
        setThread({ id, messages: [] });
        setActiveId(id);
      }
      const result = await aiApi.send(id, { text: clean, ...(ctx && { context: ctx }) });
      setThread({ id, messages: [...(id === activeId ? messages : []), ...result.messages] });
      setDraft('');
      setContext(null);
      setListVersion((v) => v + 1);
      // Announce once, briefly — never the whole conversation.
      setAnnouncement('The RentFlow assistant replied.');
    } catch (error) {
      setFailure({ error, text: clean, context: ctx });
      setAnnouncement('');
    } finally {
      setPending(null);
    }
  }

  function open(id) {
    setFailure(null);
    setActiveId(id);
    setDrawer(false);
  }

  function startNew() {
    setActiveId(null);
    setThread({ id: null, messages: [] });
    setFailure(null);
    setDraft('');
    setContext(null);
    setDrawer(false);
    composerRef.current?.focus();
  }

  async function remove(conversation) {
    await aiApi.remove(conversation.id);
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
      activeId={activeId}
      onOpen={open}
      onDelete={setToDelete}
      onNew={startNew}
    />
  );

  return (
    <div
      className={`grid gap-8 pt-6 pb-4 sm:pt-8 lg:gap-12 ${enabled ? 'lg:grid-cols-[15rem_minmax(0,1fr)]' : ''}`}
    >
      {/* With the provider unavailable, no conversation controls are offered. */}
      {enabled && (
        <aside
          aria-label="Conversation history"
          className="hidden lg:sticky lg:top-24 lg:block lg:max-h-[calc(100dvh-8rem)] lg:self-start lg:overflow-y-auto"
        >
          {list}
        </aside>
      )}

      <section aria-labelledby="assistant-heading" className="flex min-h-[60dvh] min-w-0 flex-col">
        <div className="flex items-start justify-between gap-4 border-b border-line pb-4">
          <div className="min-w-0">
            <p className="type-overline text-muted">RentFlow AI</p>
            <h1
              id="assistant-heading"
              className="mt-1 font-display text-2xl font-semibold tracking-tight"
            >
              Ask RentFlow
            </h1>
            {activeTitle && (
              <p className="mt-0.5 truncate text-sm text-ink-soft" title={activeTitle}>
                {activeTitle}
              </p>
            )}
          </div>
          {enabled && (
            <Button
              variant="secondary"
              size="sm"
              icon={History}
              className="lg:hidden"
              aria-haspopup="dialog"
              onClick={() => setDrawer(true)}
            >
              Conversations
            </Button>
          )}
        </div>
        <p className="mt-3 text-sm text-ink-soft">
          Recommendations, packages, comparisons and help with your rentals — grounded in the real
          catalogue and your own records. It can’t book, cancel or change anything for you.
        </p>
        {enabled && !status.data.isRealAi && (
          <p className="mt-2 text-xs text-warning-ink">
            Test mode: answers come from a deterministic mock assistant, not a real AI model.
          </p>
        )}

        {!enabled ? (
          <div
            role="status"
            className="mt-8 border border-dashed border-line-strong/60 p-6 text-sm"
          >
            <p className="font-medium">The assistant is not available right now.</p>
            <p className="mt-1 text-ink-soft">
              Everything else works as usual — you can{' '}
              <Link to="/equipment" className="font-medium text-ink underline underline-offset-2">
                browse equipment
              </Link>{' '}
              and{' '}
              <Link
                to="/account/reservations"
                className="font-medium text-ink underline underline-offset-2"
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
            <ol className="mt-8 flex-1 space-y-8" aria-label="Messages">
              {activeId && history.status === 'loading' && messages.length === 0 && !pending && (
                <li>
                  <LoadingState label="Loading conversation" inline />
                </li>
              )}
              {activeId && history.status === 'error' && messages.length === 0 && (
                <li>
                  <LoadError
                    error={history.error}
                    onRetry={history.reload}
                    what="this conversation"
                  />
                </li>
              )}
              {!activeId && messages.length === 0 && !pending && (
                <li>
                  <h2 className="max-w-lg font-display text-[1.75rem] leading-tight font-semibold tracking-tight sm:text-[2rem]">
                    Find the right gear for your next project.
                  </h2>
                  <p className="mt-2 max-w-reading text-sm text-ink-soft">
                    Pick a starting point — it fills in a message you can edit before sending.
                    English, Roman Urdu and اردو all work.
                  </p>
                  <ul className="mt-6 grid gap-2 sm:grid-cols-2" aria-label="Starting points">
                    {STARTERS.map(({ icon: Icon, ...s }) => (
                      <li key={s.label}>
                        <button
                          type="button"
                          className="flex min-h-14 w-full items-start gap-3 border border-line bg-surface px-4 py-3 text-left text-sm transition-colors hover:border-ink"
                          onClick={() => {
                            setDraft(s.prompt);
                            setContext(s.context ?? null);
                            composerRef.current?.focus();
                          }}
                        >
                          <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted" />
                          <span>
                            <span className="block font-medium">{s.label}</span>
                            <span className="mt-0.5 block text-xs text-muted">{s.prompt}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </li>
              )}
              {messages.map((m) => (
                <Message
                  key={m.id}
                  message={m}
                  onFollowUp={(q) => {
                    setDraft(q.endsWith('?') ? '' : q);
                    composerRef.current?.focus();
                  }}
                />
              ))}
              {pending && (
                <>
                  <li className="flex justify-end">
                    <div
                      dir="auto"
                      className="max-w-[min(85%,36rem)] rounded-lg bg-sunken px-4 py-2.5 text-[0.9375rem] break-words whitespace-pre-line text-ink-soft"
                    >
                      {pending.text}
                    </div>
                  </li>
                  <li className="flex items-center gap-3 text-sm text-muted">
                    <AssistantMark />
                    <span className="inline-flex items-center gap-2">
                      <CalendarClock aria-hidden="true" className="size-4 animate-pulse" />
                      The assistant is checking the catalogue…
                    </span>
                  </li>
                </>
              )}
              <li ref={endRef} aria-hidden="true" />
            </ol>

            {failure && (
              <div className="mt-6 space-y-2">
                <FormMessage>{failure.error.message}</FormMessage>
                {failure.error.details?.[0]?.retryable !== false && (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => send(failure.text, failure.context)}
                  >
                    Retry
                  </Button>
                )}
              </div>
            )}

            <form
              className="sticky bottom-0 z-10 -mx-4 mt-8 border-t border-line bg-canvas px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:mx-0 sm:px-0"
              onSubmit={(e) => {
                e.preventDefault();
                send();
              }}
            >
              {context && (
                <p className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-soft">
                  Using context: {describeContext(context)}
                  <button
                    type="button"
                    className="min-h-8 text-xs font-medium text-ink underline underline-offset-2"
                    onClick={() => setContext(null)}
                  >
                    Remove
                  </button>
                </p>
              )}
              <label htmlFor="assistant-input" className="sr-only">
                Message the assistant
              </label>
              <div className="flex items-end gap-2">
                <textarea
                  id="assistant-input"
                  ref={composerRef}
                  rows={2}
                  dir="auto"
                  maxLength={maxChars}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onKeyDown}
                  placeholder="Describe what you are shooting, your dates and budget — English, اردو or Roman Urdu"
                  className={`block max-h-48 min-h-12 w-full resize-y ${controlStyles} text-[0.9375rem]`}
                />
                <Button
                  type="submit"
                  aria-label="Send"
                  className="size-12 shrink-0 px-0!"
                  disabled={!draft.trim()}
                  loading={Boolean(pending)}
                >
                  <ArrowUp aria-hidden="true" className="size-5!" />
                </Button>
              </div>
              <p className="mt-1.5 text-xs text-muted tabular-nums">
                {draft.length}/{maxChars} · Enter to send, Shift+Enter for a new line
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
