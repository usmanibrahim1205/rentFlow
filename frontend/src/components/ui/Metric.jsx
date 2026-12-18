import { useId } from 'react';
import { ArrowUpRight } from 'lucide-react';
import Link from './Link.jsx';
import IconTile from './IconTile.jsx';
import { linkTo } from '../../lib/routing.js';

/*
 * Tone → tile tint, value colour and icon tone. Semantic tones are used only
 * when they carry meaning (an overdue count above zero, refundable money held)
 * and are always backed by the label text; `default` is neutral information.
 */
const TONES = {
  default: { tile: 'bg-sunken/60', value: 'text-ink', icon: 'neutral' },
  lime: { tile: 'bg-brand-soft/55', value: 'text-ink', icon: 'lime' },
  info: { tile: 'bg-info-soft/45', value: 'text-ink', icon: 'info' },
  success: { tile: 'bg-success-soft/50', value: 'text-success-ink', icon: 'success' },
  warning: { tile: 'bg-warning-soft/55', value: 'text-warning-ink', icon: 'warning' },
  danger: { tile: 'bg-danger-soft/55', value: 'text-danger-ink', icon: 'danger' },
};

/**
 * One figure on a soft tinted tile: optional icon mark + label, value
 * (tabular numerals), optional hint or comparison. Tiles sit side by side in
 * one container — they are insets, not cards. Use inside a <dl>
 * (e.g. `<dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">`).
 *
 * `icon` (Lucide) gives the figure its own identity; `tone` tints the tile and
 * colours the value. With `to`, the whole tile is the link (stretched from the
 * value link inside the <dd>, so the dl stays valid) and shows an arrow; its
 * accessible name is "label: value". `testId` marks the value element.
 */
export default function Metric({ label, value, hint, to, tone = 'default', icon, testId }) {
  const t = TONES[tone] ?? TONES.default;
  const id = useId();
  return (
    <div
      className={`relative flex min-w-0 flex-col rounded-lg px-3.5 py-3 ${t.tile} ${
        to
          ? 'group transition-[box-shadow,background-color] duration-(--duration-fast) ease-standard hover:shadow-[inset_0_0_0_1px_var(--color-line-strong)] has-focus-visible:shadow-[inset_0_0_0_2px_var(--color-ink)]'
          : ''
      }`}
    >
      <dt
        id={`${id}-label`}
        className="flex min-w-0 items-center gap-2 pr-5 text-[0.8125rem] leading-5 font-medium text-ink-soft"
      >
        {icon && <IconTile icon={icon} tone={t.icon} size="xs" />}
        {label}
      </dt>
      {to && (
        <ArrowUpRight
          aria-hidden="true"
          strokeWidth={1.75}
          className="absolute top-3 right-3 size-4 text-muted transition-colors duration-(--duration-fast) group-hover:text-ink"
        />
      )}
      <dd
        className={`mt-2 text-[1.375rem] leading-7 font-semibold tracking-[-0.02em] wrap-anywhere tabular-nums max-sm:text-lg max-sm:leading-snug ${t.value}`}
        data-testid={testId}
      >
        {to ? (
          <Link
            {...linkTo(to)}
            id={`${id}-value`}
            // Name "<value> <label>" from the visible value and the term, so it starts with the
            // shown text (WCAG 2.5.3 Label in Name) without repeating the label in the DOM.
            aria-labelledby={`${id}-value ${id}-label`}
            className="outline-none after:absolute after:inset-0 after:rounded-lg"
          >
            {value}
          </Link>
        ) : (
          value
        )}
      </dd>
      {hint && <dd className="mt-1 text-xs leading-5 text-ink-soft">{hint}</dd>}
    </div>
  );
}
