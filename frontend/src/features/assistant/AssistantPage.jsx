import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, inputStyles } from '../../components/ui/styles.js';
import { useResource } from '../../lib/useResource.js';
import { aiApi, SOURCE_LABELS } from './assistant.api.js';
import StructuredAnswer from './StructuredAnswer.jsx';

const STARTERS = [
  {
    label: 'Help me choose equipment',
    prompt: 'Help me choose a camera for a wedding. My budget is about 8000 per day.',
  },
  {
    label: 'Build a rental package',
    prompt: 'Build a package for recording a podcast with two people.',
    context: { intent: 'package' },
  },
  {
    label: 'Get rental support',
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

function Message({ message, onFollowUp }) {
  if (message.role === 'user') {
    return (
      <li className="flex justify-end">
        <div className="max-w-[85%] rounded-lg bg-ink px-4 py-2 text-sm whitespace-pre-line text-paper">
          <span className="sr-only">You: </span>
          {message.text}
        </div>
      </li>
    );
  }
  return (
    <li className="max-w-full">
      <div className="rounded-lg border border-line bg-surface px-4 py-3">
        <div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className="font-medium text-ink">RentFlow assistant</span>
          {message.source && (
            <StatusBadge tone={message.source === 'gemini' ? 'positive' : 'warning'}>
              {SOURCE_LABELS[message.source] ?? message.source}
            </StatusBadge>
          )}
          {message.status === 'degraded' && (
            <StatusBadge tone="neutral">Unverified answer withheld</StatusBadge>
          )}
        </div>
        <p className="text-sm whitespace-pre-line">{message.text}</p>
        <StructuredAnswer answer={message} onFollowUp={onFollowUp} />
      </div>
    </li>
  );
}

/**
 * Dedicated AI assistant. Conversations are private to the customer; the
 * assistant can only read catalogue data and the customer's own records, and
 * never reserves, cancels, extends or pays for anything.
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
  const endRef = useRef(null);
  const composerRef = useRef(null);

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
    if (incoming) navigate(location.pathname, { replace: true, state: null });
  }, [incoming, navigate, location.pathname]);

  // Messages shown: the loaded history, or what this page received since
  // (whichever is newer — a slow history load never hides a fresh answer).
  const loaded =
    history.data && history.data.conversation.id === activeId ? history.data.messages : [];
  const local = thread.id === activeId ? thread.messages : [];
  const messages = local.length >= loaded.length ? local : loaded;

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages.length, pending]);
  const enabled = status.data?.enabled;
  const maxChars = status.data?.maxMessageChars ?? 2000;

  async function send(text = draft, ctx = context) {
    const clean = text.trim();
    if (!clean || pending) return;
    setFailure(null);
    setPending({ text: clean });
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
    } catch (error) {
      setFailure({ error, text: clean, context: ctx });
    } finally {
      setPending(null);
    }
  }

  function startNew() {
    setActiveId(null);
    setThread({ id: null, messages: [] });
    setFailure(null);
    setDraft('');
    setContext(null);
    composerRef.current?.focus();
  }

  async function remove(id) {
    await aiApi.remove(id);
    if (id === activeId) startNew();
    setListVersion((v) => v + 1);
  }

  function onKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey) {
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

  return (
    <div className="grid gap-6 py-8 lg:grid-cols-[16rem_minmax(0,1fr)]">
      <aside aria-label="Conversations" className="space-y-3 lg:border-r lg:border-line lg:pr-4">
        <button type="button" className={`${buttonStyles.primary} w-full`} onClick={startNew}>
          New conversation
        </button>
        {conversations.status === 'error' ? (
          <LoadError
            error={conversations.error}
            onRetry={conversations.reload}
            what="conversations"
          />
        ) : !conversations.data ? (
          <p className="text-sm text-muted">Loading…</p>
        ) : conversations.data.length === 0 ? (
          <p className="text-sm text-muted">No conversations yet.</p>
        ) : (
          <ul className="space-y-1">
            {conversations.data.map((c) => (
              <li key={c.id} className="group flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setFailure(null);
                    setActiveId(c.id);
                  }}
                  aria-current={c.id === activeId ? 'true' : undefined}
                  className={`min-w-0 flex-1 truncate rounded px-2 py-1.5 text-left text-sm ${c.id === activeId ? 'bg-surface font-medium' : 'text-ink-soft hover:bg-surface'}`}
                >
                  {c.title}
                </button>
                <button
                  type="button"
                  className={buttonStyles.ghost}
                  aria-label={`Delete conversation ${c.title}`}
                  onClick={() => remove(c.id)}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted">
          Deleting removes the conversation from RentFlow. It does not delete records the AI
          provider may keep under its own terms.
        </p>
      </aside>

      <section aria-labelledby="assistant-heading" className="flex min-h-[60vh] min-w-0 flex-col">
        <header className="mb-4">
          <h1 id="assistant-heading" className="text-2xl font-semibold tracking-tight">
            Ask RentFlow
          </h1>
          <p className="mt-1 text-sm text-ink-soft">
            Recommendations, packages, comparisons and help with your rentals — grounded in the real
            catalogue and your own records. It can’t book, cancel or change anything for you.
          </p>
          {enabled && !status.data.isRealAi && (
            <p className="mt-2 text-xs text-accent-strong">
              Test mode: answers come from a deterministic mock assistant, not a real AI model.
            </p>
          )}
        </header>

        {!enabled ? (
          <div role="status" className="border border-dashed border-line p-6 text-sm">
            <p className="font-medium">The assistant is not available right now.</p>
            <p className="mt-1 text-ink-soft">
              Everything else works as usual — you can{' '}
              <Link to="/equipment" className="underline underline-offset-2">
                browse equipment
              </Link>{' '}
              and{' '}
              <Link to="/account/reservations" className="underline underline-offset-2">
                manage your reservations
              </Link>
              .
            </p>
          </div>
        ) : (
          <>
            <ol className="flex-1 space-y-4" aria-live="polite" aria-label="Messages">
              {activeId && history.status === 'loading' && messages.length === 0 && (
                <li>
                  <LoadingState label="Loading conversation" />
                </li>
              )}
              {!activeId && messages.length === 0 && !pending && (
                <li className="border border-dashed border-line p-4">
                  <p className="text-sm font-medium">Try one of these</p>
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {STARTERS.map((s) => (
                      <li key={s.label}>
                        <button
                          type="button"
                          className={buttonStyles.small}
                          onClick={() => {
                            setDraft(s.prompt);
                            setContext(s.context ?? null);
                            composerRef.current?.focus();
                          }}
                        >
                          {s.label}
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
                    <div className="max-w-[85%] rounded-lg bg-ink/80 px-4 py-2 text-sm text-paper">
                      {pending.text}
                    </div>
                  </li>
                  <li role="status" className="text-sm text-muted">
                    The assistant is checking the catalogue…
                  </li>
                </>
              )}
              <li ref={endRef} aria-hidden="true" />
            </ol>

            {failure && (
              <div className="mt-4 space-y-2">
                <FormMessage>{failure.error.message}</FormMessage>
                {failure.error.details?.[0]?.retryable !== false && (
                  <button
                    type="button"
                    className={buttonStyles.secondary}
                    onClick={() => send(failure.text, failure.context)}
                  >
                    Retry
                  </button>
                )}
              </div>
            )}

            <form
              className="sticky bottom-0 mt-6 border-t border-line bg-paper pt-4"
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
                    className={buttonStyles.ghost}
                    onClick={() => setContext(null)}
                  >
                    Remove
                  </button>
                </p>
              )}
              <label htmlFor="assistant-input" className="sr-only">
                Message the assistant
              </label>
              <textarea
                id="assistant-input"
                ref={composerRef}
                rows={3}
                maxLength={maxChars}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder="Describe what you are shooting, your dates and budget — English, اردو or Roman Urdu"
                className={inputStyles}
              />
              <div className="mt-2 flex items-center justify-between gap-3">
                <span className="text-xs text-muted">
                  {draft.length}/{maxChars} · Enter to send, Shift+Enter for a new line
                </span>
                <button
                  type="submit"
                  className={buttonStyles.primary}
                  disabled={!draft.trim() || Boolean(pending)}
                >
                  {pending ? 'Sending…' : 'Send'}
                </button>
              </div>
            </form>
          </>
        )}
      </section>
    </div>
  );
}
