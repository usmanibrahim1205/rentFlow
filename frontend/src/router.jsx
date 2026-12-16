import { createRouter } from '@tanstack/react-router';
import { routeTree } from './routeTree.gen.ts';
import { createQueryClient } from './lib/queryClient.js';
import { parseSearch, stringifySearch } from './lib/routing.js';
import RouteErrorPage from './pages/RouteErrorPage.jsx';
import NotFoundPage from './pages/NotFoundPage.jsx';
import { portalOrigins, portalRewrite } from './lib/portalHosts.js';

/**
 * Builds RentFlow's TanStack Router. TanStack Start calls `getRouter()` once in the
 * browser; tests call `createAppRouter({ history })` with an in-memory history.
 */
export function createAppRouter({
  history,
  queryClient = createQueryClient(),
  rewrite = portalRewrite(portalOrigins(), globalThis.location?.origin),
} = {}) {
  return createRouter({
    routeTree,
    history,
    // Split hosting: the vendor portal lives at the root of the admin host (portalHosts.js).
    ...(rewrite && { rewrite }),
    context: { queryClient },
    // Plain string query parameters, exactly as in the address bar.
    parseSearch,
    stringifySearch,
    scrollRestoration: true,
    // A page that fails renders its error inside the surrounding shell.
    defaultErrorComponent: RouteErrorPage,
    defaultNotFoundComponent: NotFoundPage,
    defaultPreload: 'intent',
  });
}

export function getRouter() {
  return createAppRouter();
}
