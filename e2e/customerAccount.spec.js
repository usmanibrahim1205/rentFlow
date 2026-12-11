import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { E2E_API_URL } from './support/constants.js';
import {
  HOUR,
  apiPost,
  createEquipment,
  karachi,
  register,
  reserve,
  shiftPeriod,
  vendorLogin,
} from './support/flows.js';

/**
 * Phase 9C — customer account, rental details and AI workspace in a real
 * browser (isolated stack: in-memory MongoDB, mock AI, capture-only
 * notifications). Vendor steps go through the API; the vendor UI has its
 * own specs.
 */
test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
const CAMERA = `Account Camera ${run}`;
const start = Date.now() + 3 * 24 * HOUR;
const PERIOD = { start: karachi(start), end: karachi(start + 24 * HOUR) };

let vendor;
let customer;
let other;
let slug;
let reference;

async function vendorReservation(ref) {
  const list = await (
    await vendor.request.get(`${E2E_API_URL}/vendor/reservations?status=all&search=${ref}`)
  ).json();
  const id = list.items[0].id;
  const detail = await (
    await vendor.request.get(`${E2E_API_URL}/vendor/reservations/${id}`)
  ).json();
  return { id, reservation: detail.reservation };
}

async function ok(response) {
  expect(response.status(), await response.text()).toBeLessThan(300);
  return response;
}

async function expectNoPageOverflow(page, label) {
  const { scroll, width } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    width: window.innerWidth,
  }));
  expect(scroll, `${label}: page scroll width ${scroll} > viewport ${width}`).toBeLessThanOrEqual(
    width,
  );
}

test.beforeAll(async ({ browser }) => {
  vendor = await (await browser.newContext()).newPage();
  await vendorLogin(vendor);
  slug = await createEquipment(vendor, {
    category: `Account Cameras ${run}`,
    name: CAMERA,
    codes: [`ACC-${run}`],
    daily: 5000,
    deposit: 20000,
  });
  customer = await (await browser.newContext()).newPage();
  await register(customer, 'Account Customer', 'account-9c');
  other = await (await browser.newContext()).newPage();
  await register(other, 'Other Customer', 'account-9c-other');
});

test('1–4. history lists the pending request and its details say so accurately', async () => {
  reference = await reserve(customer, slug, PERIOD);
  await customer.goto('/account/reservations');
  const nav = customer.getByRole('navigation', { name: 'Account' });
  await expect(nav.getByRole('link', { name: 'My rentals' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const row = customer.getByRole('listitem').filter({ hasText: reference });
  await expect(row.getByText('Awaiting confirmation', { exact: true })).toBeVisible();
  await expect(row.getByText(/^Awaiting confirmation · held until/)).toBeVisible();

  await row.getByRole('link', { name: reference }).click();
  await expect(
    customer.getByRole('heading', { name: 'Your request is awaiting confirmation.' }),
  ).toBeVisible();
  const progress = customer.getByRole('list', { name: 'Rental progress' });
  await expect(progress.locator('[aria-current="step"]')).toContainText('Waiting for confirmation');
  await expect(customer.getByRole('button', { name: 'Cancel reservation' })).toBeVisible();
});

test('5–9. active rental, extension quote and conflict, overdue state and charges', async () => {
  const { id } = await vendorReservation(reference);
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/confirm`, {}));
  await shiftPeriod(vendor, reference, -60, 240); // started an hour ago, ends in 4 h
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/start`, {}));
  const { reservation } = await vendorReservation(reference);
  for (const a of reservation.allocations) {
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
        units: reservation.allocations.map((a) => ({
          unit: a.unit.id,
          conditionGrade: 'good',
          accessories: [],
        })),
        customerAcknowledged: true,
        deposit: { amount: 20000, method: 'cash' },
      },
      { 'Idempotency-Key': randomUUID() },
    ),
  );

  await customer.goto(`/account/reservations/${reference}`);
  await expect(
    customer.getByRole('heading', { name: 'Your rental is in progress.' }),
  ).toBeVisible();
  await expect(customer.getByText('1 with you')).toBeVisible();
  const charges = customer.getByTestId('customer-charges');
  await expect(charges).toContainText('Held by the shop');
  await expect(charges).toContainText(/20,000/);

  // Another customer books the camera right after this rental: a long extension conflicts.
  const endsAt = Date.now() + 4 * HOUR;
  const theirs = {
    startAt: new Date(endsAt + 6 * HOUR).toISOString(),
    endAt: new Date(endsAt + 30 * HOUR).toISOString(),
    items: [{ equipment: slug, quantity: 1 }],
    packages: [],
  };
  const quoted = await (await ok(await apiPost(other, '/catalog/quotes', theirs))).json();
  await ok(
    await apiPost(
      other,
      '/customer/reservations',
      { ...theirs, quoteVersion: quoted.quote.quoteVersion },
      { 'Idempotency-Key': randomUUID() },
    ),
  );
  await customer.getByLabel('New return time (PKT)').fill(karachi(endsAt + 12 * HOUR));
  await customer.getByRole('button', { name: 'Check price' }).click();
  const quote = customer.getByTestId('extension-quote');
  await expect(quote).toContainText('Additional charge');
  await expect(quote).toContainText('cannot be accommodated');
  await expect(quote.getByRole('button', { name: 'Confirm extension' })).toHaveCount(0);

  // The rental becomes overdue (server-side status).
  await shiftPeriod(vendor, reference, -400, -100);
  await customer.reload();
  await expect(customer.getByRole('heading', { name: 'Your return is overdue.' })).toBeVisible();
  await expect(customer.getByRole('list', { name: 'Rental progress' })).toContainText(
    'Return overdue',
  );
  await expect(customer.getByText(/minutes late/)).toBeVisible();
  await expect(customer.getByRole('button', { name: 'Check price' })).toHaveCount(0);
});

