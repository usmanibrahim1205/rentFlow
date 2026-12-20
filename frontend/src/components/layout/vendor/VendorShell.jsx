import {
  BarChart3,
  Boxes,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Menu,
  MessageCircle,
  Package,
  PackageOpen,
  Settings,
  ShieldCheck,
  Siren,
  Sparkles,
  Star,
  Bell,
  Store,
  Tags,
  UserRound,
  Wallet,
  Workflow,
  Wrench,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate, useRouterState } from '@tanstack/react-router';
import Link from '../../ui/Link.jsx';
import BusinessAssistantPage from '../../../features/business-assistant/BusinessAssistantPage.jsx';
import { VendorFloSelectionProvider } from '../../../features/business-assistant/VendorFloSelection.jsx';
import { isBusinessWorkspace } from '../../../features/business-assistant/vendorPageContext.js';
import { linkTo } from '../../../lib/routing.js';
import { useAuth } from '../../../features/auth/AuthContext.js';
import NotificationBell from '../../../features/notifications/NotificationBell.jsx';
import { useUnreadMessages } from '../../../features/messaging/useMessaging.js';
import { useVisualViewport } from '../../../lib/useVisualViewport.js';
import Wordmark from '../../brand/Wordmark.jsx';
import ApiStatus from '../../status/ApiStatus.jsx';
import Dialog from '../../ui/Dialog.jsx';
import DropdownMenu from '../../ui/DropdownMenu.jsx';
import IconButton from '../../ui/IconButton.jsx';

/**
 * Vendor navigation (Phase 9D) — existing routes only, grouped by job.
 * `also`: extra path prefixes that keep an item active (unit pages belong to Equipment).
 */
const VENDOR_NAV = [
  {
    group: 'Operations',
    items: [
      { to: '/vendor', label: 'Overview', icon: LayoutDashboard, end: true },
      { to: '/vendor/attention', label: 'Needs attention', icon: Siren },
      { to: '/vendor/reservations', label: 'Reservations', icon: ClipboardList },
      { to: '/vendor/payments', label: 'Payments', icon: Wallet },
      { to: '/vendor/calendar', label: 'Calendar', icon: CalendarDays },
    ],
  },
  {
    group: 'Inventory',
    items: [
      { to: '/vendor/inventory', label: 'Equipment', icon: Package, also: ['/vendor/units'] },
      { to: '/vendor/categories', label: 'Categories', icon: Tags },
      { to: '/vendor/packages', label: 'Packages', icon: PackageOpen },
      { to: '/vendor/overview', label: 'Stock summary', icon: Boxes },
    ],
  },
  {
    group: 'Service',
    items: [
      { to: '/vendor/messages', label: 'Messages', icon: MessageCircle, badge: 'messages' },
      { to: '/vendor/reviews', label: 'Reviews', icon: Star },
      { to: '/vendor/maintenance', label: 'Maintenance', icon: Wrench },
      { to: '/vendor/support', label: 'Support', icon: LifeBuoy },
      // Only staff an operator granted the moderator capability see this.
      { to: '/vendor/moderation', label: 'Moderation', icon: ShieldCheck, moderator: true },
    ],
  },
  {
    group: 'Insight',
    items: [
      // Batch AI-2: the business assistant (read-only answers from the shop's records).
      { to: '/vendor/flo', label: 'Flo for Business', icon: Sparkles },
      { to: '/vendor/analytics', label: 'Analytics', icon: BarChart3 },
      { to: '/vendor/automation', label: 'Automation', icon: Workflow },
    ],
  },
  { group: 'System', items: [{ to: '/vendor/settings', label: 'Settings', icon: Settings }] },
];

// Top-bar-only destinations, for the breadcrumb.
const EXTRA = [
  { to: '/vendor/notifications', label: 'Notifications', group: 'Account' },
  { to: '/vendor/account', label: 'Profile', group: 'Account' },
];

function isActive(item, pathname) {
  if (item.end) return pathname === item.to || pathname === `${item.to}/`;
  return [item.to, ...(item.also ?? [])].some(
    (p) => pathname === p || pathname.startsWith(`${p}/`),
  );
}

/** Where am I: "Inventory / Equipment" for the breadcrumb. */
function contextFor(pathname) {
  for (const { group, items } of VENDOR_NAV) {
    const item = items.find((i) => isActive(i, pathname));
    if (item) return { group, label: item.label, to: item.to };
  }
  const extra = EXTRA.find((e) => pathname.startsWith(e.to));
  return extra
    ? { group: extra.group, label: extra.label, to: extra.to }
    : { group: 'Vendor', label: '' };
}

/**
 * Reveal-on-expand text inside the sidebar rail: hidden while the rail is
 * collapsed, fading in as it slides open on hover or keyboard focus. The text
 * stays in the DOM, so links keep their accessible names when collapsed.
 */
