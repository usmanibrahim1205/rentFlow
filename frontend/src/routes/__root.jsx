import { QueryClientProvider } from '@tanstack/react-query';
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from '@tanstack/react-router';
import LoadingState from '../components/feedback/LoadingState.jsx';
import ToastProvider from '../components/ui/ToastProvider.jsx';
import AuthProvider from '../features/auth/AuthProvider.jsx';
import RentalCartProvider from '../features/rental/RentalCartProvider.jsx';
import { useClearQueriesOnUserChange } from '../lib/queryClient.js';
import NotFoundPage from '../pages/NotFoundPage.jsx';
import { RootErrorPage } from '../pages/RouteErrorPage.jsx';
// Self-hosted variable fonts (OFL-1.1), bundled by Vite: no runtime font CDN.
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/space-grotesk/wght.css';
// Geist: vendor portal face (only downloaded where [data-portal='vendor'] uses it).
import '@fontsource-variable/geist/wght.css';
// Customer storefront faces (Phase C1, used only under [data-portal='customer']):
// Instrument Serif for editorial headings, Manrope for everything read or operated.
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';
import '@fontsource-variable/manrope/wght.css';
import '../styles/index.css';

/**
 * Root of the TanStack Start app. `shellComponent` is the HTML document (prerendered
 * once at build time as dist/index.html, SPA mode); `component` holds the app-wide
 * providers around every page. The router supplies the QueryClient through its context.
 */
export const Route = createRootRouteWithContext()({
  head: () => ({
    meta: [
      { charSet: 'UTF-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1.0' },
      {
        name: 'description',
        content: 'RentFlow — camera, photography and event equipment rentals.',
      },
      { title: 'RentFlow' },
      { name: 'theme-color', content: '#0d4026' },
    ],
    links: [
      { rel: 'icon', href: '/favicon.ico', sizes: '48x48' },
      { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon-32x32.png' },
      { rel: 'icon', type: 'image/png', sizes: '16x16', href: '/favicon-16x16.png' },
      { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
      { rel: 'manifest', href: '/site.webmanifest' },
    ],
  }),
  shellComponent: RootDocument,
  component: RootComponent,
  // Shown while the first page's code loads (and in the prerendered shell).
  pendingComponent: () => <LoadingState label="Loading RentFlow" />,
  errorComponent: RootErrorPage,
  notFoundComponent: NotFoundPage,
});

export function RootDocument({ children }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <QueryCacheGuard />
        <RentalCartProvider>
          <ToastProvider>
            <Outlet />
          </ToastProvider>
        </RentalCartProvider>
      </AuthProvider>
    </QueryClientProvider>
  );
}

/** Drops cached API data whenever a different account signs in or out. */
function QueryCacheGuard() {
  useClearQueriesOnUserChange();
  return null;
}
