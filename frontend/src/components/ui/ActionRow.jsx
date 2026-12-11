import { ChevronRight } from 'lucide-react';
import Link from './Link.jsx';
import { linkTo } from '../../lib/routing.js';

/**
 * One actionable line inside a card list (Phase R1): a leading mark, a title
 * and a one-line explanation, an optional trailing figure, and a chevron. The
 * whole row is a single link to the place where the work is done. Use inside
 * `<ul className="divide-y divide-line">` so rows share hairline separators.
 *
 * `leading`: an <IconTile> or a severity icon. `trailing`: a count or a badge.
 * The link's accessible name is its visible content (title, description, trailing), so it
 * always contains what is shown (WCAG 2.5.3 Label in Name, Batch F closure).
 */
export default function ActionRow({ to, leading, title, description, trailing, testId }) {
  return (
    <li>
      <Link
        {...linkTo(to)}
        data-testid={testId}
        className="group -mx-2 flex min-h-14 items-center gap-3 rounded-lg px-2 py-2.5 transition-colors duration-(--duration-fast) ease-standard hover:bg-hover"
      >
        {leading}
        <span className="min-w-0 flex-1">
          <span className="block text-sm leading-5 font-medium text-ink">{title}</span>
          {/* Separators keep the content-derived name readable ("Title Description 2"). */}
          {description && ' '}
          {description && (
            <span className="mt-0.5 block text-[0.8125rem] leading-[1.125rem] text-muted">
              {description}
            </span>
          )}
        </span>
        {trailing !== undefined && trailing !== null && ' '}
        {trailing !== undefined && trailing !== null && (
          <span className="shrink-0 text-right">{trailing}</span>
        )}
        <ChevronRight
          aria-hidden="true"
          strokeWidth={1.75}
          className="size-4 shrink-0 text-slate transition-transform duration-(--duration-fast) ease-standard group-hover:translate-x-0.5 group-hover:text-ink"
        />
      </Link>
    </li>
  );
}
