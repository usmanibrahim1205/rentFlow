import LoadingState from '../components/feedback/LoadingState.jsx';
import CustomerShell from '../components/layout/customer/CustomerShell.jsx';
import { Outlet, ScrollRestoration } from 'react-router';
import VendorShell from '../components/layout/vendor/VendorShell.jsx';
import RequireAuth from '../features/auth/RequireAuth.jsx';
import { useDocumentTitle } from '../lib/documentTitle.js';
import NotFoundPage from '../pages/NotFoundPage.jsx';
import RouteErrorPage, { RootErrorPage } from '../pages/RouteErrorPage.jsx';

/** Adapts a default-exported page module to React Router's lazy route API. */
const lazyPage = (load) => async () => ({ Component: (await load()).default });

const ProfilePage = lazyPage(() => import('../features/account/ProfilePage.jsx'));
const EquipmentFormPage = lazyPage(() => import('../features/inventory/EquipmentFormPage.jsx'));
const UnitFormPage = lazyPage(() => import('../features/inventory/UnitFormPage.jsx'));
const NotificationsPage = lazyPage(() => import('../features/notifications/NotificationsPage.jsx'));
const supportPage = (name) => async () => ({
  Component: (await import('../features/assistant/SupportPages.jsx'))[name],
});
const VendorSupportPage = lazyPage(() => import('../features/assistant/VendorSupportPage.jsx'));

// Development-only design preview (Phase 9A). `import.meta.env.DEV` is
// statically false in production builds, so the route and its chunk are
// removed entirely there (verified in the build output).
const devRoutes = import.meta.env.DEV
  ? [{ path: '/dev/design', lazy: lazyPage(() => import('../dev/DesignPreviewPage.jsx')) }]
  : [];

const fallback = () => <LoadingState label="Loading RentFlow" />;

/** /vendor root: no customer chrome. Sign-in stands alone; everything else is in VendorShell. */
function VendorRoot() {
  useDocumentTitle();
  return (
    <>
      <Outlet />
      <ScrollRestoration />
    </>
  );
}

