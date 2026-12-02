import { createFileRoute, Outlet } from '@tanstack/react-router';
import { useDocumentTitle } from '../../lib/documentTitle.js';
import { RootErrorPage } from '../../pages/RouteErrorPage.jsx';

/** /vendor root: no customer chrome. Sign-in stands alone; everything else is in VendorShell. */
export const Route = createFileRoute('/vendor')({
  component: VendorRoot,
  errorComponent: RootErrorPage,
});

function VendorRoot() {
  useDocumentTitle();
  return <Outlet />;
}
