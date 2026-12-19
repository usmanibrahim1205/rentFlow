import { useEffect } from 'react';
import { useLocation } from '@tanstack/react-router';

/**
 * Page titles per route (WCAG 2.4.2 Page Titled, Phase 9F): every route used
 * to share "RentFlow", so browser tabs, history and screen readers could not
 * tell pages apart. Titles name the page, not the record, so no customer or
 * reservation data ends up in browser history. First match wins.
 */
const TITLES = [
  [/^\/$/, 'Camera and event equipment rental'],
  [/^\/equipment\/[^/]+$/, 'Equipment details'],
  [/^\/equipment$/, 'Equipment'],
  [/^\/packages\/[^/]+$/, 'Package details'],
  [/^\/packages$/, 'Packages'],
  [/^\/rental$/, 'Rental cart'],
  [/^\/login$/, 'Sign in'],
  [/^\/register$/, 'Create account'],
  [/^\/register\/google$/, 'Create account'],
  [/^\/forgot-password$/, 'Reset your password'],
  [/^\/reset-password$/, 'Set a new password'],
  [/^\/verify-email$/, 'Verify your email'],
  [/^\/privacy$/, 'Privacy Policy'],
  [/^\/terms$/, 'Terms of Service'],
  [/^\/contact$/, 'Contact us'],
  [/^\/checkout\/[^/]+$/, 'Pay your advance'],
  [/^\/assistant/, 'Ask RentFlow'],
  [/^\/account\/reservations\/[^/]+$/, 'Rental details'],
  [/^\/account\/reservations$/, 'My rentals'],
  [/^\/account\/wishlist$/, 'Wishlist'],
  [/^\/account\/messages\/[^/]+$/, 'Conversation'],
  [/^\/account\/messages$/, 'Messages'],
  [/^\/account\/reviews$/, 'Reviews'],
  [/^\/account\/requests\/[^/]+$/, 'Continue your request'],
  [/^\/account\/notifications$/, 'Notifications'],
  [/^\/account\/waitlist$/, 'Waitlist'],
  [/^\/account\/support\/[^/]+$/, 'Support request'],
  [/^\/account\/support$/, 'Support'],
  [/^\/account$/, 'Your profile'],
  [/^\/vendor\/login$/, 'Staff sign in'],
  [/^\/vendor$/, 'Today’s operations'],
  [/^\/vendor\/reservations\/[^/]+$/, 'Reservation'],
  [/^\/vendor\/reservations$/, 'Reservations'],
  [/^\/vendor\/payments\/[^/]+$/, 'Payment case'],
  [/^\/vendor\/payments$/, 'Payments'],
  [/^\/vendor\/calendar$/, 'Calendar'],
  [/^\/vendor\/inventory\/new$/, 'Add equipment'],
  [/^\/vendor\/inventory\/[^/]+\/edit$/, 'Edit equipment'],
  [/^\/vendor\/inventory\/[^/]+\/units\/new$/, 'Add a unit'],
  [/^\/vendor\/inventory\/[^/]+$/, 'Equipment details'],
  [/^\/vendor\/inventory$/, 'Equipment'],
  [/^\/vendor\/units\/[^/]+\/edit$/, 'Edit unit'],
  [/^\/vendor\/units\/[^/]+$/, 'Physical unit'],
  [/^\/vendor\/categories$/, 'Categories'],
  [/^\/vendor\/packages$/, 'Rental packages'],
  [/^\/vendor\/overview$/, 'Stock summary'],
  [/^\/vendor\/maintenance$/, 'Maintenance'],
  [/^\/vendor\/moderation$/, 'Reviews'],
  [/^\/vendor\/messages\/[^/]+$/, 'Conversation'],
  [/^\/vendor\/messages$/, 'Messages'],
  [/^\/vendor\/flo$/, 'Flo for Business'],
  [/^\/vendor\/analytics$/, 'Analytics'],
  [/^\/vendor\/automation$/, 'Automation'],
  [/^\/vendor\/support\/[^/]+$/, 'Support request'],
  [/^\/vendor\/support$/, 'Support requests'],
  [/^\/vendor\/notifications$/, 'Notifications'],
  [/^\/vendor\/settings$/, 'Settings'],
  [/^\/vendor\/account$/, 'Your profile'],
];

export function titleFor(pathname) {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const match = TITLES.find(([re]) => re.test(path));
  const vendor = path.startsWith('/vendor');
  const page = match ? match[1] : 'Page not found';
  return `${page} · RentFlow${vendor ? ' vendor' : ''}`;
}

/** Keeps `document.title` in step with the current route. */
export function useDocumentTitle() {
  const { pathname } = useLocation();
  useEffect(() => {
    document.title = titleFor(pathname);
  }, [pathname]);
}