const RAIL_TEXT = 'rail-text whitespace-nowrap'; // motion lives in styles/index.css (.vendor-rail)

/**
 * Grouped navigation. `rail`: the Dark Pine sidebar — a 72px icon rail whose
 * labels appear as it expands (light-sage active item with Dark Pine text, 8.7:1).
 * Otherwise the light drawer used below `lg`. Icons keep a fixed position in
 * both states, so nothing jumps while the rail slides.
 */
function NavList({ pathname, rail = false, onNavigate }) {
  const { user } = useAuth();
  const unread = useUnreadMessages('vendor');
  const moderator = user?.capabilities?.includes('moderator');
  return (
    <div className={rail ? 'space-y-4' : 'space-y-5'}>
      {VENDOR_NAV.map(({ group, items }) => (
        <div key={group}>
          <p
            className={`px-3 text-[0.6875rem] leading-5 font-semibold tracking-[0.08em] uppercase ${
              rail ? `text-on-inverse-muted/80 ${RAIL_TEXT}` : 'text-muted'
            }`}
          >
            {group}
          </p>
          <ul className={`mt-1 space-y-0.5 ${rail ? 'rail-fit' : ''}`}>
            {items
              .filter((item) => !item.moderator || moderator)
              .map((item) => {
                const active = isActive(item, pathname);
                const count = item.badge === 'messages' ? unread.messages : 0;
                const Icon = item.icon;
                const tone = active
                  ? rail
                    ? 'bg-brand-mark font-semibold text-carbon'
                    : 'bg-brand font-semibold text-on-brand'
                  : rail
                    ? 'text-on-inverse-muted hover:bg-inverse-raised hover:text-on-inverse'
                    : 'text-ink-soft hover:bg-hover hover:text-ink';
                return (
                  <li key={item.to}>
                    {/* Link, not NavLink: NavLink would replace aria-current with its own
                      path match, losing nested sections such as unit pages under Equipment. */}
                    <Link
                      {...linkTo(item.to)}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={`flex min-h-9 items-center gap-3 overflow-hidden rounded-md text-sm transition-colors duration-(--duration-fast) ease-standard ${
                        rail ? 'pr-3 pl-[0.9375rem]' : 'min-h-11 px-3'
                      } ${tone}`}
                    >
                      <span className="relative shrink-0">
                        <Icon aria-hidden="true" className="size-[1.125rem]" strokeWidth={1.75} />
                        {count > 0 && (
                          <span
                            aria-hidden="true"
                            className="absolute -top-1 -right-1 size-2 rounded-full bg-brand ring-2 ring-inverse"
                          />
                        )}
                      </span>
                      <span className={rail ? `truncate ${RAIL_TEXT}` : 'truncate'}>
                        {item.label}
                        {count > 0 && (
                          <span className="ml-1.5 tabular-nums">
                            ({count > 99 ? '99+' : count}
                            <span className="sr-only"> unread</span>)
                          </span>
                        )}
                      </span>
                    </Link>
                  </li>
                );
              })}
          </ul>
        </div>
      ))}
    </div>
  );
}

// Rail scroll choreography (timings pair with .vendor-rail in styles/index.css).
const RAIL_INTENT_MS = 140; // hover delay before the rail opens
const REVEAL_DELAY_MS = 260; // let the rail start opening before scrolling to the active item
const REVEAL_MS = 560;
const RESET_MS = 800; // slow glide back to the top once the rail closes
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Keeps the collapsed rail's navigation scrolled to the top. When the rail is
 * left (pointer out, keyboard focus gone) the list glides slowly back to the
 * top; when it opens on hover and the current page's item sits below (or
 * above) the visible area, the list glides down to reveal it. Manual wheel or
 * touch scrolling cancels a glide; reduced motion jumps instead of animating.
 */
