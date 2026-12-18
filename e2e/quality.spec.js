import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { E2E_API_URL } from './support/constants.js';
import {
  HOUR,
  apiPost,
  createEquipment,
  karachi,
  register,
  reserve,
  shiftPeriod,
  vendorLogin,
} from './support/flows.js';

/**
 * Phase 9F frontend quality gates on the isolated stack (mock AI, capture-only
 * notifications), with deliberately difficult SYNTHETIC data: long names and
 * references, large PKR values, Urdu/English mixed text, several units, a long
 * ledger, a long support description and a five-item package.
 *
 *   1. automated accessibility audit (axe-core, WCAG 2.0/2.1/2.2 A + AA rules)
 *   2. responsive route matrix: every route at 320–1920 px, no page-level overflow
 *   3. keyboard-only customer and vendor journeys with visible focus
 *   4. route integrity: direct load, refresh, back/forward, 404, 403, sign-in redirect
 *
 * An automated scan finding nothing is NOT a claim of WCAG conformance; see
 * docs/FRONTEND-ACCESSIBILITY.md for the manual checks.
 */
test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
const LONG_NAME = `Sony FX3 Full-Frame Cinema Line Camera Body with XLR Handle Unit ${run}`;
const CODES = [1, 2, 3, 4].map((n) => `QA-${run}-LONGASSETCODE-${n}`.toUpperCase());
const CUSTOMER = 'Muhammad Abdullah Ibrahim Khan Yousafzai-Qureshi';
const URDU = 'مجھے شادی کی تقریب کے لیے کیمرہ چاہیے — I need a wedding camera for Saturday';
const WIDTHS = [320, 390, 768, 1024, 1440, 1920];
const day = 24 * HOUR;

let vendor;
let customer;
let slug;
let pkgSlug;
let equipmentId;
let unitId;
let reservationId;
let reference;
let supportRef;
let customerSupportRef;

const ok = async (res) => {
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
};

test.beforeAll(async ({ browser }) => {
  test.setTimeout(240_000);
  vendor = await (await browser.newContext()).newPage();
  await vendorLogin(vendor);
  slug = await createEquipment(vendor, {
    category: `Cinema cameras and long category names ${run}`,
    name: LONG_NAME,
    codes: CODES,
    daily: 2_500_000,
    deposit: 9_999_999,
  });
  const found = await ok(
    await vendor.request.get(`${E2E_API_URL}/vendor/equipment?search=${encodeURIComponent(run)}`),
  );
  equipmentId = found.items.find((e) => e.name === LONG_NAME).id;
  const units = await ok(
    await vendor.request.get(`${E2E_API_URL}/vendor/equipment/${equipmentId}/units`),
  );
  unitId = units.items[0].id;
  await ok(
    await vendor.request.patch(`${E2E_API_URL}/vendor/equipment/${equipmentId}`, {
      headers: {
        'X-CSRF-Token': (await (await vendor.request.get(`${E2E_API_URL}/auth/csrf`)).json())
          .csrfToken,
      },
      data: {
        specifications: [
          { key: 'Sensor', value: 'Full-frame 12.1 MP back-illuminated Exmor R CMOS' },
          { key: 'Recording', value: '4K 120p 10-bit 4:2:2 internal, 16-bit RAW over HDMI' },
        ],
        includedAccessories: ['XLR handle unit', 'Two NP-FZ100 batteries', 'Charger', 'Cage'],
        description: `${URDU}. A very long description that wraps across several lines on phones.`,
      },
    }),
  );
  const pkg = await ok(
    await apiPost(vendor, '/vendor/packages', {
      name: `Complete wedding production kit with backup body ${run}`,
      description: 'Five items.',
      components: [{ equipment: equipmentId, quantity: 2 }],
    }),
  );
  pkgSlug = pkg.package.slug;

  customer = await (await browser.newContext()).newPage();
  await register(customer, CUSTOMER, 'quality-9f');
  const start = Date.now() + 15 * day;
  reference = await reserve(
    customer,
    slug,
    { start: karachi(start), end: karachi(start + 2 * day) },
    3,
  );
  reservationId = (
    await ok(
      await vendor.request.get(`${E2E_API_URL}/vendor/reservations?status=all&search=${reference}`),
    )
  ).items[0].id;
  await ok(await apiPost(vendor, `/vendor/reservations/${reservationId}/confirm`, {}));
  await shiftPeriod(vendor, reference, 30, 3000);
  await ok(await apiPost(vendor, `/vendor/reservations/${reservationId}/preparation/start`, {}));
  const r = (
    await ok(await vendor.request.get(`${E2E_API_URL}/vendor/reservations/${reservationId}`))
  ).reservation;
  for (const a of r.allocations) {
    await ok(
      await apiPost(vendor, `/vendor/reservations/${reservationId}/units/${a.unit.id}/prepare`, {
        accessoriesVerified: [],
      }),
    );
  }
  await ok(await apiPost(vendor, `/vendor/reservations/${reservationId}/preparation/ready`, {}));
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${reservationId}/checkout`,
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
  // A long ledger with large amounts.
  for (let i = 0; i < 8; i += 1) {
    await ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${reservationId}/ledger`,
        { type: 'rental_payment', amount: 1_234_567, method: 'cash', note: `Instalment ${i + 1}` },
        { 'Idempotency-Key': randomUUID() },
      ),
    ).catch(async () =>
      ok(
        await apiPost(
          vendor,
          `/vendor/reservations/${reservationId}/ledger`,
          { type: 'rental_payment', amount: 1_234_567, method: 'cash' },
          { 'Idempotency-Key': randomUUID() },
        ),
      ),
    );
  }
  const issue = await ok(
    await apiPost(customer, '/customer/support/issues', {
      category: 'deposit',
      description: `${URDU}. ${'When will my refundable security deposit be returned after the inspection? '.repeat(6)}`,
      reservation: reference,
    }),
  );
  supportRef = issue.issue.reference;
  customerSupportRef = supportRef;
});

