import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { DEMO_SECRET_FILE, DEMO_URL } from './constants.js';

/**
 * Phase 10D — the 15-step demonstration, performed through the real UI on the
 * seeded synthetic shop. Offline fallback: MOCK AI (labelled) and CAPTURED
 * notifications. n8n is not part of this walkthrough (it is verified with the
 * real n8n engine by integrations/n8n/local-verify; see docs/DEMO-SETUP.md).
 */

const HOUR = 3600_000;
const password = () => JSON.parse(readFileSync(DEMO_SECRET_FILE, 'utf8')).password;
function karachi(ms) {
  const p = Object.fromEntries(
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
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

async function signIn(page, email, portal) {
  await page.goto(portal === 'vendor' ? '/vendor/login' : '/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password());
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function api(page, method, url, body) {
  const { csrfToken } = await (await page.request.get(`${DEMO_URL}/api/v1/auth/csrf`)).json();
  const res = await page.request.fetch(`${DEMO_URL}/api/v1${url}`, {
    method,
    data: body,
    headers: { 'X-CSRF-Token': csrfToken },
  });
  return { status: res.status(), body: await res.json().catch(() => null) };
}

test.describe
  .serial('demonstration walkthrough (synthetic data, mock AI, captured messages)', () => {
  let customer;
  let vendor;
  let reference;
  const unitRow = () => vendor.locator('[data-testid^="unit-"]').first();

  test.beforeAll(async ({ browser }) => {
    customer = await (await browser.newContext()).newPage();
    vendor = await (await browser.newContext()).newPage();
  });
  test.afterAll(async () => {
    await customer?.context().close();
    await vendor?.context().close();
  });

  test('1–3. customer browses, checks availability and submits a reservation request', async () => {
    await signIn(customer, 'omar@rentflow.test', 'customer');
    await expect(customer.getByRole('heading', { name: 'Your profile' })).toBeVisible();
    await customer.goto('/equipment');
    await expect(customer.getByText('ILLUSTRATION').first()).toHaveCount(0); // text is in the image
    await customer
      .getByRole('link', { name: /Canon EOS R5 C/ })
      .first()
      .click();
    await expect(customer.getByText(/illustration, not a photo of the actual unit/)).toBeVisible();
    const start = Math.ceil(Date.now() / HOUR) * HOUR + HOUR; // pickup within the next 2 hours
    await customer.getByLabel('Pickup').fill(karachi(start));
    await customer.getByLabel('Return').fill(karachi(start + 24 * HOUR));
    await customer.getByRole('button', { name: 'Check availability' }).click();
    await customer.getByRole('button', { name: 'Add to rental' }).click();
    await customer.getByRole('link', { name: /Review rental/ }).click();
    await customer.getByRole('button', { name: 'Submit reservation request' }).click();
    await expect(customer.getByText('Reservation request received')).toBeVisible();
    reference = (await customer.getByRole('heading', { level: 1 }).textContent()).trim();
    expect(reference).toMatch(/^RF-/);
  });

  test('4–6. vendor confirms, prepares and checks out with payment and deposit', async () => {
    await signIn(vendor, 'demo.vendor@rentflow.test', 'vendor');
    await expect(vendor.getByRole('heading', { name: 'Today’s operations' })).toBeVisible();
    await vendor.goto(`/vendor/reservations?status=all&search=${reference}`);
    await vendor.getByRole('link', { name: reference }).click();
    await vendor.getByRole('button', { name: 'Confirm reservation' }).click();
    await vendor.getByRole('button', { name: 'Start preparation' }).click();
    await unitRow().getByRole('button', { name: 'Mark prepared' }).click();
    await vendor.getByRole('button', { name: 'Mark ready for pickup' }).click();
    await expect(vendor.getByText('Ready for pickup').first()).toBeVisible();

    const form = vendor.getByRole('form', { name: 'Checkout' });
    await form.getByLabel('Payment amount (Rs)').fill('11000');
    await form.getByLabel('Payment receipt / reference').fill('DEMO-RCPT-1');
    await expect(form.getByLabel('Deposit amount (Rs)')).toHaveValue('100000');
    await form.getByRole('checkbox').check();
    await form.getByRole('button', { name: 'Complete checkout' }).click();
    await expect(vendor.getByText('Active rental').first()).toBeVisible();
  });

  test('7. customer sees the active rental and its charges', async () => {
    await customer.goto(`/account/reservations/${reference}`);
    await expect(customer.getByText('1 with you')).toBeVisible();
    await expect(customer.getByTestId('customer-charges')).toContainText('Held by the shop');
  });

  test('8–10. return, a failed inspection, and maintenance opened from it', async () => {
    await vendor
      .getByRole('form', { name: 'Record return' })
      .getByRole('button', { name: 'Record full return' })
      .click();
    await expect(vendor.getByText('Awaiting inspection').first()).toBeVisible();
    await unitRow().getByRole('button', { name: 'Inspect', exact: true }).click();
    const inspect = vendor.getByRole('form', { name: /^Inspect / });
    await inspect.getByLabel('Result').selectOption('fail');
    await inspect.getByLabel('Damage found').fill('Hot-shoe cover missing; scratch on the LCD');
    await inspect.getByLabel(/Fault/).fill('LCD touch unresponsive in the lower corner');
    await inspect.getByRole('button', { name: 'Record inspection' }).click();
    await expect(unitRow().getByText('Inspection: fail')).toBeVisible();

    const code = (await unitRow().getAttribute('data-testid')).replace(/^unit-/, '');
    const detail = vendor.url();
    await vendor.goto('/vendor/maintenance');
    await expect(vendor.getByText(code).first()).toBeVisible();
    await vendor.goto(detail);
  });

  test('11. financial settlement: damage charge, deposit deduction and refund, completion', async () => {
    await vendor.getByLabel('Damage charge (Rs)').fill('4000');
    await vendor.getByLabel('Decision reason').fill('LCD scratch and missing hot-shoe cover');
    await vendor.getByRole('button', { name: 'Charge customer' }).click();
    const summary = vendor.getByTestId('finance-summary');
    await expect(summary).toContainText('Total charges');
    await expect(summary).not.toContainText('Charges (revenue)');
    const entry = vendor.getByRole('form', { name: 'Record payment or adjustment' });
    await entry.getByLabel('Entry').selectOption('deposit_deduction');
    await entry.getByLabel('Amount (Rs)').fill('4000');
    await entry.getByRole('button', { name: 'Record entry' }).click();
    await expect(summary).toContainText(/Balance due\s*Rs\s?0/);
    await entry.getByLabel('Entry').selectOption('deposit_refund');
    await entry.getByLabel('Amount (Rs)').fill('96000');
    await entry.getByRole('button', { name: 'Record entry' }).click();
    await vendor.getByRole('button', { name: 'Complete rental' }).click();
    await expect(vendor.getByText(/Completed .* settled/)).toBeVisible();
  });

  test('12. automation: the lifecycle produced CAPTURED messages (nothing was sent)', async () => {
    await vendor.goto('/vendor/automation');
    await expect(vendor.getByText(/captur/i).first()).toBeVisible();
    const jobs = await api(vendor, 'GET', '/vendor/automation/jobs?status=delivered&limit=100');
    expect(jobs.status).toBe(200);
    expect(jobs.body.items.length).toBeGreaterThan(0);
    // Express delivered them with the capture provider: environment "captured", never "live".
    expect(jobs.body.items.every((j) => j.environment !== 'live')).toBe(true);
  });

  test('13. waitlist: a cancellation frees the drone and the waiting customer is notified', async () => {
    const mine = await api(customer, 'GET', '/customer/reservations?status=all&limit=50');
    const drone = mine.body.items.find(
      (r) => r.status === 'confirmed' && JSON.stringify(r).includes('Mavic'),
    );
    expect(drone).toBeTruthy();
    expect(
      (
        await api(customer, 'POST', `/customer/reservations/${drone.reference}/cancel`, {
          reason: 'Client moved the shoot',
        })
      ).status,
    ).toBe(200);
    expect((await api(vendor, 'POST', '/vendor/automation/waitlist/evaluate', {})).status).toBe(
      200,
    );

    const zara = await (await customer.context().browser().newContext()).newPage();
    await signIn(zara, 'zara@rentflow.test', 'customer');
    await expect(async () => {
      const list = await api(zara, 'GET', '/notifications?limit=50');
      expect(JSON.stringify(list.body)).toMatch(/available|waitlist/i);
    }).toPass({ timeout: 30_000 });
    await zara.context().close();
  });

  test('14. customer AI (deterministic mock, clearly labelled)', async () => {
    await customer.goto('/assistant');
    await expect(
      customer.getByText(/deterministic mock assistant, not a real AI model/),
    ).toBeVisible();
    await customer.getByLabel('Message the assistant').fill('I need a camera for a wedding');
    await customer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(
      customer.getByText('Test assistant — deterministic mock, not real AI').last(),
    ).toBeVisible();
  });

  test('15. vendor analytics (eight weeks of history) and AI insights (mock, labelled)', async () => {
    await vendor.goto('/vendor/analytics?preset=90d');
    await expect(vendor.getByRole('heading', { name: 'Analytics', level: 1 })).toBeVisible();
    await expect(vendor.getByText('Net charges assessed')).toBeVisible();
    await expect(vendor.getByText('Rentals completed')).toBeVisible();
    await vendor.getByRole('button', { name: 'Generate insights for this period' }).click();
    await expect(vendor.getByLabel('Latest insights')).toContainText(
      'Mock test insights — not real AI',
    );
  });
});
