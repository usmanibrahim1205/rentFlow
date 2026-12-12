const TONES = {
  neutral: 'bg-sunken text-ink',
  lime: 'bg-brand-soft text-carbon',
  success: 'bg-success-soft text-success-ink',
  warning: 'bg-warning-soft text-warning-ink',
  danger: 'bg-danger-soft text-danger-ink',
  info: 'bg-info-soft text-info-ink',
};

const SIZES = {
  xs: 'size-6 rounded-full [&_svg]:size-3.5',
  sm: 'size-8 rounded-full [&_svg]:size-4',
  md: 'size-10 rounded-full [&_svg]:size-[1.125rem]',
};

/**
 * A Lucide icon on a soft circle — the leading mark of KPI cards and action
 * rows. Decorative: the row or card text always carries the meaning.
 */
export default function IconTile({ icon: Icon, tone = 'neutral', size = 'md', className = '' }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center ${SIZES[size] ?? SIZES.md} ${
        TONES[tone] ?? TONES.neutral
      } ${className}`}
    >
      <Icon strokeWidth={1.75} />
    </span>
  );
}
