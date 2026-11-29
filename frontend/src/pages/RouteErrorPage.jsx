import { isRouteErrorResponse, Link, useRouteError } from 'react-router';
import { buttonClass } from '../components/ui/styles.js';
import ErrorState from '../components/feedback/ErrorState.jsx';
import NotFoundPage from './NotFoundPage.jsx';

/** Error boundary for route rendering and lazy-loading failures. */
export default function RouteErrorPage() {
  const error = useRouteError();

  if (isRouteErrorResponse(error) && error.status === 404) {
    return <NotFoundPage />;
  }

  if (import.meta.env.DEV) {
    console.error(error);
  }

  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : 'This page failed to load. Try again, or return to the start page.';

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
export function RootErrorPage() {
  return (
    <div className="mx-auto max-w-6xl px-6">
      <RouteErrorPage />
    </div>
  );
}
