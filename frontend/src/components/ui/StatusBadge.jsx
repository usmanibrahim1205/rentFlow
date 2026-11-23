const TONES = {
  positive: 'bg-success/10 text-success',
  warning: 'bg-accent/10 text-accent-strong',
  neutral: 'bg-line/70 text-ink-soft',
  negative: 'bg-danger/10 text-danger',
};

// Maps known status values to tones; unknown values render neutral.
const STATUS_TONES = {
  active: 'positive',
  available: 'positive',
  maintenance: 'warning',
  archived: 'neutral',
  retired: 'neutral',
};

export default function StatusBadge({ status, tone, children }) {
  const resolved = tone ?? STATUS_TONES[status] ?? 'neutral';
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap ${TONES[resolved]}`}
    >
      {children ?? status}
    </span>
  );
}
