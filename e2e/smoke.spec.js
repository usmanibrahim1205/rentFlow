import { expect, test } from '@playwright/test';

test('app shell loads and navigates between portals', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle('RentFlow');
  await expect(page.getByText('Customer portal')).toBeVisible();

  await page.getByRole('link', { name: 'Vendor portal' }).click();
  await expect(page).toHaveURL(/\/vendor$/);
  await expect(page.getByRole('heading', { name: 'Business overview' })).toBeVisible();
});

test('unknown routes show the not-found page', async ({ page }) => {
  await page.goto('/this-page-does-not-exist');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});
