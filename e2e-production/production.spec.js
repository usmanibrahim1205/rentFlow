import { expect, test } from '@playwright/test';
import { PROD_URL, PROD_VENDOR } from './constants.js';

/**
 * Phase 10D — the production build, served by Express at one origin in
 * production mode. Checks what only a real browser shows: the Helmet CSP lets
 * the app run, Secure __Host- cookies work, client routes survive a refresh,
 * catalogue images render, and the main customer and vendor journeys work.
 */

const HOUR = 3600_000;
function karachi(ms) {
  const p = Object.fromEntries(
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
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Fails the test on any CSP violation, page error or console error. */
function watchProblems(page) {
  const problems = [];
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of 401/.test(m.text())) problems.push(m.text());
  });
  return problems;
}

test('customer: browse, refresh a client route, see the photo, register and reserve', async ({
  page,
  context,
}) => {
  const problems = watchProblems(page);
  await page.goto('/');
  await page
    .getByRole('link', { name: /equipment/i })
    .first()
    .click();
  await page
    .getByRole('link', { name: /Production Check Camera/ })
    .first()
    .click();
  await expect(page).toHaveURL(/\/equipment\/[a-z0-9-]+$/);
  const detailUrl = page.url();

  // Direct navigation + refresh of a client-side route is served by Express.
  await page.goto(detailUrl);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Production Check Camera' })).toBeVisible();
  const photo = page.locator('img[src*="/uploads/equipment/"]').first();
  await expect(photo).toBeVisible();
  expect(await photo.evaluate((img) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(new URL(await photo.getAttribute('src')).origin).toBe(PROD_URL);

  await page.goto('/register');
  await page.getByLabel('Full name').fill('Production Customer');
  await page.getByLabel('Email').fill(`prod.${Date.now()}@example.test`);
  await page.getByLabel('Password').fill('production customer pass');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();

  const cookies = await context.cookies();
  const session = cookies.find((c) => c.name === '__Host-rf_session');
  expect(session).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Lax', path: '/' });
  expect(cookies.find((c) => c.name === '__Host-rf_csrf')).toMatchObject({ secure: true });
  expect(cookies.some((c) => c.name === 'rf_session')).toBe(false);

  const start = Math.ceil(Date.now() / HOUR) * HOUR + 96 * HOUR;
  await page.goto(detailUrl);
  await page.getByLabel('Pickup').fill(karachi(start));
  await page.getByLabel('Return').fill(karachi(start + 24 * HOUR));
  await page.getByRole('button', { name: 'Check availability' }).click();
  await page.getByRole('button', { name: 'Add to rental' }).click();
  await page.getByRole('link', { name: /Review rental/ }).click();
  await page.getByRole('button', { name: 'Submit reservation request' }).click();
  await expect(page.getByText('Reservation request received')).toBeVisible();

  // Session restoration after a full reload.
  await page.goto('/account/reservations');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'My rentals', level: 1 })).toBeVisible();
  await expect(page.getByText('1 × Production Check Camera')).toBeVisible();
  await expect(page.getByText(/Awaiting confirmation · held until/)).toBeVisible();
  expect(problems).toEqual([]);
});

test('vendor: sign in, dashboard, reservation list and analytics in production mode', async ({
  page,
}) => {
  const problems = watchProblems(page);
  await page.goto('/vendor/login');
  await page.getByLabel('Email').fill(PROD_VENDOR.email);
  await page.getByLabel('Password').fill(PROD_VENDOR.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Today’s operations' })).toBeVisible();
  await expect(page.getByText('Charges, payments and trends are in Analytics')).toBeVisible();

  await page.goto('/vendor/reservations');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Reservations', level: 1 })).toBeVisible();

  await page.goto('/vendor/analytics');
  await expect(page.getByRole('heading', { name: 'Analytics', level: 1 })).toBeVisible();
  expect(problems).toEqual([]);
});

test('the API never returns the SPA, and the design preview is absent', async ({ request }) => {
  const api = await request.get('/api/v1/does-not-exist', { headers: { Accept: 'text/html' } });
  expect(api.status()).toBe(404);
  expect(api.headers()['content-type']).toMatch(/application\/json/);

  for (const url of ['/assets/', '/assets/missing-chunk', '/uploads/evidence/x.jpg']) {
    const res = await request.get(url, { headers: { Accept: 'text/html' } });
    expect(res.status(), url).toBe(404);
    expect(await res.text(), url).not.toContain('<div id="root">');
  }
});

test('the design preview route is not part of the production build', async ({ page }) => {
  await page.goto('/dev/design');
  await expect(page.getByRole('heading', { name: /not found|page not found/i })).toBeVisible();
});
