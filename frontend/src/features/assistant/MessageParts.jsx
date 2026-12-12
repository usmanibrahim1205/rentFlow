import { CheckCheck } from 'lucide-react';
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

export function UserBubble({ text, time, pending = false, density = 'full' }) {
  const compact = density === 'compact';
  return (
    <li className="rf-chat-msg flex flex-col items-end gap-1" data-role="user">
      <div
        dir="auto"
        className={`rounded-2xl rounded-br-md bg-forest text-ivory break-words whitespace-pre-line shadow-[0_1px_0_rgb(16_39_31/0.08)] ${
          compact
            ? 'max-w-[82%] px-3.5 py-2 text-[0.875rem] leading-relaxed'
            : 'max-w-[min(85%,36rem)] px-4 py-2.5 text-[0.9375rem] leading-relaxed'
        } ${pending ? 'opacity-70' : ''}`}
      >
        <span className="sr-only">You: </span>
        {text}
      </div>
      {pending ? (
        <span className="text-[0.6875rem] text-muted">Sending…</span>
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

export function AssistantMessage({ message, onFollowUp, density = 'full' }) {
  if (message.role === 'user') {
    return <UserBubble text={message.text} time={message.createdAt} density={density} />;
  }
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