test.afterAll(async () => {
  for (const page of [vendor, customer]) await page?.context().close();
});

const routes = () => ({
  public: ['/', '/equipment', `/equipment/${slug}`, '/packages', `/packages/${pkgSlug}`],
  customer: [
    '/rental',
    '/account',
    '/account/reservations',
    `/account/reservations/${reference}`,
    '/account/notifications',
    '/account/waitlist',
    '/account/support',
    `/account/support/${customerSupportRef}`,
    '/assistant',
    '/not-a-real-page',
    '/vendor',
  ],
  vendor: [
    '/vendor',
    '/vendor/reservations?status=all',
    `/vendor/reservations/${reservationId}`,
    '/vendor/calendar',
    '/vendor/inventory',
    '/vendor/inventory/new',
    `/vendor/inventory/${equipmentId}`,
    `/vendor/inventory/${equipmentId}/edit`,
    `/vendor/inventory/${equipmentId}/units/new`,
    `/vendor/units/${unitId}`,
    `/vendor/units/${unitId}/edit`,
    '/vendor/categories',
    '/vendor/packages',
    '/vendor/overview',
    '/vendor/maintenance',
    '/vendor/maintenance?tab=health',
    '/vendor/analytics',
    '/vendor/flo',
    '/vendor/analytics?tab=financial',
    '/vendor/analytics?tab=utilization',
    '/vendor/automation',
    '/vendor/automation?tab=reminders',
    '/vendor/automation?tab=captured',
    '/vendor/support',
    `/vendor/support/${supportRef}`,
    '/vendor/notifications',
    '/vendor/settings',
    '/vendor/account',
    '/vendor/not-a-real-page',
    '/account',
  ],
});

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('status').filter({ hasText: /^Loading/ })).toHaveCount(0, {
    timeout: 15_000,
  });
}

// ---- 1. automated accessibility audit -----------------------------------------------------

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const findings = [];
async function audit(page, label) {
  // Audit the settled UI: drawers and dialogs fade in (`panel-in`), and axe measures
  // colour contrast on semi-transparent text if it runs mid-animation (Phase 10B fix).
  // Only timed, finite animations ever settle: the storefront header's scroll-driven
  // hairline (`animation-timeline: scroll()`) and endless ambient loops always report
  // `running`, so they are not waited for.
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== 'running' ||
          !(animation.timeline instanceof DocumentTimeline) ||
          animation.effect?.getComputedTiming().iterations === Infinity,
      ),
  );
  // `[data-decorative]`: aria-hidden display words on the homepage — pure decoration,
  // exempt from WCAG 1.4.3 contrast. Nothing else is excluded.
  const result = await new AxeBuilder({ page })
    .withTags(AXE_TAGS)
    .exclude('[data-decorative]')
    .analyze();
  for (const v of result.violations) {
    findings.push(
      `${label}: ${v.id} (${v.impact}) ${v.nodes
        .slice(0, 3)
        .map((n) => n.target.join(' '))
        .join(' , ')}`,
    );
  }
}

