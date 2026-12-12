import {
  ArrowUp,
  CalendarClock,
  CalendarRange,
  ChevronDown,
  Maximize2,
  Package,
  Plus,
  RotateCcw,
  SquarePen,
  UserRound,
  X,
} from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef } from 'react';
import { useLocation, useRouterState } from '@tanstack/react-router';
import Link from '../../../components/ui/Link.jsx';
import { returnLocation } from '../../../lib/routing.js';
import AssistantAvatar from '../AssistantAvatar.jsx';
import { AssistantMessage, ThinkingRow, UserBubble } from '../MessageParts.jsx';
import { useAssistantChat } from './AssistantChatContext.js';

// Conversation starters only PREFILL the composer: the customer reviews and sends.
const STARTERS = [
  {
    icon: Package,
    label: 'Find Equipment',
    description: 'Browse and get recommendations',
    prompt: 'Help me find equipment for ',
  },
  {
    icon: CalendarRange,
    label: 'Plan an Event',
    description: 'Get a complete rental setup',
    prompt: 'Help me plan the equipment for my event: ',
    context: { intent: 'event' },
  },
  {
    icon: CalendarClock,
    label: 'Check Availability',
    description: 'See if items are free for your date',
    prompt: 'Check availability for ',
  },
  {
    icon: UserRound,
    label: 'My Rentals',
    description: 'Track your bookings and requests',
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

/** Errors in plain words: technical failures never reach the customer verbatim. */
function friendlyError(error) {
  if (!error) return null;
  if (error.code === 'AI_DISABLED') {
    return 'The assistant isn’t available right now. Everything else in RentFlow works as usual.';
  }
  if (error.code === 'NETWORK_ERROR' || error.code === 'TIMEOUT' || error.status === 0) {
    return 'We couldn’t reach RentFlow. Check your connection and try again.';
  }
  if (error.status === 401) return 'Your session has ended. Sign in again to continue.';
  if (/^AI_/.test(error.code ?? '') || (error.status >= 400 && error.status < 500)) {
    return error.message;
  }
  return 'Something went wrong on our side. Please try again in a moment.';
}

function Welcome({ onPick, disabled }) {
  return (
    <div className="rf-chat-msg flex flex-col items-center pt-1 text-center">
      <span className="relative mb-2 inline-flex size-28 items-center justify-center">
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-full bg-[radial-gradient(circle,var(--color-sf-lime-wash)_0%,transparent_72%)]"
        />
        <AssistantAvatar
          size="xl"
          state="welcome"
          className="relative z-10 size-24! rounded-full! bg-transparent! [&_svg]:size-10!"
        />
      </span>
      <p className="font-manrope text-[1.3125rem] leading-tight font-bold text-ink">
        Hey! I’m Flo.
      </p>
      <p className="mt-1.5 max-w-[20rem] text-[0.8125rem] leading-relaxed text-muted">
        I can help you find equipment, plan events and get rental guidance.
      </p>
      {!disabled && (
        <ul className="mt-5 grid w-full grid-cols-2 gap-2.5 text-left" aria-label="Conversation starters">
          {STARTERS.map(({ icon: Icon, ...starter }) => (
            <li key={starter.label}>
              <button
                type="button"
                onClick={() => onPick(starter)}
                className="group flex h-full w-full flex-col items-start gap-2 rounded-xl border border-linen bg-porcelain p-3 text-left transition-[border-color,background-color] duration-300 hover:border-forest/40 hover:bg-white"
              >
                <span
                  aria-hidden="true"
                  className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-sf-lime-soft text-forest transition-colors duration-300 group-hover:bg-sf-lime"
                >
                  <Icon strokeWidth={1.75} className="size-4" />
                </span>
                <span className="text-[0.8125rem] leading-snug font-semibold text-ink">
                  {starter.label}
                </span>
                <span className="text-[0.6875rem] leading-snug text-muted">
                  {starter.description}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SignInPrompt() {
  const location = useLocation();
  const from = { from: returnLocation(location) };
  return (
    <div className="rf-chat-msg mt-5 rounded-lg border border-linen bg-porcelain p-4">
      <p className="text-sm font-semibold text-ink">Sign in to chat with RentFlow AI</p>
      <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">
        The assistant can look up your own reservations, so it needs a customer account. Anything
        you started typing is kept.
      </p>
      <div className="mt-3.5 flex flex-wrap gap-2">
        <Link
          to="/login"
          state={from}
          className="inline-flex min-h-10 items-center rounded-full bg-forest px-4 text-[0.8125rem] font-semibold text-ivory transition-colors hover:bg-pine"
        >
          Sign in
        </Link>
        <Link
          to="/register"
          state={from}
          className="inline-flex min-h-10 items-center rounded-full border border-forest/35 px-4 text-[0.8125rem] font-semibold text-forest transition-colors hover:border-forest"
        >
          Create account
        </Link>
      </div>
    </div>
  );
}

function Unavailable({ children, action }) {
  return (
    <div role="status" className="rf-chat-msg mt-5 border-l-2 border-sage pl-3">
      <p className="text-sm font-semibold text-ink">The assistant isn’t available right now.</p>
      <p className="mt-1 text-[0.8125rem] leading-relaxed text-muted">{children}</p>
      {action}
    </div>
  );
}

const iconButton =
  'inline-flex size-10 items-center justify-center rounded-md text-sf-on-dark transition-colors hover:bg-ivory/10 hover:text-ivory disabled:opacity-40 sm:size-9 [&_svg]:size-[1.125rem]';

/**
 * Floating RentFlow AI chat (customer portal): a launcher at the bottom right
 * and a conversation window anchored to it — near full-screen on phones. Uses
 * the existing assistant API, answer rendering and actions unchanged.
 */
export default function AssistantChat() {
  const chat = useAssistantChat();
  const panelId = useId();
  const titleId = useId();
  const launcher = useRef(null);
  const panel = useRef(null);
  const composer = useRef(null);
  const scroller = useRef(null);
  const atBottom = useRef(true);
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  const open = chat?.open ?? false;
  const show = chat?.enabled && !chat.hidden;

  // Phones: a route change (e.g. an answer's link) reveals the page underneath.
  const lastPath = useRef(pathname);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    if (open && window.matchMedia?.('(max-width: 639px)').matches) chat.closeChat();
  }, [pathname, open, chat]);

  // Phones: the chat is full screen, so the page behind it does not scroll.
  useEffect(() => {
    if (!open || !show || !window.matchMedia?.('(max-width: 639px)').matches) return;
    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = previous;
    };
  }, [open, show]);

  // Phones: the full-screen chat follows the *visual* viewport, so when the
  // on-screen keyboard opens (iOS keeps the layout viewport full height) the
  // composer rides up with it instead of hiding underneath. Android resizes the
  // layout viewport itself (interactive-widget=resizes-content, customer route).
  const everOpened = chat?.everOpened ?? false;
  useEffect(() => {
    const el = panel.current;
    const vv = window.visualViewport;
    const phone = window.matchMedia?.('(max-width: 639px)');
    if (!open || !show || !el || !vv || !phone) return undefined;
    const sync = () => {
      if (phone.matches) {
        el.style.setProperty('--rf-vv-h', `${Math.round(vv.height)}px`);
        el.style.setProperty('--rf-vv-top', `${Math.round(vv.offsetTop)}px`);
      } else {
        el.style.removeProperty('--rf-vv-h');
        el.style.removeProperty('--rf-vv-top');
      }
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    phone.addEventListener?.('change', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      phone.removeEventListener?.('change', sync);
      el.style.removeProperty('--rf-vv-h');
      el.style.removeProperty('--rf-vv-top');
    };
  }, [open, show, everOpened]);

  // Focus the composer when asked (opening, a starter, a new conversation).
  const focusToken = chat?.focusToken ?? 0;
  useEffect(() => {
    if (!open || !focusToken) return;
    const id = requestAnimationFrame(() => {
      const target = composer.current ?? panel.current?.querySelector('[data-chat-focus]');
      target?.focus({ preventScroll: true });
      if (composer.current) {
        const end = composer.current.value.length;
        composer.current.setSelectionRange?.(end, end);
      }
    });
    return () => cancelAnimationFrame(id);
  }, [open, focusToken]);

  const messageCount = chat?.messages.length ?? 0;
  const pending = chat?.pending;
  // New messages scroll into view only when the reader is already at the bottom.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !atBottom.current) return;
    el.scrollTo?.({ top: el.scrollHeight, behavior: messageCount ? 'smooth' : 'auto' });
  }, [messageCount, pending, open]);

  // Announced once per change, briefly — never the whole conversation.
  const announcement = pending
    ? 'RentFlow AI is thinking…'
    : messageCount
      ? 'RentFlow AI replied.'
      : '';

  // Grow the composer with its content (up to five lines).
  const draft = chat?.draft ?? '';
  useLayoutEffect(() => {
    const el = composer.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 136)}px`;
  }, [draft, open]);

  if (!show) return null;

  const close = () => {
    chat.closeChat();
    requestAnimationFrame(() => launcher.current?.focus());
  };
  const status = chat.aiStatus;
  const enabled = status.data?.enabled;
  const ready = chat.signedIn && status.state === 'ready' && enabled;
  const maxChars = status.data?.maxMessageChars ?? 2000;
  const showWelcome = chat.messages.length === 0 && !chat.pending && !chat.conversationId;
  const fullView = {
    to: '/assistant',
    state: chat.conversationId ? { assistant: { conversationId: chat.conversationId } } : {},
  };

  const pick = (starter) => {
    chat.setDraft(starter.prompt);
    chat.setContext(starter.context ?? null);
    composer.current?.focus();
  };

  let body;
  if (!chat.signedIn) {
    body = (
      <>
        <Welcome onPick={() => {}} disabled />
        <SignInPrompt />
      </>
    );
  } else if (status.state === 'error') {
    body = (
      <Unavailable
        action={
          <button
            type="button"
            onClick={chat.reloadStatus}
            className="mt-2 inline-flex min-h-9 items-center gap-1.5 text-[0.8125rem] font-semibold text-forest underline underline-offset-4"
          >
            <RotateCcw aria-hidden="true" className="size-3.5" />
            Try again
          </button>
        }
      >
        We couldn’t reach the assistant. Check your connection and try again.
      </Unavailable>
    );
  } else if (status.state !== 'ready') {
    body = (
      <div aria-busy="true" className="space-y-2 pt-1">
        <p role="status" className="sr-only">
          Loading the assistant…
        </p>
        <span className="block h-4 w-3/5 animate-pulse rounded-sm bg-sf-skeleton" />
        <span className="block h-4 w-4/5 animate-pulse rounded-sm bg-sf-skeleton" />
      </div>
    );
  } else if (!enabled) {
    body = (
      <Unavailable>
        Everything else works as usual — you can{' '}
        <Link to="/equipment" className="font-semibold text-forest underline underline-offset-2">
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
      </Unavailable>
    );
  } else {
    body = (
      <>
        {!status.data.isRealAi && (
          <p className="mb-4 rounded-md bg-warning-soft px-3 py-2 text-[0.75rem] text-warning-ink">
            Test mode: answers come from a deterministic mock assistant, not a real AI model.
          </p>
        )}
        {showWelcome && <Welcome onPick={pick} />}
        {chat.history.state === 'loading' && chat.messages.length === 0 && (
          <p role="status" className="text-[0.8125rem] text-muted">
            Loading your conversation…
          </p>
        )}
        {chat.history.state === 'error' && chat.messages.length === 0 && (
          <div role="alert" className="text-[0.8125rem] text-ink-soft">
            We couldn’t load this conversation.{' '}
            <button
              type="button"
              onClick={chat.reloadHistory}
              className="font-semibold text-forest underline underline-offset-2"
            >
              Try again
            </button>{' '}
            or{' '}
            <button
              type="button"
              onClick={chat.newConversation}
              className="font-semibold text-forest underline underline-offset-2"
            >
              start a new one
            </button>
            .
          </div>
        )}
        <ol className="space-y-4" aria-label="Messages">
          {chat.messages.map((m) => (
            <AssistantMessage
              key={m.id}
              message={m}
              density="compact"
              onFollowUp={(q) => {
                chat.setDraft(q.endsWith('?') ? '' : q);
                composer.current?.focus();
              }}
            />
          ))}
          {chat.pending && (
            <>
              <UserBubble text={chat.pending.text} pending density="compact" />
              <ThinkingRow density="compact" label="Thinking…" />
            </>
          )}
        </ol>
        {chat.failure && (
          <div
            role="alert"
            className="rf-chat-msg mt-4 rounded-md border border-danger/25 bg-danger-soft px-3 py-2.5 text-[0.8125rem] text-danger-ink"
          >
            <p>{friendlyError(chat.failure.error)}</p>
            <div className="mt-2 flex flex-wrap gap-3">
              {chat.failure.error.details?.[0]?.retryable !== false &&
                chat.failure.error.status !== 401 && (
                  <button
                    type="button"
                    onClick={chat.retry}
                    className="inline-flex min-h-8 items-center gap-1.5 font-semibold underline underline-offset-2"
                  >
                    <RotateCcw aria-hidden="true" className="size-3.5" />
                    Retry
                  </button>
                )}
              <button
                type="button"
                onClick={chat.dismissFailure}
                className="min-h-8 text-danger-ink/80 underline underline-offset-2"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return (
    <>
      {chat.everOpened && (
        <section
          ref={panel}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-labelledby={titleId}
          data-open={open}
          data-size={ready ? 'full' : 'compact'}
          inert={!open}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              close();
            }
          }}
          className="rf-chat-panel fixed inset-x-0 top-[var(--rf-vv-top,0px)] z-50 flex h-[var(--rf-vv-h,100dvh)] flex-col overflow-hidden bg-porcelain font-manrope text-ink sm:inset-auto sm:h-auto sm:right-[max(1.25rem,env(safe-area-inset-right))] sm:bottom-[calc(max(1.25rem,env(safe-area-inset-bottom))+4.25rem)] sm:max-h-[min(42rem,calc(100dvh-var(--sf-header-h)-6.5rem))] sm:data-[size=full]:h-[min(42rem,calc(100dvh-var(--sf-header-h)-6.5rem))] sm:w-[min(25.5rem,calc(100vw-2.5rem))] sm:rounded-lg sm:border sm:border-pine/10 sm:shadow-[0_28px_60px_-24px_rgb(16_39_31/0.45),0_0_0_1px_rgb(16_39_31/0.04)]"
        >
          <header
            data-surface="inverse"
            className="flex shrink-0 items-center gap-3 bg-pine px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3 text-ivory sm:pt-3"
          >
            <span className="relative">
              <AssistantAvatar
                size="md"
                tone="inverse"
                state={chat.pending ? 'thinking' : 'idle'}
                className="size-9! rounded-full! border-2 border-ivory/25"
              />
              {ready && (
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full border-2 border-pine bg-sf-sage-on-dark"
                />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="font-manrope text-base leading-tight font-bold">
                Flo
              </h2>
              <p className="mt-0.5 text-[0.75rem] leading-none text-sf-sage-on-dark">
                Your RentFlow Assistant
              </p>
            </div>
            {ready && (
              <button
                type="button"
                className={iconButton}
                aria-label="New conversation"
                title="New conversation"
                onClick={chat.newConversation}
                disabled={Boolean(chat.pending) || showWelcome}
              >
                <SquarePen aria-hidden="true" strokeWidth={1.75} />
              </button>
            )}
            {chat.signedIn && (
              <Link
                {...fullView}
                className={iconButton}
                aria-label="Open full view"
                title="Open full view with conversation history"
              >
                <Maximize2 aria-hidden="true" strokeWidth={1.75} />
              </Link>
            )}
            <button
              type="button"
              data-chat-focus
              className={iconButton}
              aria-label="Minimize chat"
              title="Minimize"
              onClick={close}
            >
              <ChevronDown aria-hidden="true" strokeWidth={1.75} className="hidden sm:block" />
              <X aria-hidden="true" strokeWidth={1.75} className="sm:hidden" />
            </button>
          </header>

          <div
            ref={scroller}
            onScroll={(event) => {
              const el = event.currentTarget;
              atBottom.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 80;
            }}
            className="rf-chat-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[linear-gradient(180deg,var(--color-ivory),var(--color-porcelain)_9rem)] px-3.5 py-4 sm:px-4 sm:py-5"
          >
            <p className="sr-only" aria-live="polite" aria-atomic="true">
              {announcement}
            </p>
            {body}
          </div>

          {ready && (
            <form
              className="shrink-0 border-t border-linen bg-porcelain px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-3"
              onSubmit={(event) => {
                event.preventDefault();
                chat.send();
              }}
            >
              {chat.context && (
                <p className="mb-2 flex flex-wrap items-center gap-x-2 px-1 text-[0.75rem] text-ink-soft">
                  <span>Using context: {describeContext(chat.context)}</span>
                  <button
                    type="button"
                    className="min-h-7 font-semibold text-forest underline underline-offset-2"
                    onClick={() => chat.setContext(null)}
                  >
                    Remove
                  </button>
                </p>
              )}
              <label htmlFor={`${panelId}-input`} className="sr-only">
                Message the assistant
              </label>
              <div
                className="flex items-end gap-2 rounded-full border border-linen bg-white p-1.5 pl-2 transition-[border-color,box-shadow] duration-300 focus-within:border-forest/50 focus-within:shadow-[0_0_0_3px_rgb(23_56_45/0.08)] has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-offset-2 has-[textarea:focus-visible]:outline-forest"
                data-focus-ring
              >
                <span
                  aria-hidden="true"
                  className="inline-flex size-7 shrink-0 items-center justify-center self-center rounded-full border border-linen text-muted"
                >
                  <Plus aria-hidden="true" strokeWidth={2} className="size-3.5" />
                </span>
                <textarea
                  id={`${panelId}-input`}
                  ref={composer}
                  rows={1}
                  dir="auto"
                  maxLength={maxChars}
                  value={draft}
                  onChange={(e) => chat.setDraft(e.target.value)}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing
                    ) {
                      event.preventDefault();
                      chat.send();
                    }
                  }}
                  placeholder={showWelcome ? 'Ask me anything…' : 'Type a message…'}
                  className="block max-h-34 min-h-9 w-full resize-none bg-transparent py-2 text-[0.875rem] leading-5 text-ink outline-none placeholder:truncate placeholder:text-muted/80"
                />
                <button
                  type="submit"
                  aria-label="Send"
                  disabled={!draft.trim() || Boolean(chat.pending)}
                  className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-forest text-ivory transition-[background-color,opacity,transform] duration-200 hover:bg-pine active:scale-95 disabled:cursor-not-allowed disabled:opacity-35"
                >
                  <ArrowUp aria-hidden="true" strokeWidth={2} className="size-4" />
                </button>
              </div>
              <p className="mt-1.5 px-1 text-[0.6875rem] leading-4 text-muted">
                Answers use RentFlow’s live catalogue and your own records. Requests are only sent
                when you press Confirm.
                {draft.length > maxChars * 0.8 && (
                  <span className="tabular-nums">
                    {' '}
                    {draft.length}/{maxChars}
                  </span>
                )}
              </p>
            </form>
          )}
        </section>
      )}

      <button
        ref={launcher}
        type="button"
        aria-expanded={open}
        aria-controls={chat.everOpened ? panelId : undefined}
        aria-label={open ? 'Minimize Flo chat' : 'Ask Flo'}
        onClick={() => (open ? close() : chat.openChat())}
        data-open={open}
        className="rf-chat-launcher rf-chat-launcher-glow group fixed right-[max(1.25rem,env(safe-area-inset-right))] bottom-[max(1.25rem,env(safe-area-inset-bottom))] z-50 inline-flex size-16 items-center justify-center rounded-full bg-forest text-ivory shadow-[0_18px_36px_-16px_rgb(16_39_31/0.55),0_0_0_1px_rgb(16_39_31/0.08)] transition-[background-color,transform,box-shadow] duration-300 hover:-translate-y-0.5 hover:bg-pine max-sm:right-[max(1rem,env(safe-area-inset-right))] max-sm:bottom-[max(1rem,env(safe-area-inset-bottom))] max-sm:size-14 data-[open=true]:max-sm:hidden"
      >
        <span className="relative inline-flex size-11 items-center justify-center">
          <AssistantAvatar
            size="lg"
            tone="plain"
            className="rf-chat-launcher-icon absolute size-11! rounded-full! [&_svg]:size-7!"
          />
          <ChevronDown
            aria-hidden="true"
            strokeWidth={1.9}
            className="rf-chat-launcher-close absolute size-6"
          />
        </span>
      </button>
    </>
  );
}
