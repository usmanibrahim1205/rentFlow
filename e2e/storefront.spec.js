import { expect, test } from '@playwright/test';
import { E2E_API_URL } from './support/constants.js';
import { HOUR, apiPost, createEquipment, karachi, register, vendorLogin } from './support/flows.js';

/**
 * Phase 9B — customer storefront journeys in a real browser, against the
 * isolated e2e stack (in-memory MongoDB, mock AI, capture-only notifications).
 */
test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
const CATEGORY = `Storefront Cameras ${run}`;
const CAMERA = `Storefront Camera ${run}`;
const LIGHT = `Storefront Light ${run}`;
const PACKAGE = `Storefront Kit ${run}`;
const start = Date.now() + 5 * 24 * HOUR;
const PERIOD = { start: karachi(start), end: karachi(start + 48 * HOUR) };

let vendor;
let cameraSlug;
let lightId;

async function setPeriod(page, period) {
  await page.getByLabel('Pickup').fill(period.start);
  await page.getByLabel('Return').fill(period.end);
}

async function expectNoPageOverflow(page, label = page.url()) {
  const { scroll, width, offenders } = await page.evaluate(() => {
    const w = window.innerWidth;
    // On failure, name the elements reaching past the viewport that no scroll or clip container
    // holds (diagnosis only; the assertion is unchanged).
    const clipped = (el) => {
      for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== 'visible') return true;
      }
      return false;
    };
    const offenders = [...document.querySelectorAll('body *')]
      .filter((el) => el.getBoundingClientRect().right > w && !clipped(el))
      .slice(0, 5)
      .map(
        (el) =>
          `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 80)} (right ${el.getBoundingClientRect().right.toFixed(1)}) "${(el.textContent ?? '').trim().slice(0, 40)}"`,
      );
    return { scroll: document.documentElement.scrollWidth, width: w, offenders };
  });
  expect(
    scroll,
    `${label}: page scroll width ${scroll} > viewport ${width} — ${offenders.join(', ')}`,
  ).toBeLessThanOrEqual(width);
}

test.beforeAll(async ({ browser }) => {
  vendor = await (await browser.newContext()).newPage();
  await vendorLogin(vendor);
  cameraSlug = await createEquipment(vendor, {
    category: CATEGORY,
    name: CAMERA,
    codes: [`SF-CAM-${run}`],
    daily: 7000,
    deposit: 30000,
  });
  await createEquipment(vendor, {
    category: `Storefront Lights ${run}`,
    name: LIGHT,
    codes: [`SF-LED-${run}-1`, `SF-LED-${run}-2`],
    daily: 2000,
    deposit: 8000,
  });
  const list = await (
    await vendor.request.get(`${E2E_API_URL}/vendor/equipment?search=${encodeURIComponent(LIGHT)}`)
  ).json();
  lightId = list.items[0].id;
  const created = await apiPost(vendor, '/vendor/packages', {
    name: PACKAGE,
    description: 'Two lights for interviews.',
    components: [{ equipment: lightId, quantity: 2 }],
  });
  expect(created.status()).toBe(201);
});

