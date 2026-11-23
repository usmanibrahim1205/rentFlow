import { Link } from 'react-router';
import { homePathFor, useAuth } from '../features/auth/AuthContext.js';

export default function AccessDeniedPage() {
  const { user } = useAuth();

  return (
    <section className="max-w-xl py-16">
      <p className="font-mono text-sm text-muted">403</p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Access denied</h1>
      <p className="mt-3 text-ink-soft">
        Your account ({user?.email}) does not have access to this area.
      </p>
      <Link
        to={homePathFor(user)}
        className="mt-6 inline-block text-sm font-medium text-accent underline-offset-4 hover:underline"
      >
        Go to your account
      </Link>
    </section>
  );
}
