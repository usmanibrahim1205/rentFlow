import { Navigate, Outlet, useLocation } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import AccessDeniedPage from '../../pages/AccessDeniedPage.jsx';
import { useAuth } from './AuthContext.js';

/**
 * Route guard for signed-in areas. This is a convenience for users — the API
 * enforces the same rules on every request and is the real security boundary.
 */
export default function RequireAuth({ role, loginPath }) {
  const { status, user, signedOut } = useAuth();
  const location = useLocation();

  if (status === 'loading') return <LoadingState label="Checking your session" />;

  if (status !== 'authenticated') {
    // After an explicit sign-out, go home rather than to a sign-in form.
    if (signedOut) return <Navigate to="/" replace />;
    return <Navigate to={loginPath} replace state={{ from: location }} />;
  }

  if (role && user.role !== role) return <AccessDeniedPage />;

  return <Outlet />;
}
