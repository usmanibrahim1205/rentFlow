import { Outlet, useLocation } from '@tanstack/react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { returnLocation, Redirect } from '../../lib/routing.js';
import AccessDeniedPage from '../../pages/AccessDeniedPage.jsx';
import { useAuth } from './AuthContext.js';

/**
 * Route guard for signed-in areas. This is a convenience for users — the API
 * enforces the same rules on every request and is the real security boundary.
 * Renders `children` (or the child route) once the right role is signed in.
 */
export default function RequireAuth({ role, loginPath, children = <Outlet /> }) {
  const { status, user, signedOut, error, retrySession } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <LoadingState label="Checking your session" />;

  // The server could not be asked (rate limit, restart, network): not a sign-out, so offer a
  // retry instead of a sign-in page (Batch F closure).
  if (status === 'unavailable') {
    return (
      <div className="mx-auto max-w-xl px-4 py-10">
        <LoadError error={error} onRetry={retrySession} what="your session" />
      </div>
    );
  }

  if (status !== 'authenticated') {
    // After an explicit sign-out, go home rather than to a sign-in form.
    if (signedOut) return <Redirect to="/" replace />;
    return <Redirect to={loginPath} replace state={{ from: returnLocation(location) }} />;
  }

  if (role && user.role !== role) return <AccessDeniedPage />;

  return children;
}
