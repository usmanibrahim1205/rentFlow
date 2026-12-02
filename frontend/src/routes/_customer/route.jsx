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
  component: CustomerShell,
  errorComponent: RootErrorPage,
});
