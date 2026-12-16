import { expect, test } from '@playwright/test';
import { E2E_API_URL, E2E_VENDOR } from './support/constants.js';

const PASSWORD = 'e2e customer password';
const uniqueEmail = () =>
  `e2e.${Date.now()}.${Math.random().toString(36).slice(2, 8)}@example.test`;

async function registerCustomer(page, { fullName = 'E2E Customer', email = uniqueEmail() } = {}) {
  await page.goto('/register');
  await page.getByLabel('Full name').fill(fullName);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  return email;
}

async function signIn(page, path, email, password) {
  await page.goto(path);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function sessionCookie(context) {
  return (await context.cookies()).find((c) => c.name === 'rf_session');
}

test.describe('customer', () => {
  test('registers, keeps the session across reloads and in an HTTP-only cookie', async ({
    page,
    context,
  }) => {
    const email = await registerCustomer(page);
    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByText(email, { exact: true })).toBeVisible();

    const cookie = await sessionCookie(context);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    // Not readable by page scripts, and nothing stored in web storage.
    expect(await page.evaluate(() => document.cookie)).not.toContain('rf_session');
    expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0);

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
    // Phase 9B: the customer's name opens the account menu in the header.
    await expect(page.getByRole('button', { name: 'E2E Customer' })).toBeVisible();
  });

  test('signs out, and the old session cookie no longer works', async ({ page, context }) => {
    await registerCustomer(page);
    const before = await sessionCookie(context);

    // Sign out lives in the header account menu (Phase 9B customer shell).
    await page.getByRole('button', { name: 'E2E Customer' }).click();
    await page.getByRole('menuitem', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(
      page.getByRole('banner').getByRole('link', { name: 'Sign in', exact: true }),
    ).toBeVisible();
    expect(await sessionCookie(context)).toBeUndefined();

    await page.goto('/account');
    await expect(page).toHaveURL(/\/login$/);

    // Replaying the captured cookie: the server revoked the session.
    await context.addCookies([before]);
    const replay = await page.request.get(`${E2E_API_URL}/auth/me`);
    expect(replay.status()).toBe(401);
  });

  test('sees a generic error for a wrong password, then signs in', async ({ page, browser }) => {
    const email = await registerCustomer(page);

    const fresh = await browser.newPage();
    await signIn(fresh, '/login', email, 'not the password');
    await expect(fresh.getByRole('alert')).toHaveText('Incorrect email or password');

    await fresh.getByLabel('Password').fill(PASSWORD);
    await fresh.getByRole('button', { name: 'Sign in' }).click();
    await expect(fresh).toHaveURL(/\/account$/);
    await fresh.close();
  });

  test('cannot register an email twice', async ({ page, browser }) => {
    const email = await registerCustomer(page);
    const other = await browser.newPage();
    await other.goto('/register');
    await other.getByLabel('Full name').fill('Someone Else');
    await other.getByLabel('Email').fill(email.toUpperCase());
    await other.getByLabel('Password').fill(PASSWORD);
    await other.getByRole('button', { name: 'Create account' }).click();
    await expect(other.getByRole('alert')).toContainText('already exists');
    await other.close();
  });

  test('edits their profile', async ({ page }) => {
    await registerCustomer(page);
    await page.getByRole('button', { name: 'Edit your name' }).click();
    await page.getByLabel('Full name').fill('Renamed Customer');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Profile updated.')).toBeVisible();

    await page.reload();
    await expect(page.getByRole('button', { name: 'Renamed Customer' })).toBeVisible();
    await page.getByRole('button', { name: 'Edit your name' }).click();
    await expect(page.getByLabel('Full name')).toHaveValue('Renamed Customer');
  });

  test('is denied the vendor portal in the UI and the API', async ({ page }) => {
    await registerCustomer(page);
    await page.goto('/vendor');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();

    const api = await page.request.get(`${E2E_API_URL}/vendor/access`);
    expect(api.status()).toBe(403);
  });
});

test.describe('vendor', () => {
  test('is sent to staff sign-in and returned to the portal afterwards', async ({ page }) => {
    await page.goto('/vendor');
    await expect(page).toHaveURL(/\/vendor\/login$/);

    await page.getByLabel('Email').fill(E2E_VENDOR.email);
    await page.getByLabel('Password').fill(E2E_VENDOR.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page).toHaveURL(/\/vendor$/);
    await expect(page.getByRole('heading', { name: 'Today’s operations' })).toBeVisible();

    // Phase 9D: Profile lives in the vendor account menu (top bar).
    await page.getByRole('button', { name: E2E_VENDOR.fullName }).click();
    await page.getByRole('menuitem', { name: 'Profile' }).click();
    await expect(page.getByText('Vendor staff')).toBeVisible();

    // Customer-only areas are closed to vendors.
    await page.goto('/account');
    await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
    expect((await page.request.get(`${E2E_API_URL}/customer/access`)).status()).toBe(403);
  });

  test('cannot use the customer sign-in form, and customers cannot use the staff form', async ({
    page,
    browser,
  }) => {
    await signIn(page, '/login', E2E_VENDOR.email, E2E_VENDOR.password);
    await expect(page.getByRole('alert')).toHaveText('Incorrect email or password');

    const customerPage = await browser.newPage();
    const email = await registerCustomer(customerPage);
    await customerPage.close();

    await signIn(page, '/vendor/login', email, PASSWORD);
    await expect(page.getByRole('alert')).toHaveText('Incorrect email or password');
  });
});

test('state-changing API requests without a CSRF token are rejected', async ({ page }) => {
  await registerCustomer(page);
  const res = await page.request.patch(`${E2E_API_URL}/users/me`, {
    data: { fullName: 'Forged Change' },
  });
  expect(res.status()).toBe(403);
  expect((await res.json()).error.code).toBe('CSRF_INVALID');

  await page.reload();
  await page.getByRole('button', { name: 'Edit your name' }).click();
  await expect(page.getByLabel('Full name')).toHaveValue('E2E Customer');
});
