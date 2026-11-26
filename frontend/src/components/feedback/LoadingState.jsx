import { LoaderCircle } from 'lucide-react';

/**
 * Loading indicator for a page or section, announced politely. `inline`
 * renders it compactly inside a section instead of a page-height block.
 */
export default function LoadingState({ label = 'Loading', inline = false }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex items-center gap-3 text-muted ${inline ? 'py-4' : 'py-16'}`}
    >
      <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
      <span className="text-sm">{label}…</span>
    </div>
  );
}

/** Placeholder block for content whose shape is known (tables, metrics). */
export function Skeleton({ className = 'h-4 w-full' }) {
  return (
    <span aria-hidden="true" className={`block animate-pulse rounded-xs bg-sunken ${className}`} />
  );
}
