import Link from './Link.jsx';
import { linkTo } from '../../lib/routing.js';

const TONES = {
  default: 'text-ink',
  danger: 'text-danger-ink',
  warning: 'text-warning-ink',
  success: 'text-success-ink',
};

/**
 * One operational figure: label, value (tabular numerals), optional hint or
 * comparison. Flat, separated by a left rule — not a card. Use inside a
 * <dl> (e.g. `<dl className="grid grid-cols-2 gap-6 lg:grid-cols-4">`).
 * With `to`, the value links to the list behind it (valid dl structure: the
 * link sits inside the <dd>). `testId` marks the value element for tests. `tone` is used only when it adds meaning (an
 * overdue count above zero) and is always backed by the label text.
 */
export default function Metric({ label, value, hint, to, tone = 'default', testId }) {
  const toneClass = TONES[tone] ?? TONES.default;
  return (
    <div className="border-l border-line pl-4">
      <dt className="type-caption text-muted">{label}</dt>
      <dd className={`mt-1 type-metric break-words ${toneClass}`} data-testid={testId}>
        {to ? (
          <Link
            {...linkTo(to)}
            className="decoration-2 underline-offset-4 hover:underline"
            aria-label={`${label}: ${value}`}
          >
            {value}
          </Link>
        ) : (
          value
        )}
      </dd>
      {hint && <dd className="mt-1 type-caption text-ink-soft">{hint}</dd>}
    </div>
  );
}
