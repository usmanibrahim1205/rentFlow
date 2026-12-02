import { render } from '@testing-library/react';
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { createAppRouter } from '../src/router.jsx';
import { Route as rootRoute } from '../src/routes/__root.jsx';
import { createQueryClient } from '../src/lib/queryClient.js';

// In the browser the root route's `shellComponent` is the whole HTML document
// (<html><head>…). Tests render into a <div>, so they use a pass-through shell.
rootRoute.update({ shellComponent: ({ children }) => children });

/**
 * Renders the real TanStack route tree (src/routeTree.gen.ts) at `path`, with the
 * real providers (they live in the root route), a fresh query cache and an
 * in-memory history. `router.state.location` exposes pathname, searchStr and state.
 */
export function renderApp(path = '/') {
  const router = createAppRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const utils = render(<RouterProvider router={router} />);
  return { ...utils, router };
}

/**
 * Renders a single component at "/" inside a minimal TanStack router and a fresh
 * TanStack Query client, for components that contain links or load data. Await it
 * when the test queries the component synchronously: the router matches first.
 */
export async function renderWithRouter(element) {
  const root = createRootRoute();
  const index = createRoute({ getParentRoute: () => root, path: '/', component: () => element });
  const router = createRouter({
    routeTree: root.addChildren([index]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  const queryClient = createQueryClient();
  await router.load();
  const utils = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...utils, router, queryClient };
}
