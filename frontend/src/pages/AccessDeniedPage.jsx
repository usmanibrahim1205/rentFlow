import Link from '../components/ui/Link.jsx';
import { linkTo } from '../lib/routing.js';
import { buttonClass } from '../components/ui/styles.js';
import { homePathFor, useAuth } from '../features/auth/AuthContext.js';

export default function AccessDeniedPage() {
  const { user } = useAuth();

  return (
    <section className="max-w-xl py-16">
      <p className="font-mono text-sm text-muted">403</p>
      <h1 className="mt-2 type-title">Access denied</h1>
      <p className="mt-3 text-ink-soft">
        Your account ({user?.email}) does not have access to this area.
      </p>
      <Link {...linkTo(homePathFor(user))} className={`mt-6 ${buttonClass('primary')}`}>
        Go to your account
      </Link>
    </section>
  );
}
