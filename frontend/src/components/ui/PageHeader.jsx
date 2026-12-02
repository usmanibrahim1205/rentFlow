import { ArrowLeft } from 'lucide-react';
import Link from './Link.jsx';
import { linkTo } from '../../lib/routing.js';

/**
 * Page title row with optional back link, eyebrow, meta line and actions.
 * `size`: 'title' (vendor/operational, 24px Inter) | 'headline' (customer,
 * Space Grotesk, responsive). Props from before Phase 9A are unchanged.
 */
export default function PageHeader({ title, back, meta, actions, eyebrow, size = 'title' }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4 pt-8 pb-6">
      <div className="min-w-0">
        {back && (
          <Link
            {...linkTo(back.to)}
            className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
            {back.label}
          </Link>
        )}
        {eyebrow && <p className="mt-1 type-overline text-muted">{eyebrow}</p>}
        <h1 className={`mt-1 break-words ${size === 'headline' ? 'type-headline' : 'type-title'}`}>
          {title}
        </h1>
        {meta && (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-ink-soft">{meta}</div>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}
