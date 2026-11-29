import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { productImage } from '../backend/scripts/demo-images.js';
import { E2E_API_URL } from '../e2e/support/constants.js';
import {
  HOUR,
  apiPost,
  createEquipment,
  karachi,
  register,
  reserve,
  shiftPeriod,
  vendorLogin,
} from '../e2e/support/flows.js';

/**
 * Phase 9F final frontend screenshots: `SCREENS_LABEL=final-frontend npm run design:screens`.
 * SYNTHETIC DEMONSTRATION DATA in the throwaway e2e database (generated drawings,
 * test customers, the deterministic MOCK AI, capture-only notifications).
 * Every screenshot is listed in INDEX.md with its route, viewport, state and
 * data source, and marked genuine (empty/real state of the stack), seeded
 * (created through the real API for the screenshot) or simulated (an
 * intercepted API response: loading delays and network failures).
 */
const LABEL = process.env.SCREENS_LABEL || 'current';
const OUT = path.join('design-review', 'screenshots', LABEL);
const VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
const day = 24 * HOUR;

test.skip(LABEL !== 'final-frontend', 'Final screenshots: SCREENS_LABEL=final-frontend');

const index = [];
let counter = 0;

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('status').filter({ hasText: /^Loading/ })).toHaveCount(0, {
    timeout: 15_000,
  });
}

/**
 * Captures desktop + mobile. `prepare(page)` runs after navigation (open a
 * dialog, scroll …); `full` = full-page capture; `wait` = false skips the
 * loading-state wait (used for the loading screenshots themselves).
 */
async function shot(
  page,
  { name, url, state, source, kind = 'seeded', prepare, full = true, wait = true },
) {
  counter += 1;
  const file = `${String(counter).padStart(3, '0')}-${name}`;
  for (const [vp, size] of Object.entries(VIEWPORTS)) {
    await page.setViewportSize(size);
    if (url) await page.goto(url);
    if (wait) await settle(page);
    if (prepare) await prepare(page, vp);
    if (wait) await page.waitForTimeout(150);
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await page.screenshot({ path: path.join(OUT, `${file}.${vp}.png`), fullPage: full });
    index.push({
      file: `${file}.${vp}.png`,
      route: url ?? '(same page)',
      viewport: `${vp} ${size.width}×${size.height}`,
      state,
      source,
      kind,
    });
  }
}

const ok = async (res) => {
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
};

