import { ArrowLeft, CalendarCheck2, ShieldCheck, Wrench } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import Wordmark from '../../components/brand/Wordmark.jsx';
import LoginForm from './LoginForm.jsx';

const POINTS = [
  { icon: CalendarCheck2, text: 'Confirm requests, hand over and take back equipment.' },
  { icon: Wrench, text: 'Track inspections, repairs and equipment health.' },
  { icon: ShieldCheck, text: 'Staff accounts only — issued by the business.' },
];

/**
 * `/vendor/login` (Phase 9D, restyled in Phase R5): the vendor workspace
 * sign-in. Standalone (no customer header), carbon frame with the vendor face
 * (Geist, vendor radii) and a white form card. Vendor-only authentication:
 * the server decides by the account's role.
 */
export default function VendorLoginPage() {
  return (
    <div
      data-surface="inverse"
      data-portal="vendor"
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
        <div className="grid w-full max-w-4xl items-center gap-10 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <div className="hidden lg:block">
            <p className="inline-flex items-center gap-2 text-[0.6875rem] font-semibold tracking-[0.08em] text-on-inverse-muted uppercase">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-brand-mark" />
              RentFlow for rental staff
            </p>
            <p className="mt-3 max-w-sm text-[1.75rem] leading-9 font-semibold tracking-[-0.02em] text-on-inverse">
              Run the rental floor from one place.
            </p>
            <ul className="mt-6 space-y-3 text-sm text-on-inverse-muted">
              {POINTS.map(({ icon: Icon, text }) => (
                <li key={text} className="flex items-start gap-3">
                  <span
                    aria-hidden="true"
                    className="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-inverse-raised text-brand-mark"
                  >
                    <Icon strokeWidth={1.75} className="size-4" />
                  </span>
                  <span className="pt-1.5">{text}</span>
                </li>
              ))}
            </ul>
          </div>

          <section
            aria-labelledby="vendor-login-title"
            className="mx-auto w-full max-w-sm rounded-xl border border-line-inverse bg-surface p-6 text-ink shadow-card sm:p-8 lg:max-w-none"
            // The form panel is light: restore the default (Deep Forest) focus ring inside it.
            data-surface="default"
          >
            <p className="text-[0.6875rem] font-semibold tracking-[0.08em] text-muted uppercase">
              Vendor workspace
            </p>
            <h1
              id="vendor-login-title"
              className="mt-2 text-[1.5rem] leading-8 font-semibold tracking-[-0.02em] text-ink"
            >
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
        </div>
      </main>
    </div>
  );
}
