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
 * Phase 9C customer account + AI screenshots: `SCREENS_LABEL=after-9c npm run design:screens`.
 * SYNTHETIC DEMO DATA in the throwaway e2e database. AI answers come from the
 * deterministic MOCK assistant (labelled as test output in the UI) — not live AI.
 */
const LABEL = process.env.SCREENS_LABEL || 'current';
const OUT = path.join('design-review', 'screenshots', LABEL);
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const WIDTHS = [320, 390, 768, 1024, 1440];

test.skip(LABEL !== 'after-9c', 'Account screenshots: SCREENS_LABEL=after-9c');

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByRole('status').filter({ hasText: /^Loading/ })).toHaveCount(0, {
    timeout: 15_000,
  });
}

const overflow = {};
async function measure(page, name) {
  const size = page.viewportSize();
  overflow[name] = {};
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(120);
    const result = await page.evaluate(() => {
      const width = window.innerWidth;
      const scroll = document.documentElement.scrollWidth;
      // Name the widest offenders, so an overflow is diagnosable from the JSON.
      const culprits =
        scroll > width
          ? [...document.querySelectorAll('body *')]
              .filter((e) => e.getBoundingClientRect().right > width + 0.5)
              .filter((e) => !e.parentElement?.closest('[class*=overflow-x-auto]'))
              .slice(-3)
              .map((e) => `${e.tagName}.${String(e.className).slice(0, 80)}`)
          : [];
      return { scroll, culprits };
    });
    overflow[name][width] = result.culprits.length ? result : result.scroll;
  }
  await page.setViewportSize(size);
}
async function shoot(page, name, { mobile = true } = {}) {
  await page.setViewportSize(DESKTOP);
  await settle(page);
  // Full-page captures start at the top (sticky header/sidebars otherwise repeat mid-page).
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: path.join(OUT, `${name}.desktop.png`), fullPage: true });
  if (mobile) {
    await page.setViewportSize(MOBILE);
    await settle(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: path.join(OUT, `${name}.mobile.png`), fullPage: true });
  }
  await measure(page, name);
  await page.setViewportSize(DESKTOP);
}
/** AI screens: the viewport at the latest answer (the composer is sticky, so a
 * full-page capture would paint it mid-conversation). Overflow is still measured. */
async function shootChat(page, name) {
  for (const [label, size] of [
    ['desktop', DESKTOP],
    ['mobile', MOBILE],
  ]) {
    await page.setViewportSize(size);
    await settle(page);
    // Top of the latest assistant answer, just below the sticky header.
    // (No answer — e.g. a provider failure — shows the end of the conversation.)
    const answers = page
      .getByRole('list', { name: 'Messages' })
      .locator('> li')
      .filter({ hasText: 'RentFlow assistant' });
    if (await answers.count()) {
      await answers.last().evaluate((el) => {
        el.scrollIntoView({ block: 'start' });
        window.scrollBy(0, -96);
      });
    } else {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    }
    await page.screenshot({ path: path.join(OUT, name + '.' + label + '.png') });
  }
  await measure(page, name);
  await page.setViewportSize(DESKTOP);
}
const ok = async (res) => {
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
};