test('1. accessibility: automated WCAG A/AA audit of both portals and key states', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const anon = await (await browser.newContext()).newPage();
  const r = routes();
  for (const [page, list] of [
    [anon, [...r.public, '/login', '/register', '/vendor/login']],
    [customer, r.customer],
    [vendor, r.vendor],
  ]) {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      for (const url of list) {
        await page.goto(url);
        await settle(page);
        await audit(page, `${url} @${width}`);
      }
    }
  }

  // Interactive states: drawers, menus, dialogs.
  await vendor.setViewportSize({ width: 390, height: 844 });
  await vendor.goto('/vendor');
  await vendor.getByRole('button', { name: 'Open navigation' }).click();
  await audit(vendor, 'vendor drawer');
  await vendor.keyboard.press('Escape');
  await vendor.setViewportSize({ width: 1440, height: 900 });
  await vendor.goto('/vendor/packages');
  await vendor.getByRole('button', { name: 'New package' }).click();
  await audit(vendor, 'package dialog');
  await vendor.keyboard.press('Escape');
  await vendor.goto('/vendor/maintenance');
  await vendor.getByRole('button', { name: 'Report a fault' }).click();
  await audit(vendor, 'fault dialog');
  await vendor.keyboard.press('Escape');
  await vendor.goto('/vendor/automation');
  await vendor.getByTestId('job').first().getByRole('button', { name: 'Details' }).click();
  await audit(vendor, 'job drawer');
  await vendor.keyboard.press('Escape');
  await customer.setViewportSize({ width: 390, height: 844 });
  await customer.goto('/');
  await customer.getByRole('button', { name: /menu/i }).first().click();
  await audit(customer, 'customer drawer');
  await customer.keyboard.press('Escape');
  await customer.setViewportSize({ width: 1440, height: 900 });
  await anon.goto('/login');
  await anon.getByRole('button', { name: 'Sign in' }).click();
  await audit(anon, 'sign-in validation errors');
  await anon.context().close();
  expect(findings).toEqual([]);
});

// ---- 2. responsive matrix -----------------------------------------------------------------

test('2. responsive: every route at 320–1920 px has no page-level overflow', async ({
  browser,
}) => {
  test.setTimeout(900_000);
  const anon = await (await browser.newContext()).newPage();
  const r = routes();
  const failures = [];
  for (const [page, list] of [
    [anon, [...r.public, '/login', '/register', '/vendor/login', '/rental']],
    [customer, r.customer],
    [vendor, r.vendor],
  ]) {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      for (const url of list) {
        await page.goto(url);
        await settle(page);
        const m = await page.evaluate(() => {
          const h1 = document.querySelector('h1');
          const rect = h1?.getBoundingClientRect();
          return {
            scroll: document.documentElement.scrollWidth,
            inner: window.innerWidth,
            h1: Boolean(h1),
            h1Inside: rect ? rect.left >= 0 && rect.right <= window.innerWidth + 0.5 : false,
          };
        });
        if (m.scroll > m.inner) failures.push(`${url} @${width}: scrollWidth ${m.scroll}`);
        if (!m.h1 || !m.h1Inside) failures.push(`${url} @${width}: heading missing or clipped`);
      }
    }
  }
  // A long dialog on a short phone screen scrolls inside itself.
  await vendor.setViewportSize({ width: 320, height: 560 });
  await vendor.goto('/vendor/packages');
  await vendor.getByRole('button', { name: 'New package' }).click();
  const box = await vendor.getByRole('dialog').boundingBox();
  if (box.height > 560) failures.push(`package dialog taller than the viewport (${box.height})`);
  await vendor.keyboard.press('Escape');
  await anon.context().close();
  expect(failures).toEqual([]);
});

