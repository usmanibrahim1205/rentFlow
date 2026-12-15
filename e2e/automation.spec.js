import { expect, test } from '@playwright/test';
import { E2E_API_URL } from './support/constants.js';
import {
  apiPost,
  createEquipment,
  HOUR,
  karachi,
  openVendorReservation,
  register,
  reserve,
  vendorLogin,
} from './support/flows.js';

/**
 * Phase 6: in-app notifications, capture-mode delivery, preferences and the
 * smart waitlist, through the real UI. The e2e API runs the automation worker
 * every second with CAPTURE providers only — nothing is ever sent.
 */

const run = Date.now().toString(36);
const base = Math.ceil(Date.now() / HOUR) * HOUR + 150 * HOUR;
const P1 = { start: karachi(base), end: karachi(base + 24 * HOUR) };
const P2 = { start: karachi(base + 48 * HOUR), end: karachi(base + 72 * HOUR) };
const P3 = { start: karachi(base + 96 * HOUR), end: karachi(base + 120 * HOUR) };

/**
 * Waits for the background worker to create the in-app notification — polling
 * the signed-in user's notifications API (an observable state change, cheaper
 * than reloading the page every second) — then checks the page shows it.
 */
async function awaitNotification(page, title) {
  await expect
    .poll(
      async () => {
        const res = await page.request.get(`${E2E_API_URL}/notifications?limit=20`);
        if (!res.ok()) return false;
        return (await res.json()).items.some((n) => n.title === title);
      },
      { timeout: 20_000, intervals: [250, 500, 1000] },
    )
    .toBe(true);
  await page.reload();
  await expect(page.getByRole('link', { name: title })).toBeVisible();
}

async function setPeriod(page, period) {
  await page.getByLabel('Pickup').fill(period.start);
  await page.getByLabel('Return').fill(period.end);
}

