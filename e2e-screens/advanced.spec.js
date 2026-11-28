import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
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
 * Phase 9E advanced vendor screenshots: `SCREENS_LABEL=after-9e npm run design:screens`.
 * SYNTHETIC DEMO DATA in the throwaway e2e database: generated drawings as
 * evidence, test customers, the DETERMINISTIC MOCK AI (labelled "Mock … not
 * real AI" on screen) and capture-only notifications. Every state comes from
 * the real API, except three the isolated stack cannot produce without backend
 * changes — a disabled AI provider, a failed delivery job and an uncertain
 * delivery job. Those are rendered from intercepted, explicitly synthetic API
 * responses and their files are named "*-simulated".
 */
const LABEL = process.env.SCREENS_LABEL || 'current';
const OUT = path.join('design-review', 'screenshots', LABEL);
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const WIDTHS = [320, 390, 768, 1024, 1440];
const day = 24 * HOUR;

test.skip(LABEL !== 'after-9e', 'Advanced vendor screenshots: SCREENS_LABEL=after-9e');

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
    await page.waitForTimeout(150);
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

/** Full page from the top, desktop + mobile, then overflow at every width. */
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

/** Viewport at a section (deep in a page). */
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

/** Viewport only (an open dialog or drawer); `reopen` restores it after resizing. */
async function shootView(page, name, reopen) {
  for (const [label, size] of [
    ['desktop', DESKTOP],
    ['mobile', MOBILE],
  ]) {
    await page.setViewportSize(size);
    await settle(page);
    if (reopen) await reopen();
    await page.screenshot({ path: path.join(OUT, `${name}.${label}.png`) });
  }
}

const ok = async (res) => {
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
};

/** A synthetic "after" photo: the same drawing with a drawn scratch. */
async function scratched() {
  const base = await productImage('camera', '#e9e7e1');
  const mark = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><path d="M300 300 L520 360" stroke="#d9d9d9" stroke-width="10" stroke-linecap="round"/></svg>',
  );
  return sharp(base)
    .composite([{ input: mark }])
    .jpeg({ quality: 85 })
    .toBuffer();
}

