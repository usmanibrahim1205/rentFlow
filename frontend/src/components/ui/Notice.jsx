const TONES = {
  neutral: 'bg-sunken text-ink-soft',
  warning: 'bg-warning-soft text-warning-ink',
  info: 'bg-info-soft text-info-ink',
  success: 'bg-success-soft text-success-ink',
  danger: 'bg-danger-soft text-danger-ink',
};

/**
 * Soft notice inside a page or card (archived states, explanations, outcomes).
 * Phase R4, shared from Phase R5. The icon is decorative — the text carries
 * the meaning. Pass `role="status"` for a message announced after an action.
 */
export default function Notice({
  tone = 'neutral',
  icon: Icon,
  title,
  children,
  className = '',
  ...props
}) {
  return (
    <div
      className={`flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-sm ${TONES[tone] ?? TONES.neutral} ${className}`}
      {...props}
    >
      {Icon && <Icon aria-hidden="true" strokeWidth={1.75} className="mt-0.5 size-4 shrink-0" />}
      <div className="min-w-0">
        {title && <p className="font-medium">{title}</p>}
        {children}
      </div>
    </div>
  );
}
