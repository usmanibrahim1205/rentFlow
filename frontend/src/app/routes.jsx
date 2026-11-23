import AppShell from '../components/layout/AppShell.jsx';
import LoadingState from '../components/feedback/LoadingState.jsx';
import RequireAuth from '../features/auth/RequireAuth.jsx';
import NotFoundPage from '../pages/NotFoundPage.jsx';
import RouteErrorPage, { RootErrorPage } from '../pages/RouteErrorPage.jsx';

/** Adapts a default-exported page module to React Router's lazy route API. */
const lazyPage = (load) => async () => ({ Component: (await load()).default });

const ProfilePage = lazyPage(() => import('../features/account/ProfilePage.jsx'));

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
          // Customer portal (public)
          {
            index: true,
            lazy: lazyPage(() => import('../portals/customer/CustomerHomePage.jsx')),
          },
          {
            path: 'login',
            lazy: lazyPage(() => import('../features/auth/CustomerLoginPage.jsx')),
          },
          {
            path: 'register',
            lazy: lazyPage(() => import('../features/auth/RegisterPage.jsx')),
          },

          // Customer portal (signed-in customers only)
          {
            element: <RequireAuth role="customer" loginPath="/login" />,
            children: [{ path: 'account', lazy: ProfilePage }],
          },

          // Vendor (business staff) portal
          {
            path: 'vendor/login',
            lazy: lazyPage(() => import('../features/auth/VendorLoginPage.jsx')),
          },
          {
            path: 'vendor',
            element: <RequireAuth role="vendor" loginPath="/vendor/login" />,
            children: [
              {
                lazy: lazyPage(() => import('../portals/vendor/VendorLayout.jsx')),
                children: [
                  {
                    index: true,
                    lazy: lazyPage(() => import('../portals/vendor/VendorOverviewPage.jsx')),
                  },
                  { path: 'account', lazy: ProfilePage },
                ],
              },
            ],
          },

          { path: '*', Component: NotFoundPage },
        ],
      },
    ],
  },
];