test('Phase 9E advanced vendor screens (synthetic demo data)', async ({ browser }) => {
  test.setTimeout(900_000);
  await mkdir(OUT, { recursive: true });
  const tag = Date.now().toString(36).slice(-4);
  const vendor = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await vendorLogin(vendor);
  const { csrfToken } = await (await vendor.request.get(`${E2E_API_URL}/auth/csrf`)).json();
  const CODES = [`FX3-${tag}-1`, `FX3-${tag}-2`, `FX3-${tag}-3`];
  const cameraSlug = await createEquipment(vendor, {
    category: `Cinema cameras ${tag}`,
    name: 'Sony FX3 Cinema Line',
    codes: CODES,
    daily: 9000,
    deposit: 80000,
  });
  const gimbalSlug = await createEquipment(vendor, {
    category: `Stabilisers ${tag}`,
    name: 'DJI RS 4 Pro Gimbal',
    codes: [`RS4-${tag}-1`],
    daily: 3500,
    deposit: 20000,
  });
  const customer = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await register(customer, 'Ayesha Khan', 'screens-9e');
  const second = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  await register(second, 'Bilal Ahmed', 'screens-9e-b');

  const idOf = async (ref) =>
    (
      await ok(
        await vendor.request.get(`${E2E_API_URL}/vendor/reservations?status=all&search=${ref}`),
      )
    ).items[0].id;
  const detail = async (id) =>
    (await ok(await vendor.request.get(`${E2E_API_URL}/vendor/reservations/${id}`))).reservation;
  const upload = async (id, unit, stage, buffer) =>
    ok(
      await vendor.request.post(
        `${E2E_API_URL}/vendor/reservations/${id}/units/${unit}/evidence?stage=${stage}`,
        {
          headers: { 'X-CSRF-Token': csrfToken },
          multipart: { image: { name: `${stage}.jpg`, mimeType: 'image/jpeg', buffer } },
        },
      ),
    );

  // ---- a returned rental with checkout and return evidence ----------------------------
  const base = Date.now() + 8 * day;
  const ref = await reserve(customer, cameraSlug, {
    start: karachi(base),
    end: karachi(base + day),
  });
  const id = await idOf(ref);
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/confirm`, {}));
  await shiftPeriod(vendor, ref, 30, 300);
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/start`, {}));
  const unit = (await detail(id)).allocations[0].unit;
  await ok(
    await apiPost(vendor, `/vendor/reservations/${id}/units/${unit.id}/prepare`, {
      accessoriesVerified: [],
    }),
  );
  await upload(id, unit.id, 'checkout', await productImage('camera', '#e9e7e1'));
  await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/ready`, {}));
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${id}/checkout`,
      {
        units: [{ unit: unit.id, conditionGrade: 'good', notes: 'Clean body', accessories: [] }],
        customerAcknowledged: true,
        payment: { amount: 9000, method: 'cash' },
        deposit: { amount: 80000, method: 'cash' },
      },
      { 'Idempotency-Key': randomUUID() },
    ),
  ).catch(async () =>
    ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${id}/checkout`,
        {
          units: [{ unit: unit.id, conditionGrade: 'good', accessories: [] }],
          customerAcknowledged: true,
        },
        { 'Idempotency-Key': randomUUID() },
      ),
    ),
  );
  await upload(id, unit.id, 'return', await scratched());
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${id}/returns`,
      { units: [{ unit: unit.id, returnNotes: 'Returned in the case. Small mark on the top.' }] },
      { 'Idempotency-Key': randomUUID() },
    ),
  ).catch(async () =>
    ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${id}/returns`,
        { units: [{ unit: unit.id }] },
        { 'Idempotency-Key': randomUUID() },
      ),
    ),
  );

  // ---- AI inspection (mock provider) -------------------------------------------------
  await vendor.goto(`/vendor/reservations/${id}`);
  const unitRow = vendor.getByTestId(`unit-${unit.assetCode}`);
  await unitRow.getByRole('button', { name: 'AI inspection assist' }).click();
  const panel = vendor.getByRole('region', {
    name: `AI inspection assistance for ${unit.assetCode}`,
  });
  await expect(panel.getByRole('group', { name: 'Evidence comparison' })).toBeVisible();
  await shootAt(vendor, '01-ai-inspection-evidence-selection', panel);

  // Provider disabled (SIMULATED status response — the stack runs the mock provider).
  const disabled = {
    provider: 'disabled',
    model: null,
    state: 'disabled',
    detail: 'AI features are turned off (AI_PROVIDER=disabled).',
  };
  await vendor.route('**/api/v1/vendor/ai/vendor-status', (route) =>
    route.fulfill({
      json: {
        text: disabled,
        image: disabled,
        limits: {
          imagePerMinute: 3,
          imagePerDay: 20,
          textPerMinute: 6,
          textPerDay: 60,
          maxImages: 4,
          maxImageBytes: 1,
          maxPayloadBytes: 1,
        },
      },
    }),
  );
  await vendor.reload();
  await unitRow.getByRole('button', { name: 'AI inspection assist' }).click();
  await expect(panel.getByTestId('ai-provider-unavailable')).toBeVisible();
  await shootAt(vendor, '04-ai-provider-disabled-simulated', panel);
  await vendor.unroute('**/api/v1/vendor/ai/vendor-status');
  await vendor.reload();
  await unitRow.getByRole('button', { name: 'AI inspection assist' }).click();

  await panel.getByLabel(/will be sent to the external AI provider/).check();
  await panel.getByRole('button', { name: 'Analyse with AI' }).click();
  const findings = panel.getByRole('region', { name: 'AI inspection suggestions' });
  await expect(findings.getByTestId('ai-finding').first()).toBeVisible();
  await shootAt(vendor, '02-ai-inspection-findings', findings);
  const first = findings.getByTestId('ai-finding').first();
  await first.getByRole('button', { name: 'Edit' }).click();
  await first.getByLabel('Description').fill('Light mark on the top plate (verify under light).');
  await first.getByLabel('Vendor note').fill('Seen in the return photo; check physically.');
  await first.getByRole('button', { name: 'Save edit' }).click();
  await expect(first).toContainText('Edited — draft');
  await shootAt(vendor, '03-ai-findings-review', first);

  // The human workflow decides: fail the inspection (opens a maintenance record).
  await panel.getByRole('button', { name: /Use 1 accepted finding/ }).click();
  const inspect = vendor.getByRole('form', { name: `Inspect ${unit.assetCode}` });
  await inspect.getByLabel('Result').selectOption('fail');
  await inspect
    .getByLabel('Fault (opens a maintenance record)')
    .fill('Top plate mark; shutter check');
  await inspect.getByRole('button', { name: 'Record inspection' }).click();
  await expect(unitRow.getByText('Inspection: fail')).toBeVisible();

  // ---- maintenance ---------------------------------------------------------------------
  await vendor.goto('/vendor/maintenance?status=all');
  await shoot(vendor, '05-maintenance-list');
  const openRecord = async () => {
    if (!(await vendor.getByRole('dialog').count())) {
      await vendor.getByRole('button', { name: `Manage ${unit.assetCode}` }).click();
    }
    await expect(
      vendor.getByRole('dialog', { name: `Maintenance · ${unit.assetCode}` }),
    ).toBeVisible();
  };
  await openRecord();
  const record = vendor.getByRole('dialog', { name: `Maintenance · ${unit.assetCode}` });
  await record.getByLabel('Work note', { exact: true }).fill('Sent to the service desk.');
  await record.getByRole('button', { name: 'Add note' }).click();
  await record.getByRole('button', { name: 'Start work' }).click();
  await record.getByRole('button', { name: 'Complete…' }).click();
  await shootView(vendor, '06-maintenance-record-detail', openRecord);
  await vendor.keyboard.press('Escape');

  await vendor.goto('/vendor/maintenance?tab=health');
  await shoot(vendor, '07-equipment-health');
  const healthRow = vendor.getByTestId(`health-${unit.assetCode}`);
  await healthRow.getByRole('button', { name: 'Indicators' }).click();
  const health = vendor.getByRole('dialog', { name: `Equipment health · ${unit.assetCode}` });
  await health.getByRole('button', { name: 'Explain with AI' }).click();
  await expect(health.getByLabel('AI maintenance interpretation')).toBeVisible();
  await health.getByLabel('AI maintenance interpretation').scrollIntoViewIfNeeded();
  await shootView(vendor, '08-ai-maintenance-interpretation', async () => {
    if (!(await vendor.getByRole('dialog').count())) {
      await healthRow.getByRole('button', { name: 'Indicators' }).click();
    }
    await health.getByLabel('AI maintenance interpretation').scrollIntoViewIfNeeded();
  });
  await vendor.keyboard.press('Escape');

  // ---- waitlist + missed pickup + more activity ---------------------------------------
  const gStart = Date.now() + 12 * day;
  await reserve(customer, gimbalSlug, { start: karachi(gStart), end: karachi(gStart + day) });
  await ok(
    await apiPost(second, '/customer/waitlist', {
      startAt: new Date(gStart).toISOString(),
      endAt: new Date(gStart + day).toISOString(),
      items: [{ equipment: gimbalSlug, quantity: 1 }],
      packages: [],
    }),
  );
  const missedRef = await reserve(second, cameraSlug, {
    start: karachi(Date.now() + 20 * day),
    end: karachi(Date.now() + 21 * day),
  });
  await ok(await apiPost(vendor, `/vendor/reservations/${await idOf(missedRef)}/confirm`, {}));
  await shiftPeriod(vendor, missedRef, -150, 600);
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${id}/ledger`,
      { type: 'rental_payment', amount: 4000, method: 'cash' },
      { 'Idempotency-Key': randomUUID() },
    ),
  );

  // ---- analytics -------------------------------------------------------------------------
  await vendor.goto('/vendor/analytics?preset=7d');
  await shoot(vendor, '09-analytics-overview');
  for (const [tab, name] of [
    ['financial', '10-financial-analytics'],
    ['rentals', '11-rental-activity'],
    ['utilization', '12-utilization'],
    ['demand', '13-demand-and-customers'],
  ]) {
    await vendor.goto(`/vendor/analytics?tab=${tab}&preset=7d`);
    await shoot(vendor, name);
  }
  await vendor.goto('/vendor/analytics?tab=maintenance&preset=7d');
  await shoot(vendor, '13b-maintenance-indicators');
  const today = new Date();
  const iso = (d) => d.toISOString().slice(0, 10);
  await vendor.goto(
    `/vendor/analytics?tab=overview&preset=custom&from=${iso(new Date(today - 13 * day))}&to=${iso(today)}`,
  );
  await shootAt(
    vendor,
    '14-custom-date-range',
    vendor.getByRole('region', { name: 'Period selection' }),
  );
  await vendor.goto('/vendor/analytics?preset=custom&from=2025-01-01&to=2025-01-07');
  await shoot(vendor, '15-empty-analytics');

  await vendor.goto('/vendor/analytics?preset=7d');
  await vendor.getByRole('button', { name: 'Generate insights for this period' }).click();
  const insights = vendor.getByLabel('Latest insights');
  await expect(insights).toContainText('Mock test insights — not real AI');
  await shootAt(
    vendor,
    '16-ai-business-insights',
    vendor.getByRole('heading', { name: 'AI insights' }),
  );
  await vendor.getByRole('button', { name: 'How much remains outstanding?' }).click();
  await vendor.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(vendor.getByLabel('Analytics answer')).toBeVisible();
  await shootAt(
    vendor,
    '17-analytics-question-answer',
    vendor.getByRole('heading', { name: 'Questions' }),
  );
  // A later ledger entry makes the saved insight a historical snapshot; view it under 30 days.
  await ok(
    await apiPost(
      vendor,
      `/vendor/reservations/${id}/ledger`,
      { type: 'rental_payment', amount: 500, method: 'cash' },
      { 'Idempotency-Key': randomUUID() },
    ),
  );
  await vendor.goto('/vendor/analytics?preset=30d');
  await expect(vendor.getByText('Historical snapshot — data has changed since')).toBeVisible();
  await shootAt(
    vendor,
    '18-historical-insight',
    vendor.getByRole('heading', { name: 'AI insights' }),
  );

  // ---- settings, AI usage ------------------------------------------------------------------
  await vendor.goto('/vendor/settings');
  await shoot(vendor, '31-vendor-settings');
  await shootAt(
    vendor,
    '19-ai-usage-provider-status',
    vendor.getByRole('heading', { name: 'AI providers and usage' }),
  );

  // ---- automation ------------------------------------------------------------------------
  await expect(async () => {
    const r = await ok(await vendor.request.get(`${E2E_API_URL}/vendor/automation/missed-pickups`));
    expect(r.items.length).toBeGreaterThan(0);
  }).toPass({ timeout: 90_000 });
  await vendor.goto('/vendor/automation');
  await shoot(vendor, '20-automation-overview');
  await shootAt(
    vendor,
    '21-delivery-job-list',
    vendor.getByRole('tablist', { name: 'Automation sections' }),
  );
  await vendor.goto('/vendor/automation?tab=captured');
  await shootAt(vendor, '24-captured-message', vendor.getByTestId('captured').first());
  await vendor.goto('/vendor/automation?tab=reminders');
  await shoot(vendor, '25-reminder-configuration');
  await vendor.goto('/vendor/automation?tab=waitlist&status=all');
  await shoot(vendor, '26-vendor-waitlist');
  await vendor.goto('/vendor/automation?tab=missed');
  await shoot(vendor, '27-missed-pickups');

  // Failed and uncertain jobs (SIMULATED list response — the capture provider never fails).
  const simulated = (over) => ({
    id: over.id,
    template: 'reservation_confirmed',
    channel: 'email',
    owner: 'express',
    recipient: { id: 'c1', name: 'Simulated Customer', address: 's•••@example.test' },
    reservation: id,
    reference: ref,
    provider: 'resend',
    mechanism: 'express',
    environment: 'live',
    providerMessageId: null,
    attemptCount: 1,
    maxAttempts: 6,
    nextAttemptAt: null,
    deliveredAt: null,
    suppressedReason: null,
    manualRetries: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    canRetry: true,
    ...over,
  });
  await vendor.route('**/api/v1/vendor/automation/jobs?*', (route) =>
    route.fulfill({
      json: {
        items: [
          simulated({
            id: 'sim-failed',
            status: 'failed',
            deliveryLabel: 'live',
            lastError: {
              code: 'validation_error',
              message: 'SIMULATED: invalid `to` address',
              retryable: false,
            },
            attempts: [
              {
                number: 1,
                owner: 'express',
                startedAt: new Date().toISOString(),
                outcome: 'permanent',
                provider: 'resend',
                environment: 'live',
                errorCode: 'validation_error',
              },
            ],
          }),
          simulated({
            id: 'sim-uncertain',
            status: 'uncertain',
            channel: 'whatsapp',
            provider: 'waha',
            deliveryLabel: 'uncertain',
            mechanism: 'n8n',
            retryRequiresConfirmation: true,
            recipient: { id: 'c1', name: 'Simulated Customer', address: '+92•••••••567' },
            lastError: { code: 'TIMEOUT', message: 'SIMULATED: no response', retryable: false },
            attempts: [
              {
                number: 1,
                owner: 'n8n',
                startedAt: new Date().toISOString(),
                outcome: null,
                provider: 'waha',
              },
            ],
          }),
        ],
        pagination: { page: 1, limit: 20, total: 2, totalPages: 1 },
      },
    }),
  );
  await vendor.goto('/vendor/automation?tab=delivery&status=attention');
  const failedRow = vendor.getByTestId('job').first();
  const openFailed = async () => {
    if (!(await vendor.getByRole('dialog').count())) {
      await failedRow.getByRole('button', { name: 'Details' }).click();
    }
  };
  await openFailed();
  await shootView(vendor, '22-failed-job-detail-simulated', openFailed);
  await vendor.keyboard.press('Escape');
  const openRetry = async () => {
    if (!(await vendor.getByRole('dialog').count())) {
      await vendor.getByTestId('job').nth(1).getByRole('button', { name: 'Retry' }).click();
    }
  };
  await openRetry();
  await expect(vendor.getByRole('dialog', { name: 'Confirm resend' })).toBeVisible();
  await shootView(vendor, '23-uncertain-retry-confirmation-simulated', openRetry);
  await vendor.keyboard.press('Escape'); // cancelled — nothing is retried
  await vendor.unroute('**/api/v1/vendor/automation/jobs?*');

  // ---- support, notifications, profile ----------------------------------------------------
  const issue = await ok(
    await apiPost(customer, '/customer/support/issues', {
      category: 'damage',
      description:
        'The camera was returned in its case. I was told there is a mark on the top plate — I do not think it was there when I collected it. Can you check the checkout photos?',
      aiSummary:
        'Customer asks the shop to compare checkout photos with the reported mark on the top plate.',
      reservation: ref,
    }),
  );
  await vendor.goto('/vendor/support');
  await shoot(vendor, '28-support-list');
  await vendor.goto(`/vendor/support/${issue.issue.reference}`);
  await vendor
    .getByLabel('Reply to the customer')
    .fill('We are comparing the checkout and return photos and will inspect the camera today.');
  await vendor.getByRole('button', { name: 'Send reply' }).click();
  await expect(vendor.getByText(/comparing the checkout and return photos/)).toBeVisible();
  await shoot(vendor, '29-support-detail');
  await vendor.goto('/vendor/notifications');
  await shoot(vendor, '30-vendor-notifications');
  await vendor.goto('/vendor/account');
  await shoot(vendor, '32-vendor-profile');

  await writeFile(path.join(OUT, 'overflow-9e.json'), `${JSON.stringify(overflow, null, 2)}\n`);
});