function useRailScroll(railRef, navRef) {
  useEffect(() => {
    const rail = railRef.current;
    const nav = navRef.current;
    if (!rail || !nav) return undefined;
    let frame = 0;
    let timer = 0;

    const stop = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = 0;
      timer = 0;
    };
    const glideTo = (target, duration) => {
      cancelAnimationFrame(frame);
      const to = Math.max(0, Math.min(target, nav.scrollHeight - nav.clientHeight));
      const from = nav.scrollTop;
      if (Math.abs(to - from) < 1) return;
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        nav.scrollTop = to;
        return;
      }
      const start = performance.now();
      const step = (now) => {
        const t = Math.min(1, (now - start) / duration);
        nav.scrollTop = from + (to - from) * easeInOut(t);
        frame = t < 1 ? requestAnimationFrame(step) : 0;
      };
      frame = requestAnimationFrame(step);
    };
    // Mirrors the CSS: the rail is open while hovered or holding *keyboard* focus
    // (a mouse-clicked link keeps focus but does not keep the rail open).
    const isOpen = () => {
      try {
        return rail.matches(':hover') || Boolean(rail.querySelector(':focus-visible'));
      } catch {
        return rail.matches(':hover');
      }
    };

    const revealActive = () => {
      const item = nav.querySelector('[aria-current="page"]');
      if (!item) return;
      const view = nav.getBoundingClientRect();
      const box = item.getBoundingClientRect();
      const margin = 16;
      if (box.bottom > view.bottom - margin) {
        glideTo(nav.scrollTop + box.bottom - view.bottom + margin, REVEAL_MS);
      } else if (box.top < view.top + margin) {
        glideTo(nav.scrollTop + box.top - view.top - margin, REVEAL_MS);
      }
    };
    const onEnter = () => {
      stop();
      timer = setTimeout(revealActive, RAIL_INTENT_MS + REVEAL_DELAY_MS);
    };
    const onLeave = () => {
      stop();
      // Focus inside keeps the rail open (keyboard users); only reset once it is closed.
      timer = setTimeout(() => {
        if (!isOpen()) glideTo(0, RESET_MS);
      }, 0);
    };
    const onFocusOut = (event) => {
      if (!rail.contains(event.relatedTarget)) onLeave();
    };
    const onManualScroll = () => cancelAnimationFrame(frame);

    nav.scrollTop = 0;
    rail.addEventListener('pointerenter', onEnter);
    rail.addEventListener('pointerleave', onLeave);
    rail.addEventListener('focusout', onFocusOut);
    nav.addEventListener('wheel', onManualScroll, { passive: true });
    nav.addEventListener('touchstart', onManualScroll, { passive: true });
    return () => {
      stop();
      rail.removeEventListener('pointerenter', onEnter);
      rail.removeEventListener('pointerleave', onLeave);
      rail.removeEventListener('focusout', onFocusOut);
      nav.removeEventListener('wheel', onManualScroll);
      nav.removeEventListener('touchstart', onManualScroll);
    };
  }, [railRef, navRef]);
}

const initialOf = (name = '') =>
  name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');

function AccountMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  if (!user) return null;
  return (
    <DropdownMenu
      label={user.fullName}
      trigger={
        <>
          <span
            aria-hidden="true"
            className="flex size-8 items-center justify-center rounded-full bg-sunken text-xs font-semibold text-ink ring-1 ring-line"
          >
            {initialOf(user.fullName)}
          </span>
          {/* sr-only on phones keeps the accessible name when only the initials show */}
          <span className="sr-only font-medium sm:not-sr-only sm:max-w-40 sm:truncate">
            {user.fullName}
          </span>
          <ChevronDown aria-hidden="true" className="size-4 text-muted" />
        </>
      }
      triggerClassName="inline-flex min-h-10 items-center gap-2.5 rounded-md pr-2 pl-1 text-sm text-ink transition-colors duration-(--duration-fast) hover:bg-hover aria-expanded:bg-hover"
      items={[
        { label: 'Profile', to: '/vendor/account', icon: UserRound },
        { label: 'Notifications', to: '/vendor/notifications', icon: Bell },
        { label: 'Customer storefront', to: '/', icon: Store },
        {
          label: 'Sign out',
          icon: LogOut,
          onSelect: async () => {
            try {
              await logout();
            } finally {
              navigate({ to: '/', replace: true });
            }
          },
        },
      ]}
    />
  );
}

/**
 * Vendor workspace (Phase 9D, redesigned in Phase R1): carbon sidebar with
 * grouped navigation on `lg+` (an icon rail that slides open on hover; motion in
 * styles/index.css), a compact top bar with the breadcrumb, notifications and account,
 * and a navigation drawer below `lg`. `data-portal="vendor"` switches the
 * subtree to the vendor tokens (Geist, vendor radii) — see styles/index.css.
 */
