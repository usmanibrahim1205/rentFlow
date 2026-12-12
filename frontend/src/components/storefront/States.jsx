import { CircleAlert, Info, RotateCw } from 'lucide-react';

/** Loading placeholders in the shape of the content to come (no layout jump). */
export function SkeletonGrid({ count = 4, className = '', itemClassName = 'aspect-[4/3]' }) {
  return (
    <div aria-busy="true" className={className}>
      <span className="sr-only" role="status">
        Loading…
      </span>
      {Array.from({ length: count }, (_, n) => (
        <span
          key={n}
          aria-hidden="true"
          className={`block animate-pulse rounded-2xl bg-sf-skeleton ${itemClassName}`}
        />
      ))}
    </div>
  );
}

/** Quiet informational line (empty states, honest footnotes). */
export function QuietNote({ children, className = '', tone = 'light', ...props }) {
  return (
    <p
      {...props}
      className={`flex items-start gap-2 text-xs leading-relaxed ${
        tone === 'dark' ? 'text-sf-on-dark-soft' : 'text-muted'
      } ${className}`}
    >
      <Info aria-hidden="true" strokeWidth={1.75} className="mt-px size-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

/** Storefront load failure with a retry action. */
export function LoadFailure({ what, error, onRetry, className = '' }) {
  return (
    <div
      role="alert"
      className={`flex flex-wrap items-start gap-x-4 gap-y-3 rounded-2xl border border-danger/25 bg-danger-soft/70 px-5 py-4 text-sm ${className}`}
    >
      <CircleAlert aria-hidden="true" strokeWidth={1.75} className="mt-0.5 size-4 text-danger" />
      <div className="min-w-0 flex-1">
        <p className="font-bold text-danger-ink">Could not load {what}.</p>
        {error?.message && <p className="mt-1 text-ink-soft">{error.message}</p>}
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-10 items-center gap-2 rounded-full border border-forest/35 px-3.5 text-sm font-semibold text-forest transition-colors hover:border-forest"
        >
          <RotateCw aria-hidden="true" strokeWidth={1.75} className="size-4" />
          Try again
        </button>
      )}
    </div>
  );
}
