import { CircleAlert, RotateCw } from 'lucide-react';
import Button from './Button.jsx';

/** Inline error for a failed data load, with a retry button. */
export default function LoadError({ error, onRetry, what = 'this page' }) {
  return (
    <div
      role="alert"
      className="flex gap-3 border-l-2 border-danger bg-danger-soft px-4 py-3 text-sm"
    >
      <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-danger" />
      <div className="min-w-0">
        <p className="font-medium text-danger-ink">Could not load {what}.</p>
        {error?.message && <p className="mt-1 text-ink-soft">{error.message}</p>}
        {onRetry && (
          <Button variant="secondary" size="sm" icon={RotateCw} onClick={onRetry} className="mt-3">
            Try again
          </Button>
        )}
      </div>
    </div>
  );
}
