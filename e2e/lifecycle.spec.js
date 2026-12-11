import { expect, test } from '@playwright/test';
import { E2E_API_URL, E2E_CONTROL_PORT, E2E_VENDOR } from './support/constants.js';

/**
 * Phase 5: the complete rental lifecycle through the real UI, plus overdue
 * handling, partial returns, and authorization. Time-dependent steps use the
 * test-only control server to move the booked period (no real waiting).
 */

const run = Date.now().toString(36);
const CATEGORY = `Life Cameras ${run}`;
const CAMERA = `Life Camera ${run}`;
const CODES = [1, 2].map((i) => `LC-${run}-${i}`.toUpperCase());
const HOUR = 60 * 60 * 1000;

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
const base = Math.ceil(Date.now() / HOUR) * HOUR + 96 * HOUR;
const PERIOD = { start: karachi(base), end: karachi(base + 26 * HOUR) };

async function apiPost(page, path, body, headers = {}) {
  const { csrfToken } = await (await page.request.get(`${E2E_API_URL}/auth/csrf`)).json();
  return page.request.post(`${E2E_API_URL}${path}`, {
    data: body,
    headers: { 'X-CSRF-Token': csrfToken, ...headers },
  });
}

async function shift(page, reference, startMinutes, endMinutes) {
  const res = await page.request.post(
    `http://127.0.0.1:${E2E_CONTROL_PORT}/shift-period?reference=${reference}&startMinutes=${startMinutes}&endMinutes=${endMinutes}`,
  );
  expect((await res.json()).matched).toBe(1);
}

