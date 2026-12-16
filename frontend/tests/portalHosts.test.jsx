import { describe, expect, it } from 'vitest';
import { createMemoryHistory } from '@tanstack/react-router';
import { createAppRouter } from '../src/router.jsx';
import {
  misplacedVendorUrl,
  onAdminHost,
  portalOrigins,
  portalRewrite,
} from '../src/lib/portalHosts.js';

const SITE = 'https://rentflow.software';
const ADMIN = 'https://admin.rentflow.software';
const origins = { site: SITE, admin: ADMIN };

const run = (fn, href) => fn({ url: new URL(href) }).href;

describe('portal hosts', () => {
  it('splits only when both origins are configured and differ', () => {
    expect(portalOrigins({})).toBeNull();
    expect(portalOrigins({ VITE_SITE_ORIGIN: SITE })).toBeNull();
    expect(portalOrigins({ VITE_SITE_ORIGIN: SITE, VITE_ADMIN_ORIGIN: SITE })).toBeNull();
    expect(
      portalOrigins({ VITE_SITE_ORIGIN: `${SITE}/`, VITE_ADMIN_ORIGIN: `${ADMIN}/x` }),
    ).toEqual(origins);
    expect(portalRewrite(null, ADMIN)).toBeUndefined();
    // A Pages preview address is neither host: nothing is rewritten there.
    expect(portalRewrite(origins, 'https://abc.rentflow.pages.dev')).toBeUndefined();
  });

  it('serves the vendor portal at the root of the admin host', () => {
    const { input, output } = portalRewrite(origins, ADMIN);
    expect(run(input, `${ADMIN}/`)).toBe(`${ADMIN}/vendor`);
    expect(run(input, `${ADMIN}/equipment?page=2`)).toBe(`${ADMIN}/vendor/equipment?page=2`);
    expect(run(input, `${ADMIN}/vendor/login`)).toBe(`${ADMIN}/vendor/login`);
    expect(run(output, `${ADMIN}/vendor`)).toBe(`${ADMIN}/`);
    expect(run(output, `${ADMIN}/vendor/messages#top`)).toBe(`${ADMIN}/messages#top`);
    // Storefront pages leave the admin host.
    expect(run(output, `${ADMIN}/account?tab=1`)).toBe(`${SITE}/account?tab=1`);
    expect(run(output, `${ADMIN}/vendors-list`)).toBe(`${SITE}/vendors-list`);
  });

  it('sends vendor routes from the storefront to the admin host', () => {
    const { input, output } = portalRewrite(origins, SITE);
    expect(input).toBeUndefined();
    expect(run(output, `${SITE}/vendor/equipment`)).toBe(`${ADMIN}/equipment`);
    expect(run(output, `${SITE}/vendor`)).toBe(`${ADMIN}/`);
    expect(run(output, `${SITE}/account`)).toBe(`${SITE}/account`);
    expect(misplacedVendorUrl(origins, new URL(`${SITE}/vendor/messages?c=4`))).toBe(
      `${ADMIN}/messages?c=4`,
    );
    expect(misplacedVendorUrl(origins, new URL(`${ADMIN}/vendor/messages`))).toBeNull();
    expect(misplacedVendorUrl(origins, new URL(`${SITE}/account`))).toBeNull();
    expect(misplacedVendorUrl(null, new URL(`${SITE}/vendor`))).toBeNull();
    expect(onAdminHost(origins, ADMIN)).toBe(true);
    expect(onAdminHost(origins, SITE)).toBe(false);
  });

  it('matches vendor routes and builds root links on the admin host', async () => {
    const router = createAppRouter({
      history: createMemoryHistory({ initialEntries: ['/login'] }),
      rewrite: portalRewrite(origins, ADMIN),
    });
    router.origin = ADMIN; // the test page itself runs on localhost
    await router.load();
    expect(router.state.location.pathname).toBe('/vendor/login');
    expect(router.buildLocation({ to: '/vendor/equipment' }).publicHref).toBe('/equipment');
    expect(router.buildLocation({ to: '/account' }).publicHref).toBe(`${SITE}/account`);
  });
});
