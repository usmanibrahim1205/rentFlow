import { ShoppingBag, UserRound } from 'lucide-react';
import { Outlet, useMatches, useNavigate, useRouterState } from '@tanstack/react-router';
import Link from '../../ui/Link.jsx';
import { navLinkProps } from '../../../lib/routing.js';
import { useAuth } from '../../../features/auth/AuthContext.js';
import AuthSlideshow from '../../../features/auth/AuthSlideshow.jsx';
import NotificationBell from '../../../features/notifications/NotificationBell.jsx';
import { useRentalCart } from '../../../features/rental/RentalCartContext.js';
import DropdownMenu from '../../ui/DropdownMenu.jsx';
import Wordmark from '../../storefront/Wordmark.jsx';
import CustomerFooter from './CustomerFooter.jsx';
import MobileNav from './MobileNav.jsx';
import { useDocumentTitle } from '../../../lib/documentTitle.js';
import AssistantChat from '../../../features/assistant/chat/AssistantChat.jsx';
import AssistantChatProvider from '../../../features/assistant/chat/AssistantChatProvider.jsx';
import BrowsingSync from '../../../features/browsing/BrowsingSync.jsx';

const RECOVERY_ROUTES = new Set(['/forgot-password', '/reset-password', '/verify-email']);
const CHAT_HIDDEN_ON = new Set(['/assistant', '/login', '/register', ...RECOVERY_ROUTES]);
const PRIMARY = [
  { to: '/', label: 'Home' },
  { to: '/equipment', label: 'Equipments' },
  { to: '/packages', label: 'Packages' },
  { to: '/contact', label: 'Contact Us' },
];

const ACCOUNT_LINKS = [
  { to: '/account/reservations', label: 'My reservations' },
  { to: '/account/wishlist', label: 'Wishlist' },
  { to: '/account/notifications', label: 'Notifications' },
  { to: '/account/waitlist', label: 'Availability alerts' },
  { to: '/account/support', label: 'Support' },
  { to: '/account', label: 'Profile' },
];

const VENDOR_ACCOUNT_LINKS = [
  { to: '/vendor', label: 'Vendor portal' },
  { to: '/vendor/account', label: 'Profile' },
];

const VISITOR_LINKS = [
  { to: '/login', label: 'Sign in' },
  { to: '/register', label: 'Create account' },
];

const navLinkClass = ({ isActive }) =>
  `inline-flex h-9 items-center rounded-full px-3.5 text-sm font-semibold transition-colors duration-200 ${
    isActive ? 'bg-forest text-ivory' : 'text-ink-soft hover:bg-sf-hover hover:text-ink'
  }`;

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
          `relative inline-flex size-10 items-center justify-center rounded-full transition-colors hover:bg-sf-hover ${
            isActive ? 'text-forest' : 'text-ink-soft hover:text-ink'
          }`,
      )}
    >
      <ShoppingBag aria-hidden="true" className="size-5" strokeWidth={1.75} />
      {count > 0 && (
        <span
          data-testid="cart-count"
          className="absolute top-0 right-0 min-w-4 rounded-full bg-forest px-1 text-center text-[0.625rem] leading-4 font-bold text-ivory tabular-nums ring-2 ring-ivory"
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
}

function useAccountItems() {
  const { logout, status, user } = useAuth();
  const navigate = useNavigate();
  const signOut = async () => {
    try {
      await logout();
    } finally {
      navigate({ to: '/', replace: true });
    }
  };
  return status === 'authenticated'
    ? [
        ...(user.role === 'vendor' ? VENDOR_ACCOUNT_LINKS : ACCOUNT_LINKS),
        { label: 'Sign out', onSelect: signOut },
      ]
    : VISITOR_LINKS;
}

function AccountControl({ items, user }) {
  return (
    <DropdownMenu
      label={user?.fullName ? `Profile for ${user.fullName}` : 'Profile'}
      iconOnly
      trigger={<UserRound aria-hidden="true" className="size-5" />}
      triggerClassName="inline-flex size-10 items-center justify-center rounded-full bg-forest text-ivory transition-colors hover:bg-pine"
      items={items}
    />
  );
}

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
  const busy = useRouterState({ select: (state) => state.status === 'pending' });
  const pathname = useRouterState({
    select: (state) => state.location.pathname.replace(/\/+$/, ''),
  });
  const catalogue = pathname === '/equipment' || pathname === '/packages';
  const { user } = useAuth();
  const accountItems = useAccountItems();
  const fullBleed = useMatches({
    select: (matches) => matches.some((m) => m.staticData?.fullBleed),
  });

  const signInLayout = pathname === '/login' || pathname === '/register';
  if (signInLayout || RECOVERY_ROUTES.has(pathname)) {
    return (
      <div data-portal="customer" className="bg-porcelain text-ink">
        <BrowsingSync />
        <main
          id="main"
          className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-2 lg:grid-rows-1"
        >
          {signInLayout && <AuthSlideshow />}
          <Outlet />
        </main>
      </div>
    );
  }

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
        <div className="mx-auto flex h-(--sf-header-h) w-full max-w-[100rem] items-center justify-between gap-2 px-4 max-lg:grid max-lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:px-8 xl:px-[4.25%]">
          <div className="flex lg:hidden">
            <MobileNav primary={PRIMARY} account={accountItems} />
          </div>
          <Link to="/" aria-label="rentflow home" className="shrink-0 rounded-xs">
            <Wordmark className="text-[1.5rem] leading-none max-[375px]:text-base lg:text-[1.75rem]" />
          </Link>
          <nav
            aria-label="Primary"
            className="hidden flex-1 items-center justify-center gap-5 whitespace-nowrap lg:flex xl:gap-7"
          >
            {PRIMARY.map(({ to, label }) => (
              <Link key={to} to={to} {...navLinkProps(navLinkClass, { end: to === '/' })}>
                {label}
              </Link>
            ))}
          </nav>

          <div className="flex shrink-0 items-center justify-self-end gap-1 sm:gap-2">
            <NotificationBell showForGuests />
            {user?.role !== 'vendor' && <CartLink />}
            <div className="hidden lg:flex">
              <AccountControl items={accountItems} user={user} />
            </div>
          </div>
        </div>
        <div
          aria-hidden="true"
          className={`absolute inset-x-0 bottom-0 h-0.5 bg-sage transition-opacity duration-300 ${busy ? 'opacity-100' : 'opacity-0'}`}
        />
      </header>

      <main
        id="main"
        tabIndex={-1}
        className={
          fullBleed || catalogue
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
