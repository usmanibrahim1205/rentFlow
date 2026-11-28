import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { productImage } from '../backend/scripts/demo-images.js';
import { E2E_API_URL } from '../e2e/support/constants.js';
import {
  HOUR,
  apiPost,
  createEquipment,
  karachi,
  register,
  reserve,
  shiftPeriod,
  vendorLogin,
} from '../e2e/support/flows.js';

/**
 * Phase 9D vendor screenshots: `SCREENS_LABEL=after-9d npm run design:screens`.
 * SYNTHETIC DEMO DATA in the throwaway e2e database (generated drawings, test
 * customers). States are produced through the real API — nothing is faked.
 */
const LABEL = process.env.SCREENS_LABEL || 'current';
const OUT = path.join('design-review', 'screenshots', LABEL);
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const WIDTHS = [320, 390, 768, 1024, 1440];
const day = 24 * HOUR;

test.skip(LABEL !== 'after-9d', 'Vendor screenshots: SCREENS_LABEL=after-9d');

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('status').filter({ hasText: /^Loading/ })).toHaveCount(0, {
    timeout: 15_000,
  });
}

const overflow = {};
async function measure(page, name) {
  overflow[name] = {};
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(120);
    const result = await page.evaluate(() => {
      const width = window.innerWidth;
      const scroll = document.documentElement.scrollWidth;
      const culprits =
        scroll > width
          ? [...document.querySelectorAll('body *')]
              .filter((e) => e.getBoundingClientRect().right > width + 0.5)
              .slice(-3)
              .map((e) => `${e.tagName}.${String(e.className).slice(0, 80)}`)
          : [];
      return { scroll, culprits };
    });
    overflow[name][width] = result.culprits.length ? result : result.scroll;
  }
  await page.setViewportSize(DESKTOP);
}

/** Full page from the top (sticky header otherwise repeats), desktop + mobile. */
async function shoot(page, name) {
  for (const [label, size] of [
    ['desktop', DESKTOP],
    ['mobile', MOBILE],
  ]) {
    await page.setViewportSize(size);
    await settle(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(OUT, `${name}.${label}.png`), fullPage: true });
  }
  await measure(page, name);
}

/** Viewport at a specific section (workflow forms deep in a page). */
async function shootAt(page, name, locator) {
  for (const [label, size] of [
    ['desktop', DESKTOP],
    ['mobile', MOBILE],
  ]) {
    await page.setViewportSize(size);
    await settle(page);
    await locator.evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      window.scrollBy(0, -72);
    });
    await page.screenshot({ path: path.join(OUT, `${name}.${label}.png`) });
  }
  await measure(page, name);
}

const ok = async (res) => {
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
};

