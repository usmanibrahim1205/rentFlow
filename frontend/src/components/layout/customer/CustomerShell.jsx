import { ChevronDown, ShoppingBag } from 'lucide-react';
import { Outlet, useMatches, useNavigate, useRouterState } from '@tanstack/react-router';
import Link from '../../ui/Link.jsx';
import { linkTo, navLinkProps } from '../../../lib/routing.js';
import { useAuth } from '../../../features/auth/AuthContext.js';
import NotificationBell from '../../../features/notifications/NotificationBell.jsx';
import { useRentalCart } from '../../../features/rental/RentalCartContext.js';
import DropdownMenu from '../../ui/DropdownMenu.jsx';
import Wordmark from '../../storefront/Wordmark.jsx';
import { CONTAINER, sfButton } from '../../storefront/styles.js';
import CustomerFooter from './CustomerFooter.jsx';
import HeaderSearch from './HeaderSearch.jsx';
import MobileNav from './MobileNav.jsx';
import { useDocumentTitle } from '../../../lib/documentTitle.js';
import AssistantChat from '../../../features/assistant/chat/AssistantChat.jsx';
import { useOpenAssistant } from '../../../features/assistant/chat/AssistantChatContext.js';
import AssistantChatProvider from '../../../features/assistant/chat/AssistantChatProvider.jsx';
import BrowsingSync from '../../../features/browsing/BrowsingSync.jsx';

// Pages where the floating chat stays out of the way: the full assistant page
// (same conversation, larger) and the sign-in and registration forms.
const CHAT_HIDDEN_ON = new Set(['/assistant', '/login', '/register']);

/** Primary destinations — existing routes only. Vendors see their portal instead of Ask. */
function primaryNav(user) {
  const items = [
    { to: '/equipment', label: 'Equipment' },
    { to: '/packages', label: 'Packages' },
  ];
  if (user?.role === 'vendor') items.push({ to: '/vendor', label: 'Vendor portal' });
  else items.push({ to: '/assistant', label: 'Ask RentFlow' });
  return items;
}

const ACCOUNT_LINKS = [
  { to: '/account/reservations', label: 'My reservations' },
  { to: '/account/wishlist', label: 'Wishlist' },
  { to: '/account/notifications', label: 'Notifications' },
  { to: '/account/waitlist', label: 'Availability alerts' },
  { to: '/account/support', label: 'Support' },
  { to: '/account', label: 'Profile' },
];

const VENDOR_ACCOUNT_LINKS = [{ to: '/vendor/account', label: 'Profile' }];

// Compact pills (approved C4 navigation): the focus ring hugs the pill instead
// of outlining the full header height.
const navLinkClass = ({ isActive }) =>
  `inline-flex h-9 items-center rounded-full px-3.5 text-sm font-semibold transition-colors duration-200 ${
    isActive ? 'bg-sf-lime-soft text-forest' : 'text-ink-soft hover:bg-sf-hover hover:text-ink'
  }`;