test('Phase 9F final frontend screenshots (synthetic demonstration data)', async ({ browser }) => {
  test.setTimeout(1_500_000);
  await mkdir(OUT, { recursive: true });
  const tag = Date.now().toString(36).slice(-4);
  const anon = await (await browser.newContext()).newPage();

  // ---- seed (real API) -------------------------------------------------------------
  const vendor = await (await browser.newContext()).newPage();
  await vendorLogin(vendor);
  const { csrfToken } = await (await vendor.request.get(`${E2E_API_URL}/auth/csrf`)).json();
  const cameraSlug = await createEquipment(vendor, {
    category: `Cinema cameras ${tag}`,
    name: 'Sony FX3 Cinema Line',
    codes: [`FX3-${tag}-1`, `FX3-${tag}-2`, `FX3-${tag}-3`],
    daily: 9000,
    deposit: 80000,
  });
  const lightSlug = await createEquipment(vendor, {
    category: `Lighting ${tag}`,
    name: 'Aputure LS 600d Pro',
    codes: [`LS6-${tag}-1`, `LS6-${tag}-2`],
    daily: 6000,
    deposit: 40000,
  });
  const ids = {};
  for (const [name, shape, tone] of [
    ['Sony FX3 Cinema Line', 'camera', '#e9e7e1'],
    ['Aputure LS 600d Pro', 'light', '#efece4'],
  ]) {
    const found = await ok(
      await vendor.request.get(
        `${E2E_API_URL}/vendor/equipment?search=${encodeURIComponent(name)}`,
      ),
    );
    const item = found.items.find((x) => x.name === name);
    ids[name] = item.id;
    await vendor.request.post(`${E2E_API_URL}/vendor/equipment/${item.id}/images`, {
      headers: { 'X-CSRF-Token': csrfToken },
      multipart: {
        image: {
          name: `${item.slug}.jpg`,
          mimeType: 'image/jpeg',
          buffer: await productImage(shape, tone),
        },
      },
    });
  }
  const cameraId = ids['Sony FX3 Cinema Line'];
  const units = await ok(
    await vendor.request.get(`${E2E_API_URL}/vendor/equipment/${cameraId}/units`),
  );
  const unitId = units.items[0].id;
  const pkg = await ok(
    await apiPost(vendor, '/vendor/packages', {
      name: `Interview kit ${tag}`,
      description: 'Camera and key light.',
      components: [
        { equipment: cameraId, quantity: 1 },
        { equipment: ids['Aputure LS 600d Pro'], quantity: 2 },
      ],
    }),
  );
  const customer = await (await browser.newContext()).newPage();
  await register(customer, 'Ayesha Khan', 'final-9f');
  const start = Date.now() + 10 * day;
  const ref = await reserve(
    customer,
    cameraSlug,
    { start: karachi(start), end: karachi(start + day) },
    2,
  );
  const id = (
    await ok(
      await vendor.request.get(`${E2E_API_URL}/vendor/reservations?status=all&search=${ref}`),
    )
  ).items[0].id;
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/confirm`, {}));
  await shiftPeriod(vendor, ref, 30, 1500);
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/start`, {}));
  const r = (await ok(await vendor.request.get(`${E2E_API_URL}/vendor/reservations/${id}`)))
    .reservation;
  for (const a of r.allocations) {
    await ok(
      await apiPost(vendor, `/vendor/reservations/${id}/units/${a.unit.id}/prepare`, {
        accessoriesVerified: [],
      }),
    );
  }
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/ready`, {}));
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${id}/checkout`,
      {
        units: r.allocations.map((a) => ({
          unit: a.unit.id,
          conditionGrade: 'good',
          accessories: [],
        })),
        customerAcknowledged: true,
      },
      { 'Idempotency-Key': randomUUID() },
    ),
  );
  const pendingRef = await reserve(customer, lightSlug, {
    start: karachi(start + 5 * day),
    end: karachi(start + 6 * day),
  });
  const issue = await ok(
    await apiPost(customer, '/customer/support/issues', {
      category: 'deposit',
      description:
        'میرا ڈپازٹ کب واپس ہوگا؟ When will my refundable deposit be returned after the inspection?',
      reservation: ref,
    }),
  );
  await customer.goto('/assistant');
  await customer
    .getByLabel('Message the assistant')
    .fill('I need a camera for a wedding on Saturday');
  await customer.getByRole('button', { name: 'Send' }).click();
  await expect(
    customer
      .getByRole('list', { name: 'Messages' })
      .getByText(/not real AI/)
      .first(),
  ).toBeVisible();
  const fresh = await (await browser.newContext()).newPage();
  await register(fresh, 'Bilal Ahmed', 'final-9f-empty');

  const SEED = 'Synthetic e2e data created through the API';
  // ---- customer storefront -----------------------------------------------------------
  await shot(anon, { name: 'home', url: '/', state: 'Homepage, signed out', source: SEED });
  await shot(anon, { name: 'catalogue', url: '/equipment', state: 'Catalogue', source: SEED });
  await shot(anon, {
    name: 'equipment-detail',
    url: `/equipment/${cameraSlug}`,
    state: 'Equipment detail with availability calendar',
    source: SEED,
  });
  await shot(anon, { name: 'packages', url: '/packages', state: 'Packages', source: SEED });
  await shot(anon, {
    name: 'package-detail',
    url: `/packages/${pkg.package.slug}`,
    state: 'Package detail',
    source: SEED,
  });
  await shot(anon, {
    name: 'sign-in',
    url: '/login',
    state: 'Customer sign-in',
    source: 'Static page',
    kind: 'genuine',
  });
  await shot(anon, {
    name: 'sign-in-errors',
    url: '/login',
    state: 'Sign-in validation errors',
    source: 'Client validation',
    kind: 'genuine',
    prepare: async (p) => p.getByRole('button', { name: 'Sign in' }).click(),
  });
  await shot(anon, {
    name: 'register',
    url: '/register',
    state: 'Registration',
    source: 'Static page',
    kind: 'genuine',
  });
  await shot(anon, {
    name: 'customer-mobile-navigation',
    url: '/',
    state: 'Customer navigation drawer open',
    source: 'Static',
    kind: 'genuine',
    full: false,
    prepare: async (p, vp) => {
      if (vp === 'mobile') await p.getByRole('button', { name: /menu/i }).first().click();
    },
  });
  await shot(anon, {
    name: 'not-found',
    url: '/no-such-page',
    state: 'Not found',
    source: 'Static',
    kind: 'genuine',
  });

  // ---- customer account ----------------------------------------------------------------
  await shot(customer, {
    name: 'rental-cart',
    url: `/equipment/${lightSlug}`,
    state: 'Rental cart with one item',
    source: SEED,
    prepare: async (p) => {
      await p.getByLabel('Pickup').fill(karachi(start + 20 * day));
      await p.getByLabel('Return').fill(karachi(start + 21 * day));
      await p.getByRole('button', { name: 'Check availability' }).click();
      await p.getByRole('button', { name: 'Add to rental' }).click();
      await p.goto('/rental');
      await settle(p);
    },
  });
  await shot(customer, {
    name: 'account-profile',
    url: '/account',
    state: 'Profile and preferences',
    source: SEED,
  });
  await shot(customer, {
    name: 'account-rentals',
    url: '/account/reservations',
    state: 'Rental history (active + pending)',
    source: SEED,
  });
  await shot(customer, {
    name: 'account-rental-active',
    url: `/account/reservations/${ref}`,
    state: 'Active rental: timeline, charges, extension',
    source: SEED,
  });
  await shot(customer, {
    name: 'account-rental-pending',
    url: `/account/reservations/${pendingRef}`,
    state: 'Pending reservation',
    source: SEED,
  });
  await shot(customer, {
    name: 'account-notifications',
    url: '/account/notifications',
    state: 'Notifications',
    source: SEED,
  });
  await shot(fresh, {
    name: 'account-waitlist-empty',
    url: '/account/waitlist',
    state: 'Waitlist, empty',
    source: 'New account',
    kind: 'genuine',
  });
  await shot(customer, {
    name: 'account-support',
    url: '/account/support',
    state: 'Support list',
    source: SEED,
  });
  await shot(customer, {
    name: 'account-support-detail',
    url: `/account/support/${issue.issue.reference}`,
    state: 'Support detail (Urdu + English)',
    source: SEED,
  });
  await shot(customer, {
    name: 'assistant',
    url: '/assistant',
    state: 'Ask RentFlow conversation (MOCK AI)',
    source: `${SEED}; deterministic mock assistant`,
  });
  await shot(customer, {
    name: 'access-denied',
    url: '/vendor',
    state: 'Customer at vendor area: access denied',
    source: 'Static',
    kind: 'genuine',
  });

  // ---- vendor workspace ------------------------------------------------------------------
  await shot(anon, {
    name: 'vendor-sign-in',
    url: '/vendor/login',
    state: 'Staff sign-in',
    source: 'Static',
    kind: 'genuine',
  });
  const V = [
    ['vendor-dashboard', '/vendor', 'Dashboard work queue'],
    ['vendor-reservations', '/vendor/reservations?status=all', 'Reservations list'],
    [
      'vendor-reservation-active',
      `/vendor/reservations/${id}`,
      'Active rental: units, return, extension, finance',
    ],
    [
      'vendor-reservation-pending',
      `/vendor/reservations?status=all&search=${pendingRef}`,
      'Search result for a pending request',
    ],
    ['vendor-calendar', '/vendor/calendar', 'Calendar'],
    ['vendor-equipment-list', '/vendor/inventory', 'Equipment list'],
    ['vendor-equipment-new', '/vendor/inventory/new', 'Equipment form (create)'],
    ['vendor-equipment-detail', `/vendor/inventory/${cameraId}`, 'Equipment detail'],
    [
      'vendor-equipment-edit',
      `/vendor/inventory/${cameraId}/edit`,
      'Equipment form (edit, images)',
    ],
    ['vendor-unit-new', `/vendor/inventory/${cameraId}/units/new`, 'Unit form (create)'],
    ['vendor-unit-detail', `/vendor/units/${unitId}`, 'Physical unit detail (with a customer)'],
    ['vendor-unit-edit', `/vendor/units/${unitId}/edit`, 'Unit form (edit)'],
    ['vendor-categories', '/vendor/categories', 'Categories'],
    ['vendor-packages', '/vendor/packages', 'Package management'],
    ['vendor-stock-summary', '/vendor/overview', 'Stock summary'],
    ['vendor-maintenance', '/vendor/maintenance?status=all', 'Maintenance records'],
    ['vendor-equipment-health', '/vendor/maintenance?tab=health', 'Equipment health'],
    ['vendor-analytics', '/vendor/analytics', 'Analytics overview'],
    [
      'vendor-analytics-financial',
      '/vendor/analytics?tab=financial',
      'Financial analytics (chart loads on demand)',
    ],
    ['vendor-automation', '/vendor/automation', 'Automation (capture-only providers)'],
    ['vendor-automation-captured', '/vendor/automation?tab=captured', 'Captured messages'],
    ['vendor-automation-reminders', '/vendor/automation?tab=reminders', 'Reminder settings'],
    ['vendor-support', '/vendor/support', 'Support list'],
    ['vendor-support-detail', `/vendor/support/${issue.issue.reference}`, 'Support detail'],
    ['vendor-notifications', '/vendor/notifications', 'Notifications'],
    ['vendor-settings', '/vendor/settings', 'Settings and AI usage (MOCK provider)'],
    ['vendor-profile', '/vendor/account', 'Profile'],
    ['vendor-not-found', '/vendor/no-such-page', 'Not found inside the workspace'],
  ];
  for (const [name, url, state] of V) await shot(vendor, { name, url, state, source: SEED });

  // Dialogs and drawers.
  await shot(vendor, {
    name: 'vendor-mobile-navigation',
    url: '/vendor',
    state: 'Vendor navigation drawer',
    source: SEED,
    full: false,
    prepare: async (p, vp) => {
      if (vp === 'mobile') await p.getByRole('button', { name: 'Open navigation' }).click();
    },
  });
  await shot(vendor, {
    name: 'vendor-package-dialog',
    url: '/vendor/packages',
    state: 'New package dialog with composition summary',
    source: SEED,
    full: false,
    prepare: async (p) => {
      await p.getByRole('button', { name: 'New package' }).click();
      const d = p.getByRole('dialog', { name: 'New package' });
      await d.getByLabel('Item 1', { exact: true }).selectOption({ label: 'Sony FX3 Cinema Line' });
      await d.getByLabel('Quantity of item 1', { exact: true }).fill('2');
    },
  });
  await shot(vendor, {
    name: 'vendor-fault-dialog',
    url: `/vendor/maintenance?unit=${unitId}`,
    state: 'Report a fault dialog',
    source: SEED,
    full: false,
  });
  await shot(vendor, {
    name: 'vendor-account-menu',
    url: '/vendor',
    state: 'Account menu open',
    source: SEED,
    full: false,
    prepare: async (p) => p.getByRole('button', { name: 'E2E Vendor' }).click(),
  });

  // Loading, empty and error states.
  await shot(vendor, {
    name: 'state-loading-simulated',
    url: null,
    state: 'Loading state (reservations request delayed 8 s)',
    source: 'Intercepted request — SIMULATED slow network',
    kind: 'simulated',
    wait: false,
    full: false,
    prepare: async (p) => {
      await p.route('**/api/v1/vendor/reservations?*', async (route) => {
        await new Promise((res) => setTimeout(res, 8000));
        await route.continue().catch(() => {});
      });
      await p.goto('/vendor/reservations?status=all');
      await p.waitForTimeout(700);
    },
  });
  await vendor.unroute('**/api/v1/vendor/reservations?*');
  await shot(vendor, {
    name: 'state-error-simulated',
    url: null,
    state: 'Load error with retry (network failure)',
    source: 'Intercepted request aborted — SIMULATED network failure',
    kind: 'simulated',
    full: false,
    prepare: async (p) => {
      await p.route('**/api/v1/vendor/maintenance?*', (route) => route.abort());
      await p.goto('/vendor/maintenance');
      await expect(p.getByRole('alert')).toBeVisible();
    },
  });
  await vendor.unroute('**/api/v1/vendor/maintenance?*');
  await shot(vendor, {
    name: 'state-empty-support-resolved',
    url: '/vendor/automation?tab=missed',
    state: 'Empty table (no missed pickups)',
    source: 'Genuine empty state of the stack',
    kind: 'genuine',
  });

  const rows = index
    .map(
      (e) =>
        `| ${e.file} | \`${e.route}\` | ${e.viewport} | ${e.state} | ${e.source} | ${e.kind} |`,
    )
    .join('\n');
  await writeFile(
    path.join(OUT, 'INDEX.md'),
    `# Final frontend screenshots (Phase 9F)\n\nGenerated ${new Date().toISOString()} by \`SCREENS_LABEL=final-frontend npm run design:screens\` on the isolated e2e stack: in-memory MongoDB, **synthetic demonstration data**, the **deterministic mock AI** (labelled “Mock … not real AI” on screen) and **capture-only** notifications. Kinds: *seeded* = created through the real API for these screenshots; *genuine* = the real state of the stack (static or empty pages); *simulated* = an intercepted API request (delay or abort). No live provider output appears anywhere.\n\n| File | Route | Viewport | State | Data source | Kind |\n| --- | --- | --- | --- | --- | --- |\n${rows}\n`,
  );
});
