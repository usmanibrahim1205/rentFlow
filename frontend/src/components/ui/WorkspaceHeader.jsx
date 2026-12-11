import { ArrowLeft } from 'lucide-react';
import Link from './Link.jsx';
import { linkTo } from '../../lib/routing.js';

/**
 * Vendor page header (Phase R4, shared from Phase R5): optional back link,
 * 26–28px title, one-line purpose and actions on the right — the same type
 * scale as the Phase R3 Reservations pages. `children` sits under the purpose
 * line (meta chips, a status line).
 */
export default function WorkspaceHeader({ back, title, description, actions, children }) {
  return (
    <header className="space-y-1">
      {back && (
        <Link
          {...linkTo(back.to)}
          className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0">
          <h1 className="text-[1.625rem] leading-8 font-semibold tracking-[-0.02em] break-words text-ink sm:text-[1.75rem] sm:leading-9">
            {title}
          </h1>
          {description && <p className="mt-1 text-sm text-ink-soft">{description}</p>}
          {children}
        </div>
        {actions && (
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">{actions}</div>
        )}
      </div>
    </header>
  );
}
