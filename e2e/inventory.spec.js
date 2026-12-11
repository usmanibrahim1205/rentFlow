import { expect, test } from '@playwright/test';
import { E2E_API_URL, E2E_VENDOR } from './support/constants.js';

// A valid 1×1 PNG, so the browser can actually display the uploaded photo.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

const run = Date.now().toString(36);
const CATEGORY = `E2E Cameras ${run}`;
const EQUIPMENT = `E2E Mirrorless ${run}`;
const RENAMED = `E2E Mirrorless Kit ${run}`;
const ASSET_CODE = `E2E-${run}`.toUpperCase();
const INTERNAL_NOTE = `internal-note-${run}`;
const SERIAL = `SERIAL-${run}`;

/**
 * The vendor flows build on each other (category → equipment → unit → edit),
 * so they run in order in one signed-in browser context.
 */
test.describe.serial('vendor inventory and customer catalogue', () => {
  let vendorPage;
  let equipmentUrl;

  test.beforeAll(async ({ browser }) => {
    vendorPage = await (await browser.newContext()).newPage();
  });
  test.afterAll(async () => {
    await vendorPage?.context().close();
  });

  test('1. vendor signs in', async () => {
    const page = vendorPage;
    await page.goto('/vendor/login');
    await page.getByLabel('Email').fill(E2E_VENDOR.email);
    await page.getByLabel('Password').fill(E2E_VENDOR.password);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('heading', { name: 'Today’s operations' })).toBeVisible();
  });

  test('2. vendor creates a category', async () => {
    const page = vendorPage;
    await page
      .getByRole('navigation', { name: 'Vendor portal' })
      .getByRole('link', { name: 'Categories' })
      .click();
    await page.getByRole('button', { name: 'New category' }).click();
    await page.getByLabel('Name', { exact: true }).fill(CATEGORY);
    await page.getByLabel('Description').fill('Cameras for e2e tests');
    await page.getByRole('button', { name: 'Create category' }).click();

    await expect(page.getByText(`Category “${CATEGORY}” created.`)).toBeVisible();
    // Categories are cards (articles) in a list since the R4 inventory redesign.
    await expect(
      page.getByRole('list', { name: 'Categories' }).getByRole('article', { name: CATEGORY }),
    ).toBeVisible();
  });

  test('3. vendor creates equipment', async () => {
    const page = vendorPage;
    await page
      .getByRole('navigation', { name: 'Vendor portal' })
      .getByRole('link', { name: 'Equipment' })
      .click();
    await page.getByRole('link', { name: 'Add equipment' }).click();

    await page.getByLabel('Name', { exact: true }).fill(EQUIPMENT);
    await page.getByLabel('Category').selectOption({ label: CATEGORY });
    await page.getByLabel('Brand').fill('Sony');
    await page.getByLabel('Model').fill('ILCE-7M4');
    await page.getByLabel('Description').fill('Full-frame mirrorless camera for e2e.');
    await page.getByLabel('Daily rate (PKR)').fill('6500');
    await page.getByLabel('Hourly rate (PKR)').fill('1200');
    await page.getByLabel('Security deposit (PKR)').fill('50000');
    await page.getByLabel('Specification 1 name').fill('Sensor');
    await page.getByLabel('Specification 1 value').fill('33 MP full-frame');
    await page.getByRole('button', { name: 'Add accessory' }).click();
    await page.getByLabel('Accessory 1', { exact: true }).fill('Spare battery');
    await page.getByRole('button', { name: 'Create equipment' }).click();

    await expect(page.getByRole('heading', { level: 1, name: EQUIPMENT })).toBeVisible();
    await expect(page).toHaveURL(/\/vendor\/inventory\/[a-f0-9]{24}$/);
    equipmentUrl = page.url();
    // Equipment details are tabbed: Overview / Physical units / Pricing / Media.
    await page.getByRole('tab', { name: /^Physical units/ }).click();
    await expect(page.getByText('No physical units yet')).toBeVisible();
  });

  test('4. vendor adds a physical unit and a photo', async () => {
    const page = vendorPage;
    await page.getByRole('link', { name: 'Add unit' }).first().click();
    await page.getByLabel('Asset code').fill(ASSET_CODE.toLowerCase());
    await page.getByLabel('Serial number').fill(SERIAL);
    await page.getByLabel('Condition grade').selectOption('excellent');
    await page.getByLabel('Internal notes').fill(INTERNAL_NOTE);
    await page.getByRole('button', { name: 'Add unit' }).click();

    await expect(page).toHaveURL(equipmentUrl);
    await page.getByRole('tab', { name: /^Physical units/ }).click();
    await expect(page.getByRole('link', { name: ASSET_CODE, exact: true })).toBeVisible();
    // The service status of an available unit reads "In service" since the R4 redesign.
    await expect(page.getByRole('cell', { name: 'In service' })).toBeVisible();

    await page.getByRole('tab', { name: 'Media' }).click();
    await page.getByLabel('Upload photos').setInputFiles({
      name: 'camera.png',
      mimeType: 'image/png',
      buffer: PNG,
    });
    const photo = page.getByAltText(`${EQUIPMENT} photo 1`);
    await expect(photo).toBeVisible();
    await expect(page.getByText('Primary', { exact: true })).toBeVisible();
    // The browser really loaded the image from the API origin.
    expect(await photo.evaluate((img) => img.naturalWidth)).toBe(1);
  });

  test('5. vendor edits the equipment; its catalogue address stays the same', async () => {
    const page = vendorPage;
    await page.getByRole('tab', { name: 'Overview' }).click();
    const slugText = await page
      .getByText(/^\/equipment\//)
      .first()
      .textContent();

    await page.getByRole('link', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Name', { exact: true }).fill(RENAMED);
    await page.getByLabel('Daily rate (PKR)').fill('7000');
    await page.getByRole('button', { name: 'Save changes' }).click();

    await expect(page.getByRole('heading', { level: 1, name: RENAMED })).toBeVisible();
    await expect(page.getByText(/7,000/).first()).toBeVisible();
    await expect(page.getByText(slugText).first()).toBeVisible();
  });

  test('6. customers can find it in the public catalogue without signing in', async ({ page }) => {
    await page.goto('/equipment');
    await page.getByLabel('Search equipment').fill(run);
    await page.getByRole('button', { name: 'Search', exact: true }).click();

    // Phase 9B tile: a list item whose name link covers the tile.
    const card = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: new RegExp(RENAMED) }) });
    await expect(card).toBeVisible();
    await expect(card.getByText('In stock · 1 unit')).toBeVisible();
    await expect(card.getByText(/7,000/)).toBeVisible();

    await page
      .getByRole('navigation', { name: 'Categories' })
      .getByRole('link', { name: new RegExp(CATEGORY) })
      .click();
    await expect(page.getByRole('heading', { level: 1, name: CATEGORY })).toBeVisible();
  });

  test('7. customers see the equipment detail page without internal data', async ({ page }) => {
    await page.goto('/equipment');
    await page.getByLabel('Search equipment').fill(run);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('link', { name: new RegExp(RENAMED) }).click();

    await expect(page.getByRole('heading', { level: 1, name: RENAMED })).toBeVisible();
    await expect(page.getByText('Refundable security deposit', { exact: true })).toBeVisible();
    await expect(page.getByText('Rs 50,000', { exact: true })).toBeVisible();
    await expect(page.getByText('Spare battery')).toBeVisible();
    // Specifications live in their own tab on the redesigned detail page.
    await page.getByRole('tab', { name: /^Specifications/ }).click();
    await expect(page.getByText('33 MP full-frame')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Rent this equipment' })).toBeVisible();
    await expect(page.getByAltText(RENAMED)).toBeVisible();

    const html = await page.content();
    expect(html).not.toContain(INTERNAL_NOTE);
    expect(html).not.toContain(SERIAL);
    expect(html).not.toContain(ASSET_CODE);
  });

  test('8. maintenance is reflected in customer availability', async ({ page }) => {
    const vendor = vendorPage;
    await vendor.goto(equipmentUrl);
    await vendor.getByRole('tab', { name: /^Physical units/ }).click();
    await vendor.getByRole('link', { name: ASSET_CODE, exact: true }).click();
    await vendor.getByRole('button', { name: 'Send to maintenance' }).click();
    await expect(vendor.getByText('In maintenance').first()).toBeVisible();

    await page.goto('/equipment');
    await page.getByLabel('Search equipment').fill(run);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    // Phase 9B tile: a list item whose name link covers the tile.
    const card = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: new RegExp(RENAMED) }) });
    await expect(card.getByText('Currently unavailable')).toBeVisible();

    await vendor.getByRole('button', { name: 'Return to service' }).click();
    await expect(vendor.getByRole('button', { name: 'Send to maintenance' })).toBeVisible();
  });
});

test.describe('vendor-only access', () => {
  test('signed-out visitors are sent to staff sign-in', async ({ page }) => {
    await page.goto('/vendor/inventory');
    // The first cold load of the vendor route can be slow while other workers run.
    await expect(page).toHaveURL(/\/vendor\/login$/, { timeout: 15_000 });
    expect((await page.request.get(`${E2E_API_URL}/vendor/equipment`)).status()).toBe(401);
  });

  test('customers are denied inventory pages and APIs', async ({ page }) => {
    await page.goto('/register');
    await page.getByLabel('Full name').fill('E2E Inventory Customer');
    await page.getByLabel('Email').fill(`inventory.${Date.now()}@example.test`);
    await page.getByLabel('Password').fill('e2e customer password');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();

    for (const path of ['/vendor/inventory', '/vendor/categories', '/vendor/inventory/new']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
    }
    expect((await page.request.get(`${E2E_API_URL}/vendor/equipment`)).status()).toBe(403);
    expect((await page.request.get(`${E2E_API_URL}/vendor/categories`)).status()).toBe(403);
  });
});