async function register(page, name) {
  await page.goto('/register');
  await page.getByLabel('Full name').fill(name);
  await page
    .getByLabel('Email')
    .fill(`life.${run}.${Math.random().toString(36).slice(2, 7)}@example.test`);
  await page.getByLabel('Password').fill('e2e customer password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible();
}

test.describe.serial('rental lifecycle end to end', () => {
  let vendor;
  let customer;
  let stranger;
  let slug;
  let reference;
  let reservationUrl;

  test.beforeAll(async ({ browser }) => {
    vendor = await (await browser.newContext()).newPage();
    customer = await (await browser.newContext()).newPage();
    stranger = await (await browser.newContext()).newPage();
  });
  test.afterAll(async () => {
    for (const page of [vendor, customer, stranger]) await page?.context().close();
  });

  const unitRow = (code) => vendor.getByTestId(`unit-${code}`);
  // The reservation page is tabbed (Phase R3): units, checkout and returns are under
  // "Rental operations"; the finance panel is under "Charges & settlement".

  test('1. vendor sets up equipment with two physical units', async () => {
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

    await vendor.goto('/vendor/inventory/new');
    await vendor.getByLabel('Name', { exact: true }).fill(CAMERA);
    await vendor.getByLabel('Category').selectOption({ label: CATEGORY });
    await vendor.getByLabel('Daily rate (PKR)').fill('5000');
    await vendor.getByLabel('Hourly rate (PKR)').fill('800');
    await vendor.getByLabel('Security deposit (PKR)').fill('20000');
    await vendor.getByRole('button', { name: 'Create equipment' }).click();
    await expect(vendor.getByRole('heading', { level: 1, name: CAMERA })).toBeVisible();
    slug = (
      await vendor
        .getByText(/^\/equipment\//)
        .first()
        .textContent()
    ).replace('/equipment/', '');
    for (const code of CODES) {
      await vendor.getByRole('tab', { name: /^Physical units/ }).click();
      await vendor.getByRole('link', { name: 'Add unit' }).first().click();
      await vendor.getByLabel('Asset code').fill(code);
      await vendor.getByRole('button', { name: 'Add unit' }).click();
      // Wait for the save (the form's own "Add a unit of …" heading also matched a substring).
      await expect(vendor).not.toHaveURL(/\/units\/new$/);
      await expect(
        vendor.getByRole('heading', { level: 1, name: CAMERA, exact: true }),
      ).toBeVisible();
    }
  });

  test('2. customer reserves both units', async () => {
    await register(customer, 'Lifecycle Customer');
    await customer.goto(`/equipment/${slug}`);
    await customer.getByLabel('Pickup').fill(PERIOD.start);
    await customer.getByLabel('Return').fill(PERIOD.end);
    await customer.getByRole('spinbutton', { name: 'Quantity' }).fill('2');
    await customer.getByRole('button', { name: 'Check availability' }).click();
    await expect(customer.getByText('Available: 2 free for these dates')).toBeVisible();
    await customer.getByRole('button', { name: 'Add to rental' }).click();
    await customer.getByRole('link', { name: /Review rental/ }).click();
    // 2 × (1 day 5,000 + 2 h × 800) = 13,200 + 2 × 20,000 deposit.
    await expect(customer.getByTestId('total-payable')).toHaveText(/53,200/);
    await customer.getByRole('button', { name: 'Submit reservation request' }).click();
    await expect(customer.getByText('Reservation request received')).toBeVisible();
    reference = (await customer.getByRole('heading', { level: 1 }).textContent()).trim();
  });

  test('3. vendor confirms (policy snapshotted)', async () => {
    await vendor.goto('/vendor/reservations');
    await vendor.getByRole('link', { name: reference }).click();
    await vendor.waitForURL(/\/vendor\/reservations\/[a-f0-9]{24}$/);
    reservationUrl = vendor.url();
    await vendor.getByRole('button', { name: 'Confirm reservation' }).click();
    await expect(vendor.getByRole('button', { name: 'Start preparation' })).toBeVisible();
  });

  test('4. pickup day arrives: vendor prepares every unit', async () => {
    await shift(vendor, reference, 30, 300); // starts in 30 min, ends in 5 h
    await vendor.reload();
    await vendor.getByRole('button', { name: 'Start preparation' }).click();
    await vendor.getByRole('tab', { name: 'Rental operations' }).click();
    const ready = vendor.getByRole('button', { name: 'Mark ready for pickup' });
    await expect(ready).toBeDisabled();
    for (const code of CODES) {
      await unitRow(code).getByRole('button', { name: 'Mark prepared' }).click();
      await expect(unitRow(code).getByText('Prepared')).toBeVisible();
    }
    await ready.click();
    await expect(vendor.getByText('Ready for pickup').first()).toBeVisible();
  });

  test('5. customer sees the equipment is ready', async () => {
    await customer.goto(`/account/reservations/${reference}`);
    await expect(customer.getByText('Your equipment is ready for pickup.')).toBeVisible();
  });

  test('6. vendor checks the equipment out with payment and deposit', async () => {
    const form = vendor.getByRole('form', { name: 'Checkout' });
    await form.getByLabel(`Condition of ${CODES[1]}`).selectOption('excellent');
    await form.getByLabel('Payment amount (Rs)').fill('13200');
    await form.getByLabel('Payment receipt / reference').fill('RCPT-1');
    await expect(form.getByLabel('Deposit amount (Rs)')).toHaveValue('40000');
    await form.getByRole('checkbox').check();
    await form.getByRole('button', { name: 'Complete checkout' }).click();
    await expect(vendor.getByText('Active rental').first()).toBeVisible();
    for (const code of CODES) await expect(unitRow(code).getByText('With customer')).toBeVisible();
    await vendor.getByRole('tab', { name: 'Charges & settlement' }).click();
    const summary = vendor.getByTestId('finance-summary');
    await expect(summary).toContainText('Deposit held (refundable)');
    // Held and required deposits are separate rows in the redesigned summary.
    await expect(summary).toContainText(/Deposit held \(refundable\)\s*Rs\s?40,000/);
    await expect(summary).toContainText(/Deposit required\s*Rs\s?40,000/);
  });

  test('7. customer sees the active rental and charges, without internal data', async () => {
    await customer.reload();
    await expect(customer.getByText('2 with you')).toBeVisible();
    const charges = customer.getByTestId('customer-charges');
    await expect(charges).toContainText('Held by the shop');
    await expect(charges).toContainText(/Balance to pay\s*Rs\s?0/);
    await expect(customer.locator('body')).not.toContainText(CODES[0]);
  });

  // Batch B changed extensions from customer self-service to request → shop approval; the step
  // now follows that flow and keeps the original outcome checks (extended, charged).
  test('8. customer extends the active rental (request, then the shop approves)', async () => {
    await customer.getByRole('button', { name: 'Check price' }).click();
    const quote = customer.getByTestId('extension-quote');
    await expect(quote).toContainText('Additional charge');
    await quote.getByRole('button', { name: 'Send extension request' }).click();
    await expect(customer.getByTestId('extension-request')).toBeVisible();
    // Nothing is extended until the shop decides.
    await expect(customer.getByText(/Extended to/)).toHaveCount(0);

    await vendor.reload();
    await vendor.getByRole('tab', { name: 'Rental operations' }).click();
    await vendor.getByRole('button', { name: 'Review request' }).click();
    await vendor.getByRole('button', { name: 'Approve extension' }).click();
    await expect(vendor.getByText('Extension approved')).toBeVisible();

    await customer.reload();
    // The extension history entry (the charges list also names the new return time).
    await expect(customer.getByText(/^Extended to .+\(Rs/)).toBeVisible();
    // Batch F closure defect: the charge's reason was shown as a raw ISO timestamp.
    await expect(customer.locator('body')).not.toContainText(/Extended to \d{4}-\d\d-\d\dT/);
    await expect(customer.getByTestId('customer-charges')).toContainText('Extensions');
  });

  test('9. the rental becomes overdue (server-side detection)', async () => {
    await shift(vendor, reference, -400, -100); // ended 100 minutes ago
    await customer.reload();
    await expect(customer.getByText('Overdue').first()).toBeVisible();
    await expect(customer.getByText(/cannot be extended online/)).toBeVisible();
    await expect(customer.getByRole('button', { name: 'Check price' })).toHaveCount(0);
    await expect(customer.getByText(/minutes late/)).toBeVisible();
    // Even a crafted request cannot extend an overdue rental.
    const res = await apiPost(customer, `/customer/reservations/${reference}/extension-quote`, {
      endAt: new Date(Date.now() + 5 * HOUR).toISOString(),
    });
    expect(res.status()).toBe(409);
    expect((await res.json()).error.code).toBe('RENTAL_OVERDUE');
  });

  test('10. vendor dashboard lists it in the overdue queue', async () => {
    await vendor.goto('/vendor');
    const overdue = vendor.getByRole('region', { name: /^Overdue/ });
    await expect(overdue.getByRole('link', { name: reference })).toBeVisible();
  });

  test('11. partial return: one unit back, late fee finalised', async () => {
    await vendor.goto(reservationUrl);
    await vendor.getByRole('tab', { name: 'Rental operations' }).click();
    const form = vendor.getByRole('form', { name: 'Record return' });
    await form.getByLabel(`Returning ${CODES[1]}`).uncheck();
    await form.getByRole('button', { name: 'Record return of 1 unit(s)' }).click();
    // One unit is still out past the end time, so the rental stays overdue.
    await expect(unitRow(CODES[0]).getByText('Returned', { exact: true })).toBeVisible();
    await expect(vendor.getByText('Overdue').first()).toBeVisible();
    await expect(unitRow(CODES[0]).getByText('Returned')).toBeVisible();
    // 100 min late − 30 min grace → 2 started hours × Rs 100.
    await expect(unitRow(CODES[0]).getByText(/Late \d+ min → Rs\s?200/)).toBeVisible();
    await expect(unitRow(CODES[1]).getByText('With customer')).toBeVisible();

    await customer.reload();
    await expect(customer.getByText('1 with you · 1 returned')).toBeVisible();
  });

  test('12. the rest is returned', async () => {
    await vendor
      .getByRole('form', { name: 'Record return' })
      .getByRole('button', { name: 'Record full return' })
      .click();
    await expect(vendor.getByText('Awaiting inspection').first()).toBeVisible();
  });

  test('13. inspection: one passes, one fails into maintenance', async () => {
    await unitRow(CODES[0]).getByRole('button', { name: 'Inspect', exact: true }).click();
    await vendor
      .getByRole('form', { name: `Inspect ${CODES[0]}` })
      .getByRole('button', { name: 'Record inspection' })
      .click();
    await expect(unitRow(CODES[0]).getByText('Inspected')).toBeVisible();

    await unitRow(CODES[1]).getByRole('button', { name: 'Inspect', exact: true }).click();
    const form = vendor.getByRole('form', { name: `Inspect ${CODES[1]}` });
    await form.getByLabel('Result').selectOption('fail');
    await form.getByLabel('Damage found').fill('Cracked rear screen');
    await form.getByLabel(/Fault/).fill('Rear screen does not light up');
    await form.getByLabel('Internal notes').fill('Internal: likely dropped on concrete');
    await form.getByRole('button', { name: 'Record inspection' }).click();
    await expect(unitRow(CODES[1]).getByText('Inspection: fail')).toBeVisible();
  });

  test('14. vendor decides the damage charge', async () => {
    await vendor.getByRole('tab', { name: 'Charges & settlement' }).click();
    await expect(vendor.getByText('Charge decision needed')).toBeVisible();
    await vendor.getByLabel('Damage charge (Rs)').fill('3000');
    await vendor.getByLabel('Decision reason').fill('Cracked rear screen');
    await vendor.getByRole('button', { name: 'Charge customer' }).click();
    await expect(vendor.getByText('Charge decision needed')).toHaveCount(0);
  });

  test('15. completion is blocked until the deposit is settled, then completes', async () => {
    await vendor.getByRole('button', { name: 'Complete rental' }).click();
    await expect(vendor.getByText(/deposit is still held/)).toBeVisible();

    const summary = vendor.getByTestId('finance-summary');
    const balanceText = await summary.getByText('Balance due').locator('..').textContent();
    const balance = Number(balanceText.replace(/[^\d]/g, ''));
    expect(balance).toBeGreaterThan(3000);

    const entry = vendor.getByRole('form', { name: 'Record payment or adjustment' });
    await entry.getByLabel('Entry').selectOption('deposit_deduction');
    await entry.getByLabel('Amount (Rs)').fill(String(balance));
    await entry.getByRole('button', { name: 'Record entry' }).click();
    await expect(summary).toContainText(/Balance due\s*Rs\s?0/);

    await entry.getByLabel('Entry').selectOption('deposit_refund');
    await entry.getByLabel('Amount (Rs)').fill(String(40000 - balance));
    await entry.getByRole('button', { name: 'Record entry' }).click();
    await expect(summary).toContainText(/Deposit held \(refundable\)\s*Rs\s?0(?!\d)/);

    await vendor.getByRole('button', { name: 'Complete rental' }).click();
    await expect(vendor.getByText(/Completed .* settled/)).toBeVisible();
    await expect(vendor.getByRole('button', { name: 'Complete rental' })).toHaveCount(0);
  });

  test('16. customer sees the final charges but no internal notes', async () => {
    await customer.reload();
    await expect(customer.getByText('Rental completed. Thank you!')).toBeVisible();
    const charges = customer.getByTestId('customer-charges');
    await expect(charges).toContainText('Damage');
    await expect(charges).toContainText('Late fees (final)');
    await expect(charges).toContainText('Cracked rear screen');
    await expect(customer.locator('body')).not.toContainText('likely dropped');
    await expect(customer.locator('body')).not.toContainText(CODES[1]);
  });

  test('17. the failed unit is in maintenance and can be restored after verification', async () => {
    await vendor.goto('/vendor/maintenance');
    // Phase 9E: records are a table; actions open in a side panel.
    const row = vendor.getByRole('row', { name: new RegExp(CODES[1]) });
    await expect(row).toContainText('Rear screen does not light up');
    await row.getByRole('button', { name: `Manage ${CODES[1]}` }).click();
    const item = vendor.getByRole('dialog', { name: `Maintenance · ${CODES[1]}` });
    await item.getByRole('button', { name: 'Complete…' }).click();
    const form = item.getByRole('form', { name: `Complete maintenance of ${CODES[1]}` });
    await form.getByRole('button', { name: 'Complete maintenance' }).click();
    await expect(item.getByText('Confirm you verified the unit condition')).toBeVisible();
    await form.getByRole('checkbox').check();
    await form.getByRole('button', { name: 'Complete maintenance' }).click();
    await expect(item.getByText('Returned to service')).toBeVisible();
    await expect(item.getByRole('button', { name: 'Complete…' })).toHaveCount(0);
  });

  test('authorization: customers cannot act as staff or read other customers’ charges', async () => {
    const id = reservationUrl.split('/').pop();
    const asCustomer = await apiPost(customer, `/vendor/reservations/${id}/complete`, {});
    expect(asCustomer.status()).toBe(403);
    expect(
      (await customer.request.get(`${E2E_API_URL}/vendor/reservations/${id}/finance`)).status(),
    ).toBe(403);
    expect((await customer.request.get(`${E2E_API_URL}/vendor/dashboard`)).status()).toBe(403);

    await register(stranger, 'Nosy Stranger');
    expect(
      (
        await stranger.request.get(`${E2E_API_URL}/customer/reservations/${reference}/charges`)
      ).status(),
    ).toBe(404);
    expect(
      (
        await apiPost(
          stranger,
          // Batch B: extensions are requested; a stranger cannot request one on this rental.
          `/customer/reservations/${reference}/extension-requests`,
          { endAt: new Date(Date.now() + HOUR).toISOString(), quoteVersion: 'a'.repeat(64) },
          { 'Idempotency-Key': `e2e-stranger-${run}-0001` },
        )
      ).status(),
    ).toBe(404);
    // Completed rentals cannot be reopened or charged again.
    const reopen = await apiPost(
      vendor,
      `/vendor/reservations/${id}/ledger`,
      { type: 'adjustment_charge', amount: 1, reason: 'Try' },
      {
        'Idempotency-Key': `e2e-reopen-${run}-00001`,
      },
    );
    expect(reopen.status()).toBe(409);
  });
});