test('vendor mobile: routes, operational controls and chat fit phone and tablet viewports', async ({
  browser,
}) => {
  test.setTimeout(240_000);
  const started = await ok(
    await apiPost(customer, '/customer/conversations', {
      context: { kind: 'rental', reference },
      message: {
        body: `When will my security deposit be returned? ${URDU}`,
        clientId: randomUUID(),
      },
    }),
  );
  const threadUrl = `/vendor/messages/${started.conversation.id}`;
  const widths = [360, 390, 430, 768, 820, 1024];
  const failures = [];
  const mobileRoutes = [
    ...routes().vendor.filter(
      (url) => url.startsWith('/vendor') && !url.includes('not-a-real-page'),
    ),
    '/vendor/moderation',
    '/vendor/reviews',
    '/vendor/messages',
    threadUrl,
    '/vendor/inventory?view=list',
    ...['units', 'pricing', 'media'].map((tab) => `/vendor/inventory/${equipmentId}?tab=${tab}`),
    ...['operations', 'charges', 'activity'].map(
      (tab) => `/vendor/reservations/${reservationId}?tab=${tab}`,
    ),
    ...['rentals', 'demand', 'maintenance'].map((tab) => `/vendor/analytics?tab=${tab}`),
    ...['health', 'suppressed', 'audit', 'waitlist', 'missed'].map(
      (tab) => `/vendor/automation?tab=${tab}`,
    ),
  ];
  const anon = await browser.newPage();
  for (const [page, urls] of [
    [vendor, mobileRoutes],
    [anon, ['/vendor/login']],
  ]) {
    for (const url of urls) {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeAttached();
      await page.waitForFunction(
        () =>
          !Array.from(document.querySelectorAll('main [aria-busy="true"]')).some(
            (node) => node.getClientRects().length > 0,
          ),
      );
      for (const width of widths) {
        await page.setViewportSize({ width, height: 760 });
        const layout = await page.evaluate(async () => {
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const root = document.documentElement;
          return { width: root.clientWidth, scroll: root.scrollWidth };
        });
        if (layout.scroll > layout.width + 1) failures.push(`${url} @${width}: ${layout.scroll}px`);
      }
    }
  }
  await anon.close();
  expect(failures).toEqual([]);

  await vendor.setViewportSize({ width: 390, height: 600 });
  await vendor.goto('/vendor/reservations?status=all');
  const reservations = vendor.getByRole('table', { name: 'Reservations', exact: true });
  await expect(reservations).toHaveCSS('display', 'block');
  await expect(reservations.getByRole('link', { name: reference, exact: true })).toBeVisible();
  await vendor.setViewportSize({ width: 1200, height: 760 });
  await expect(reservations).toHaveCSS('display', 'table');

  await vendor.setViewportSize({ width: 390, height: 600 });
  await vendor.goto('/vendor/calendar');
  await expect(vendor.getByRole('list', { name: 'Unit booking agenda' })).toBeVisible();
  await expect(vendor.getByRole('region', { name: 'Unit timeline' })).toBeHidden();
  await vendor.getByRole('button', { name: 'Next week' }).click();
  await expect(vendor).toHaveURL(/[?&]from=/);

  await vendor.goto(`/vendor/reservations/${reservationId}?tab=charges`);
  await expect(vendor.getByRole('list', { name: 'Ledger entries' })).toBeVisible();
  await expect(vendor.getByRole('list', { name: 'Documents' })).toBeVisible();

  await vendor.goto('/vendor/packages');
  await vendor.getByRole('button', { name: 'New package' }).click();
  const dialog = vendor.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect((await dialog.boundingBox()).height).toBeLessThanOrEqual(600);
  await vendor.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await vendor.addInitScript(() => {
    const viewport = new EventTarget();
    viewport.height = window.innerHeight;
    viewport.offsetTop = 0;
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  });
  await vendor.goto('/vendor/packages');
  await vendor.getByRole('button', { name: 'New package' }).click();
  await dialog.getByRole('textbox', { name: /name/i }).first().focus();
  await vendor.evaluate(() => {
    window.visualViewport.height = 340;
    window.visualViewport.dispatchEvent(new Event('resize'));
  });
  await expect
    .poll(async () => {
      const box = await dialog.boundingBox();
      return box ? box.y + box.height : Infinity;
    })
    .toBeLessThanOrEqual(340);
  await vendor.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  for (const [url, label] of [
    [threadUrl, 'Message'],
    ['/vendor/flo', 'Ask Flo about your business'],
  ]) {
    await vendor.goto(url, { waitUntil: 'domcontentloaded' });
    const composer = vendor.getByRole('textbox', { name: label, exact: true });
    await composer.focus();
    await vendor.evaluate(() => {
      window.visualViewport.height = 340;
      window.visualViewport.dispatchEvent(new Event('resize'));
    });
    await expect
      .poll(async () => {
        const box = await composer.boundingBox();
        return box ? box.y + box.height : Infinity;
      })
      .toBeLessThanOrEqual(340);
    expect(await vendor.evaluate(() => document.scrollingElement.scrollHeight)).toBeLessThanOrEqual(
      600,
    );
  }
});

