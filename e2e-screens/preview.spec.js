import path from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * Screenshots of the development-only design preview (/dev/design).
 * `SCREENS_LABEL=preview npm run design:screens`.
 */
const LABEL = process.env.SCREENS_LABEL || 'current';
const OUT = path.join('design-review', 'screenshots', LABEL);

test.skip(LABEL !== 'preview', 'Run with SCREENS_LABEL=preview');

test('design preview — desktop and mobile', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/dev/design');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, 'preview-01-full.desktop.png'), fullPage: true });

  // Interactive states.
  await page.getByRole('tab', { name: /Reservations/ }).click();
  await page.getByRole('button', { name: 'Actions for RF-7KQ2MD' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page
    .locator('#data-section')
    .screenshot({ path: path.join(OUT, 'preview-02-table-menu.desktop.png') });
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Open dialog' }).click();
  await expect(page.getByRole('dialog', { name: 'Record payment' })).toBeVisible();
  await page.waitForTimeout(400); // let the 200 ms entrance finish
  await page.screenshot({ path: path.join(OUT, 'preview-03-dialog.desktop.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open dialog' })).toBeFocused();

  await page.getByRole('button', { name: 'Cancel reservation…' }).click();
  await expect(page.getByRole('dialog', { name: /Cancel reservation RF-7KQ2MD/ })).toBeVisible();
  await page.waitForTimeout(400); // let the 200 ms entrance finish
  await page.screenshot({ path: path.join(OUT, 'preview-04-confirm.desktop.png') });
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Open drawer' }).click();
  await expect(page.getByRole('dialog', { name: 'RF-3XN8LA' })).toBeVisible();
  await page.waitForTimeout(400); // let the 200 ms entrance finish
  await page.screenshot({ path: path.join(OUT, 'preview-05-drawer.desktop.png') });
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Show error toast' }).click();
  await page.getByRole('button', { name: 'Show success toast' }).click();
  await page.locator('#feedback-section').scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, 'preview-06-feedback-toasts.desktop.png') });

  // Keyboard focus ring.
  await page.getByRole('button', { name: 'Secondary' }).focus();
  await page
    .locator('#buttons-section')
    .screenshot({ path: path.join(OUT, 'preview-07-focus.desktop.png') });

  // Phone width: no horizontal page scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dev/design');
  await page.evaluate(() => document.fonts.ready);
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: path.join(OUT, 'preview-08-full.mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Open dialog' }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, 'preview-09-dialog.mobile.png') });
});
