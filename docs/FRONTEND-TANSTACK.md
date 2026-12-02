# Frontend on TanStack Start, Router and Query

The React frontend runs on **TanStack Start** (in SPA mode), with **TanStack Router** for
pages and navigation and **TanStack Query** for API data. It replaced plain Vite + React
Router. The backend (Express, MongoDB, the REST API) did not change; it is still the only
server and the only source of truth.

## How the pieces fit

```
TanStack Start (Vite plugin)
  ├── file routes in src/routes/  ──►  src/routeTree.gen.ts (generated)  ──►  TanStack Router
  ├── SPA mode: prerenders ONE HTML shell at build time  ──►  frontend/dist/index.html
  └── client bundle  ──►  frontend/dist/assets/

Browser: TanStack Router renders the matched route; pages load API data with TanStack Query
         (through lib/useResource.js) from the Express API at /api/v1.
```

### Why SPA mode

Start can also render pages on its own Node server (SSR). RentFlow already has a server:
Express serves the API **and** the built frontend from the same origin
(`FRONTEND_DIST_DIR`, see [DEPLOYMENT-ARCHITECTURE.md](DEPLOYMENT-ARCHITECTURE.md)), with
cookie authentication, CSRF protection and Helmet's security headers. SPA mode keeps that
architecture: Start prerenders a single shell, written as `dist/index.html`, and Express
returns it for every client route exactly as before. Start's own server bundle
(`frontend/.output/`, git-ignored) exists only at build time to render that shell.

Helmet's Content-Security-Policy allows no inline scripts (`script-src 'self'`). Start puts
small inline scripts into the shell (router bootstrap data, scroll restoration), so the
build moves them into `dist/assets/shell-<hash>.js` files
(`frontend/vite-plugins/externalizeShellScripts.js`). No backend change is needed.

## Routing (TanStack Router)

Routes are files under `frontend/src/routes/`; the Start plugin generates
`src/routeTree.gen.ts` from them on every `npm run dev` / `npm run build` (commit it, never
edit it).

| File                                       | Purpose                                                        |
| ------------------------------------------ | -------------------------------------------------------------- |
| `__root.jsx`                               | HTML shell (`shellComponent`) and app-wide providers           |
| `_customer/route.jsx`                      | Pathless layout: the customer shell around storefront pages    |
| `_customer/_signedIn.jsx`                  | Pathless guard: signed-in customers (assistant, account)       |
| `vendor/route.jsx`                         | `/vendor` root (no customer chrome)                            |
| `vendor/_staff.jsx`                        | Pathless guard + `VendorShell` for every staff page            |
| `$.jsx` files                              | "Page not found" inside the matching shell                     |
| `equipment/$slug.jsx`, `units/$unitId/...` | Dynamic segments (`useParams({ strict: false })` in the pages) |

Names that start with `_` add a layout or guard without adding a URL segment. Page
components stay in `src/features/` and `src/portals/`; route files only connect a URL to a
component. `autoCodeSplitting` gives every page its own chunk, loaded on navigation (and
preloaded when a link is hovered or focused).

Conventions used across the app (`src/lib/routing.js`, `src/components/ui/Link.jsx`):

- **Query strings.** TanStack's `to` is a path only; the query goes in `search`.
  `linkTo('/vendor/maintenance?tab=health')` returns `{ to, search }` for a `<Link>`, and
  `navigate({ href })` takes a full in-app URL. The router is configured to keep every
  search value a plain string, so URLs read exactly as before (`?page=2`, not
  `?page=%222%22`). `useUrlSearchParams()` gives pages the query as `URLSearchParams`.
- **Links.** `components/ui/Link.jsx` is TanStack's `<Link>` with exact-path active
  matching, so only a link to the current page gets `aria-current="page"`. Navigation
  menus use `navLinkProps(className, { end })` for active styling of whole sections.
- **Redirects.** Guards use `<Redirect>` (navigate once), and keep where the visitor was
  going in history state (`state.from`) so sign-in returns them there.
- **Pending and errors.** The thin top bar in each shell shows while a page is loading
  (`useRouterState`). A page that fails renders `RouteErrorPage` inside its shell
  (`defaultErrorComponent`); a shell that fails renders `RootErrorPage`.

## Data (TanStack Query)

`src/lib/queryClient.js` creates the `QueryClient`; the router passes it to the root route,
which provides it to the app. Pages load data with `useResource(load, key)`, which wraps
`useQuery`: `key` is the query key (unique per kind of data, e.g.
`` `vendor-reservation:${id}` `` or `['inventory-list', params.toString()]`).

- Returning to a page shows the cached data immediately and refreshes it in the background
  (`staleTime: 0`), so nothing relies on old data after a change made elsewhere.
- Requests are cancelled when no longer needed (the `signal` passed to `load`).
- `retry: false`: errors are shown as the API reported them; "Try again" calls `reload()`.
- After a change, `setData(response)` updates the cache directly.
- The cache is cleared whenever a different account signs in or the user signs out
  (`useClearQueriesOnUserChange` in the root route).

## Commands

Unchanged: `npm run dev` (Vite + Start on port 5173), `npm run build` (writes
`frontend/dist/`), `npm test`. Unit tests (`frontend/vitest.config.js`) render the real
route tree with an in-memory history (`tests/renderApp.jsx`).