test('10–12. notifications, waitlist and a support request', async () => {
  await expect(async () => {
    await customer.goto('/account/notifications');
    await expect(
      customer.getByRole('link', { name: `Reservation ${reference} confirmed` }),
    ).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 20_000 });
  const bell = customer.getByRole('link', { name: /^Notifications, \d+ unread$/ });
  await expect(bell).toBeVisible();
  await customer.getByRole('button', { name: 'Mark all as read' }).click();
  await expect(customer.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();

  await customer.goto('/account/waitlist');
  await expect(customer.getByRole('list', { name: 'How availability alerts work' })).toContainText(
    'Only a submitted reservation request secures the equipment',
  );

  await customer.goto('/account/support');
  const form = customer.getByRole('form', { name: 'New support request' });
  await form.getByLabel('Category').selectOption('return');
  await form.getByLabel(/Reservation reference/).fill(reference);
  await form.getByLabel('What happened?').fill(`Running late with ${run}.`);
  await form.getByRole('button', { name: 'Send to the shop' }).click();
  await expect(customer.getByText(/^Request SUP-/)).toBeVisible();
  await customer.getByRole('link', { name: /^SUP-/ }).first().click();
  await expect(customer.getByRole('heading', { name: /^Support request SUP-/ })).toBeVisible();
  await expect(customer.getByText(`Running late with ${run}.`)).toBeVisible();
  await expect(customer.getByText('No response yet.', { exact: false })).toBeVisible();
});

test('13–18. AI workspace: start, recommendations, bundle to cart, delete', async () => {
  await customer.goto('/assistant');
  await expect(
    customer.getByRole('heading', { name: 'Find the right gear for your next project.' }),
  ).toBeVisible();
  await customer
    .getByRole('list', { name: 'Starting points' })
    .getByRole('button', { name: /Build a rental package/ })
    .click();
  await expect(customer.getByText(/Using context: package builder/)).toBeVisible();
  await customer.getByRole('button', { name: 'Send', exact: true }).click();
  const answer = customer
    .getByRole('list', { name: 'Messages' })
    .locator('> li')
    .filter({ hasText: 'RentFlow assistant' })
    .last();
  await expect(answer).toBeVisible({ timeout: 20_000 });
  const bundle = answer.getByRole('region', { name: 'Suggested bundle' });
  if (await bundle.count()) {
    await bundle.getByRole('button', { name: /^Add \d+ items? to rental cart$/ }).click();
    await expect(bundle.getByText(/^Added\./)).toBeVisible();
  }

  // Conversation management: the new conversation is listed, then deleted with confirmation.
  const history = customer.getByRole('navigation', { name: 'Conversation history' });
  const item = history.getByRole('button', { name: /package/i }).first();
  await expect(item).toBeVisible();
  const title = (await item.textContent()).trim();
  await history.getByRole('button', { name: `Delete conversation ${title}` }).click();
  await customer
    .getByRole('dialog', { name: 'Delete this conversation?' })
    .getByRole('button', { name: 'Delete', exact: true })
    .click();
  await expect(history.getByRole('button', { name: title, exact: true })).toHaveCount(0);
});

test('20. phone layout: account tabs, conversation drawer, no overflow at 320–1440 px', async () => {
  test.setTimeout(240_000); // ~40 page loads across five widths
  await customer.setViewportSize({ width: 390, height: 844 });
  await customer.goto('/assistant');
  await customer.getByLabel('Message the assistant').fill('Help me choose a light for interviews');
  await customer.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(
    customer
      .getByRole('list', { name: 'Messages' })
      .locator('> li')
      .filter({ hasText: 'RentFlow assistant' }),
  ).toBeVisible({ timeout: 20_000 });
  await customer.getByRole('button', { name: 'Conversations' }).click();
  const drawer = customer.getByRole('dialog', { name: 'Conversations' });
  await expect(drawer.getByRole('button', { name: 'New conversation' })).toBeVisible();
  await customer.keyboard.press('Escape');
  await expect(drawer).toBeHidden();

  await customer.goto('/account/support');
  const supportHref = await customer
    .getByRole('link', { name: /^SUP-/ })
    .first()
    .getAttribute('href');

  const routes = [
    '/account',
    '/account/reservations',
    `/account/reservations/${reference}`,
    '/account/notifications',
    '/account/waitlist',
    '/account/support',
    supportHref,
    '/assistant',
  ];
  for (const width of [320, 390, 768, 1024, 1440]) {
    await customer.setViewportSize({ width, height: 900 });
    for (const route of routes) {
      await customer.goto(route);
      await customer.waitForLoadState('networkidle');
      await expectNoPageOverflow(customer, `${route} @${width}`);
    }
  }

  const visitor = other.context();
  const fresh = await (await visitor.browser().newContext()).newPage();
  for (const width of [320, 1440]) {
    await fresh.setViewportSize({ width, height: 900 });
    for (const route of ['/login', '/register']) {
      await fresh.goto(route);
      await expectNoPageOverflow(fresh, `${route} @${width}`);
    }
  }
});
