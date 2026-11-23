import { Link, useLocation } from 'react-router';

export default function NotFoundPage() {
  const { pathname } = useLocation();

  return (
    <section className="max-w-xl py-16">
      <p className="font-mono text-sm text-muted">404</p>
      <h1 className="mt-2 text-2xl font-semibold tracking-tight">Page not found</h1>
      <p className="mt-3 text-ink-soft">
        There is no page at <code className="font-mono text-sm">{pathname}</code>.
      </p>
      <Link
        to="/"
        className="mt-6 inline-block text-sm font-medium text-accent underline-offset-4 hover:underline"
      >
        Back to RentFlow
      </Link>
    </section>
  );
}
