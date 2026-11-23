import { buttonStyles } from './styles.js';

/** Inline error for a failed data load, with a retry button. */
export default function LoadError({ error, onRetry, what = 'this page' }) {
  return (
    <div role="alert" className="border border-danger/30 bg-danger/5 px-4 py-4 text-sm">
      <p className="font-medium text-danger">Could not load {what}.</p>
      {error?.message && <p className="mt-1 text-ink-soft">{error.message}</p>}
      {onRetry && (
        <button type="button" onClick={onRetry} className={`${buttonStyles.small} mt-3`}>
          Try again
        </button>
      )}
    </div>
  );
}