// ---- 3. keyboard-only journeys ------------------------------------------------------------

/** Presses Tab until the focused element is named `name` (exact, or `/regex/`); asserts a visible focus ring. */
async function tabTo(page, name, { role, max = 120 } = {}) {
  for (let i = 0; i < max; i += 1) {
    await page.keyboard.press('Tab');
    const hit = await page.evaluate(
      ({ target, role: wantRole }) => {
        const el = document.activeElement;
        // Focus on <body> means it left the page's controls; never match the page text.
        if (!el || el === document.body) return null;
        if (wantRole && el.getAttribute('role') !== wantRole) return null;
        const label = (
          el.getAttribute('aria-label') ||
          el.labels?.[0]?.textContent ||
          el.textContent ||
          ''
        ).trim();
        if (
          !(target.startsWith('/') ? new RegExp(target.slice(1, -1)).test(label) : label === target)
        )
          return null;
        const style = getComputedStyle(el);
        // Stretched links (catalogue tiles) draw the ring on their ::after overlay, which covers
        // the whole card; it must be a real, rendered outline too.
        const after = getComputedStyle(el, '::after');
        // Composite controls (the assistant composer) draw it on a container marked
        // `data-focus-ring`.
        const box = el.parentElement?.closest('[data-focus-ring]');
        const ring = (cs) => cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
        return {
          visible:
            el.matches(':focus-visible') &&
            (ring(style) || ring(after) || (box && ring(getComputedStyle(box)))),
          detail: `${el.tagName} "${label.slice(0, 60)}" outline=${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}; ::after outline=${after.outlineStyle} ${after.outlineWidth}`,
        };
      },
      { target: name, role },
    );
    if (hit) {
      expect(hit.visible, `focus ring on "${name}": ${hit.detail}`).toBe(true);
      return;
    }
  }
  throw new Error(`Tab never reached "${name}"`);
}

test('3a. keyboard: a customer browses, books, opens the rental and asks the assistant', async () => {
  await customer.setViewportSize({ width: 1440, height: 900 });
  await customer.goto('/');
  await tabTo(customer, 'Skip to content');
  await tabTo(customer, 'Equipment');
  await customer.keyboard.press('Enter');
  await expect(customer).toHaveURL(/\/equipment$/);
  await tabTo(customer, 'Search equipment');
  await customer.keyboard.type(run);
  await customer.keyboard.press('Enter');
  await expect(customer).toHaveURL(new RegExp(`search=${run}|q=${run}`));
  // Wait for the filtered results to finish rendering before moving focus through them.
  await customer.waitForLoadState('networkidle');
  await expect(customer.getByRole('link', { name: LONG_NAME })).toBeVisible();
  await tabTo(customer, LONG_NAME);
  await customer.keyboard.press('Enter');
  await expect(customer.getByRole('heading', { level: 1 })).toHaveText(LONG_NAME);
  const start = Date.now() + 40 * day;
  await tabTo(customer, 'Pickup');
  await customer.keyboard.type(karachi(start).replace('T', ''));
  await customer.getByLabel('Pickup').fill(karachi(start)); // datetime-local typing is locale-dependent
  await tabTo(customer, 'Return');
  await customer.getByLabel('Return').fill(karachi(start + day));
  await tabTo(customer, 'Check availability');
  await customer.keyboard.press('Enter');
  await expect(customer.getByRole('button', { name: 'Add to rental' })).toBeVisible();
  await tabTo(customer, 'Add to rental');
  await customer.keyboard.press('Enter');
  await customer.goto('/rental');
  await tabTo(customer, 'Submit reservation request');
  await customer.keyboard.press('Enter');
  await expect(customer.getByText('Reservation request received')).toBeVisible();
  await customer.goto('/account/reservations');
  await tabTo(customer, reference);
  await customer.keyboard.press('Enter');
  await expect(customer).toHaveURL(new RegExp(`/account/reservations/${reference}$`));
  await customer.goto('/assistant');
  await tabTo(customer, 'Message the assistant');
  await customer.keyboard.type(URDU);
  await customer.keyboard.press('Enter');
  await expect(
    customer
      .getByRole('list', { name: 'Messages' })
      .getByText(/not real AI/)
      .first(),
  ).toBeVisible();
});

