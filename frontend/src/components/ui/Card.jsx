/**
 * Vendor surface (Phase R1): white, hairline border, 12px radius, a barely-there
 * shadow. One level only — never put a Card inside a Card; group rows inside a
 * card with dividers instead. `as` sets the element (section by default, so a
 * labelled card is a landmark region for screen readers).
 */
export default function Card({ as: Tag = 'section', className = '', children, ...props }) {
  return (
    <Tag
      className={`min-w-0 rounded-xl border border-line bg-surface shadow-card ${className}`}
      {...props}
    >
      {children}
    </Tag>
  );
}

/**
 * Card title row: heading (16–18px), optional count or badge beside it, a
 * one-line description below and actions on the right. `id` lets the parent
 * Card reference the heading with aria-labelledby.
 */
export function CardHeader({
  title,
  description,
  badge,
  actions,
  id,
  as: Heading = 'h2',
  className = '',
}) {
  return (
    <div className={`flex flex-wrap items-start justify-between gap-x-4 gap-y-2 ${className}`}>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <Heading
            id={id}
            className="text-base leading-6 font-semibold tracking-[-0.01em] text-ink"
          >
            {title}
          </Heading>
          {badge}
        </div>
        {description && (
          <p className="mt-0.5 text-[0.8125rem] leading-5 text-muted">{description}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

const COUNT_TONES = {
  danger: 'bg-danger-soft text-danger-ink',
  warning: 'bg-warning-soft text-warning-ink',
  neutral: 'bg-sunken text-ink-soft',
  success: 'bg-success-soft text-success-ink',
};

/** Small count chip beside a heading ("Requires attention 4"). The number is also in the text. */
export function CountBadge({ count, tone = 'neutral', label }) {
  return (
    <span
      className={`inline-flex min-w-6 items-center justify-center rounded-md px-1.5 text-xs leading-5 font-semibold tabular-nums ${
        COUNT_TONES[tone] ?? COUNT_TONES.neutral
      }`}
    >
      {count}
      {label && <span className="sr-only"> {label}</span>}
    </span>
  );
}