test('Phase 9D vendor workspace screens (synthetic demo data)', async ({ browser }) => {
  test.setTimeout(480_000);
  const tag = Date.now().toString(36).slice(-4);
  const signIn = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await signIn.goto('/vendor/login');
  await shoot(signIn, '01-vendor-sign-in');

  const vendor = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await vendorLogin(vendor);
  const cameraSlug = await createEquipment(vendor, {
    category: `Cinema cameras ${tag}`,
    name: 'Sony FX3 Cinema Line',
    codes: [`FX3-${tag}-1`, `FX3-${tag}-2`, `FX3-${tag}-3`, `FX3-${tag}-4`],
    daily: 9000,
    deposit: 80000,
  });
  const lightSlug = await createEquipment(vendor, {
    category: `Lighting ${tag}`,
    name: 'Aputure LS 600d Pro',
    codes: [`LS6-${tag}-1`, `LS6-${tag}-2`],
    daily: 6000,
    deposit: 40000,
  });
  const { csrfToken } = await (await vendor.request.get(`${E2E_API_URL}/auth/csrf`)).json();
  const ids = {};
  for (const [name, shape, tone] of [
    ['Sony FX3 Cinema Line', 'camera', '#e9e7e1'],
    ['Aputure LS 600d Pro', 'light', '#efece4'],
  ]) {
    const found = await (
      await vendor.request.get(`${E2E_API_URL}/vendor/equipment?search=${encodeURIComponent(name)}`)
    ).json();
    const item = found.items.find((x) => x.name === name);
    ids[name] = item.id;
    await vendor.request.post(`${E2E_API_URL}/vendor/equipment/${item.id}/images`, {
      headers: { 'X-CSRF-Token': csrfToken },
      multipart: {
        image: {
          name: `${item.slug}.jpg`,
          mimeType: 'image/jpeg',
          buffer: await productImage(shape, tone),
        },
      },
    });
  }
  await ok(
    await apiPost(vendor, '/vendor/packages', {
      name: `Interview kit ${tag}`,
      description: 'Camera and key light.',
      components: [
        { equipment: ids['Sony FX3 Cinema Line'], quantity: 1 },
        { equipment: ids['Aputure LS 600d Pro'], quantity: 1 },
      ],
    }),
  );

  const customer = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await register(customer, 'Ayesha Khan', 'screens-9d');
  const base = Date.now() + 4 * day;
  const book = (offset, qty = 1, s = cameraSlug) =>
    reserve(
      customer,
      s,
      { start: karachi(base + offset * day), end: karachi(base + (offset + 1) * day) },
      qty,
    );
  const idOf = async (ref) =>
    (
      await ok(
        await vendor.request.get(`${E2E_API_URL}/vendor/reservations?status=all&search=${ref}`),
      )
    ).items[0].id;
  const detail = async (id) =>
    (await ok(await vendor.request.get(`${E2E_API_URL}/vendor/reservations/${id}`))).reservation;
  const confirm = async (ref) => {
    const id = await idOf(ref);
    await ok(await apiPost(vendor, `/vendor/reservations/${id}/confirm`, {}));
    return id;
  };
  const prepare = async (id, count) => {
    await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/start`, {}));
    const r = await detail(id);
    for (const a of r.allocations.slice(0, count ?? r.allocations.length)) {
      await ok(
        await apiPost(vendor, `/vendor/reservations/${id}/units/${a.unit.id}/prepare`, {
          accessoriesVerified: [],
        }),
      );
    }
    return r;
  };
  const checkout = async (id, extra = {}) => {
    await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/ready`, {}));
    const r = await detail(id);
    await ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${id}/checkout`,
        {
          units: r.allocations.map((a) => ({
            unit: a.unit.id,
            conditionGrade: 'good',
            accessories: [],
          })),
          customerAcknowledged: true,
          ...extra,
        },
        { 'Idempotency-Key': randomUUID() },
      ),
    );
    return r;
  };

  // Pending.
  const pendingRef = await book(0);
  const pendingId = await idOf(pendingRef);
  // Preparing (one of two units prepared).
  const prepRef = await book(2, 2);
  const prepId = await confirm(prepRef);
  await shiftPeriod(vendor, prepRef, 60, 600);
  await prepare(prepId, 1);
  // Ready for pickup (checkout workflow).
  const readyRef = await book(4, 1, lightSlug);
  const readyId = await confirm(readyRef);
  await shiftPeriod(vendor, readyRef, -30, 600);
  await prepare(readyId);
  await ok(await apiPost(vendor, `/vendor/reservations/${readyId}/preparation/ready`, {}));
  // Active.
  // On the lights, so its unit never collides with the camera rentals below.
  const activeRef = await book(6, 1, lightSlug);
  const activeId = await confirm(activeRef);
  await shiftPeriod(vendor, activeRef, -60, 300);
  await prepare(activeId);
  await checkout(activeId, {
    payment: { amount: 6000, method: 'cash' },
    deposit: { amount: 40000, method: 'cash' },
  });
  // Overdue with a partial return (two units, one back).
  const lateRef = await book(8, 2);
  const lateId = await confirm(lateRef);
  await shiftPeriod(vendor, lateRef, -300, 120);
  await prepare(lateId);
  const late = await checkout(lateId, { deposit: { amount: 160000, method: 'cash' } });
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${lateId}/returns`,
      { units: [{ unit: late.allocations[0].unit.id, returnedAccessories: [] }] },
      { 'Idempotency-Key': randomUUID() },
    ),
  );
  await shiftPeriod(vendor, lateRef, -400, -90);

  // Dashboard, list, calendar.
  await vendor.goto('/vendor');
  await shoot(vendor, '02-vendor-dashboard');
  await vendor.setViewportSize(MOBILE);
  await vendor.getByRole('button', { name: 'Open navigation' }).click();
  await vendor.waitForTimeout(400);
  await vendor.screenshot({ path: path.join(OUT, '03-mobile-navigation.mobile.png') });
  await vendor.keyboard.press('Escape');
  await vendor.setViewportSize(DESKTOP);
  await vendor.goto('/vendor/reservations?status=all');
  await shoot(vendor, '04-reservations');
  await vendor.goto(`/vendor/calendar?equipment=${ids['Sony FX3 Cinema Line']}`);
  await shoot(vendor, '05-calendar');

  // Lifecycle states.
  await vendor.goto(`/vendor/reservations/${pendingId}`);
  await shoot(vendor, '06-pending-reservation');
  await vendor.goto(`/vendor/reservations/${prepId}`);
  await shoot(vendor, '07-preparation');
  await vendor.goto(`/vendor/reservations/${readyId}`);
  await shoot(vendor, '08-ready-for-pickup');
  await shootAt(vendor, '09-checkout-workflow', vendor.getByRole('form', { name: 'Checkout' }));
  await vendor.goto(`/vendor/reservations/${activeId}`);
  await shoot(vendor, '10-active-rental');
  await vendor.goto(`/vendor/reservations/${lateId}`);
  await shoot(vendor, '11-overdue-rental');
  await shootAt(vendor, '12-partial-return', vendor.getByRole('form', { name: /return/i }).first());

  // Inspection of the returned unit (fails into maintenance → affects a future booking).
  const futureRef = await book(20, 3); // three units: at least one is in stock
  await confirm(futureRef);
  const returnedRow = vendor.getByTestId(`unit-${late.allocations[0].unit.assetCode}`);
  await returnedRow.getByRole('button', { name: 'Inspect', exact: true }).click();
  await shootAt(vendor, '13-inspection', returnedRow);

  // Affected reservation: hold one of the future booking's units for maintenance.
  const futureId = await idOf(futureRef);
  const future = await detail(futureId);
  // A unit of this future booking that is in stock (not one of the overdue rental's units).
  const lateUnits = new Set(late.allocations.map((a) => a.unit.id));
  const target = future.allocations.find((a) => !lateUnits.has(a.unit.id)) ?? future.allocations[0];
  await ok(
    await apiPost(vendor, '/vendor/maintenance', {
      unit: target.unit.id,
      fault: 'Lens mount loose',
      faultHold: true,
    }),
  );
  await vendor.goto(`/vendor/reservations/${futureId}`);
  const row = vendor.getByTestId(`unit-${target.unit.assetCode}`);
  await row.getByRole('button', { name: 'Replace unit' }).click();
  await expect(row.getByLabel(/Replacement for/)).toBeVisible();
  await shoot(vendor, '14-affected-reservation-replacement');

  // Money: ledger and deposit settlement on the active rental; then completion elsewhere.
  await vendor.goto(`/vendor/reservations/${activeId}`);
  await shootAt(
    vendor,
    '15-financial-ledger',
    vendor.getByRole('heading', { name: 'Charges and settlement' }),
  );
  const entryForm = vendor
    .getByRole('form')
    .filter({ has: vendor.getByLabel('Entry') })
    .first();
  await shootAt(vendor, '16-deposit-settlement', entryForm);

  const done = await detail(activeId);
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${activeId}/returns`,
      { units: done.allocations.map((a) => ({ unit: a.unit.id, returnedAccessories: [] })) },
      { 'Idempotency-Key': randomUUID() },
    ),
  );
  for (const a of done.allocations) {
    await ok(
      await apiPost(vendor, `/vendor/reservations/${activeId}/units/${a.unit.id}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
        checklist: [],
      }),
    );
  }
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${activeId}/ledger`,
      { type: 'deposit_refund', amount: 40000, method: 'bank_transfer' },
      { 'Idempotency-Key': randomUUID() },
    ),
  );
  await ok(
    await apiPost(vendor, `/vendor/reservations/${activeId}/complete`, { note: 'Returned clean.' }),
  );
  await vendor.goto(`/vendor/reservations/${activeId}`);
  await shoot(vendor, '17-completed-rental');

  // Inventory.
  await vendor.goto('/vendor/inventory');
  await shoot(vendor, '18-equipment-inventory');
  await vendor.goto(`/vendor/inventory/${ids['Sony FX3 Cinema Line']}/edit`);
  await shoot(vendor, '19-equipment-form');
  await vendor.goto(`/vendor/inventory/${ids['Sony FX3 Cinema Line']}`);
  await shoot(vendor, '20-equipment-details');
  await vendor
    .getByRole('link', { name: `FX3-${tag}-2` })
    .first()
    .click();
  await shoot(vendor, '21-unit-details');
  await vendor.goto('/vendor/categories');
  await shoot(vendor, '22-categories');
  await vendor.goto('/vendor/packages');
  await shoot(vendor, '23-packages');
  await vendor.goto('/vendor/overview');
  await shoot(vendor, '24-stock-summary');

  await mkdir(OUT, { recursive: true });
  await writeFile(path.join(OUT, 'overflow-9d.json'), `${JSON.stringify(overflow, null, 2)}\n`);
  for (const [name, widths] of Object.entries(overflow)) {
    for (const [width, scroll] of Object.entries(widths)) {
      const value = typeof scroll === 'number' ? scroll : scroll.scroll;
      expect(value, `${name} at ${width}px: ${JSON.stringify(scroll)}`).toBeLessThanOrEqual(
        Number(width),
      );
    }
  }
});