test.describe.serial('automation, notifications and waitlist', () => {
  let vendor;
  let alice;
  let bob;
  let cameraSlug;
  let lightSlug;
  let aliceRef;
  let aliceUrl;
  let bobWaitlistId;

  test.beforeAll(async ({ browser }) => {
    vendor = await (await browser.newContext()).newPage();
    alice = await (await browser.newContext()).newPage();
    bob = await (await browser.newContext()).newPage();
  });
  test.afterAll(async () => {
    for (const page of [vendor, alice, bob]) await page?.context().close();
  });

  test('setup: vendor equipment (one camera, one light)', async () => {
    await vendorLogin(vendor);
    cameraSlug = await createEquipment(vendor, {
      category: `Auto Cat ${run}`,
      name: `Auto Camera ${run}`,
      codes: [`AC-${run}-1`.toUpperCase()],
    });
    lightSlug = await createEquipment(vendor, {
      category: `Auto Lights ${run}`,
      name: `Auto Light ${run}`,
      codes: [`AL-${run}-1`.toUpperCase()],
      daily: 1500,
    });
  });

  test('1. customer submits a reservation and receives an in-app acknowledgement', async () => {
    await register(alice, 'Alice Notified', `auto.${run}`);
    aliceRef = await reserve(alice, cameraSlug, P1);
    await alice.goto('/account/notifications');
    await awaitNotification(alice, `Request ${aliceRef} received`);
  });

  test('2. vendor receives a new reservation alert', async () => {
    await vendor.goto('/vendor/notifications');
    await awaitNotification(vendor, `New request ${aliceRef}`);
    await vendor.getByRole('link', { name: `New request ${aliceRef}` }).click();
    await expect(vendor).toHaveURL(/\/vendor\/reservations\/[a-f0-9]{24}$/);
  });

  test('3. vendor confirms and the customer receives the confirmation', async () => {
    aliceUrl = await openVendorReservation(vendor, aliceRef);
    await vendor.getByRole('button', { name: 'Confirm reservation' }).click();
    await expect(vendor.getByRole('button', { name: 'Start preparation' })).toBeVisible();
    await alice.goto('/account/notifications');
    await awaitNotification(alice, `Reservation ${aliceRef} confirmed`);
  });

  test('4. customer marks notifications as read', async () => {
    const bell = alice.getByRole('link', { name: /^Notifications, \d+ unread$/ });
    await expect(bell).toBeVisible();
    await alice.getByRole('button', { name: 'Mark all as read' }).click();
    await expect(alice.getByRole('link', { name: 'Notifications', exact: true })).toBeVisible();
    await expect(alice.getByRole('button', { name: /^Mark read:/ })).toHaveCount(0);
  });

  test('5. another customer joins the waitlist for the booked camera', async () => {
    await register(bob, 'Bob Waiting', `auto.${run}`);
    await bob.goto(`/equipment/${cameraSlug}`);
    await setPeriod(bob, P1);
    await bob.getByRole('button', { name: 'Check availability' }).click();
    await expect(bob.getByText('Fully booked for these dates')).toBeVisible();
    await bob.getByRole('button', { name: 'Notify me when available' }).click();
    await expect(bob.getByText(/Alert set. We’ll notify you/)).toBeVisible();
    await bob.goto('/account/waitlist');
    await expect(bob.getByTestId('waitlist-entry')).toHaveCount(1);
    await expect(bob.getByText('Waiting', { exact: true })).toBeVisible();
    const list = await (await bob.request.get(`${E2E_API_URL}/customer/waitlist`)).json();
    bobWaitlistId = list.items[0].id;
  });

  test('6. the reservation is cancelled, making the period available', async () => {
    await alice.goto(`/account/reservations/${aliceRef}`);
    await alice.getByRole('button', { name: 'Cancel reservation' }).click();
    await alice.getByRole('button', { name: 'Yes, cancel' }).click();
    await expect(alice.getByText(/This reservation was cancelled/)).toBeVisible();
  });

  test('7. the waiting customer receives a waitlist notification', async () => {
    await bob.goto('/account/notifications');
    await awaitNotification(bob, 'Equipment you waited for is available');
    await expect(bob.getByText(/not a reservation/)).toBeVisible();
    await bob.goto('/account/waitlist');
    await expect(bob.getByText('Available — reserve now')).toBeVisible();
  });

  test('8. the customer restores the selection and reserves it', async () => {
    await bob.getByRole('button', { name: 'Restore selection to rental' }).click();
    await expect(bob).toHaveURL(/\/rental$/);
    await expect(bob.getByTestId('total-payable')).toBeVisible(); // re-quoted
    await bob.getByRole('button', { name: 'Submit reservation request' }).click();
    await expect(bob.getByText('Reservation request received')).toBeVisible();
    const bobRef = (await bob.getByRole('heading', { level: 1 }).textContent()).trim();
    await bob.goto('/account/waitlist?status=all');
    await expect(bob.getByText('Reserved', { exact: true })).toBeVisible();
    await expect(bob.getByRole('link', { name: `Reservation ${bobRef}` })).toBeVisible();
  });

  test('9. an unavailable multi-item selection does not trigger a false notification', async () => {
    // Alice books both items for P2.
    const camRef = await reserve(alice, cameraSlug, P2);
    await reserve(alice, lightSlug, P2);
    // Bob wants camera + light together for P2.
    for (const slug of [cameraSlug, lightSlug]) {
      await bob.goto(`/equipment/${slug}`);
      await setPeriod(bob, P2);
      await bob.getByRole('button', { name: 'Add to rental' }).click();
    }
    await bob.goto('/rental');
    await expect(bob.getByText(/Not everything is available for these dates/)).toBeVisible();
    await bob.getByRole('button', { name: 'Notify me when available' }).click();
    await expect(bob.getByText(/Alert set. We’ll notify you/)).toBeVisible();

    // Only the camera is released; the light is still booked.
    await alice.goto(`/account/reservations/${camRef}`);
    await alice.getByRole('button', { name: 'Cancel reservation' }).click();
    await alice.getByRole('button', { name: 'Yes, cancel' }).click();
    await expect(alice.getByText(/This reservation was cancelled/)).toBeVisible();

    // Give the worker several cycles, then confirm nothing was announced.
    await bob.waitForTimeout(4000);
    await bob.goto('/account/waitlist');
    const entry = bob.getByTestId('waitlist-entry').filter({ hasText: 'Auto Light' });
    await expect(entry.getByText('Waiting', { exact: true })).toBeVisible();
    const notes = await (await bob.request.get(`${E2E_API_URL}/notifications?limit=50`)).json();
    expect(notes.items.filter((n) => n.type === 'waitlist_available')).toHaveLength(1); // only step 7's
  });

  test('10. vendor views captured notification jobs', async () => {
    await vendor.goto('/vendor/automation');
    await expect(
      vendor.getByTestId('provider-Email').getByText('Capture only — nothing is sent'),
    ).toBeVisible();
    await expect(vendor.getByTestId('job').first()).toBeVisible();
    await expect(vendor.getByText('Captured (not sent)').first()).toBeVisible();
    await vendor.getByRole('tab', { name: 'Captured messages' }).click();
    await expect(vendor.getByText(/No email or WhatsApp message left this computer/)).toBeVisible();
    await expect(vendor.getByTestId('captured').first()).toBeVisible();
    // Other suites capture messages in parallel, so look for ours across all pages.
    const subjects = [];
    for (let page = 1; page <= 50; page += 1) {
      const res = await vendor.request.get(
        `${E2E_API_URL}/vendor/automation/captured?page=${page}&limit=100`,
      );
      const body = await res.json();
      subjects.push(...body.items.map((m) => m.subject));
      if (page >= body.pagination.totalPages) break;
    }
    expect(subjects).toContain(`Reservation ${aliceRef} confirmed`);
    await vendor.goto('/vendor');
    await expect(vendor.getByRole('heading', { name: 'Automation' })).toBeVisible();
    await expect(vendor.getByText('Active waitlist')).toBeVisible();
  });

  test('11. customer changes notification preferences', async () => {
    await alice.goto('/account');
    const form = alice.getByRole('form', { name: 'Notification preferences' });
    const whatsapp = form.getByRole('switch', { name: /Send me WhatsApp messages/ });
    const reminders = form.getByRole('switch', { name: /^Reminders/ });
    await expect(whatsapp).not.toBeChecked();
    await form.getByLabel('Mobile number', { exact: true }).fill('0300 1234567');
    await whatsapp.press('Space');
    await expect(whatsapp).toBeChecked();
    await expect(reminders).toBeChecked();
    await reminders.press('Space');
    await expect(reminders).not.toBeChecked();
    await form.getByRole('button', { name: 'Save preferences' }).click();
    await expect(form.getByText('Notification preferences saved.')).toBeVisible();
    await alice.reload();
    await expect(alice.getByLabel('Mobile number', { exact: true })).toHaveValue('+923001234567');
    await expect(whatsapp).toBeChecked();
    await expect(reminders).not.toBeChecked();
    await expect(alice.getByText(/You agreed on/)).toBeVisible();
  });

  test('12. unauthorised notification and waitlist access is rejected', async () => {
    const aliceNotes = await (
      await alice.request.get(`${E2E_API_URL}/notifications?limit=50`)
    ).json();
    const aliceNote = aliceNotes.items[0].id;
    // Bob cannot read, mark or see Alice's notifications or Bob's own list leaking hers.
    expect((await apiPost(bob, `/notifications/${aliceNote}/read`, {})).status()).toBe(404);
    const bobNotes = await (await bob.request.get(`${E2E_API_URL}/notifications?limit=50`)).json();
    expect(bobNotes.items.map((n) => n.id)).not.toContain(aliceNote);
    // Alice cannot see or cancel Bob's waitlist entry.
    expect(
      (await alice.request.get(`${E2E_API_URL}/customer/waitlist/${bobWaitlistId}`)).status(),
    ).toBe(404);
    expect((await apiPost(alice, `/customer/waitlist/${bobWaitlistId}/cancel`, {})).status()).toBe(
      404,
    );
    // Customers cannot use the vendor automation area; anonymous users get nothing.
    expect((await alice.request.get(`${E2E_API_URL}/vendor/automation/jobs`)).status()).toBe(403);
    expect((await apiPost(alice, '/vendor/automation/waitlist/evaluate', {})).status()).toBe(403);
    const anonymous = await (await alice.context().browser().newContext()).newPage();
    expect((await anonymous.request.get(`${E2E_API_URL}/notifications`)).status()).toBe(401);
    expect((await anonymous.request.get(`${E2E_API_URL}/customer/waitlist`)).status()).toBe(401);
    // The n8n integration is not reachable with browser cookies.
    expect((await alice.request.get(`${E2E_API_URL}/integrations/n8n/health`)).status()).not.toBe(
      200,
    );
    await anonymous.goto('/account/notifications');
    await expect(anonymous).toHaveURL(/\/login$/);
    await anonymous.context().close();
    await vendor.goto(aliceUrl);
    await expect(vendor.getByText('Cancelled').first()).toBeVisible();
    expect(P3.start).toBeTruthy();
  });
});
