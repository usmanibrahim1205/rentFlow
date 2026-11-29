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
 * Phase 10C AI evaluation screenshots: `SCREENS_LABEL=phase-10c npm run design:screens`.
 *
 * Every image here is a MOCK output: the isolated e2e stack runs the deterministic
 * mock assistant and mock vendor AI (the UI labels them "test assistant / mock — not
 * real AI"), with synthetic users, a synthetic catalogue and drawn inspection images.
 * They verify how the existing AI interfaces DISPLAY each capability's structured
 * output (verified facts, quotes, budgets, comparisons, Urdu text, limitations, errors).
 * They are not evidence of live model quality: live Gemini results are recorded as
 * transcripts in docs/ai-evaluation/results/live-*.json. File names end in ".mock".
 */
const LABEL = process.env.SCREENS_LABEL || 'current';
const OUT = path.join('design-review', 'screenshots', LABEL);
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const day = 24 * HOUR;
const shots = [];

test.skip(LABEL !== 'phase-10c', 'Phase 10C AI screenshots: SCREENS_LABEL=phase-10c');

async function settle(page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => document.fonts.ready);
}

/** Top of the latest assistant answer (desktop + mobile viewport). */
async function shootChat(page, name, capability) {
  console.log('[10c] shot', name);
  for (const [label, size] of [
    ['desktop', DESKTOP],
    ['mobile', MOBILE],
  ]) {
    await page.setViewportSize(size);
    await settle(page);
    // Top of the latest assistant answer (as in the Phase 9C screenshots); with no answer
    // (a provider failure) the end of the conversation.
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
    await page.screenshot({ path: path.join(OUT, `${name}.mock.${label}.png`) });
  }
  await page.setViewportSize(DESKTOP);
  shots.push({ file: `${name}.mock.{desktop,mobile}.png`, capability, source: 'mock' });
}

async function shootAt(page, name, locator, capability) {
  console.log('[10c] shot', name);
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
    await page.screenshot({ path: path.join(OUT, `${name}.mock.${label}.png`) });
  }
  await page.setViewportSize(DESKTOP);
  shots.push({ file: `${name}.mock.{desktop,mobile}.png`, capability, source: 'mock' });
}

const ok = async (res) => {
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
};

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

