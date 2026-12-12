// Status indicator: a small square marker plus the status TEXT. The text always
// carries the meaning; colour and marker shape only reinforce it, so status is
// never communicated by colour alone.
const TONES = {
  positive: { box: 'bg-success-soft text-success-ink', mark: 'bg-success' },
  warning: { box: 'bg-warning-soft text-warning-ink', mark: 'bg-warning' },
  negative: { box: 'bg-danger-soft text-danger-ink', mark: 'bg-danger' },
  info: { box: 'bg-info-soft text-info-ink', mark: 'bg-info' },
  neutral: { box: 'bg-sunken text-ink-soft', mark: 'bg-slate' },
  // Brand emphasis (e.g. "New"): dark text on the brand tint, never brand-coloured text.
  accent: { box: 'bg-brand-soft text-carbon', mark: 'bg-carbon' },
};

// Accepted synonyms, so callers can use semantic names.
const ALIASES = { success: 'positive', danger: 'negative', error: 'negative' };

// Maps known status values to tones; unknown values render neutral.
const STATUS_TONES = {
  active: 'positive',
  available: 'positive',
  maintenance: 'warning',
  archived: 'neutral',
  retired: 'neutral',
};

// `wrap` lets long labels (e.g. AI source notes) wrap on narrow screens instead of overflowing.
export default function StatusBadge({ status, tone, children, marker = true, wrap = false }) {
  const key = ALIASES[tone] ?? tone ?? STATUS_TONES[status] ?? 'neutral';
  const resolved = TONES[key] ?? TONES.neutral;
  return (
    <span
      data-tone={key}
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
        wrap ? 'text-left whitespace-normal' : 'whitespace-nowrap'
      } ${resolved.box}`}
    >
      {marker && <span aria-hidden="true" className={`size-1.5 shrink-0 ${resolved.mark}`} />}
      {children ?? status}
    </span>
  );
}
