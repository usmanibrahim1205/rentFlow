import { expect, test } from '@playwright/test';

test('app shell loads and links to both portals', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('RentFlow');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Create more\.\s*Own less\./);
  await expect(page.getByRole('link', { name: 'Browse all equipment' })).toBeVisible();
  await expect(page.getByText('API online · Database connected')).toBeVisible();

  // Since Phase 2 the vendor portal requires a vendor sign-in.
  await page.getByRole('link', { name: 'Staff sign in' }).click();
  await expect(page).toHaveURL(/\/vendor\/login$/);
  await expect(page.getByRole('heading', { name: 'Staff sign in' })).toBeVisible();
});

test('unknown routes show the not-found page', async ({ page }) => {
  await page.goto('/this-page-does-not-exist');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});
