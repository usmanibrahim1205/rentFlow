import { expect, test } from '@playwright/test';
import { E2E_API_URL, E2E_CONTROL_PORT, E2E_VENDOR } from './support/constants.js';

const run = Date.now().toString(36);
const CATEGORY = `Res Cameras ${run}`;
const CAMERA = `Res Camera ${run}`;
const LIGHT = `Res Light ${run}`;
const PACKAGE = `Res Lighting Kit ${run}`;
const HOUR = 60 * 60 * 1000;

/** Karachi wall-time value for datetime-local inputs. */
function karachi(ms) {
  const parts = Object.fromEntries(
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
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}
const base = Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR;
const PERIOD = { start: karachi(base), end: karachi(base + 26 * HOUR) }; // 1 day + 2 h
const OVERLAP = { start: karachi(base + 10 * HOUR), end: karachi(base + 30 * HOUR) };

async function setPeriod(page, period) {
  await page.getByLabel('Pickup').fill(period.start);
  await page.getByLabel('Return').fill(period.end);
}

async function register(page, name) {
  await page.goto('/register');
  await page.getByLabel('Full name').fill(name);
  await page
    .getByLabel('Email')
    .fill(`res.${run}.${Math.random().toString(36).slice(2, 7)}@example.test`);
  await page.getByLabel('Password').fill('e2e customer password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
}

/** Raw API call from the page's browser context (cookies + CSRF), like a crafted client. */
async function apiPost(page, path, body, headers = {}) {
  const { csrfToken } = await (await page.request.get(`${E2E_API_URL}/auth/csrf`)).json();
  return page.request.post(`${E2E_API_URL}${path}`, {
    data: body,
    headers: { 'X-CSRF-Token': csrfToken, ...headers },
  });
}

test.describe.serial('reservations end to end', () => {
  let vendor;
  let alice;
  let bob;
  let cameraSlug;
  let lightSlug;
  let aliceReference;
  let packageReference;

  test.beforeAll(async ({ browser }) => {
    vendor = await (await browser.newContext()).newPage();
    alice = await (await browser.newContext()).newPage();
    bob = await (await browser.newContext()).newPage();
  });
  test.afterAll(async () => {
    for (const page of [vendor, alice, bob]) await page?.context().close();
  });

  test('1. vendor creates equipment, physical units and a package', async () => {
    await vendor.goto('/vendor/login');
    await vendor.getByLabel('Email').fill(E2E_VENDOR.email);
    await vendor.getByLabel('Password').fill(E2E_VENDOR.password);
    await vendor.getByRole('button', { name: 'Sign in' }).click();
    await expect(vendor.getByRole('heading', { name: 'Today’s operations' })).toBeVisible();

    await vendor.goto('/vendor/categories');
    await vendor.getByRole('button', { name: 'New category' }).click();
    await vendor.getByLabel('Name', { exact: true }).fill(CATEGORY);
    await vendor.getByRole('button', { name: 'Create category' }).click();
    await expect(vendor.getByText(`Category “${CATEGORY}” created.`)).toBeVisible();

    const createEquipment = async (name, { daily, hourly, deposit, units, code }) => {
      await vendor.goto('/vendor/inventory/new');
      await vendor.getByLabel('Name', { exact: true }).fill(name);
      await vendor.getByLabel('Category').selectOption({ label: CATEGORY });
      await vendor.getByLabel('Daily rate (PKR)').fill(String(daily));
      if (hourly) await vendor.getByLabel('Hourly rate (PKR)').fill(String(hourly));
      await vendor.getByLabel('Security deposit (PKR)').fill(String(deposit));
      await vendor.getByRole('button', { name: 'Create equipment' }).click();
      await expect(vendor.getByRole('heading', { level: 1, name })).toBeVisible();
      const slug = (
        await vendor
          .getByText(/^\/equipment\//)
          .first()
          .textContent()
      ).replace('/equipment/', '');
      for (let i = 1; i <= units; i += 1) {
        await vendor.getByRole('tab', { name: /^Physical units/ }).click();
        await vendor.getByRole('link', { name: 'Add unit' }).first().click();
        await vendor.getByLabel('Asset code').fill(`${code}-${run}-${i}`.toUpperCase());
        await vendor.getByRole('button', { name: 'Add unit' }).click();
        // Wait for the save (the form's own "Add a unit of …" heading also matched a substring).
        await expect(vendor).not.toHaveURL(/\/units\/new$/);
        await expect(vendor.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
      }
      return slug;
    };

    cameraSlug = await createEquipment(CAMERA, {
      daily: 5000,
      hourly: 800,
      deposit: 20000,
      units: 1,
      code: 'CAM',
    });
    lightSlug = await createEquipment(LIGHT, { daily: 1500, deposit: 5000, units: 2, code: 'LGT' });
    await vendor.getByRole('tab', { name: /^Physical units/ }).click();
    await expect(vendor.getByRole('tabpanel').getByRole('link', { name: /^LGT-/ })).toHaveCount(2);

    await vendor.goto('/vendor/packages');
    await vendor.getByRole('button', { name: 'New package' }).click();
    await vendor.getByLabel('Package name').fill(PACKAGE);
    await vendor.getByLabel('Item 1', { exact: true }).selectOption({ label: LIGHT });
    await vendor.getByLabel('Quantity of item 1', { exact: true }).fill('2');
    await vendor.getByRole('button', { name: 'Create package' }).click();
    await expect(vendor.getByText(`Package “${PACKAGE}” saved.`)).toBeVisible();
  });

  test('2–3. customer picks a period, checks availability and gets a quotation', async () => {
    await register(alice, 'Alice Renter');
    await alice.goto(`/equipment/${cameraSlug}`);
    await setPeriod(alice, PERIOD);
    await alice.getByRole('button', { name: 'Check availability' }).click();

    await expect(alice.getByText('Available: 1 free for these dates')).toBeVisible();
    // 26 h = 1 day (5,000) + 2 h (2 × 800) = 6,600 rental + 20,000 deposit.
    await expect(alice.getByText(/Rs\s?26,600/)).toBeVisible();
    await alice.getByRole('button', { name: 'Add to rental' }).click();
    await expect(alice.getByRole('link', { name: /Review rental \(1\)/ })).toBeVisible();
  });

  test('4. customer reviews and submits the reservation', async () => {
    await alice.getByRole('link', { name: /Review rental/ }).click();
    await expect(alice.getByTestId('total-payable')).toHaveText(/26,600/);
    await expect(alice.getByText('1 × Rs 5,000/day + 2 × Rs 800/hour')).toBeVisible();
    await alice.getByRole('button', { name: 'Submit reservation request' }).click();

    await expect(alice.getByText('Reservation request received')).toBeVisible();
    await expect(alice.getByText('Awaiting confirmation').first()).toBeVisible();
    aliceReference = (await alice.getByRole('heading', { level: 1 }).textContent()).trim();
    expect(aliceReference).toMatch(/^RF-[A-Z0-9]{6}$/);
  });

  test('5. vendor confirms it', async () => {
    await vendor.goto('/vendor/reservations');
    await vendor.getByRole('link', { name: aliceReference }).click();
    await expect(vendor.getByText('Alice Renter')).toBeVisible();
    await vendor.getByRole('button', { name: 'Confirm reservation' }).click();
    await expect(vendor.getByRole('button', { name: 'Confirm reservation' })).toHaveCount(0);
    await expect(vendor.getByText('Confirmed').first()).toBeVisible();
  });

  test('6. customer sees the confirmed reservation', async () => {
    await alice.goto('/account/reservations');
    await alice.getByRole('link', { name: new RegExp(aliceReference) }).click();
    await expect(
      alice.getByText('Your reservation is confirmed. See you at pickup.'),
    ).toBeVisible();
  });

  test('7. a conflicting reservation is prevented', async () => {
    await register(bob, 'Bob Renter');
    await bob.goto(`/equipment/${cameraSlug}`);
    await setPeriod(bob, OVERLAP);
    await bob.getByRole('button', { name: 'Check availability' }).click();
    await expect(bob.getByText('Fully booked for these dates')).toBeVisible();
    await expect(bob.getByRole('button', { name: 'Add to rental' })).toBeDisabled();

    // Even a crafted request straight to the API cannot double-book.
    const selection = {
      startAt: `${OVERLAP.start}:00+05:00`,
      endAt: `${OVERLAP.end}:00+05:00`,
      items: [{ equipment: cameraSlug, quantity: 1 }],
      packages: [],
    };
    const { quote } = await (await apiPost(bob, '/catalog/quotes', selection)).json();
    const res = await apiPost(
      bob,
      '/customer/reservations',
      { ...selection, quoteVersion: quote.quoteVersion },
      { 'Idempotency-Key': `e2e-conflict-${run}-0001` },
    );
    expect(res.status()).toBe(409);
    expect((await res.json()).error.code).toBe('INSUFFICIENT_AVAILABILITY');
  });

  test('9. customers cannot see or cancel each other’s reservations', async () => {
    await bob.goto(`/account/reservations/${aliceReference}`);
    await expect(bob.getByText('Could not load this reservation.')).toBeVisible();
    expect(
      (await bob.request.get(`${E2E_API_URL}/customer/reservations/${aliceReference}`)).status(),
    ).toBe(404);
    expect(
      (await apiPost(bob, `/customer/reservations/${aliceReference}/cancel`, {})).status(),
    ).toBe(404);
  });

  test('8. cancellation restores availability', async () => {
    await alice.goto(`/account/reservations/${aliceReference}`);
    await alice.getByRole('button', { name: 'Cancel reservation' }).click();
    await alice.getByRole('button', { name: 'Yes, cancel' }).click();
    await expect(alice.getByText(/This reservation was cancelled/)).toBeVisible();

    await bob.goto(`/equipment/${cameraSlug}`);
    await setPeriod(bob, OVERLAP);
    await bob.getByRole('button', { name: 'Check availability' }).click();
    await expect(bob.getByText('Available: 1 free for these dates')).toBeVisible();
  });

  test('10. customer reserves a rental package', async () => {
    await bob.goto('/packages');
    await bob.getByRole('link', { name: new RegExp(PACKAGE) }).click();
    await bob.getByRole('button', { name: 'Add package to rental' }).click();
    await bob.getByRole('link', { name: /choose dates and review/ }).click();

    await setPeriod(bob, PERIOD);
    await expect(bob.getByText(`Part of ${PACKAGE}`)).toBeVisible();
    // 2 lights × 2 days (26 h, daily only) × 1,500 = 6,000 + 2 × 5,000 deposit.
    await expect(bob.getByTestId('total-payable')).toHaveText(/16,000/);
    await bob.getByRole('button', { name: 'Submit reservation request' }).click();

    await expect(bob.getByText('Reservation request received')).toBeVisible();
    await expect(bob.getByText(`Part of ${PACKAGE}`)).toBeVisible();
    packageReference = (await bob.getByRole('heading', { level: 1 }).textContent()).trim();
  });

  test('11. an unconfirmed reservation expires and releases its equipment', async () => {
    const params = `startAt=${encodeURIComponent(`${PERIOD.start}:00+05:00`)}&endAt=${encodeURIComponent(`${PERIOD.end}:00+05:00`)}&quantity=2`;
    const before = await (
      await bob.request.get(`${E2E_API_URL}/catalog/equipment/${lightSlug}/availability?${params}`)
    ).json();
    expect(before.availability.available).toBe(false);

    // Test-harness control: make the hold elapse now and run the expiry sweep.
    const control = await bob.request.post(
      `http://127.0.0.1:${E2E_CONTROL_PORT}/expire-hold?reference=${packageReference}`,
    );
    expect((await control.json()).expired).toBe(1);

    await bob.reload();
    await expect(bob.getByText(/was not confirmed in time/)).toBeVisible();

    await vendor.goto('/vendor/reservations?status=expired');
    await vendor.getByRole('link', { name: packageReference }).click();
    await expect(vendor.getByText('Expired').first()).toBeVisible();
    await expect(vendor.getByRole('button', { name: 'Confirm reservation' })).toHaveCount(0);

    const after = await (
      await bob.request.get(`${E2E_API_URL}/catalog/equipment/${lightSlug}/availability?${params}`)
    ).json();
    expect(after.availability.available).toBe(true);
  });
});
