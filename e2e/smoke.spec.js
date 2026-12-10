import { expect, test } from '@playwright/test';
import { E2E_API_URL } from './support/constants.js';

test('app shell loads and links to both portals', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('RentFlow');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Create more\.\s*Own less\./);
  await expect(page.getByRole('link', { name: 'Browse all equipment' })).toBeVisible();
  // The redesigned storefront footer no longer shows the API status line; check it directly.
  const health = await page.request.get(`${E2E_API_URL}/health`);
  expect(health.ok()).toBe(true);
  expect((await health.json()).database.state).toBe('connected');

  // Since Phase 2 the vendor portal requires a vendor sign-in.
  await page.getByRole('link', { name: 'Staff sign in' }).click();
  await expect(page).toHaveURL(/\/vendor\/login$/);
  await expect(page.getByRole('heading', { name: 'Staff sign in' })).toBeVisible();
});

test('unknown routes show the not-found page', async ({ page }) => {
  await page.goto('/this-page-does-not-exist');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});
