import { expect } from '@playwright/test';
import { E2E_API_URL, E2E_CONTROL_PORT, E2E_VENDOR } from './constants.js';

export const HOUR = 60 * 60 * 1000;

/** Karachi wall-time value for datetime-local inputs. */
export function karachi(ms) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Karachi',
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** Raw API call with the page's cookies and a CSRF token (like a crafted client). */
export async function apiPost(page, path, body, headers = {}) {
  const { csrfToken } = await (await page.request.get(`${E2E_API_URL}/auth/csrf`)).json();
  return page.request.post(`${E2E_API_URL}${path}`, {
    data: body,
    headers: { 'X-CSRF-Token': csrfToken, ...headers },
  });
}

/** Signs in a seeded vendor (default: the shared e2e vendor). */
export async function vendorLogin(page, account = E2E_VENDOR) {
  await page.goto('/vendor/login');
  await page.getByLabel('Email').fill(account.email);
  await page.getByLabel('Password').fill(account.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Today’s operations' })).toBeVisible();
}

export async function register(page, name, tag) {
  await page.goto('/register');
  await page.getByLabel('Full name').fill(name);
  await page
    .getByLabel('Email')
    .fill(`${tag}.${Math.random().toString(36).slice(2, 9)}@example.test`);
  await page.getByLabel('Password').fill('e2e customer password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
}

/** Category + equipment + units through the vendor UI. Returns the public slug. */
export async function createEquipment(
  page,
  { category, name, codes, daily = 5000, deposit = 10000 },
) {
  await page.goto('/vendor/categories');
  await page.getByRole('button', { name: 'New category' }).click();
  await page.getByLabel('Name', { exact: true }).fill(category);
  await page.getByRole('button', { name: 'Create category' }).click();
  await expect(page.getByText(`Category “${category}” created.`)).toBeVisible();

  await page.goto('/vendor/inventory/new');
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Category').selectOption({ label: category });
  await page.getByLabel('Daily rate (PKR)').fill(String(daily));
  await page.getByLabel('Security deposit (PKR)').fill(String(deposit));
  await page.getByRole('button', { name: 'Create equipment' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  const slug = (
    await page
      .getByText(/^\/equipment\//)
      .first()
      .textContent()
  ).replace('/equipment/', '');
  for (const code of codes) {
    // Units live in the detail page's "Physical units" tab; saving returns to Overview.
    await page.getByRole('tab', { name: /^Physical units/ }).click();
    await page.getByRole('link', { name: 'Add unit' }).first().click();
    await page.getByLabel('Asset code').fill(code);
    await page.getByRole('button', { name: 'Add unit' }).click();
    // Batch F closure: wait for the save to finish and return to the equipment page. The form's
    // own heading ("Add a unit of <name>") also matched a substring name, so the old wait passed
    // before the unit was saved and the next navigation could cancel the request.
    await expect(page).not.toHaveURL(/\/units\/new$/);
    await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
  }
  return slug;
}

/** Customer reserves `quantity` of one equipment item through the UI. Returns the reference. */
export async function reserve(page, slug, period, quantity = 1) {
  await page.goto(`/equipment/${slug}`);
  await page.getByLabel('Pickup').fill(period.start);
  await page.getByLabel('Return').fill(period.end);
  if (quantity > 1) await page.getByRole('spinbutton', { name: 'Quantity' }).fill(String(quantity));
  await page.getByRole('button', { name: 'Check availability' }).click();
  await page.getByRole('button', { name: 'Add to rental' }).click();
  await page.getByRole('link', { name: /Review rental/ }).click();
  await page.getByRole('button', { name: 'Submit reservation request' }).click();
  await expect(page.getByText('Reservation request received')).toBeVisible();
  return (await page.getByRole('heading', { level: 1 }).textContent()).trim();
}

/** Vendor opens a reservation by reference; returns its detail URL. */
export async function openVendorReservation(page, reference) {
  await page.goto(`/vendor/reservations?status=all&search=${reference}`);
  await page.getByRole('link', { name: reference }).click();
  await page.waitForURL(/\/vendor\/reservations\/[a-f0-9]{24}$/);
  return page.url();
}

/** Test-only harness: move a booked period relative to now (minutes). */
export async function shiftPeriod(page, reference, startMinutes, endMinutes) {
  const res = await page.request.post(
    `http://127.0.0.1:${E2E_CONTROL_PORT}/shift-period?reference=${reference}&startMinutes=${startMinutes}&endMinutes=${endMinutes}`,
  );
  expect((await res.json()).matched).toBe(1);
}

// A real 1×1 PNG, so the browser can actually decode and render it.
export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
