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
  vendorLogin,
} from '../e2e/support/flows.js';

/**
 * Phase 9B storefront screenshots: `SCREENS_LABEL=after-9b npm run design:screens`.
 * SYNTHETIC DEMO DATA in the throwaway e2e database; product images are
 * generated drawings (backend/scripts/demo-images.js), not photographs.
 */
const LABEL = process.env.SCREENS_LABEL || 'current';
const OUT = path.join('design-review', 'screenshots', LABEL);
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const WIDTHS = [320, 390, 768, 1024, 1440];

test.skip(LABEL !== 'after-9b', 'Storefront screenshots: SCREENS_LABEL=after-9b');

const CATALOGUE = [
  ['Cinema cameras', 'Sony FX3 Cinema Line', 'camera', '#e9e7e1', 9000, 80000, 2],
  ['Cinema cameras', 'Canon EOS R5 C', 'camera', '#e4e6e8', 11000, 100000, 1],
  ['Lenses', 'Sony FE 24-70mm f/2.8 GM II', 'lens', '#ecebe6', 4000, 35000, 2],
  ['Lighting', 'Aputure LS 600d Pro', 'light', '#efece4', 6000, 40000, 2],
  ['Lighting', 'Nanlite PavoTube II 30X kit', 'light', '#e6e8ec', 2500, 15000, 4],
  ['Audio', 'Rode Wireless PRO kit', 'audio', '#ebe9e3', 2000, 15000, 2],
  ['Drones', 'DJI Mavic 3 Pro', 'drone', '#e8eaeb', 12000, 120000, 1],
];

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('status').filter({ hasText: /Loading/ })).toHaveCount(0, {
    timeout: 15_000,
  });
}

const overflow = {};
async function shoot(page, name, { mobile = true, full = true } = {}) {
  await page.setViewportSize(DESKTOP);
  await settle(page);
  await page.screenshot({ path: path.join(OUT, `${name}.desktop.png`), fullPage: full });
  if (mobile) {
    await page.setViewportSize(MOBILE);
    await settle(page);
    await page.screenshot({ path: path.join(OUT, `${name}.mobile.png`), fullPage: full });
  }
  overflow[name] = {};
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(150);
    overflow[name][width] = await page.evaluate(() => document.documentElement.scrollWidth);
  }
  await page.setViewportSize(DESKTOP);
}

