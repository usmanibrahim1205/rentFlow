import { ArrowLeft, MapPinOff } from 'lucide-react';
import { useLocation } from '@tanstack/react-router';
import Link from '../components/ui/Link.jsx';
import Card from '../components/ui/Card.jsx';
import IconTile from '../components/ui/IconTile.jsx';
import { buttonClass } from '../components/ui/styles.js';

/** Unknown address. Inside the vendor portal it uses the vendor Card (Phase R5). */
export default function NotFoundPage() {
  const { pathname } = useLocation();
  const inVendor = pathname.startsWith('/vendor');

  if (inVendor)
    return (
      <div className="pt-6 pb-10 sm:pt-7">
        <Card className="mx-auto max-w-xl p-6 sm:p-8">
          <IconTile icon={MapPinOff} />
          <p className="mt-4 font-mono text-xs text-muted">404</p>
          <h1 className="mt-1 text-[1.5rem] leading-8 font-semibold tracking-[-0.02em] text-ink">
            Page not found
          </h1>
          <p className="mt-2 text-sm text-ink-soft">
            There is no page at{' '}
            <code className="rounded-xs bg-sunken px-1 font-mono text-[0.8125rem] break-all">
              {pathname}
            </code>
            . It may have moved, or the link may be mistyped.
          </p>
          <Link to="/vendor" className={`${buttonClass('secondary')} mt-6`}>
            <ArrowLeft aria-hidden="true" />
            Back to the vendor portal
          </Link>
        </Card>
      </div>
    );

  return (
    <section className="max-w-xl py-16">
      <p className="font-mono text-sm text-muted">404</p>
      <h1 className="mt-2 type-title">Page not found</h1>
      <p className="mt-3 text-ink-soft">
        There is no page at <code className="font-mono text-sm break-all">{pathname}</code>.
      </p>
      <Link to="/" className={`${buttonClass('secondary')} mt-6`}>
        Back to RentFlow
      </Link>
    </section>
  );
}
