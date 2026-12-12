import Link from '../../ui/Link.jsx';
import { linkTo } from '../../../lib/routing.js';
import { useAuth } from '../../../features/auth/AuthContext.js';
import Wordmark from '../../storefront/Wordmark.jsx';
import { useOpenAssistant } from '../../../features/assistant/chat/AssistantChatContext.js';
import { CONTAINER } from '../../storefront/styles.js';

/**
 * Dark Pine storefront footer (Phase C1). Only existing, working destinations (contact details live on /contact) —
 * no invented contact details or social accounts. Groups follow
 * the visitor's state: account pages for customers, sign-in for visitors. The
 * API/database indicator lives in the vendor portal only.
 */
export default function CustomerFooter({ flush = false }) {
  const { status, user } = useAuth();
  const customer = status === 'authenticated' && user.role === 'customer';
  const vendor = status === 'authenticated' && user.role === 'vendor';
  const openAssistant = useOpenAssistant();

  const groups = [
    {
      title: 'Explore',
      links: [
        { to: '/equipment', label: 'All equipment' },
        { to: '/packages', label: 'Packages' },
        ...(vendor ? [] : [{ to: '/assistant', label: 'Ask RentFlow' }]),
        { to: '/contact', label: 'Contact us' },
      ],
    },
    {
      title: 'Your rental',
      links: [
        ...(vendor ? [] : [{ to: '/rental', label: 'Rental cart' }]),
        ...(customer
          ? [
              { to: '/account/reservations', label: 'My reservations' },
              { to: '/account/waitlist', label: 'Waitlist' },
            ]
          : []),
        ...(status === 'unauthenticated'
          ? [
              { to: '/login', label: 'Sign in' },
              { to: '/register', label: 'Create account' },
            ]
          : []),
      ],
    },
    {
      title: 'Account',
      links: customer
        ? [
            { to: '/account/support', label: 'Support requests' },
            { to: '/account', label: 'Profile' },
          ]
        : [],
    },
  ].filter((group) => group.links.length > 0);

  return (
    <footer
      data-surface="inverse"
      className={`relative overflow-hidden bg-pine text-sf-on-dark-soft ${flush ? '' : 'mt-16 sm:mt-20 lg:mt-24'}`}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-40 -right-24 size-[28rem] rounded-full bg-[radial-gradient(closest-side,rgb(130_150_109/0.16),transparent)]"
      />
      <div
        className={`${CONTAINER} relative grid grid-cols-2 gap-x-6 gap-y-7 py-10 sm:gap-y-9 sm:py-12 md:grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(0,1fr))] md:gap-8 md:py-14 lg:py-16`}
      >
        <div className="col-span-2 md:col-span-1 md:border-r md:border-ivory/10 md:pr-8">
          <Link
            to="/"
            aria-label="rentflow, back to the homepage"
            className="inline-block rounded-xs"
          >
            <Wordmark tone="dark" className="text-[1.625rem] leading-none sm:text-[1.875rem]" />
          </Link>
          <p className="mt-2 font-serif text-lg text-ivory/90 sm:mt-3 sm:text-xl">
            Create more. Own less.
          </p>
          <p className="mt-2 max-w-sm text-sm leading-relaxed sm:mt-4 sm:max-w-xs">
            Camera, lighting, audio and event equipment for hire — priced up front, confirmed by our
            rental team.
          </p>
        </div>
        {groups.map((group) => (
          <nav key={group.title} aria-label={`${group.title} links`}>
            <h2 className="text-sm font-bold text-ivory">{group.title}</h2>
            <ul className="mt-2 sm:mt-3 sm:space-y-0.5">
              {group.links.map((link) => (
                <li key={link.to}>
                  <Link
                    {...linkTo(link.to)}
                    onClick={link.to === '/assistant' ? (e) => openAssistant(e) : undefined}
                    className="inline-flex min-h-10 items-center text-sm transition-colors duration-300 hover:text-ivory sm:min-h-9"
                  >
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="relative border-t border-ivory/10">
        <div
          className={`${CONTAINER} flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-5 text-xs text-sf-on-dark-muted ${vendor ? '' : 'max-sm:pb-[calc(5.25rem+env(safe-area-inset-bottom))]'}`}
        >
          <p>
            © {new Date().getFullYear()} RentFlow
            {' · '}
            <Link
              to="/privacy"
              className="inline-flex min-h-9 items-center underline-offset-4 transition-colors hover:text-ivory hover:underline"
            >
              Privacy Policy
            </Link>
            {' · '}
            <Link
              to="/terms"
              className="inline-flex min-h-9 items-center underline-offset-4 transition-colors hover:text-ivory hover:underline"
            >
              Terms of Service
            </Link>
          </p>
          <p>
            Times are shown in Pakistan Standard Time (PKT)
            {status === 'unauthenticated' && (
              <>
                {' · '}
                <Link
                  to="/vendor/login"
                  className="inline-flex min-h-9 items-center underline-offset-4 transition-colors hover:text-ivory hover:underline"
                >
                  Staff sign in
                </Link>
              </>
            )}
          </p>
        </div>
      </div>
    </footer>
  );
}
