import { createFileRoute } from '@tanstack/react-router';
import RequireAuth from '../../features/auth/RequireAuth.jsx';

/** Signed-in customers only (pathless guard around the assistant and account area). */
export const Route = createFileRoute('/_customer/_signedIn')({
  component: () => <RequireAuth role="customer" loginPath="/login" />,
});