test('1–6. browse from the homepage, filter, check dates and add to the cart', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    /Big moments\.\s*Less ownership\./,
  );
  await page.getByRole('link', { name: 'Explore equipment', exact: true }).click();
  await expect(page).toHaveURL(/\/equipment$/);

  await page.getByLabel('Filter equipment').fill(run);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('2 items found')).toBeVisible();
  await page
    .getByRole('complementary', { name: 'Filters' })
    .getByRole('checkbox', { name: new RegExp(CATEGORY) })
    .check();
  await expect(page.getByRole('heading', { level: 1, name: CATEGORY })).toBeVisible();
  await expect(page.getByText('1 item found')).toBeVisible();

  await page.getByRole('link', { name: `View Equipment: ${CAMERA}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: CAMERA })).toBeVisible();
  await expect(page.getByText('In stock · 1 unit')).toBeVisible();
  await setPeriod(page, PERIOD);
  await page.getByRole('button', { name: 'Check availability' }).click();
  const result = page.getByRole('status').filter({ hasText: 'Available: 1 free for these dates' });
  await expect(result).toBeVisible();
  // 48 h at 7,000/day = 14,000 rental + 30,000 refundable deposit.
  await expect(result.getByText('Rental charges')).toBeVisible();
  await expect(result).toContainText('14,000');
  await expect(result).toContainText('30,000');
  await expect(result).toContainText('44,000');

  await page.getByRole('button', { name: 'Add to rental' }).click();
  await expect(page.getByText('Added to your rental')).toBeVisible(); // toast
  await expect(page.getByRole('link', { name: 'Rental cart, 1 item' })).toBeVisible();
});

test('7–10. add a package, review charges and deposits, sign up, restore and submit', async ({
  page,
}) => {
  await page.goto('/packages');
  await page.getByRole('link', { name: PACKAGE }).click();
  await expect(page.getByRole('heading', { level: 1, name: PACKAGE })).toBeVisible();
  await setPeriod(page, PERIOD);
  await page.getByRole('button', { name: 'Check availability' }).click();
  await expect(
    page.getByText('Every item in this package is available for these dates'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Add package to rental' }).click();
  await page.getByRole('link', { name: /choose dates and review/ }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Your rental' })).toBeVisible();
  await expect(page.getByText(`Part of ${PACKAGE}`)).toBeVisible();
  // 2 lights × 2 days × 2,000 = 8,000 rental + 2 × 8,000 deposits = 24,000.
  await expect(page.getByTestId('total-payable')).toHaveText(/24,000/);

  // Signed out: the cart offers sign-in/registration and is restored afterwards.
  // The cart's own prompt (the footer also links to Create account, without the cart return).
  await page.getByRole('main').getByRole('link', { name: 'Create account' }).last().click();
  await page.getByLabel('Full name').fill('Storefront Customer');
  await page.getByLabel('Email').fill(`storefront.${run}@example.test`);
  await page.getByLabel('Password').fill('storefront customer password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/rental$/);
  await expect(page.getByText(`Part of ${PACKAGE}`)).toBeVisible();
  await expect(page.getByTestId('total-payable')).toHaveText(/24,000/);

  await page.getByRole('button', { name: 'Submit reservation request' }).click();
  const banner = page.getByRole('status').filter({ hasText: 'Reservation request received' });
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Awaiting confirmation');
  await expect(banner).toContainText('It is not confirmed yet');
  await expect(page.getByRole('link', { name: /^Rental cart, / })).toHaveCount(0);
});

test('11–12. an unavailable selection explains why and offers the waitlist', async ({ page }) => {
  await register(page, 'Waitlist Customer', 'storefront-waitlist');
  await page.goto(`/equipment/${cameraSlug}`);
  await setPeriod(page, PERIOD);
  await page.getByRole('spinbutton', { name: 'Quantity' }).fill('2');
  await page.getByRole('button', { name: 'Check availability' }).click();
  await expect(page.getByText('Only 1 available for these dates')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add to rental' })).toBeDisabled();
  await page.getByRole('button', { name: 'Notify me when available' }).click();
  await expect(page.getByText(/Alert set. We’ll notify you/)).toBeVisible();
});

test('13. the storefront footer opens the existing AI assistant (mock provider)', async ({
  page,
}) => {
  await register(page, 'Assistant Customer', 'storefront-ai');
  await page.goto('/equipment');
  await page
    .getByRole('navigation', { name: 'Primary' })
    .getByRole('link', { name: 'Ask RentFlow' })
    .click();
  await expect(page.getByRole('dialog', { name: 'Flo' })).toBeVisible();
});

test('14. mobile navigation and no page-level overflow from 320 to 1440 px', async ({ page }) => {
  // 25 full page loads (5 routes × 5 widths), each waiting for network idle: the baseline
  // run already took 29.7 s of the default 30 s, so the test gets an explicit budget.
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open menu' }).click();
  const drawer = page.getByRole('dialog', { name: 'Menu' });
  await expect(drawer).toBeVisible();
  await drawer.getByRole('link', { name: 'Packages' }).click();
  await expect(page).toHaveURL(/\/packages$/);
  await expect(drawer).toBeHidden();
  await expect(page.getByRole('button', { name: 'Open menu' })).toBeFocused();

  const routes = ['/', '/equipment', `/equipment/${cameraSlug}`, '/packages', '/rental'];
  for (const width of [320, 390, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of routes) {
      await page.goto(route);
      await page.waitForLoadState('networkidle');
      await expectNoPageOverflow(page);
    }
  }
});

test('15. the vendor portal keeps working in its own frame', async () => {
  await vendor.goto('/vendor');
  await expect(vendor.getByRole('heading', { name: 'Today’s operations' })).toBeVisible();
  await expect(vendor.getByRole('navigation', { name: 'Vendor portal' })).toBeVisible();
  await expect(vendor.getByRole('link', { name: 'Ask RentFlow' })).toHaveCount(0);
  await vendor.goto('/vendor/reservations?status=all');
  await expect(vendor.getByRole('heading', { level: 1, name: 'Reservations' })).toBeVisible();
});
