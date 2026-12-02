import Link from '../../ui/Link.jsx';
import { linkTo } from '../../../lib/routing.js';
import { useAuth } from '../../../features/auth/AuthContext.js';
import Wordmark from '../../brand/Wordmark.jsx';
import ApiStatus from '../../status/ApiStatus.jsx';

/**
 * Restrained customer footer. Only existing, working destinations — no
 * invented contact details, social accounts or policy pages — and only ones
 * the header does not already offer under the same name (sign-in and the
 * assistant live in the header).
 */
export default function CustomerFooter() {
  const { status, user } = useAuth();
  const customer = status === 'authenticated' && user.role === 'customer';

  const groups = [
    {
      title: 'Rent',
      links: [
        { to: '/equipment', label: 'All equipment' },
        { to: '/packages', label: 'Packages' },
        { to: '/rental', label: 'Rental cart' },
      ],
    },
    {
      title: 'Account',
      links: customer
        ? [
            { to: '/account/reservations', label: 'My reservations' },
            { to: '/account/waitlist', label: 'Waitlist' },
            { to: '/account/support', label: 'Support' },
          ]
        : [],
    },
  ];

  return (
    <footer className="mt-24 border-t border-line bg-surface">
      <div className="mx-auto grid max-w-storefront gap-10 px-4 py-12 sm:px-6 md:grid-cols-[1.4fr_1fr_1fr] lg:px-8">
        <div className="max-w-xs">
          <Wordmark className="text-xl" />
          <p className="mt-3 text-sm text-ink-soft">
            Camera, lighting, audio and event equipment for hire — priced up front, confirmed by our
            rental team.
          </p>
        </div>
        {groups.map((group) =>
          group.links.length === 0 ? null : (
            <nav key={group.title} aria-label={`${group.title} links`}>
              <h2 className="type-overline text-muted">{group.title}</h2>
              <ul className="mt-3 space-y-1">
                {group.links.map((link) => (
                  <li key={link.to}>
                    <Link
                      {...linkTo(link.to)}
                      className="inline-flex min-h-8 items-center text-sm text-ink-soft underline-offset-4 hover:text-ink hover:underline"
                    >
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ),
        )}
      </div>
      <div className="border-t border-line">
        <div className="mx-auto flex max-w-storefront flex-wrap items-center justify-between gap-3 px-4 py-4 text-xs text-muted sm:px-6 lg:px-8">
          <p>
            Times are Pakistan time (PKT).
            {status === 'unauthenticated' && (
              <>
                {' · '}
                <Link
                  to="/vendor/login"
                  className="underline-offset-2 hover:text-ink hover:underline"
                >
                  Staff sign in
                </Link>
              </>
            )}
          </p>
          <ApiStatus />
        </div>
      </div>
    </footer>
  );
}