test('Phase 9C customer account and AI screens (synthetic demo data, mock AI)', async ({
  browser,
}) => {
  test.setTimeout(420_000);
  const tag = Date.now().toString(36).slice(-4);
  const vendor = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await vendorLogin(vendor);

  // Two cameras in one category (for a comparison) and a light, with drawings.
  const category = `Cinema cameras ${tag}`;
  const cameraSlug = await createEquipment(vendor, {
    category,
    name: 'Sony FX3 Cinema Line',
    codes: [`FX3-${tag}-1`, `FX3-${tag}-2`],
    daily: 9000,
    deposit: 80000,
  });
  await vendor.goto('/vendor/inventory/new');
  await vendor.getByLabel('Name', { exact: true }).fill('Canon EOS R5 C');
  await vendor.getByLabel('Category').selectOption({ label: category });
  await vendor.getByLabel('Daily rate (PKR)').fill('11000');
  await vendor.getByLabel('Security deposit (PKR)').fill('100000');
  await vendor.getByRole('button', { name: 'Create equipment' }).click();
  await vendor.getByRole('link', { name: 'Add unit' }).click();
  await vendor.getByLabel('Asset code').fill(`R5C-${tag}`);
  await vendor.getByRole('button', { name: 'Add unit' }).click();
  await createEquipment(vendor, {
    category: `Lighting ${tag}`,
    name: 'Aputure LS 600d Pro',
    codes: [`LS6-${tag}`],
    daily: 6000,
    deposit: 40000,
  });
  const { csrfToken } = await (await vendor.request.get(`${E2E_API_URL}/auth/csrf`)).json();
  for (const [name, shape, tone] of [
    ['Sony FX3 Cinema Line', 'camera', '#e9e7e1'],
    ['Canon EOS R5 C', 'camera', '#e4e6e8'],
    ['Aputure LS 600d Pro', 'light', '#efece4'],
  ]) {
    const found = await (
      await vendor.request.get(`${E2E_API_URL}/vendor/equipment?search=${encodeURIComponent(name)}`)
    ).json();
    const item = found.items.find((x) => x.name === name);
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

  // Signed-out screens.
  const visitor = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await visitor.goto('/login');
  await shoot(visitor, '01-sign-in');
  await visitor.goto('/register');
  await shoot(visitor, '02-registration');

  const page = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await register(page, 'Ayesha Khan', 'screens-9c');
  await shoot(page, '03-profile');

  // Reservations in several states.
  const day = 24 * HOUR;
  const base = Date.now() + 5 * day;
  const pending = await reserve(page, cameraSlug, {
    start: karachi(base),
    end: karachi(base + day),
  });
  const active = await reserve(page, cameraSlug, {
    start: karachi(base + 3 * day),
    end: karachi(base + 4 * day),
  });
  const done = await reserve(page, cameraSlug, {
    start: karachi(base + 6 * day),
    end: karachi(base + 7 * day),
  });
  const idOf = async (ref) =>
    (
      await ok(
        await vendor.request.get(`${E2E_API_URL}/vendor/reservations?status=all&search=${ref}`),
      )
    ).items[0].id;
  const checkOut = async (ref, startMin, endMin, payment) => {
    const id = await idOf(ref);
    await ok(await apiPost(vendor, `/vendor/reservations/${id}/confirm`, {}));
    await shiftPeriod(vendor, ref, startMin, endMin);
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
          deposit: { amount: 80000, method: 'cash' },
          ...(payment && { payment: { amount: payment, method: 'cash' } }),
        },
        { 'Idempotency-Key': randomUUID() },
      ),
    );
    return { id, units: r.allocations.map((a) => a.unit.id) };
  };

  await page.goto('/account/reservations');
  await shoot(page, '04-reservation-history');
  await page.goto(`/account/reservations/${pending}`);
  await shoot(page, '05-pending-reservation');

  // The completed rental goes first: the backend refuses to hand out a unit
  // that is still with another customer.
  const closed = await checkOut(done, -300, 60, 9000);
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${closed.id}/returns`,
      { units: closed.units.map((unit) => ({ unit, returnedAccessories: [] })) },
      { 'Idempotency-Key': randomUUID() },
    ),
  );
  for (const unit of closed.units) {
    await ok(
      await apiPost(vendor, `/vendor/reservations/${closed.id}/units/${unit}/inspection`, {
        result: 'pass',
        conditionGrade: 'good',
        checklist: [{ item: 'Sensor clean', passed: true }],
      }),
    );
  }
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${closed.id}/ledger`,
      { type: 'deposit_refund', amount: 80000, method: 'bank_transfer' },
      { 'Idempotency-Key': randomUUID() },
    ),
  );
  await ok(
    await apiPost(vendor, `/vendor/reservations/${closed.id}/complete`, {
      note: 'Returned clean.',
    }),
  );
  await page.goto(`/account/reservations/${done}`);
  await page.locator('#charges').scrollIntoViewIfNeeded();
  await shoot(page, '08-completed-rental-finance');

  await checkOut(active, -60, 300, 9000);
  await page.goto(`/account/reservations/${active}`);
  await shoot(page, '06-active-rental');
  await page.getByLabel('New return time (PKT)').fill(karachi(Date.now() + 29 * HOUR));
  await page.getByRole('button', { name: 'Check price' }).click();
  await expect(page.getByTestId('extension-quote')).toBeVisible();
  await page.getByTestId('extension-quote').scrollIntoViewIfNeeded();
  await shoot(page, '09-extension-quotation');

  await shiftPeriod(vendor, active, -400, -100);
  await page.goto(`/account/reservations/${active}`);
  await expect(page.getByText(/minutes late/)).toBeVisible();
  await shoot(page, '07-overdue-rental');

  await expect(async () => {
    await page.goto('/account/notifications');
    await expect(page.getByTestId('notification').first()).toBeVisible({ timeout: 1500 });
  }).toPass({ timeout: 20_000 });
  await shoot(page, '10-notifications');

  // Waitlist: the remaining camera units are booked for these dates by the reservations above.
  await page.goto(`/equipment/${cameraSlug}`);
  await page.getByLabel('Pickup').fill(karachi(base));
  await page.getByLabel('Return').fill(karachi(base + day));
  await page.getByLabel('Quantity').selectOption('2');
  await page.getByRole('button', { name: 'Check availability' }).click();
  await page.getByRole('button', { name: 'Join waitlist' }).click();
  await expect(page.getByText(/You’re on the waitlist/)).toBeVisible();
  await page.goto('/account/waitlist');
  await shoot(page, '11-waitlist');

  await page.goto('/account/support');
  const form = page.getByRole('form', { name: 'New support request' });
  await form.getByLabel('Category').selectOption('deposit');
  await form.getByLabel(/Reservation reference/).fill(done);
  await form
    .getByLabel('What happened?')
    .fill('When will my deposit be returned to my bank account?');
  await form.getByRole('button', { name: 'Send to the shop' }).click();
  await expect(page.getByText(/^Request SUP-/)).toBeVisible();
  await shoot(page, '12-support-list');
  await page.getByRole('link', { name: /^SUP-/ }).first().click();
  await shoot(page, '13-support-detail');

  // AI workspace (deterministic mock assistant).
  const send = async (text) => {
    await page.getByLabel('Message the assistant').fill(text);
    await page.getByRole('button', { name: 'Send' }).click();
    // The answer is in when the "checking" line is gone and Send is no longer busy.
    await expect(page.getByText('The assistant is checking the catalogue…')).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(page.getByRole('button', { name: 'Send' })).not.toHaveAttribute(
      'aria-busy',
      'true',
    );
  };
  await page.goto('/assistant');
  await shoot(page, '14-ai-empty-state');
  await send('Help me choose a camera for a wedding. My budget is about 12000 per day.');
  await shootChat(page, '15-ai-recommendations');
  await page.getByRole('button', { name: 'New conversation' }).first().click();
  await page
    .getByRole('list', { name: 'Starting points' })
    .getByRole('button', { name: /Build a rental package/ })
    .click();
  await send(await page.getByLabel('Message the assistant').inputValue());
  await shootChat(page, '16-ai-bundle');

  await page.goto(`/equipment/${cameraSlug}`);
  await page.getByLabel('Compare with').selectOption({ label: 'Canon EOS R5 C' });
  await page.getByRole('link', { name: 'Compare', exact: true }).click();
  await send(await page.getByLabel('Message the assistant').inputValue());
  await shootChat(page, '17-ai-comparison');

  await page.getByRole('button', { name: 'New conversation' }).first().click();
  await send('I have a problem: my deposit was not explained to me.');
  await page.getByRole('button', { name: 'Review support request' }).click();
  await shootChat(page, '18-ai-support-escalation');

  await page.getByRole('button', { name: 'New conversation' }).first().click();
  await page.getByLabel('Message the assistant').fill(`Hello e2e-provider-outage-${tag}`);
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(
    page.getByText('The AI service is unavailable right now. Please try again later.'),
  ).toBeVisible({ timeout: 20_000 });
  await shootChat(page, '19-ai-provider-unavailable');

  await page.setViewportSize(MOBILE);
  await page.getByRole('button', { name: 'Conversations' }).click();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, '20-ai-conversation-drawer.mobile.png') });

  await mkdir(OUT, { recursive: true });
  await writeFile(path.join(OUT, 'overflow-9c.json'), `${JSON.stringify(overflow, null, 2)}\n`);
  for (const [name, widths] of Object.entries(overflow)) {
    for (const [width, scroll] of Object.entries(widths)) {
      const value = typeof scroll === 'number' ? scroll : scroll.scroll;
      expect(value, `${name} at ${width}px: ${JSON.stringify(scroll)}`).toBeLessThanOrEqual(
        Number(width),
      );
    }
  }
});