/** Rental cart link with the actual item count (equipment + packages). */
function CartLink() {
  const { count } = useRentalCart();
  const label = count > 0 ? `Rental cart, ${count} item${count === 1 ? '' : 's'}` : 'Rental cart';
  return (
    <Link
      to="/rental"
      aria-label={label}
      title={label}
      {...navLinkProps(
        ({ isActive }) =>
          `relative inline-flex min-h-11 items-center gap-2 rounded-full px-2.5 text-sm font-semibold transition-colors hover:bg-sf-hover ${
            isActive ? 'text-forest' : 'text-ink-soft hover:text-ink'
          }`,
      )}
    >
      <ShoppingBag aria-hidden="true" className="size-5" strokeWidth={1.6} />
      <span className="hidden lg:inline">Rental</span>
      {count > 0 && (
        <span
          data-testid="cart-count"
          className="min-w-5 rounded-full bg-forest px-1.5 text-center text-[0.6875rem] leading-5 font-bold text-ivory tabular-nums"
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
}

function useSignOut() {
  const { logout } = useAuth();
  const navigate = useNavigate();
  return async () => {
    try {
      await logout();
    } finally {
      navigate({ to: '/', replace: true });
    }
  };
}

/** Desktop account control: menu when signed in, sign-in actions otherwise. */
function AccountControl({ onSignOut }) {
  const { status, user } = useAuth();
  if (status === 'loading') return <span className="w-44" aria-hidden="true" />;
  if (status !== 'authenticated') {
    return (
      <div className="flex items-center gap-2">
        <Link
          to="/login"
          className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-semibold text-ink-soft transition-colors hover:bg-sf-hover hover:text-ink"
        >
          Sign in
        </Link>
        <Link to="/register" className={`${sfButton('primary')} min-h-10 px-4`}>
          Create account
        </Link>
      </div>
    );
  }
  const items = (user.role === 'vendor' ? [{ label: 'Vendor portal', to: '/vendor' }] : [])
    .concat(user.role === 'vendor' ? VENDOR_ACCOUNT_LINKS : ACCOUNT_LINKS)
    .map((l) => ({ label: l.label, to: l.to }));
  items.push({ label: 'Sign out', onSelect: onSignOut });
  return (
    <DropdownMenu
      label={user.fullName}
      trigger={
        <>
          <span
            aria-hidden="true"
            className="inline-flex size-7 items-center justify-center rounded-full bg-forest text-xs font-bold text-ivory"
          >
            {user.fullName?.trim()?.[0]?.toUpperCase() ?? '·'}
          </span>
          <span className="max-w-40 truncate">{user.fullName}</span>
          <ChevronDown aria-hidden="true" className="size-4 text-muted" />
        </>
      }
      triggerClassName="inline-flex min-h-11 items-center gap-2 rounded-md pr-2.5 pl-1.5 text-sm font-semibold text-ink transition-colors hover:bg-sf-hover"
      items={items}
    />
  );
}

/**
 * Customer portal frame (Phase C1 — Forest Editorial storefront): ivory header
 * with the wordmark, primary navigation, notifications, rental cart and
 * account; a full-screen menu below `lg`; the Dark Pine footer.
 * `data-portal="customer"` scopes the storefront tokens, faces and radii
 * (styles/index.css) away from the vendor portal. Pages render inside the
 * storefront width unless their route sets `staticData: { fullBleed: true }`.
 */
export default function CustomerShell() {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return (
    <AssistantChatProvider hidden={CHAT_HIDDEN_ON.has(pathname.replace(/\/+$/, '') || '/')}>
      <ShellFrame />
    </AssistantChatProvider>
  );
}

function ShellFrame() {
  useDocumentTitle();
  const openAssistant = useOpenAssistant();
  const busy = useRouterState({ select: (state) => state.status === 'pending' });
  const { user } = useAuth();
  const signOut = useSignOut();
  const fullBleed = useMatches({
    select: (matches) => matches.some((m) => m.staticData?.fullBleed),
  });
  const primary = primaryNav(user);

  return (
    <div data-portal="customer" className="flex min-h-dvh flex-col bg-ivory text-ink">
      <BrowsingSync />
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-forest px-4 py-2 text-sm font-semibold text-ivory focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>
      <header className="sf-header sticky top-0 z-30 bg-ivory">
        <div className={`${CONTAINER} flex h-(--sf-header-h) items-center justify-between gap-4`}>
          <div className="flex min-w-0 items-center gap-10">
            <Link to="/" aria-label="rentflow home" className="shrink-0 rounded-xs">
              <Wordmark className="text-[1.5rem] leading-none lg:text-[1.625rem]" />
            </Link>
            <nav aria-label="Primary" className="hidden items-center gap-1 lg:flex">
              {primary.map((item) => (
                <Link
                  key={item.to}
                  {...linkTo(item.to)}
                  {...navLinkProps(navLinkClass)}
                  onClick={item.to === '/assistant' ? (e) => openAssistant(e) : undefined}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="hidden min-w-0 flex-1 justify-center px-4 lg:flex">
            <HeaderSearch className="w-full max-w-xs" />
          </div>
          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <NotificationBell />
            {user?.role !== 'vendor' && <CartLink />}
            <div className="hidden lg:block">
              <AccountControl onSignOut={signOut} />
            </div>
            <div className="lg:hidden">
              <MobileNav
                primary={primary}
                accountLinks={user?.role === 'vendor' ? VENDOR_ACCOUNT_LINKS : ACCOUNT_LINKS}
                onSignOut={signOut}
              />
            </div>
          </div>
        </div>
        {/* Route-loading rule */}
        <div
          aria-hidden="true"
          className={`absolute inset-x-0 bottom-0 h-0.5 bg-sage transition-opacity duration-300 ${busy ? 'opacity-100' : 'opacity-0'}`}
        />
      </header>

      {/* min-height keeps the footer below the fold while a page loads, so it is not
          pushed down when the content arrives (measured CLS 0.6+ on slow connections). */}
      <main
        id="main"
        tabIndex={-1}
        className={
          fullBleed
            ? 'min-h-[calc(100dvh-var(--sf-header-h))] flex-1 outline-none'
            : 'sf-main-gutter mx-auto min-h-[calc(100dvh-var(--sf-header-h))] w-full max-w-storefront flex-1 outline-none'
        }
      >
        <Outlet />
      </main>

      <CustomerFooter flush={fullBleed} />
      <AssistantChat />
    </div>
  );
}
