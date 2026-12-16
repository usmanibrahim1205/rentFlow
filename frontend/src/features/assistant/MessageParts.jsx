import { CheckCheck, CircleAlert, Clock3, Headset, RotateCcw } from 'lucide-react';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import AssistantAvatar from './AssistantAvatar.jsx';
import { SOURCE_LABELS } from './assistant.api.js';
import { messageMascotState } from './eventPlan/eventPlanModel.js';
import StructuredAnswer from './StructuredAnswer.jsx';

/**
 * Message rendering shared by the full Ask RentFlow page and the mini chat, so
 * both show the same bubbles, cards and states. `density`:
 *   'full'    — the /assistant page (wider bubbles, two-column cards)
 *   'compact' — the floating mini chat (narrow window, single-column cards)
 */

const timeFormat = new Intl.DateTimeFormat('en-PK', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Karachi',
});

export function MessageTime({ value, className = '' }) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <time
      dateTime={date.toISOString()}
      className={`text-[0.6875rem] text-muted tabular-nums ${className}`}
    >
      {timeFormat.format(date)}
    </time>
  );
}

/**
 * A customer message. `status`:
 *   undefined — delivered (shows its time)
 *   'sending' — shown at once when sent, until RentFlow acknowledges it
 *   'failed'  — not delivered: the reason and Retry / Remove sit on the message
 * (`pending` is the older spelling of status 'sending'.)
 */
export function UserBubble({
  text,
  time,
  pending = false,
  status = pending ? 'sending' : undefined,
  error,
  onRetry,
  onDismiss,
  density = 'full',
}) {
  const compact = density === 'compact';
  const sending = status === 'sending';
  const failed = status === 'failed';
  return (
    <li
      className="rf-chat-msg flex flex-col items-end gap-1"
      data-role="user"
      data-status={status}
      aria-busy={sending || undefined}
    >
      <div
        dir="auto"
        className={`relative rounded-2xl rounded-br-md break-words whitespace-pre-line transition-[opacity,background-color,box-shadow] duration-300 ${
          compact
            ? 'max-w-[82%] px-3.5 py-2 text-[0.875rem] leading-relaxed'
            : 'max-w-[min(85%,36rem)] px-4 py-2.5 text-[0.9375rem] leading-relaxed'
        } ${
          failed
            ? 'border border-danger/30 bg-danger-soft text-danger-ink'
            : `bg-forest text-ivory shadow-[0_1px_0_rgb(16_39_31/0.08)] ${sending ? 'opacity-80' : ''}`
        }`}
      >
        <span className="sr-only">You: </span>
        {text}
      </div>
      {sending ? (
        <span className="inline-flex items-center gap-1 text-[0.6875rem] text-muted">
          <Clock3 aria-hidden="true" strokeWidth={2} className="size-3 animate-pulse" />
          Sending…
        </span>
      ) : failed ? (
        <div
          role="alert"
          className={`flex max-w-[min(85%,36rem)] flex-col items-end gap-1.5 text-right ${
            compact ? 'text-[0.75rem]' : 'text-xs'
          }`}
        >
          <p className="inline-flex items-start gap-1 text-danger-ink">
            <CircleAlert aria-hidden="true" strokeWidth={2} className="mt-px size-3.5 shrink-0" />
            <span>
              <span className="font-semibold">Not sent.</span> {error}
            </span>
          </p>
          <span className="flex flex-wrap justify-end gap-1.5">
            {onRetry && (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex min-h-8 items-center gap-1.5 rounded-full bg-forest px-3 font-semibold text-ivory transition-[background-color,transform] duration-200 hover:bg-pine active:scale-95"
              >
                <RotateCcw aria-hidden="true" strokeWidth={2} className="size-3.5" />
                Retry
              </button>
            )}
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                className="inline-flex min-h-8 items-center rounded-full border border-linen bg-porcelain px-3 font-semibold text-ink-soft transition-[border-color,color,transform] duration-200 hover:border-danger/40 hover:text-danger-ink active:scale-95"
              >
                Dismiss
              </button>
            )}
          </span>
        </div>
      ) : (
        <span className="flex items-center gap-1">
          <MessageTime value={time} />
          {compact && time && (
            <CheckCheck aria-hidden="true" strokeWidth={2} className="size-3.5 text-forest" />
          )}
        </span>
      )}
    </li>
  );
}

/**
 * A reply typed by a member of the RentFlow support team (Chatwoot), shown in the same
 * conversation. Staff are never named to customers: always "RentFlow support team".
 */
