import { Sparkles } from 'lucide-react';
import FormMessage from '../../components/form/FormMessage.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { formatDateTime } from '../../lib/time.js';
import { providerUnavailable } from './aiStatus.js';

/**
 * Phase 9E: one presentation for every vendor AI feature, so verified facts and
 * AI interpretation never look alike. Facts use the ordinary page styles; AI
 * output always sits in an <AiBlock> (info-blue rule, "AI interpretation"
 * overline, source label, timestamp). No component here sends anything to a
 * provider — every request stays behind an explicit vendor action.
 */

const SOURCE_TEXT = {
  analysis: 'Mock test analysis — not real AI',
  interpretation: 'Mock test interpretation — not real AI',
  insights: 'Mock test insights — not real AI',
  answer: 'Mock test answer — not real AI',
};
const REAL_TEXT = {
  analysis: 'AI suggestion',
  interpretation: 'AI interpretation',
  insights: 'AI insights',
  answer: 'AI answer',
};

/** Who produced the output: the deterministic mock (tests, demos) or the configured model. */
export function AiSource({ source, model, kind = 'analysis' }) {
  if (source === 'gemini') {
    return (
      <StatusBadge tone="info" wrap>
        {REAL_TEXT[kind]}
        {model ? ` (${model})` : ''}
      </StatusBadge>
    );
  }
  return (
    <StatusBadge tone="warning" wrap>
      {SOURCE_TEXT[kind]}
    </StatusBadge>
  );
}

/**
 * Container for AI-generated content. `label` names the region for assistive
 * technology; `meta` holds extra badges (outdated, historical …).
 */
export function AiBlock({
  label,
  title = 'AI interpretation',
  source,
  model,
  kind,
  at,
  meta,
  children,
  className = '',
  ...props
}) {
  return (
    <section
      aria-label={label}
      className={`min-w-0 border-l-2 border-info bg-info-soft/40 py-3 pr-3 pl-4 ${className}`}
      {...props}
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="inline-flex items-center gap-1.5 type-overline text-info-ink">
          <Sparkles aria-hidden="true" className="size-3.5" />
          {title}
        </p>
        {source && <AiSource source={source} model={model} kind={kind} />}
        {at && (
          <span className="type-caption text-muted">
            Generated <time dateTime={at}>{formatDateTime(at)}</time>
          </span>
        )}
        {meta}
      </div>
      <div className="mt-2 space-y-2 text-sm break-words">{children}</div>
    </section>
  );
}

/** Bulleted limitations / uncertainty, always shown when the AI reported any. */
export function Limitations({ items, title = 'Limitations' }) {
  const list = (items ?? []).filter(Boolean);
  if (!list.length) return null;
  return (
    <div>
      <p className="type-caption font-semibold text-ink-soft">{title}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 type-caption text-ink-soft">
        {list.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </div>
  );
}

/** Inline notice when AI is switched off or misconfigured; the manual workflow is unaffected. */
export function ProviderNotice({ provider, manual }) {
  if (!providerUnavailable(provider)) return null;
  return (
    <p
      role="status"
      className="border-l-2 border-line-strong bg-sunken px-3 py-2 text-sm text-ink-soft"
      data-testid="ai-provider-unavailable"
    >
      {provider.state === 'disabled'
        ? 'AI assistance is turned off for this shop.'
        : 'AI assistance is not configured correctly, so no request can be sent.'}{' '}
      {manual}
    </p>
  );
}

const ERROR_HINTS = {
  AI_DISABLED: 'AI assistance is turned off for this shop.',
  AI_RATE_LIMITED: 'The per-minute AI allowance is used up. Wait a minute and try again.',
  AI_DAILY_LIMIT: 'Today’s AI allowance is used up. It resets tomorrow.',
  AI_BUSY: 'An identical request is already running. Wait for it to finish.',
};

/** A failed AI request: the server's message, a usage-limit hint where known, and what still works. */
export function AiError({ error, unaffected }) {
  if (!error) return null;
  const hint = ERROR_HINTS[error.code];
  return (
    <FormMessage>
      {error.message}
      {hint && hint !== error.message ? ` ${hint}` : ''}
      {unaffected ? ` ${unaffected}` : ''}
    </FormMessage>
  );
}
