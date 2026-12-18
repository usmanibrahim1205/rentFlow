import { createFileRoute, Outlet, redirect } from '@tanstack/react-router';
import { useDocumentTitle } from '../../lib/documentTitle.js';
import { misplacedVendorUrl } from '../../lib/portalHosts.js';
import { RootErrorPage } from '../../pages/RouteErrorPage.jsx';

/** /vendor root: no customer chrome. Sign-in stands alone; everything else is in VendorShell. */
export const Route = createFileRoute('/vendor')({
  head: () => ({
    meta: [
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1.0, interactive-widget=resizes-content',
      },
    ],
  }),
  // Split hosting: a vendor address on the storefront host belongs on the admin host.
  beforeLoad: () => {
    const target = misplacedVendorUrl();
    if (target) throw redirect({ href: target, replace: true });
  },
  component: VendorRoot,
  errorComponent: RootErrorPage,
});

function VendorRoot() {
  useDocumentTitle();
  return <Outlet />;
}
