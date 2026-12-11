import { createFileRoute } from '@tanstack/react-router';
import CustomerShell from '../../components/layout/customer/CustomerShell.jsx';
import { RootErrorPage } from '../../pages/RouteErrorPage.jsx';

/**
 * Customer storefront and account (customer shell, Phase 9B). A pathless layout:
 * it adds the shell around its child routes without adding a URL segment. Page
 * errors render inside the shell (router `defaultErrorComponent`); this one only
 * catches a failure of the shell itself.
 */
export const Route = createFileRoute('/_customer')({
  // Storefront only (Phase C3): replaces the root viewport tag (deepest route wins).
  // viewport-fit=cover lets the safe-area insets reach the page (notch, home
  // indicator); resizes-content makes Android shrink the layout for the keyboard,
  // so the chat composer stays above it. The vendor portal keeps the root tag.
  head: () => ({
    meta: [
      {
        name: 'viewport',
        content:
          'width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content',
      },
    ],
  }),
  component: CustomerShell,
  errorComponent: RootErrorPage,
});