test('Phase 10C AI evaluation screens (mock outputs, synthetic data)', async ({ browser }) => {
  test.setTimeout(600_000);
  await mkdir(OUT, { recursive: true });
  const tag = Date.now().toString(36).slice(-4);
  const vendor = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  console.log('[10c] start');
  await vendorLogin(vendor);
  console.log('[10c] vendor signed in');
  const { csrfToken } = await (await vendor.request.get(`${E2E_API_URL}/auth/csrf`)).json();
  const cameraSlug = await createEquipment(vendor, {
    category: `Cameras ${tag}`,
    name: 'Sony A7 IV Mirrorless Camera',
    codes: [`A7-${tag}-1`, `A7-${tag}-2`],
    daily: 6500,
    deposit: 50000,
  });
  // Same category as the A7 IV: the equipment page offers "Compare with" for that category only.
  const categories = await ok(await vendor.request.get(`${E2E_API_URL}/vendor/categories`));
  const cameraCategory = categories.items.find((c) => c.name === `Cameras ${tag}`);
  const { equipment: r50 } = await ok(
    await apiPost(vendor, '/vendor/equipment', {
      name: 'Canon EOS R50 Camera',
      category: cameraCategory.id,
      brand: 'Canon',
      model: 'R50',
      description: 'Compact beginner-friendly APS-C mirrorless camera.',
      specifications: [{ key: 'Sensor', value: '24 MP APS-C' }],
      includedAccessories: ['Battery'],
      pricing: { dailyRate: 3000, hourlyRate: null, securityDeposit: 20000 },
    }),
  );
  await ok(
    await apiPost(vendor, `/vendor/equipment/${r50.id}/units`, { assetCode: `R50-${tag}-1` }),
  );
  await createEquipment(vendor, {
    category: `Audio ${tag}`,
    name: 'Rode Wireless Microphone Kit',
    codes: [`WG-${tag}-1`],
    daily: 2000,
    deposit: 10000,
  });
  await createEquipment(vendor, {
    category: `Lighting ${tag}`,
    name: 'Godox LED Light Panel',
    codes: [`LED-${tag}-1`],
    daily: 1800,
    deposit: 9000,
  });
  await createEquipment(vendor, {
    category: `Support ${tag}`,
    name: 'Manfrotto Video Tripod',
    codes: [`TRI-${tag}-1`],
    daily: 1200,
    deposit: 8000,
  });
  await createEquipment(vendor, {
    category: `Storage ${tag}`,
    name: 'SanDisk SD Memory Card',
    codes: [`SD-${tag}-1`],
    daily: 300,
    deposit: 1000,
  });

  const customer = await (await browser.newContext({ viewport: DESKTOP })).newPage();
  console.log('[10c] catalogue created');
  await register(customer, 'Ayesha Synthetic', 'screens-10c');
  console.log('[10c] customer registered');
  const send = async (text) => {
    await customer.getByLabel('Message the assistant').fill(text);
    await customer.getByRole('button', { name: 'Send' }).click();
    await expect(customer.getByText('The assistant is checking the catalogue…')).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(customer.getByRole('button', { name: 'Send' })).not.toHaveAttribute(
      'aria-busy',
      'true',
    );
  };
  const fresh = async () => {
    await customer.goto('/assistant');
    await customer.getByRole('button', { name: 'New conversation' }).first().click();
  };

  // 1. Concierge (English), 2. Roman Urdu, 3. Urdu script.
  await customer.goto('/assistant');
  await send('Help me choose a camera for wedding photography.');
  await shootChat(customer, '01-concierge-recommendations-en', 'concierge');
  await fresh();
  await send('Mujhe wedding ke liye camera chahiye, kya options hain?');
  await shootChat(customer, '02-concierge-roman-urdu', 'concierge (Roman Urdu)');
  await fresh();
  // The keyword search cannot match an Urdu-only query against an English catalogue
  // (the mock then answers "no suitable equipment" in Urdu — a documented limitation);
  // the catalogue term "camera" is kept as customers often write it.
  await send('مجھے شادی کی فوٹوگرافی کے لیے camera چاہیے');
  await expect(customer.getByText(/کیٹلاگ میں سے/)).toBeVisible();
  await shootChat(customer, '03-concierge-urdu-script', 'concierge (Urdu script)');

  // 4. Budget exceeded (preliminary, combined per-day estimate).
  await fresh();
  await send(
    'Build an interview recording package with a camera, microphone and light. Budget Rs 3,000 per day.',
  );
  await shootChat(customer, '04-package-budget-exceeded', 'package builder');

  // 5. Verified package totals + 6. missing essentials: from the rental cart with dates.
  const start = Date.now() + 9 * day;
  await customer.goto(`/equipment/${cameraSlug}`);
  await customer.getByLabel('Pickup').fill(karachi(start));
  await customer.getByLabel('Return').fill(karachi(start + day));
  await customer.getByRole('button', { name: 'Check availability' }).click();
  await customer.getByRole('button', { name: 'Add to rental' }).click();
  await customer.getByRole('link', { name: /Review rental/ }).click();
  await customer.getByRole('link', { name: 'Check missing essentials' }).click();
  await send(await customer.getByLabel('Message the assistant').inputValue());
  await shootChat(customer, '05-missing-essentials', 'missing essentials');
  await customer.goto('/assistant');
  await customer
    .getByRole('list', { name: 'Starting points' })
    .getByRole('button', { name: /Build a rental package/ })
    .click();
  await send(await customer.getByLabel('Message the assistant').inputValue());
  await shootChat(customer, '06-package-bundle', 'package builder');

  // 7. Comparison, 8. alternatives (from the equipment page).
  await customer.goto(`/equipment/${cameraSlug}`);
  await customer.getByLabel('Compare with').selectOption({ label: 'Canon EOS R50 Camera' });
  await customer.getByRole('link', { name: 'Compare', exact: true }).click();
  await send(await customer.getByLabel('Message the assistant').inputValue());
  await shootChat(customer, '07-comparison-table', 'contextual comparison');
  await customer.goto(`/equipment/${cameraSlug}`);
  await customer.getByRole('link', { name: 'Find alternatives' }).click();
  await send(await customer.getByLabel('Message the assistant').inputValue());
  await shootChat(customer, '08-alternatives', 'alternatives and replacements');

  // 9. Rental support for the customer's own reservation, 10. escalation, 11. provider failure.
  const ref = await reserve(customer, cameraSlug, {
    start: karachi(Date.now() + 15 * day),
    end: karachi(Date.now() + 16 * day),
  });
  await fresh();
  await send(`What is the status of ${ref} and how much deposit do I need?`);
  await shootChat(customer, '09-rental-support', 'rental support');
  await fresh();
  await send(`I have a problem: the deposit for ${ref} was not explained to me.`);
  await customer.getByRole('button', { name: 'Review support request' }).click();
  await shootChat(customer, '10-support-escalation-review', 'rental support (escalation)');
  await fresh();
  await customer.getByLabel('Message the assistant').fill(`Hello e2e-provider-outage-${tag}`);
  await customer.getByRole('button', { name: 'Send' }).click();
  await expect(
    customer.getByText('The AI service is unavailable right now. Please try again later.'),
  ).toBeVisible({ timeout: 20_000 });
  await shootChat(customer, '11-provider-failure', 'provider failure');

  // ---- vendor: inspection (with and without a checkout photo) ------------------------------
  const idOf = async (reference) =>
    (
      await ok(
        await vendor.request.get(
          `${E2E_API_URL}/vendor/reservations?status=all&search=${reference}`,
        ),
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
  // Each inspection uses its own synthetic camera: a returned unit is "awaiting inspection"
  // and correctly cannot be handed out again until it is inspected.
  let bodies = 0;
  const inspectionBody = async () => {
    bodies += 1;
    const { equipment } = await ok(
      await apiPost(vendor, '/vendor/equipment', {
        name: `Inspection Body ${bodies}`,
        category: cameraCategory.id,
        brand: 'Generic',
        model: `IB-${bodies}`,
        description: 'Synthetic inspection test body.',
        specifications: [],
        includedAccessories: [],
        pricing: { dailyRate: 4000, hourlyRate: null, securityDeposit: 30000 },
      }),
    );
    await ok(
      await apiPost(vendor, `/vendor/equipment/${equipment.id}/units`, {
        assetCode: `IB-${tag}-${bodies}`,
      }),
    );
    return equipment.slug;
  };
  const returned = async ({ withBefore, offsetDays }) => {
    const base = Date.now() + offsetDays * day;
    const reference = await reserve(customer, await inspectionBody(), {
      start: karachi(base),
      end: karachi(base + day),
    });
    const id = await idOf(reference);
    await ok(await apiPost(vendor, `/vendor/reservations/${id}/confirm`, {}));
    await shiftPeriod(vendor, reference, 30, 300);
    await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/start`, {}));
    const unit = (await detail(id)).allocations[0].unit;
    await ok(
      await apiPost(vendor, `/vendor/reservations/${id}/units/${unit.id}/prepare`, {
        accessoriesVerified: [],
      }),
    );
    if (withBefore) await upload(id, unit.id, 'checkout', await productImage('camera', '#e9e7e1'));
    await ok(await apiPost(vendor, `/vendor/reservations/${id}/preparation/ready`, {}));
    await ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${id}/checkout`,
        {
          units: [{ unit: unit.id, conditionGrade: 'good', accessories: [] }],
          customerAcknowledged: true,
        },
        { 'Idempotency-Key': randomUUID() },
      ),
    );
    await upload(id, unit.id, 'return', await scratched());
    await ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${id}/returns`,
        { units: [{ unit: unit.id }] },
        { 'Idempotency-Key': randomUUID() },
      ),
    );
    return { id, unit };
  };
  const analyse = async ({ id, unit }) => {
    await vendor.goto(`/vendor/reservations/${id}`);
    const row = vendor.getByTestId(`unit-${unit.assetCode}`);
    await row.getByRole('button', { name: 'AI inspection assist' }).click();
    const panel = vendor.getByRole('region', {
      name: `AI inspection assistance for ${unit.assetCode}`,
    });
    await panel.getByLabel(/will be sent to the external AI provider/).check();
    await panel.getByRole('button', { name: 'Analyse with AI' }).click();
    const findings = panel.getByRole('region', { name: 'AI inspection suggestions' });
    await expect(findings).toBeVisible({ timeout: 20_000 });
    return findings;
  };
  const withBefore = await returned({ withBefore: true, offsetDays: 30 });
  const findings = await analyse(withBefore);
  await expect(findings.getByTestId('ai-finding').first()).toBeVisible();
  await shootAt(vendor, '12-inspection-finding', findings, 'inspection assistance');
  const noBefore = await returned({ withBefore: false, offsetDays: 40 });
  const inconclusive = await analyse(noBefore);
  await expect(
    inconclusive.getByText(/no checkout photo|No outgoing \(checkout\) photo/i).first(),
  ).toBeVisible();
  await shootAt(
    vendor,
    '13-inspection-inconclusive',
    inconclusive,
    'inspection assistance (inconclusive)',
  );

  // ---- vendor: maintenance interpretation (the unit above has a failed inspection) ---------
  await vendor.goto(`/vendor/reservations/${withBefore.id}`);
  const row = vendor.getByTestId(`unit-${withBefore.unit.assetCode}`);
  await row.getByRole('button', { name: 'AI inspection assist' }).click();
  const panel = vendor.getByRole('region', {
    name: `AI inspection assistance for ${withBefore.unit.assetCode}`,
  });
  const accepted = panel.getByRole('button', { name: /Use \d+ accepted finding/ });
  if (await accepted.count()) await accepted.click();
  else await row.getByRole('button', { name: /^Inspect/ }).click();
  const inspect = vendor.getByRole('form', { name: `Inspect ${withBefore.unit.assetCode}` });
  await inspect.getByLabel('Result').selectOption('fail');
  await inspect
    .getByLabel('Fault (opens a maintenance record)')
    .fill('Top plate mark; shutter check');
  await inspect.getByRole('button', { name: 'Record inspection' }).click();
  await expect(row.getByText('Inspection: fail')).toBeVisible();
  await vendor.goto('/vendor/maintenance?tab=health');
  const healthRow = vendor.getByTestId(`health-${withBefore.unit.assetCode}`);
  await healthRow.getByRole('button', { name: 'Indicators' }).click();
  const health = vendor.getByRole('dialog', {
    name: `Equipment health · ${withBefore.unit.assetCode}`,
  });
  await health.getByRole('button', { name: 'Explain with AI' }).click();
  const interpretation = health.getByLabel('AI maintenance interpretation');
  await expect(interpretation).toBeVisible();
  await interpretation.scrollIntoViewIfNeeded();
  await settle(vendor);
  await vendor.screenshot({
    path: path.join(OUT, '14-maintenance-interpretation.mock.desktop.png'),
  });
  shots.push({
    file: '14-maintenance-interpretation.mock.desktop.png',
    capability: 'maintenance intelligence',
    source: 'mock',
  });
  await vendor.keyboard.press('Escape');

  // ---- vendor: insights, analytics question, insufficient data -------------------------------
  await vendor.goto('/vendor/analytics?preset=7d');
  await vendor.getByRole('button', { name: 'Generate insights for this period' }).click();
  await expect(vendor.getByLabel('Latest insights')).toContainText(
    'Mock test insights — not real AI',
  );
  await shootAt(
    vendor,
    '15-business-insights',
    vendor.getByRole('heading', { name: 'AI insights' }),
    'business insights',
  );
  await vendor.getByRole('button', { name: 'How much remains outstanding?' }).click();
  await vendor.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(vendor.getByLabel('Analytics answer')).toBeVisible();
  await shootAt(
    vendor,
    '16-analytics-question',
    vendor.getByRole('heading', { name: 'Questions' }),
    'natural-language analytics',
  );
  await vendor.goto('/vendor/analytics?preset=custom&from=2025-01-01&to=2025-01-07');
  await vendor.getByRole('button', { name: 'Generate insights for this period' }).click();
  await expect(vendor.getByLabel('Latest insights')).toBeVisible();
  await shootAt(
    vendor,
    '17-insights-insufficient-data',
    vendor.getByRole('heading', { name: 'AI insights' }),
    'business insights (insufficient data)',
  );

  await writeFile(
    path.join(OUT, 'INDEX.json'),
    `${JSON.stringify({ note: 'MOCK outputs on synthetic data (deterministic test assistant). Not live model results.', generatedAt: new Date().toISOString(), shots }, null, 2)}\n`,
  );
});
