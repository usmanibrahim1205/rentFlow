import Link from '../components/ui/Link.jsx';
import { buttonClass } from '../components/ui/styles.js';
import ErrorState from '../components/feedback/ErrorState.jsx';

/**
 * Error boundary for route rendering and page-loading failures (TanStack Router
 * `errorComponent`, which receives the error as a prop). Unknown paths never get
 * here: they render the not-found page.
 */
export default function RouteErrorPage({ error }) {
  if (import.meta.env.DEV) {
    console.error(error);
  }

  const message = 'This page failed to load. Try again, or return to the start page.';

  return (
    <ErrorState
      title="Something went wrong"
      message={message}
      action={
        <div className="flex gap-4 text-sm font-medium">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className={buttonClass('primary')}
          >
            Reload page
          </button>
          <Link to="/" className="px-1 py-2 text-ink-soft underline-offset-4 hover:underline">
            Go to start page
          </Link>
        </div>
      }
    />
  );
}

/** Used when the app shell itself fails, so there is no surrounding layout. */
export function RootErrorPage({ error }) {
  return (
    <div className="mx-auto max-w-6xl px-6">
      <RouteErrorPage error={error} />
    </div>
  );
}