test('Phase 9B storefront screens (synthetic demo data)', async ({ browser }) => {
  test.setTimeout(300_000);
  const tag = Date.now().toString(36).slice(-4);
  const vendor = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await vendorLogin(vendor);

  // Synthetic catalogue with generated drawings, through the real vendor UI and API.
  const ids = {};
  const slugs = {};
  const madeCategories = new Set();
  for (const [category, name, shape, tone, daily, deposit, units] of CATALOGUE) {
    const fullCategory = `${category} ${tag}`;
    if (madeCategories.has(fullCategory)) {
      // createEquipment always creates its category; reuse it for the second item instead.
      await vendor.goto('/vendor/inventory/new');
      await vendor.getByLabel('Name', { exact: true }).fill(name);
      await vendor.getByLabel('Category').selectOption({ label: fullCategory });
      await vendor.getByLabel('Daily rate (PKR)').fill(String(daily));
      await vendor.getByLabel('Security deposit (PKR)').fill(String(deposit));
      await vendor.getByRole('button', { name: 'Create equipment' }).click();
      await expect(vendor.getByRole('heading', { level: 1, name })).toBeVisible();
      for (let i = 0; i < units; i += 1) {
        await vendor.getByRole('link', { name: 'Add unit' }).click();
        await vendor
          .getByLabel('Asset code')
          .fill(`${shape.toUpperCase()}-${tag}-${name.length}${i}`);
        await vendor.getByRole('button', { name: 'Add unit' }).click();
        await expect(vendor.getByRole('heading', { level: 1, name })).toBeVisible();
      }
    } else {
      madeCategories.add(fullCategory);
      await createEquipment(vendor, {
        category: fullCategory,
        name,
        codes: Array.from(
          { length: units },
          (_, i) => `${shape.toUpperCase()}-${tag}-${name.length}${i}`,
        ),
        daily,
        deposit,
      });
    }
    const found = await (
      await vendor.request.get(`${E2E_API_URL}/vendor/equipment?search=${encodeURIComponent(name)}`)
    ).json();
    const item = found.items.find((x) => x.name === name);
    ids[name] = item.id;
    slugs[name] = item.slug;
    const { csrfToken } = await (await vendor.request.get(`${E2E_API_URL}/auth/csrf`)).json();
    const upload = await vendor.request.post(`${E2E_API_URL}/vendor/equipment/${item.id}/images`, {
      headers: { 'X-CSRF-Token': csrfToken },
      multipart: {
        image: {
          name: `${item.slug}.jpg`,
          mimeType: 'image/jpeg',
          buffer: await productImage(shape, tone),
        },
      },
    });
    expect(upload.status()).toBe(201);
  }
  const kit = await apiPost(vendor, '/vendor/packages', {
    name: `Interview kit ${tag}`,
    description: 'One camera, a standard zoom, a key light and wireless lavaliers.',
    components: [
      { equipment: ids['Sony FX3 Cinema Line'], quantity: 1 },
      { equipment: ids['Sony FE 24-70mm f/2.8 GM II'], quantity: 1 },
      { equipment: ids['Aputure LS 600d Pro'], quantity: 1 },
      { equipment: ids['Rode Wireless PRO kit'], quantity: 1 },
    ],
  });
  expect(kit.status()).toBe(201);
  const kitSlug = (await kit.json()).package.slug;

  const page = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  const start = Date.now() + 4 * 24 * HOUR;
  const period = { start: karachi(start), end: karachi(start + 48 * HOUR) };

  await page.goto('/');
  await shoot(page, '01-homepage');

  // Open mobile navigation.
  await page.setViewportSize(MOBILE);
  await page.getByRole('button', { name: 'Open menu' }).click();
  await expect(page.getByRole('dialog', { name: 'Menu' })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '02-mobile-navigation.mobile.png') });
  await page.keyboard.press('Escape');
  await page.setViewportSize(DESKTOP);

  await page.goto('/equipment');
  await shoot(page, '03-catalogue');
  await page.setViewportSize(MOBILE);
  await page.getByRole('button', { name: /Filters/ }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '03b-catalogue-filters.mobile.png') });
  await page.keyboard.press('Escape');
  await page.setViewportSize(DESKTOP);

  await page.goto(`/equipment?search=${encodeURIComponent('no-such-equipment')}`);
  await expect(page.getByText('No equipment found')).toBeVisible();
  await shoot(page, '10-empty-catalogue');

  await page.goto(`/equipment/${slugs['Sony FX3 Cinema Line']}`);
  await page.getByLabel('Pickup').fill(period.start);
  await page.getByLabel('Return').fill(period.end);
  await page.getByRole('button', { name: 'Check availability' }).click();
  await expect(page.getByText(/Available: 2 free/)).toBeVisible();
  await shoot(page, '04-equipment-details');

  // Unavailable: more than the stock for these dates.
  await page.getByLabel('Quantity').selectOption('3');
  await page.getByRole('button', { name: 'Check availability' }).click();
  await expect(page.getByText('Only 2 available for these dates')).toBeVisible();
  await shoot(page, '09-unavailable-equipment');
  await page.getByLabel('Quantity').selectOption('1');
  await page.getByRole('button', { name: 'Check availability' }).click();
  await page.getByRole('button', { name: 'Add to rental' }).click();

  await page.goto('/packages');
  await shoot(page, '05-packages');
  await page.goto(`/packages/${kitSlug}`);
  await page.getByRole('button', { name: 'Check availability' }).click();
  await expect(
    page.getByText('Every item in this package is available for these dates'),
  ).toBeVisible();
  await shoot(page, '06-package-details');
  await page.getByRole('button', { name: 'Add package to rental' }).click();

  await register(page, 'Ayesha Khan', 'screens-9b');
  await page.goto('/rental');
  await expect(page.getByTestId('total-payable')).toBeVisible();
  await shoot(page, '07-rental-cart');

  await page.getByRole('button', { name: 'Submit reservation request' }).click();
  await expect(page.getByText('Reservation request received')).toBeVisible();
  await shoot(page, '08-reservation-submitted');

  await mkdir(OUT, { recursive: true });
  await writeFile(path.join(OUT, 'overflow-9b.json'), `${JSON.stringify(overflow, null, 2)}\n`);
  for (const [name, widths] of Object.entries(overflow)) {
    for (const [width, scroll] of Object.entries(widths)) {
      expect(scroll, `${name} at ${width}px`).toBeLessThanOrEqual(Number(width));
    }
  }
});
