import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import {
  HOUR,
  createEquipment,
  karachi,
  openVendorReservation,
  register,
  reserve,
  vendorLogin,
} from '../e2e/support/flows.js';

/**
 * Design-review screenshots of the application as it currently looks.
 * Run with `npm run design:screens` (SCREENS_LABEL=before|after|…).
 * Data is synthetic and lives in the throwaway in-memory database.
 */
const LABEL = process.env.SCREENS_LABEL || 'current';
const OUT = path.join('design-review', 'screenshots', LABEL);
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('status').filter({ hasText: /Loading/ })).toHaveCount(0, {
    timeout: 15_000,
  });
}

// Horizontal overflow at phone width, recorded for every screen (audit data).
const overflow = {};

async function shoot(page, name, { mobile = false } = {}) {
  await page.setViewportSize(DESKTOP);
  await settle(page);
  await page.screenshot({ path: path.join(OUT, `${name}.desktop.png`), fullPage: true });
  await page.setViewportSize(MOBILE);
  await settle(page);
  overflow[name] = await page.evaluate(() => ({
    pageScrollWidth: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
    overflows: document.documentElement.scrollWidth > window.innerWidth,
  }));
  if (mobile) {
    await page.screenshot({ path: path.join(OUT, `${name}.mobile.png`), fullPage: true });
  }
  await page.setViewportSize(DESKTOP);
}

async function visit(page, url, name, options) {
  await page.goto(url);
  await shoot(page, name, options);
}

test.skip(LABEL === 'preview', 'Preview screenshots use preview.spec.js');

test('current application screens', async ({ browser }) => {
  const vendorCtx = await browser.newContext({ viewport: DESKTOP });
  const vendor = await vendorCtx.newPage();
  const customerCtx = await browser.newContext({ viewport: DESKTOP });
  const customer = await customerCtx.newPage();

  // Public screens before any data exists.
  await visit(customer, '/', 'customer-01-home', { mobile: true });
  await visit(customer, '/login', 'auth-01-customer-login', { mobile: true });
  await visit(customer, '/register', 'auth-02-register');
  await visit(customer, '/vendor/login', 'auth-03-vendor-login');

  // Synthetic inventory.
  await vendorLogin(vendor);
  const tag = Date.now().toString(36);
  const slug = await createEquipment(vendor, {
    category: `Cameras ${tag}`,
    name: `Cinema Camera ${tag}`,
    codes: [`CAM-${tag}-1`, `CAM-${tag}-2`],
    daily: 6000,
    deposit: 25000,
  });
  await createEquipment(vendor, {
    category: `Lighting ${tag}`,
    name: `LED Panel ${tag}`,
    codes: [`LED-${tag}-1`],
    daily: 1800,
    deposit: 5000,
  });

  // Customer browsing and a reservation request.
  await register(customer, 'Ayesha Khan', 'screens');
  await visit(customer, '/equipment', 'customer-02-catalogue', { mobile: true });
  await visit(customer, `/equipment/${slug}`, 'customer-03-equipment-detail', { mobile: true });
  await visit(customer, '/packages', 'customer-04-packages');
  const start = Date.now() + 3 * 24 * HOUR;
  const reference = await reserve(customer, slug, {
    start: karachi(start),
    end: karachi(start + 48 * HOUR),
  });
  await shoot(customer, 'customer-06-reservation-submitted');
  await visit(customer, '/rental', 'customer-05-rental-cart-empty', { mobile: true });
  await visit(customer, '/account', 'customer-07-account-profile', { mobile: true });
  await visit(customer, '/account/reservations', 'customer-08-reservations', { mobile: true });
  await visit(customer, `/account/reservations/${reference}`, 'customer-09-reservation-detail', {
    mobile: true,
  });
  await visit(customer, '/account/notifications', 'customer-10-notifications');
  await visit(customer, '/account/waitlist', 'customer-11-waitlist');
  await visit(customer, '/account/support', 'customer-12-support');
  await visit(customer, '/assistant', 'customer-13-assistant', { mobile: true });

  // Vendor portal.
  await visit(vendor, '/vendor', 'vendor-01-dashboard', { mobile: true });
  await visit(vendor, '/vendor/reservations?status=all', 'vendor-02-reservations', {
    mobile: true,
  });
  await openVendorReservation(vendor, reference);
  await shoot(vendor, 'vendor-03-reservation-detail', { mobile: true });
  await visit(vendor, '/vendor/calendar', 'vendor-04-calendar');
  await visit(vendor, '/vendor/inventory', 'vendor-05-inventory', { mobile: true });
  await vendor
    .getByRole('link', { name: `Cinema Camera ${tag}` })
    .first()
    .click();
  await shoot(vendor, 'vendor-06-equipment-detail');
  await visit(vendor, '/vendor/inventory/new', 'vendor-07-equipment-form');
  await visit(vendor, '/vendor/categories', 'vendor-08-categories');
  await visit(vendor, '/vendor/packages', 'vendor-09-packages');
  await visit(vendor, '/vendor/overview', 'vendor-10-stock-summary');
  await visit(vendor, '/vendor/maintenance', 'vendor-11-maintenance');
  await visit(vendor, '/vendor/maintenance?tab=health', 'vendor-12-equipment-health');
  await visit(vendor, '/vendor/analytics', 'vendor-13-analytics', { mobile: true });
  await visit(vendor, '/vendor/automation', 'vendor-14-automation');
  await visit(vendor, '/vendor/support', 'vendor-15-support');
  await visit(vendor, '/vendor/notifications', 'vendor-16-notifications');
  await visit(vendor, '/vendor/settings', 'vendor-17-settings');
  await visit(vendor, '/vendor/account', 'vendor-18-account');
  await visit(customer, '/no-such-page', 'shared-01-not-found');

  await mkdir(OUT, { recursive: true });
  await writeFile(path.join(OUT, 'overflow.json'), `${JSON.stringify(overflow, null, 2)}\n`);
  await vendorCtx.close();
  await customerCtx.close();
});
