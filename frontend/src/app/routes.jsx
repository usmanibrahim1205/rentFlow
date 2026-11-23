import AppShell from '../components/layout/AppShell.jsx';
import LoadingState from '../components/feedback/LoadingState.jsx';
import NotFoundPage from '../pages/NotFoundPage.jsx';
import RouteErrorPage, { RootErrorPage } from '../pages/RouteErrorPage.jsx';

/** Adapts a default-exported page module to React Router's lazy route API. */
const lazyPage = (load) => async () => ({ Component: (await load()).default });

export const routes = [
  {
    path: '/',
    Component: AppShell,
    // Shown while the first lazily loaded route resolves.
    HydrateFallback: () => <LoadingState label="Loading RentFlow" />,
    // Last-resort boundary if the shell itself fails to render.
    ErrorBoundary: RootErrorPage,
    children: [
      {
        // Errors inside a page render within the shell, keeping navigation usable.
        ErrorBoundary: RouteErrorPage,
        children: [
          // Customer portal
          {
            index: true,
            lazy: lazyPage(() => import('../portals/customer/CustomerHomePage.jsx')),
          },
          // Vendor (business staff) portal
          {
            path: 'vendor',
            lazy: lazyPage(() => import('../portals/vendor/VendorLayout.jsx')),
            children: [
              {
                index: true,
                lazy: lazyPage(() => import('../portals/vendor/VendorOverviewPage.jsx')),
              },
            ],
          },
          { path: '*', Component: NotFoundPage },
        ],
      },
    ],
  },
];