test('3b. keyboard: a vendor navigates, filters, uses a dialog, analytics, automation and settings', async ({
  browser,
}) => {
  const page = await (
    await browser.newContext({ viewport: { width: 1440, height: 900 } })
  ).newPage();
  await page.goto('/vendor/login');
  await tabTo(page, 'Email');
  await page.keyboard.type('e2e.vendor@rentflow.test');
  await tabTo(page, 'Password');
  await page.keyboard.type('e2e-vendor-password-1');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Today’s operations' })).toBeVisible();

  await tabTo(page, 'Reservations');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/vendor\/reservations/);
  await tabTo(page, 'Search reservations');
  await page.keyboard.type(reference);
  await page.keyboard.press('Enter');
  await tabTo(page, reference);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/vendor/reservations/${reservationId}$`));

  await page.goto('/vendor/packages');
  await tabTo(page, 'New package');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'New package' })).toBeVisible();
  // Focus moved into the dialog (the dialog itself or a control in it).
  expect(await page.getByRole('dialog').evaluate((d) => d.contains(document.activeElement))).toBe(
    true,
  );
  await page.keyboard.press('Tab');
  expect(await page.getByRole('dialog').evaluate((d) => d.contains(document.activeElement))).toBe(
    true,
  );
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New package' })).toBeFocused(); // restored

  await page.goto('/vendor/analytics');
  await tabTo(page, 'Overview', { role: 'tab' });
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Financials' })).toBeFocused();
  await expect(page.getByRole('tab', { name: 'Financials' })).toHaveAttribute(
    'aria-selected',
    'true',
  );

  await page.goto('/vendor/automation');
  await tabTo(page, 'Details');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: /Delivery job/ })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto('/vendor/settings');
  // Wait for the form (loaded asynchronously) before moving focus through it.
  await expect(page.getByRole('form', { name: 'Operational settings' })).toBeVisible();
  await tabTo(page, '/Turnaround buffer/');
  await tabTo(page, 'Save settings');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await page.context().close();
});

// ---- 4. route integrity -------------------------------------------------------------------

test('4. routes: direct load, refresh, history, 404, 403 and sign-in redirect', async ({
  browser,
}) => {
  await vendor.goto(`/vendor/reservations/${reservationId}`);
  await expect(vendor.getByRole('heading', { level: 1 })).toContainText(reference);
  // The sticky sidebar stays in view at the bottom of a long page (the 9D full-page
  // screenshot 'artifact' is screenshot stitching, not a layout defect).
  await vendor.setViewportSize({ width: 1440, height: 900 });
  await vendor.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const nav = vendor.getByRole('navigation', { name: 'Vendor portal' });
  const box = await nav.boundingBox();
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeLessThan(900);
  await nav.getByRole('link', { name: 'Settings' }).scrollIntoViewIfNeeded();
  await expect(nav.getByRole('link', { name: 'Settings' })).toBeInViewport();
  await vendor.reload();
  await expect(vendor.getByRole('heading', { level: 1 })).toContainText(reference);
  await vendor
    .getByRole('navigation', { name: 'Vendor portal' })
    .getByRole('link', { name: 'Analytics' })
    .click();
  await expect(vendor).toHaveURL(/\/vendor\/analytics/);
  await expect(
    vendor
      .getByRole('navigation', { name: 'Vendor portal' })
      .getByRole('link', { name: 'Analytics' }),
  ).toHaveAttribute('aria-current', 'page');
  await vendor.goBack();
  await expect(vendor).toHaveURL(new RegExp(`/vendor/reservations/${reservationId}$`));
  await vendor.goForward();
  await expect(vendor).toHaveURL(/\/vendor\/analytics/);
  // Nested route highlighting: a unit page highlights Equipment.
  await vendor.goto(`/vendor/units/${unitId}`);
  await expect(
    vendor
      .getByRole('navigation', { name: 'Vendor portal' })
      .getByRole('link', { name: 'Equipment' }),
  ).toHaveAttribute('aria-current', 'page');

  await vendor.goto('/vendor/no-such-page');
  await expect(vendor.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(vendor.getByText(/not found|doesn’t exist|does not exist/i).first()).toBeVisible();
  await customer.goto('/vendor/analytics');
  await expect(customer.getByRole('heading', { name: 'Access denied' })).toBeVisible();

  const anon = await (await browser.newContext()).newPage();
  await anon.goto(`/account/reservations/${reference}`);
  await expect(anon).toHaveURL(/\/login/);
  await anon.goto('/vendor/settings');
  await expect(anon).toHaveURL(/\/vendor\/login/);
  await anon.context().close();
});