export const routes = [
  ...devRoutes,

  // ---- Customer storefront and account (customer shell, Phase 9B) ----------
  {
    path: '/',
    Component: CustomerShell,
    // Shown while the first lazily loaded route resolves.
    HydrateFallback: fallback,
    // Last-resort boundary if the shell itself fails to render.
    ErrorBoundary: RootErrorPage,
    children: [
      {
        // Errors inside a page render within the shell, keeping navigation usable.
        ErrorBoundary: RouteErrorPage,
        children: [
          // Public
          {
            index: true,
            // The homepage composes its own full-width bands.
            handle: { fullBleed: true },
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
          {
            path: 'equipment',
            lazy: lazyPage(() => import('../features/catalog/CatalogPage.jsx')),
          },
          {
            path: 'equipment/:slug',
            lazy: lazyPage(() => import('../features/catalog/EquipmentPage.jsx')),
          },
          {
            path: 'packages',
            lazy: lazyPage(() => import('../features/rental/PackagesPage.jsx')),
          },
          {
            path: 'packages/:slug',
            lazy: lazyPage(() => import('../features/rental/PackagePage.jsx')),
          },
          // Rental selection and quotation (browsing needs no sign-in).
          {
            path: 'rental',
            lazy: lazyPage(() => import('../features/rental/RentalPage.jsx')),
          },

          // Signed-in customers only
          {
            element: <RequireAuth role="customer" loginPath="/login" />,
            children: [
              // AI assistant (Phase 7): customers only.
              {
                path: 'assistant',
                lazy: lazyPage(() => import('../features/assistant/AssistantPage.jsx')),
              },
              {
                path: 'account',
                lazy: lazyPage(() => import('../features/account/AccountLayout.jsx')),
                children: [
                  {
                    index: true,
                    lazy: lazyPage(() => import('../features/account/CustomerProfilePage.jsx')),
                  },
                  {
                    path: 'reservations',
                    lazy: lazyPage(() => import('../features/rental/MyReservationsPage.jsx')),
                  },
                  {
                    path: 'reservations/:reference',
                    lazy: lazyPage(() => import('../features/rental/ReservationDetailPage.jsx')),
                  },
                  { path: 'notifications', lazy: NotificationsPage },
                  {
                    path: 'waitlist',
                    lazy: lazyPage(() => import('../features/notifications/WaitlistPage.jsx')),
                  },
                  { path: 'support', lazy: supportPage('CustomerSupportListPage') },
                  { path: 'support/:reference', lazy: supportPage('CustomerSupportDetailPage') },
                ],
              },
            ],
          },

          { path: '*', Component: NotFoundPage },
        ],
      },
    ],
  },

  // ---- Vendor (business staff) portal: VendorShell (Phase 9D) --------------
  {
    path: '/vendor',
    Component: VendorRoot,
    HydrateFallback: fallback,
    ErrorBoundary: RootErrorPage,
    children: [
      {
        ErrorBoundary: RouteErrorPage,
        children: [
          {
            path: 'login',
            lazy: lazyPage(() => import('../features/auth/VendorLoginPage.jsx')),
          },
          {
            element: <RequireAuth role="vendor" loginPath="/vendor/login" />,
            children: [
              {
                Component: VendorShell,
                children: [
                  {
                    index: true,
                    lazy: lazyPage(() => import('../features/operations/VendorDashboardPage.jsx')),
                  },
                  {
                    path: 'overview',
                    lazy: lazyPage(() => import('../portals/vendor/VendorOverviewPage.jsx')),
                  },
                  {
                    path: 'maintenance',
                    lazy: lazyPage(() => import('../features/operations/MaintenancePage.jsx')),
                  },
                  { path: 'notifications', lazy: NotificationsPage },
                  { path: 'support', lazy: VendorSupportPage },
                  {
                    path: 'analytics',
                    lazy: lazyPage(() => import('../features/vendor-ai/AnalyticsPage.jsx')),
                  },
                  { path: 'support/:reference', lazy: VendorSupportPage },
                  {
                    path: 'automation',
                    lazy: lazyPage(() => import('../features/notifications/AutomationPage.jsx')),
                  },
                  {
                    path: 'settings',
                    lazy: lazyPage(
                      () => import('../features/operations/OperationsSettingsPage.jsx'),
                    ),
                  },
                  {
                    path: 'reservations',
                    lazy: lazyPage(
                      () => import('../features/vendor-reservations/VendorReservationsPage.jsx'),
                    ),
                  },
                  {
                    path: 'reservations/:reservationId',
                    lazy: lazyPage(
                      () =>
                        import('../features/vendor-reservations/VendorReservationDetailPage.jsx'),
                    ),
                  },
                  {
                    path: 'calendar',
                    lazy: lazyPage(
                      () => import('../features/vendor-reservations/VendorCalendarPage.jsx'),
                    ),
                  },
                  {
                    path: 'packages',
                    lazy: lazyPage(
                      () => import('../features/vendor-reservations/PackagesManagePage.jsx'),
                    ),
                  },
                  {
                    path: 'inventory',
                    lazy: lazyPage(() => import('../features/inventory/InventoryListPage.jsx')),
                  },
                  { path: 'inventory/new', lazy: EquipmentFormPage },
                  {
                    path: 'inventory/:equipmentId',
                    lazy: lazyPage(() => import('../features/inventory/EquipmentDetailPage.jsx')),
                  },
                  { path: 'inventory/:equipmentId/edit', lazy: EquipmentFormPage },
                  { path: 'inventory/:equipmentId/units/new', lazy: UnitFormPage },
                  {
                    path: 'units/:unitId',
                    lazy: lazyPage(() => import('../features/inventory/UnitDetailPage.jsx')),
                  },
                  { path: 'units/:unitId/edit', lazy: UnitFormPage },
                  {
                    path: 'categories',
                    lazy: lazyPage(() => import('../features/inventory/CategoriesPage.jsx')),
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
