import { expect, test } from '@playwright/test';
import { E2E_API_URL } from './support/constants.js';
import {
  createEquipment,
  HOUR,
  karachi,
  openVendorReservation,
  PNG_1X1,
  register,
  reserve,
  shiftPeriod,
  vendorLogin,
} from './support/flows.js';

/** Private inspection evidence through a real browser (Phase 5 follow-up). */

const run = Date.now().toString(36);
const CODE = `EV-${run}-1`.toUpperCase();
const base = Math.ceil(Date.now() / HOUR) * HOUR + 120 * HOUR;
const PERIOD = { start: karachi(base), end: karachi(base + 24 * HOUR) };
const API_ORIGIN = new URL(E2E_API_URL).origin;

test.describe.serial('private inspection evidence', () => {
  let vendor;
  let customer;
  let anonymous;
  let reference;
  let evidenceUrl;

  test.beforeAll(async ({ browser }) => {
    vendor = await (await browser.newContext()).newPage();
    customer = await (await browser.newContext()).newPage();
    anonymous = await (await browser.newContext()).newPage();
  });
  test.afterAll(async () => {
    for (const page of [vendor, customer, anonymous]) await page?.context().close();
  });

  test('vendor uploads inspection evidence and sees it rendered', async () => {
    test.setTimeout(60_000); // setup, booking, checkout and return through the UI
    await vendorLogin(vendor);
    const slug = await createEquipment(vendor, {
      category: `Evidence Cat ${run}`,
      name: `Evidence Camera ${run}`,
      codes: [CODE],
    });
    await register(customer, 'Evidence Customer', `ev.${run}`);
    reference = await reserve(customer, slug, PERIOD);

    await openVendorReservation(vendor, reference);
    await vendor.getByRole('button', { name: 'Confirm reservation' }).click();
    await shiftPeriod(vendor, reference, 30, 300);
    await vendor.reload();
    await vendor.getByRole('button', { name: 'Start preparation' }).click();
    // Units, checkout and returns are under the reservation's "Rental operations" tab.
    await vendor.getByRole('tab', { name: 'Rental operations' }).click();
    await vendor.getByTestId(`unit-${CODE}`).getByRole('button', { name: 'Mark prepared' }).click();
    await vendor.getByRole('button', { name: 'Mark ready for pickup' }).click();
    const checkout = vendor.getByRole('form', { name: 'Checkout' });
    await checkout.getByRole('checkbox').check();
    await checkout.getByRole('button', { name: 'Complete checkout' }).click();
    await vendor
      .getByRole('form', { name: 'Record return' })
      .getByRole('button', { name: 'Record full return' })
      .click();
    await expect(vendor.getByText('Awaiting inspection').first()).toBeVisible();

    // Returned unit → inspection-stage evidence.
    await vendor.getByLabel(`Add inspection photo for ${CODE}`).setInputFiles({
      name: 'scratch.png',
      mimeType: 'image/png',
      buffer: PNG_1X1,
    });
    const photo = vendor.getByRole('img', { name: `inspection photo of ${CODE}` });
    await expect(photo).toBeVisible();
    // Actually decoded by the browser (the authorised vendor's cookies were sent).
    await expect.poll(() => photo.evaluate((img) => img.complete && img.naturalWidth)).toBe(1);
    evidenceUrl = await photo.getAttribute('src');
    expect(evidenceUrl).toMatch(/\/api\/v1\/vendor\/evidence\/[0-9a-f-]{36}\.png$/);

    const res = await vendor.request.get(evidenceUrl);
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control']).toBe('private, no-store');
  });

  test('anonymous visitors cannot load the evidence', async () => {
    const res = await anonymous.request.get(evidenceUrl);
    expect(res.status()).toBe(401);
    await anonymous.goto(evidenceUrl);
    await expect(anonymous.locator('body')).toContainText('UNAUTHENTICATED');
  });

  test('customers cannot load the evidence, even for their own rental', async () => {
    const res = await customer.request.get(evidenceUrl);
    expect(res.status()).toBe(403);
    await customer.goto(`/account/reservations/${reference}`);
    await expect(customer.getByRole('main').getByText('Your rental')).toBeVisible();
    await expect(customer.locator('img[src*="/evidence/"]')).toHaveCount(0);
  });

  test('evidence is not reachable through public image routes', async () => {
    const key = evidenceUrl.split('/').pop();
    for (const path of [
      `/uploads/equipment/${key}`,
      `/uploads/evidence/${key}`,
      `/uploads/${key}`,
    ]) {
      const res = await anonymous.request.get(`${API_ORIGIN}${path}`);
      expect(res.status(), path).toBe(404);
    }
    // Directory traversal through the public image route is refused too.
    const traversal = await anonymous.request.get(
      `${API_ORIGIN}/uploads/equipment/..%2Fevidence%2F${key}`,
    );
    expect(traversal.status()).not.toBe(200);
  });
});
