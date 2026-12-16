import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { E2E_API_URL } from './support/constants.js';
import {
  HOUR,
  apiPost,
  createEquipment,
  karachi,
  openVendorReservation,
  register,
  reserve,
  shiftPeriod,
  vendorLogin,
} from './support/flows.js';

/**
 * Phase 9D — vendor workspace in a real browser: shell and navigation,
 * affected-reservation replacement, extension conflict, completion with an
 * outstanding balance, and overflow. (Preparation, checkout, returns,
 * inspection, damage charges and deposit settlement run through the same
 * redesigned UI in lifecycle.spec.js.)
 */
test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
const NAME = `Workspace Camera ${run}`;
const CODES = [`WS-${run}-1`, `WS-${run}-2`, `WS-${run}-3`];
const day = 24 * HOUR;

let vendor;
let customer;
let slug;
let affectedRef;
let activeRef;

const ok = async (res) => {
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
};
const idOf = async (ref) =>
  (
    await ok(
      await vendor.request.get(`${E2E_API_URL}/vendor/reservations?status=all&search=${ref}`),
    )
  ).items[0].id;

async function checkOut(ref, startMinutes, endMinutes, extra = {}) {
  const id = await idOf(ref);
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/confirm`, {}));
  await shiftPeriod(vendor, ref, startMinutes, endMinutes);
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/start`, {}));
  const r = (await ok(await vendor.request.get(`${E2E_API_URL}/vendor/reservations/${id}`)))
    .reservation;
  for (const a of r.allocations) {
    await ok(
      await apiPost(vendor, `/vendor/reservations/${id}/units/${a.unit.id}/prepare`, {
        accessoriesVerified: [],
      }),
    );
  }
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/ready`, {}));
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
  return { id, units: r.allocations.map((a) => a.unit.id) };
}

test.beforeAll(async ({ browser }) => {
  vendor = await (await browser.newContext()).newPage();
  await vendorLogin(vendor);
  slug = await createEquipment(vendor, {
    category: `Workspace ${run}`,
    name: NAME,
    codes: CODES,
    daily: 5000,
    deposit: 20000,
  });
  customer = await (await browser.newContext()).newPage();
  await register(customer, 'Workspace Customer', 'workspace-9d');
});

test('1–2. the shell reaches every vendor route; the customer chrome never appears', async () => {
  await vendor.goto('/vendor');
  const nav = vendor.getByRole('navigation', { name: 'Vendor portal' });
  // Every vendor destination, in order (Moderation is shown only to moderators).
  await expect(nav.getByRole('link')).toHaveText([
    'Overview',
    'Reservations',
    'Calendar',
    'Equipment',
    'Categories',
    'Packages',
    'Stock summary',
    'Messages',
    'Reviews',
    'Maintenance',
    'Support',
    'Flo for Business',
    'Analytics',
    'Automation',
    'Settings',
  ]);
  const labels = await nav.getByRole('link').allTextContents();
  for (const label of labels) {
    await nav.getByRole('link', { name: label, exact: true }).click();
    await expect(nav.getByRole('link', { name: label, exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await expect(vendor.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await expect(vendor.getByRole('link', { name: 'Ask RentFlow' })).toHaveCount(0);
  }
  // Top-bar destinations.
  await vendor.getByRole('button', { name: 'E2E Vendor' }).click();
  await vendor.getByRole('menuitem', { name: 'Notifications' }).click();
  await expect(vendor.getByRole('heading', { level: 1, name: 'Notifications' })).toBeVisible();
});

test('21–22. an affected reservation is flagged and resolved by an explicit replacement', async () => {
  const start = Date.now() + 6 * day;
  affectedRef = await reserve(customer, slug, { start: karachi(start), end: karachi(start + day) });
  const id = await idOf(affectedRef);
  const confirmed = (await ok(await apiPost(vendor, `/vendor/reservations/${id}/confirm`, {})))
    .reservation;
  const unitId = confirmed.allocations[0].unit.id;
  // The allocated unit develops a fault: hold it for maintenance (flags the booking, changes nothing else).
  await ok(
    await apiPost(vendor, '/vendor/maintenance', {
      unit: unitId,
      fault: 'Lens mount loose',
      faultHold: true,
    }),
  );

  await openVendorReservation(vendor, affectedRef);
  const attention = vendor.getByRole('region', { name: 'Needs attention' });
  await expect(attention).toBeVisible();
  await expect(attention).toContainText('Nothing was changed automatically');

  // Unit replacement lives under the reservation's "Rental operations" tab.
  await vendor.getByRole('tab', { name: 'Rental operations' }).click();
  const row = vendor.getByTestId(`unit-${confirmed.allocations[0].unit.assetCode}`);
  await row.getByRole('button', { name: 'Replace unit' }).click();
  await row
    .getByLabel(`Replacement for ${confirmed.allocations[0].unit.assetCode}`)
    .selectOption({ index: 1 });
  await row.getByLabel('Reason').fill('Original unit on maintenance hold');
  await row.getByRole('button', { name: 'Reassign' }).click();
  await expect(vendor.getByRole('region', { name: 'Needs attention' })).toHaveCount(0);
  await expect(vendor.getByTestId(`unit-${confirmed.allocations[0].unit.assetCode}`)).toHaveCount(
    0,
  );
});

test('15–16. vendor extension quote reports a conflict without offering to confirm', async () => {
  const start = Date.now() + 10 * day;
  activeRef = await reserve(customer, slug, { start: karachi(start), end: karachi(start + day) });
  const { id } = await checkOut(activeRef, -60, 240);
  // Fill every other free unit right after this rental ends, so a long extension cannot fit.
  const endsAt = Date.now() + 4 * HOUR;
  const other = await (await customer.context().browser().newContext()).newPage();
  await register(other, 'Other Workspace Customer', 'workspace-9d-other');
  const selection = {
    startAt: new Date(endsAt + 3 * HOUR).toISOString(),
    endAt: new Date(endsAt + 27 * HOUR).toISOString(),
    items: [{ equipment: slug, quantity: 2 }],
    packages: [],
  };
  const quoted = await ok(await apiPost(other, '/catalog/quotes', selection));
  if (quoted.quote.available) {
    await ok(
      await apiPost(
        other,
        '/customer/reservations',
        { ...selection, quoteVersion: quoted.quote.quoteVersion },
        { 'Idempotency-Key': randomUUID() },
      ),
    );
  }

  await vendor.goto(`/vendor/reservations/${id}`);
  await vendor.getByRole('tab', { name: 'Rental operations' }).click();
  await expect(vendor.getByText(/out · 0 returned/)).toBeVisible();
  const form = vendor.getByRole('form', { name: 'Extend rental' });
  await form.getByLabel('New return time (PKT)').fill(karachi(endsAt + 12 * HOUR));
  await form.getByRole('button', { name: 'Check price' }).click();
  const quote = vendor.getByTestId('extension-quote');
  await expect(quote).toContainText('Additional charge');
  await expect(quote).toContainText('cannot be accommodated');
  await expect(quote.getByRole('button', { name: 'Confirm extension' })).toHaveCount(0);
});

test('26. a completed rental can still show an outstanding balance', async () => {
  const id = await idOf(activeRef);
  const r = (await ok(await vendor.request.get(`${E2E_API_URL}/vendor/reservations/${id}`)))
    .reservation;
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${id}/returns`,
      { units: r.allocations.map((a) => ({ unit: a.unit.id, returnedAccessories: [] })) },
      { 'Idempotency-Key': randomUUID() },
    ),
  );
  for (const a of r.allocations) {
    await ok(
      await apiPost(vendor, `/vendor/reservations/${id}/units/${a.unit.id}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
        checklist: [],
      }),
    );
  }
  await vendor.goto(`/vendor/reservations/${id}`);
  // Completion lives under the reservation's "Charges & settlement" tab.
  await vendor.getByRole('tab', { name: 'Charges & settlement' }).click();
  const checklist = vendor.getByRole('list', { name: 'Before completing' });
  await expect(checklist).toContainText('unpaid');
  const complete = vendor.getByRole('form', { name: 'Complete rental' });
  await complete.getByRole('checkbox').check();
  await complete.getByLabel('Completion note').fill('Customer will pay at the next visit.');
  await complete.getByRole('button', { name: 'Complete rental' }).click();
  await expect(vendor.getByText(/balance outstanding/)).toBeVisible();
  await expect(vendor.getByTestId('finance-summary')).toContainText('Balance due');
});

test('27. phone navigation drawer and no page-level overflow on vendor routes', async () => {
  test.setTimeout(240_000);
  await vendor.setViewportSize({ width: 390, height: 844 });
  await vendor.goto('/vendor');
  await vendor.getByRole('button', { name: 'Open navigation' }).click();
  const drawer = vendor.getByRole('dialog', { name: 'Vendor portal' });
  await drawer.getByRole('link', { name: 'Categories' }).click();
  await expect(vendor).toHaveURL(/\/vendor\/categories$/);
  await expect(drawer).toBeHidden();
  await expect(vendor.getByRole('button', { name: 'Open navigation' })).toBeFocused();

  const routes = [
    '/vendor',
    '/vendor/reservations?status=all',
    `/vendor/reservations/${await idOf(activeRef)}`,
    '/vendor/calendar',
    '/vendor/inventory',
    '/vendor/inventory/new',
    '/vendor/categories',
    '/vendor/packages',
    '/vendor/overview',
  ];
  for (const width of [320, 390, 768, 1024, 1440]) {
    await vendor.setViewportSize({ width, height: 900 });
    for (const route of routes) {
      await vendor.goto(route);
      await vendor.waitForLoadState('networkidle');
      const { scroll, inner } = await vendor.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        inner: window.innerWidth,
      }));
      expect(scroll, `${route} @${width}`).toBeLessThanOrEqual(inner);
    }
  }
});

test('28. the customer storefront and account still work', async () => {
  await customer.goto('/');
  await expect(customer.getByRole('heading', { level: 1 })).toHaveText(
    /Create more\.\s*Own less\./,
  );
  await customer.goto('/account/reservations');
  await expect(customer.getByRole('heading', { level: 1, name: 'My rentals' })).toBeVisible();
  await expect(customer.getByRole('navigation', { name: 'Vendor portal' })).toHaveCount(0);
});
