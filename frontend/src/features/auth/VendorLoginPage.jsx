import { ArrowLeft } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import Wordmark from '../../components/brand/Wordmark.jsx';
import LoginForm from './LoginForm.jsx';

/**
 * `/vendor/login` (Phase 9D): the vendor workspace sign-in. Standalone (no
 * customer header), carbon frame, deliberately unlike customer registration.
 * Vendor-only authentication: the server decides by the account's role.
 */
export default function VendorLoginPage() {
  return (
    <div
      data-surface="inverse"
      className="flex min-h-dvh flex-col bg-inverse px-4 py-6 text-on-inverse sm:px-8"
    >
      <div className="flex items-center justify-between gap-4">
        <Wordmark tone="inverse" className="text-xl" />
        <Link
          to="/"
          className="inline-flex min-h-10 items-center gap-1.5 text-sm text-on-inverse-muted hover:text-on-inverse"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          Customer storefront
        </Link>
      </div>

      <main className="flex flex-1 items-center justify-center py-10">
        <section
          aria-labelledby="vendor-login-title"
          className="w-full max-w-sm border border-line-inverse bg-surface p-6 text-ink sm:p-8"
          // The form panel is light: restore the default (carbon) focus ring inside it.
          data-surface="default"
        >
          <p className="type-overline text-muted">Vendor workspace</p>
          <h1 id="vendor-login-title" className="mt-2 type-title">
            Staff sign in
          </h1>
          <p className="mt-2 text-sm text-ink-soft">
            For RentFlow business staff. Staff accounts are issued by the business, not through
            public sign-up.
          </p>
          <div className="mt-6">
            <LoginForm portal="vendor" revealPassword />
          </div>
          <p className="mt-6 border-t border-line pt-4 text-sm text-ink-soft">
            Renting equipment?{' '}
            <Link to="/login" className="font-medium text-ink underline underline-offset-4">
              Customer sign in
            </Link>
          </p>
        </section>
      </main>
    </div>
  );
}