export default function VendorShell() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const busy = useRouterState({ select: (state) => state.status === 'pending' });
  const [drawer, setDrawer] = useState(false);
  const context = contextFor(pathname);
  const railRef = useRef(null);
  const railNavRef = useRef(null);
  const frame = useRef(null);
  const chatRoute = isBusinessWorkspace(pathname) || isActive({ to: '/vendor/messages' }, pathname);
  useRailScroll(railRef, railNavRef);
  useVisualViewport(frame, chatRoute, '(max-width: 1023px)');

  return (
    <div
      ref={frame}
      data-portal="vendor"
      className="min-h-dvh bg-canvas text-ink lg:grid lg:grid-cols-[4.5rem_minmax(0,1fr)]"
    >
      <a
        href="#vendor-main"
        className="sr-only z-50 rounded-md bg-brand px-4 py-2 text-sm font-medium text-on-brand focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to content
      </a>

      {/* The rail always occupies 72px of the grid; its panel slides open over the
          page on hover or keyboard focus (with a short hover delay, so passing the
          pointer across it does not flash it open) and closes when left. */}
      <aside
        data-surface="inverse"
        aria-label="Vendor workspace"
        className="relative z-40 hidden lg:sticky lg:top-0 lg:block lg:h-dvh"
      >
        <div
          ref={railRef}
          className="vendor-rail absolute inset-y-0 left-0 flex flex-col overflow-hidden bg-inverse"
        >
          <div className="relative h-[4.75rem] shrink-0">
            <Link to="/vendor" className="absolute top-5 left-[1.125rem] block rounded-md">
              <span
                aria-hidden="true"
                className="flex size-9 items-center justify-center rounded-md bg-inverse-raised font-display text-lg font-semibold tracking-[-0.04em] text-on-inverse rail-mark"
              >
                <img
                  src="/brand/rentflow-mark-inverse.png"
                  alt=""
                  className="block h-5 w-auto max-w-none"
                  draggable="false"
                />
              </span>
              <span className={`absolute top-0 left-1.5 ${RAIL_TEXT}`}>
                <Wordmark tone="inverse" className="text-[1.375rem] leading-7" />
              </span>
              {/* Name from content ("RentFlow vendor portal": the logo's alt text), so it contains the visible wordmark. */}{' '}
              <span className="sr-only">vendor portal</span>
            </Link>
            <p className={`absolute top-12 left-6 text-xs text-on-inverse-muted ${RAIL_TEXT}`}>
              Vendor portal
            </p>
          </div>
          <nav
            ref={railNavRef}
            aria-label="Vendor portal"
            className="scrollbar-subtle min-h-0 w-60 flex-1 overflow-x-hidden overflow-y-auto px-3 pb-4"
          >
            <NavList pathname={pathname} rail />
          </nav>
          <div className="w-60 shrink-0 px-3 pt-2 pb-4">
            <ApiStatus variant="panel" className="rail-fit" textClassName="rail-text" />
          </div>
        </div>
      </aside>

      <div data-vendor-content className="flex min-w-0 flex-col">
        <header className="sticky top-0 z-30 shrink-0 border-b border-line bg-surface">
          <div className="flex h-15 items-center gap-2 px-4 sm:gap-3 sm:px-6 lg:px-8">
            <div className="-ml-2 lg:hidden">
              <IconButton
                icon={Menu}
                label="Open navigation"
                aria-expanded={drawer}
                onClick={() => setDrawer(true)}
                className="max-lg:size-11"
              />
            </div>
            <Link
              to="/vendor"
              aria-label="rentflow vendor portal home"
              className="min-w-0 lg:hidden"
            >
              <Wordmark className="text-lg" />
            </Link>
            <nav aria-label="Breadcrumb" className="hidden min-w-0 sm:block">
              <ol className="flex min-w-0 items-center text-sm">
                <li className="text-muted">{context.group}</li>
                {context.label && (
                  <li className="flex min-w-0 items-center">
                    <span aria-hidden="true" className="px-2 text-line-strong">
                      /
                    </span>
                    <span aria-current="page" className="truncate font-semibold text-ink">
                      {context.label}
                    </span>
                  </li>
                )}
              </ol>
            </nav>
            <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
              <NotificationBell />
              <span aria-hidden="true" className="hidden h-6 w-px bg-line sm:block" />
              <AccountMenu />
            </div>
          </div>
          <div
            aria-hidden="true"
            className={`h-0.5 origin-left bg-brand transition-opacity duration-(--duration-base) ${busy ? 'opacity-100' : 'opacity-0'}`}
          />
        </header>

        <main
          id="vendor-main"
          tabIndex={-1}
          className={`w-full min-w-0 flex-1 px-4 outline-none sm:px-6 lg:px-8 ${isBusinessWorkspace(pathname) ? 'pb-12' : 'pb-24'}`}
        >
          <div data-vendor-page className="mx-auto w-full max-w-wide">
            <VendorFloSelectionProvider key={user?.id}>
              <Outlet />
              <BusinessAssistantPage />
            </VendorFloSelectionProvider>
          </div>
        </main>
      </div>

      <Dialog
        open={drawer}
        onClose={() => setDrawer(false)}
        title="Vendor portal"
        placement="right"
      >
        {drawer && (
          <nav aria-label="Vendor navigation">
            <NavList pathname={pathname} onNavigate={() => setDrawer(false)} />
            <div className="mt-6 border-t border-line pt-4">
              <ApiStatus />
            </div>
          </nav>
        )}
      </Dialog>
    </div>
  );
}
