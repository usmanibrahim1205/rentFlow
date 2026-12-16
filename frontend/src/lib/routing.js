import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { useLocation, useNavigate, useRouter } from '@tanstack/react-router';

/**
 * Search-string handling for TanStack Router.
 *
 * RentFlow's URLs carry plain string filters (`?status=confirmed&page=2`). TanStack
 * Router's default serializer JSON-encodes values that look like numbers or booleans
 * (`?page=%222%22`), so the router is configured with these plain URLSearchParams
 * versions instead: every search value is a string, exactly as in the address bar.
 */
export function parseSearch(searchStr) {
  return Object.fromEntries(new URLSearchParams(searchStr));
}

export function stringifySearch(search) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search ?? {})) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `?${query}` : '';
}

/**
 * Splits an in-app href such as `/vendor/maintenance?tab=health#units` into the
 * `{ to, search, hash }` options TanStack Router's <Link> and navigate() expect
 * (`to` is a path only; the query string goes in `search`).
 */
export function linkTo(href) {
  const url = new URL(href, 'http://rentflow.local');
  const options = { to: url.pathname };
  if (url.search) options.search = parseSearch(url.search);
  if (url.hash) options.hash = url.hash.slice(1);
  return options;
}

/**
 * The current URL's query string as URLSearchParams, plus a setter that writes a
 * new query string to the URL (a new history entry unless `{ replace: true }`).
 * `next` may be URLSearchParams, a record, or a function of the current params.
 */
export function useUrlSearchParams() {
  const { pathname, searchStr } = useLocation();
  const navigate = useNavigate();
  const params = useMemo(() => new URLSearchParams(searchStr), [searchStr]);

  const setParams = useCallback(
    (next, { replace = false, resetScroll } = {}) => {
      const value = typeof next === 'function' ? next(new URLSearchParams(searchStr)) : next;
      const query = new URLSearchParams(value).toString();
      navigate({ href: `${pathname}${query ? `?${query}` : ''}`, replace, resetScroll });
    },
    [navigate, pathname, searchStr],
  );

  return [params, setParams];
}

/** A serialisable copy of a router location, for `state.from` after signing in. */
export function returnLocation(location) {
  return {
    pathname: location.pathname,
    search: location.searchStr ?? '',
    hash: location.hash ? `#${location.hash}` : '',
  };
}

/**
 * Props that make a TanStack <Link> behave as a navigation link: `className(isActive)`
 * picks the classes for the current/other states, `end` requires an exact path match
 * (otherwise nested paths count as active too). The query string never affects it.
 * TanStack Router marks the active link with aria-current="page".
 */
export function navLinkProps(className, { end = false } = {}) {
  return {
    activeOptions: { exact: end, includeSearch: false },
    activeProps: { className: className({ isActive: true }) },
    inactiveProps: { className: className({ isActive: false }) },
  };
}

/**
 * Navigates when first rendered, like TanStack Router's <Navigate>, but only once:
 * <Navigate> navigates again whenever its props change, and a guard can re-render
 * (or remount while the next page's code loads) before the redirect completes. A
 * redirect to where the router is already going is skipped. Takes navigate() options.
 */
export function Redirect(options) {
  const router = useRouter();
  const first = useRef(options);
  useLayoutEffect(() => {
    const target = router.buildLocation(first.current);
    if (router.latestLocation.pathname === target.pathname) return;
    router.navigate(first.current);
  }, [router]);
  return null;
}
