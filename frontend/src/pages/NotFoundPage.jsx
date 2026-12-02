import { useLocation } from '@tanstack/react-router';
import Link from '../components/ui/Link.jsx';
import { buttonClass } from '../components/ui/styles.js';

export default function NotFoundPage() {
  const { pathname } = useLocation();
  const inVendor = pathname.startsWith('/vendor');

  return (
    <section className="max-w-xl py-16">
      <p className="font-mono text-sm text-muted">404</p>
      <h1 className="mt-2 type-title">Page not found</h1>
      <p className="mt-3 text-ink-soft">
        There is no page at <code className="font-mono text-sm break-all">{pathname}</code>.
      </p>
      <Link to={inVendor ? '/vendor' : '/'} className={`${buttonClass('secondary')} mt-6`}>
        {inVendor ? 'Back to the vendor portal' : 'Back to RentFlow'}
      </Link>
    </section>
  );
}
