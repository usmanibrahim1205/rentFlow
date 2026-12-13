/**
 * Split hosting of the two portals (Cloudflare Pages build only):
 *
 *   https://rentflow.software        customer storefront and account
 *   https://admin.rentflow.software  vendor portal, at the root (/ , /equipment, /login, …)
 *
 * Inside the app every vendor route keeps its `/vendor/...` path; the router's URL rewrite
 * maps it to the admin host's address bar and back. A link that leads to the other portal
 * becomes a full page load on that portal's host. Without both origins configured (local
 * development, tests, the Express-served build) nothing is rewritten.
 */

const VENDOR = '/vendor';

const isVendorPath = (pathname) => pathname === VENDOR || pathname.startsWith(`${VENDOR}/`);

function originOf(raw) {
  try {
    return raw ? new URL(raw).origin : null;
  } catch {
    return null;
  }
}

export function portalOrigins(envSource = import.meta.env) {
  const site = originOf(envSource.VITE_SITE_ORIGIN);
  const admin = originOf(envSource.VITE_ADMIN_ORIGIN);
  return site && admin && site !== admin ? { site, admin } : null;
}

/**
 * The router's `rewrite` option for the page's host, or undefined when the hosts are not
 * split (or the page is on neither host, e.g. a Pages preview URL).
 */
export function portalRewrite(origins, pageOrigin) {
  if (!origins || !pageOrigin) return undefined;
  const onAdmin = pageOrigin === origins.admin;
  if (!onAdmin && pageOrigin !== origins.site) return undefined;

  if (onAdmin) {
    return {
      // Address bar → route: everything on the admin host is a vendor route.
      input: ({ url }) => {
        if (!isVendorPath(url.pathname)) {
          url.pathname = url.pathname === '/' ? VENDOR : `${VENDOR}${url.pathname}`;
        }
        return url;
      },
      // Route → address bar: vendor routes lose their prefix; anything else is the storefront.
      output: ({ url }) => {
        if (isVendorPath(url.pathname)) {
          url.pathname = url.pathname.slice(VENDOR.length) || '/';
          return url;
        }
        return new URL(`${url.pathname}${url.search}${url.hash}`, origins.site);
      },
    };
  }
  return {
    // The storefront never shows vendor routes: they live on the admin host.
    output: ({ url }) => {
      if (!isVendorPath(url.pathname)) return url;
      const path = url.pathname.slice(VENDOR.length) || '/';
      return new URL(`${path}${url.search}${url.hash}`, origins.admin);
    },
  };
}

/** True when this page is the admin host of a split deployment. */
export function onAdminHost(origins = portalOrigins(), pageOrigin = globalThis.location?.origin) {
  return Boolean(origins && pageOrigin === origins.admin);
}

/**
 * A vendor route opened on the storefront host (an old bookmark that Pages did not redirect,
 * or a client-side navigation): the address it belongs at, or null when it is already right.
 */
export function misplacedVendorUrl(origins = portalOrigins(), location = globalThis.location) {
  if (!origins || !location || location.origin !== origins.site) return null;
  if (!isVendorPath(location.pathname)) return null;
  const path = location.pathname.slice(VENDOR.length) || '/';
  return `${origins.admin}${path}${location.search ?? ''}${location.hash ?? ''}`;
}