export function TeamMessage({ message, density = 'full' }) {
  const compact = density === 'compact';
  return (
    <li className={`rf-chat-msg flex max-w-full ${compact ? 'gap-2' : 'gap-3'}`} data-role="team">
      <span
        aria-hidden="true"
        className={`mt-0.5 inline-flex shrink-0 items-center justify-center rounded-full bg-forest text-ivory ${
          compact ? 'size-7' : 'size-9'
        }`}
      >
        <Headset strokeWidth={1.9} className={compact ? 'size-3.5' : 'size-4'} />
      </span>
      <div className="min-w-0 flex-1">
        <p className={`mb-1 font-semibold text-forest ${compact ? 'text-[0.6875rem]' : 'text-xs'}`}>
          RentFlow support team
        </p>
        <div
          className={`rounded-2xl rounded-tl-md border border-sf-lime bg-sf-lime-soft ${
            compact ? 'px-3.5 py-2.5' : 'px-4 py-3 sm:px-5 sm:py-3.5'
          }`}
        >
          <p
            dir="auto"
            className={`max-w-reading break-words whitespace-pre-line text-ink ${
              compact ? 'text-[0.875rem] leading-relaxed' : 'text-[0.9375rem] leading-relaxed'
            }`}
          >
            {message.text}
          </p>
        </div>
        <MessageTime value={message.createdAt} className="mt-1 block pl-1" />
      </div>
    </li>
  );
}

/**
 * The state of live support in this conversation: who is answering, and until when Flo
 * stays quiet. Nothing is shown unless the team has the conversation.
 */
export function HandoffNotice({ handoff, until, density = 'full' }) {
  if (!handoff?.active) return null;
  const compact = density === 'compact';
  return (
    <div
      role="status"
      className={`flex items-start gap-2.5 rounded-xl border border-sf-lime bg-sf-lime-soft text-ink ${
        compact ? 'px-3 py-2 text-[0.75rem]' : 'px-4 py-2.5 text-[0.8125rem]'
      }`}
    >
      <Headset
        aria-hidden="true"
        strokeWidth={1.9}
        className="mt-0.5 size-4 shrink-0 text-forest"
      />
      <p className="leading-snug">
        <span className="font-semibold">
          {handoff.humanActive
            ? 'You’re chatting with the RentFlow support team.'
            : 'Your request is with the RentFlow support team.'}
        </span>{' '}
        {until
          ? `Flo is paused until ${until}; messages you send here go to the team.`
          : 'Messages you send here go to the team.'}
      </p>
    </div>
  );
}

export function AssistantMessage({ message, onFollowUp, density = 'full' }) {
  if (message.role === 'user') {
    return <UserBubble text={message.text} time={message.createdAt} density={density} />;
  }
  if (message.source === 'human') return <TeamMessage message={message} density={density} />;
  const compact = density === 'compact';
  return (
    <li
      className={`rf-chat-msg flex max-w-full ${compact ? 'gap-2' : 'gap-3'}`}
      data-role="assistant"
    >
      <AssistantAvatar
        size={compact ? 'sm' : 'md'}
        state={messageMascotState(message)}
        className="mt-0.5"
      />
      <div className="min-w-0 flex-1">
        <p className="sr-only">RentFlow assistant:</p>
        <div
          className={`rounded-2xl rounded-tl-md ${
            compact
              ? 'border border-transparent bg-sunken px-3.5 py-2.5'
              : 'border border-linen bg-porcelain px-4 py-3 shadow-card sm:px-5 sm:py-3.5'
          }`}
        >
          {!compact && (
            <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className="font-semibold text-ink">RentFlow assistant</span>
              {/* The AI provider stays in the message metadata, not on each answer; only the
                  deterministic test assistant is labelled, because it is not a real answer. */}
              {message.source === 'mock' && (
                <StatusBadge tone="warning" wrap>
                  {SOURCE_LABELS.mock}
                </StatusBadge>
              )}
              {message.status === 'degraded' && (
                <StatusBadge tone="neutral" wrap>
                  Unverified answer withheld
                </StatusBadge>
              )}
            </div>
          )}
          <p
            dir="auto"
            className={`max-w-reading break-words whitespace-pre-line text-ink ${
              compact ? 'text-[0.875rem] leading-relaxed' : 'text-[0.9375rem] leading-relaxed'
            }`}
          >
            {message.text}
          </p>
          {compact && message.source === 'mock' && (
            <p className="mt-1.5 text-[0.6875rem] font-semibold text-warning-ink">
              {SOURCE_LABELS.mock}
            </p>
          )}
          {compact && message.status === 'degraded' && (
            <p className="mt-1.5 text-[0.6875rem] text-muted">
              An unverified part of this answer was withheld.
            </p>
          )}
        </div>
        <div className={compact ? 'rf-chat-structured' : 'rf-answer'}>
          <StructuredAnswer answer={message} onFollowUp={onFollowUp} compact={compact} />
        </div>
        <MessageTime value={message.createdAt} className="mt-1 block pl-1" />
      </div>
    </li>
  );
}

/** Loading / thinking indicator, announced separately by the caller. */
export function ThinkingRow({ density = 'full', label = 'Checking the catalogue…' }) {
  const compact = density === 'compact';
  return (
    <li
      className={`rf-chat-msg flex items-center ${compact ? 'gap-2' : 'gap-3'}`}
      aria-hidden="true"
    >
      <AssistantAvatar size={compact ? 'sm' : 'md'} state="thinking" />
      <span
        className={`inline-flex items-center gap-2.5 rounded-2xl rounded-tl-md border border-linen bg-porcelain px-3.5 text-muted ${
          compact ? 'h-9 text-[0.8125rem]' : 'h-10 text-sm'
        }`}
      >
        <span className="rf-typing inline-flex gap-1">
          <span />
          <span />
          <span />
        </span>
        {label}
      </span>
    </li>
  );
}
