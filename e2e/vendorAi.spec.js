/**
 * Phase 8 — vendor AI and business intelligence, end to end. The API runs the
 * DETERMINISTIC MOCK vendor assistant (AI_PROVIDER=mock): real authorization,
 * private evidence handling, analytics services and validation; no real AI.
 */
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import sharp from 'sharp';
import { E2E_API_URL } from './support/constants.js';
import {
  apiPost,
  HOUR,
  openVendorReservation,
  PNG_1X1,
  register,
  shiftPeriod,
  vendorLogin,
} from './support/flows.js';

const run = Date.now().toString(36);
const CODE = `VAI-${run}-1`.toUpperCase();
const NAME = `Vendor AI Camera ${run}`;
const base = Math.ceil(Date.now() / HOUR) * HOUR + 140 * HOUR;
// A second, visibly different (real, decodable) image for the "after" photo.
const PNG_BLUE = await sharp({
  create: { width: 8, height: 8, channels: 3, background: '#0000ff' },
})
  .png()
  .toBuffer();

async function ok(response, status = 200) {
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}
const vendorGet = async (page, path) => ok(await page.request.get(`${E2E_API_URL}${path}`));

test.describe.serial('vendor AI and business intelligence (mock provider)', () => {
  let vendor;
  let customer;
  let reference;
  let reservationId;
  let unitId;
  let slug;
  let secondId;

  test.beforeAll(async ({ browser }) => {
    vendor = await (await browser.newContext()).newPage();
    customer = await (await browser.newContext()).newPage();
  });
  test.afterAll(async () => {
    for (const page of [vendor, customer]) await page?.context().close();
  });

  test('1–2. vendor records outgoing (checkout) and return evidence for a unit', async () => {
    await vendorLogin(vendor);
    const { category } = await ok(
      await apiPost(vendor, '/vendor/categories', { name: `VAI Cat ${run}` }),
      201,
    );
    const { equipment } = await ok(
      await apiPost(vendor, '/vendor/equipment', {
        category: category.id,
        name: NAME,
        pricing: { dailyRate: 5000, securityDeposit: 10000 },
      }),
      201,
    );
    await ok(
      await apiPost(vendor, `/vendor/equipment/${equipment.id}/units`, { assetCode: CODE }),
      201,
    );
    slug = equipment.slug;
    await register(customer, 'Vendor AI Customer', `vai.${run}`);
    const selection = {
      startAt: new Date(base).toISOString(),
      endAt: new Date(base + 24 * HOUR).toISOString(),
      items: [{ equipment: slug, quantity: 1 }],
      packages: [],
    };
    const { quote } = await ok(await apiPost(customer, '/catalog/quotes', selection));
    const { reservation } = await ok(
      await apiPost(
        customer,
        '/customer/reservations',
        { ...selection, quoteVersion: quote.quoteVersion },
        { 'Idempotency-Key': randomUUID() },
      ),
      201,
    );
    reference = reservation.reference;
    await openVendorReservation(vendor, reference);
    reservationId = vendor.url().split('/').at(-1);
    await vendor.getByRole('button', { name: 'Confirm reservation' }).click();
    await shiftPeriod(vendor, reference, 30, 300);
    await vendor.reload();
    await vendor.getByRole('button', { name: 'Start preparation' }).click();
    // Units, checkout and returns are under the reservation's "Rental operations" tab.
    await vendor.getByRole('tab', { name: 'Rental operations' }).click();
    await vendor.getByTestId(`unit-${CODE}`).getByRole('button', { name: 'Mark prepared' }).click();
    // 1. Outgoing condition evidence (checkout stage) while the unit is prepared.
    await vendor
      .getByLabel(`Add checkout photo for ${CODE}`)
      .setInputFiles({ name: 'before.png', mimeType: 'image/png', buffer: PNG_1X1 });
    await expect(vendor.getByRole('img', { name: `checkout photo of ${CODE}` })).toBeVisible();
    await vendor.getByRole('button', { name: 'Mark ready for pickup' }).click();
    const checkout = vendor.getByRole('form', { name: 'Checkout' });
    await checkout.getByRole('checkbox').check();
    await checkout.getByRole('button', { name: 'Complete checkout' }).click();
    // 2. Return evidence while the unit is out.
    await vendor
      .getByLabel(`Add return photo for ${CODE}`)
      .setInputFiles({ name: 'after.png', mimeType: 'image/png', buffer: PNG_BLUE });
    await expect(vendor.getByRole('img', { name: `return photo of ${CODE}` })).toBeVisible();
    await vendor
      .getByRole('form', { name: 'Record return' })
      .getByRole('button', { name: 'Record full return' })
      .click();
    await expect(vendor.getByText('Awaiting inspection').first()).toBeVisible();
    const res = await vendorGet(vendor, `/vendor/reservations/${reservationId}`);
    unitId = res.reservation.allocations[0].unit.id;
  });

  test('3–6. AI analysis suggests findings; nothing changes until the vendor submits the inspection', async () => {
    const unit = vendor.getByTestId(`unit-${CODE}`);
    await unit.getByRole('button', { name: 'AI inspection assist' }).click();
    const panel = vendor.getByRole('region', { name: `AI inspection assistance for ${CODE}` });
    await expect(panel.getByText(/AI suggestions require human verification/)).toBeVisible();
    await expect(panel.getByLabel(/Use Checkout \(before\) photo/)).toBeChecked();
    await expect(panel.getByLabel(/Use Return \(after\) photo/)).toBeChecked();
    await panel.getByLabel(/will be sent to the external AI provider/).check();
    await panel.getByRole('button', { name: 'Analyse with AI' }).click();
    // 4. Structured potential findings.
    const finding = panel.getByTestId('ai-finding').first();
    await expect(finding).toContainText('Other visible difference');
    await expect(finding).toContainText('Evidence: B1, A1');
    await expect(panel.getByText('Mock test analysis — not real AI')).toBeVisible();
    // 5. Accept (and edit) a finding.
    await finding.getByRole('button', { name: 'Edit' }).click();
    await finding.getByLabel('Description').fill('Blue mark on the top plate (verify).');
    await finding.getByRole('button', { name: 'Save edit' }).click();
    await expect(finding).toContainText('Edited — draft');
    // 6. Still no inspection outcome.
    let doc = await vendorGet(vendor, `/vendor/reservations/${reservationId}`);
    expect(doc.reservation.allocations[0]).toMatchObject({ state: 'returned', inspection: null });
    expect(doc.reservation.status).toBe('awaiting_inspection');
    await panel
      .getByRole('button', { name: /Use 1 accepted finding in the inspection form/ })
      .click();
    const form = vendor.getByRole('form', { name: `Inspect ${CODE}` });
    await expect(form.getByLabel('Damage found')).toHaveValue(/Blue mark on the top plate/);
    await expect(form.getByText(/nothing is recorded until you press/)).toBeVisible();
    doc = await vendorGet(vendor, `/vendor/reservations/${reservationId}`);
    expect(doc.reservation.allocations[0].inspection).toBeNull();
    // Explicit submission by the vendor (a failed inspection opens maintenance).
    await form.getByLabel('Result').selectOption('fail');
    await form.getByLabel('Fault (opens a maintenance record)').fill('Shutter sticks');
    await form.getByRole('button', { name: 'Record inspection' }).click();
    await expect(unit.getByText('Inspection: fail')).toBeVisible();
  });

  test('7. customers cannot use vendor AI or read private evidence', async () => {
    const evidence = (await vendorGet(vendor, `/vendor/reservations/${reservationId}`)).reservation
      .allocations[0].evidence[0];
    const res = await apiPost(
      customer,
      `/vendor/reservations/${reservationId}/units/${unitId}/ai-analyses`,
      {
        before: [],
        after: [evidence.key],
        acknowledgeExternalProcessing: true,
      },
    );
    expect(res.status()).toBe(403);
    expect(
      (await customer.request.get(`${E2E_API_URL}/vendor/evidence/${evidence.key}`)).status(),
    ).toBe(403);
    expect(
      (await customer.request.get(`${E2E_API_URL}/vendor/analytics/overview?preset=7d`)).status(),
    ).toBe(403);
    expect(
      (await customer.request.get(`${E2E_API_URL}/vendor/maintenance/intelligence`)).status(),
    ).toBe(403);
  });

  test('8–10. maintenance intelligence flags repeated recorded failures and AI explains them', async () => {
    // Complete the maintenance from the first failure, then a second rental that also fails.
    const list = await vendorGet(vendor, '/vendor/maintenance?status=active&limit=100');
    const record = list.items.find((m) => m.unit?.assetCode === CODE);
    await ok(await apiPost(vendor, `/vendor/maintenance/${record.id}/start`, {}));
    await ok(
      await apiPost(vendor, `/vendor/maintenance/${record.id}/complete`, {
        conditionVerified: true,
        conditionGrade: 'good',
        notes: 'Cleaned',
        outcome: 'restore',
      }),
    );
    const start = base + 72 * HOUR;
    const selection = {
      startAt: new Date(start).toISOString(),
      endAt: new Date(start + 24 * HOUR).toISOString(),
      items: [{ equipment: slug, quantity: 1 }],
      packages: [],
    };
    const { quote } = await ok(await apiPost(customer, '/catalog/quotes', selection));
    const created = await ok(
      await apiPost(
        customer,
        '/customer/reservations',
        { ...selection, quoteVersion: quote.quoteVersion },
        { 'Idempotency-Key': randomUUID() },
      ),
      201,
    );
    const ref2 = created.reservation.reference;
    const id2 = (await vendorGet(vendor, `/vendor/reservations?status=all&search=${ref2}`)).items[0]
      .id;
    secondId = id2;
    await ok(await apiPost(vendor, `/vendor/reservations/${id2}/confirm`, {}));
    await shiftPeriod(vendor, ref2, 30, 300);
    await ok(await apiPost(vendor, `/vendor/reservations/${id2}/preparation/start`, {}));
    await ok(
      await apiPost(vendor, `/vendor/reservations/${id2}/units/${unitId}/prepare`, {
        accessoriesVerified: [],
      }),
    );
    await ok(await apiPost(vendor, `/vendor/reservations/${id2}/preparation/ready`, {}));
    await ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${id2}/checkout`,
        {
          units: [{ unit: unitId, conditionGrade: 'good', accessories: [] }],
          customerAcknowledged: true,
        },
        { 'Idempotency-Key': randomUUID() },
      ),
    );
    await ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${id2}/returns`,
        { units: [{ unit: unitId }] },
        { 'Idempotency-Key': randomUUID() },
      ),
    );
    await ok(
      await apiPost(vendor, `/vendor/reservations/${id2}/units/${unitId}/inspection`, {
        result: 'fail',
        conditionGrade: 'fair',
        faultDescription: 'Shutter sticks again',
      }),
      201,
    );

    // 8. Open maintenance intelligence.
    await vendor.goto('/vendor/maintenance?tab=health');
    await expect(vendor.getByRole('list', { name: 'Review classification counts' })).toBeVisible();
    // 9. The unit is flagged with its deterministic reasons.
    const row = vendor.getByTestId(`health-${CODE}`);
    await expect(row).toContainText('2 failed inspections');
    await expect(row).toContainText(/Maintenance already required|High-priority review/);
    // 10. AI explains the indicators.
    await row.getByRole('button', { name: 'Indicators' }).click();
    await vendor.getByRole('button', { name: 'Explain with AI' }).click();
    const interpretation = vendor.getByLabel('AI maintenance interpretation');
    await expect(interpretation).toContainText('repeated_failed_inspections');
    await expect(interpretation).toContainText('Mock test interpretation — not real AI');
  });

  test('11–14. analytics: period changes, ledger-accurate money, deposits not revenue, utilization', async () => {
    // Seed money on the first rental through the normal ledger API.
    const before = await vendorGet(vendor, '/vendor/analytics/financial?preset=7d');
    await ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${reservationId}/ledger`,
        { type: 'rental_payment', amount: 1234, method: 'cash' },
        { 'Idempotency-Key': randomUUID() },
      ),
      201,
    );
    await ok(
      await apiPost(
        vendor,
        `/vendor/reservations/${secondId}/ledger`,
        { type: 'deposit_collected', amount: 7000, method: 'cash' },
        { 'Idempotency-Key': randomUUID() },
      ),
      201,
    );
    const after = await vendorGet(vendor, '/vendor/analytics/financial?preset=7d');
    // 12. Payments appear exactly once.
    expect(after.collections.paymentsReceived - before.collections.paymentsReceived).toBe(1234);
    // 13. Deposits are tracked separately and never added to charges.
    expect(after.deposits.collected - before.deposits.collected).toBe(7000);
    expect(after.chargesAssessed.net).toBe(before.chargesAssessed.net);

    // 11. The analytics area and its period controls.
    await vendor.goto('/vendor/analytics');
    await expect(vendor.getByRole('heading', { name: 'Analytics' })).toBeVisible();
    await vendor.getByLabel('Reporting period', { exact: true }).selectOption('7d');
    // Other specs post ledger entries in parallel: compare with the API's current value.
    const charges = vendor.getByTestId('kpi-Net charges assessed');
    await expect(async () => {
      const now = await vendorGet(vendor, '/vendor/analytics/financial?preset=7d');
      await expect(charges).toHaveText(
        new RegExp(now.chargesAssessed.net.toLocaleString('en-US')),
        { timeout: 1000 },
      );
    }).toPass({ timeout: 15_000 });
    await expect(vendor.getByText('Refundable — never revenue.')).toBeVisible();
    await vendor.getByRole('tab', { name: 'Financials' }).click();
    await expect(vendor.getByLabel('Security deposits')).toContainText(
      after.deposits.collected.toLocaleString('en-US'),
    );
    // 14. Utilization reflects the seeded rentals of this equipment.
    await vendor.getByRole('tab', { name: 'Utilization' }).click();
    const rowU = vendor.getByRole('row', { name: new RegExp(NAME) });
    await expect(rowU).toBeVisible();
    const util = await vendorGet(vendor, '/vendor/analytics/utilization?preset=7d');
    const mine = util.byEquipment.find((e) => e.equipment.name === NAME);
    expect(mine.checkouts).toBe(2);
    expect(mine.checkedOutHours).toBeGreaterThanOrEqual(0); // both rentals lasted seconds in this test
  });

  test('15–17. AI insights, analytics questions, and provider failure isolation', async () => {
    await vendor.goto('/vendor/analytics?preset=7d');
    // 15. Evidence-backed insights.
    await vendor.getByRole('button', { name: 'Generate insights for this period' }).click();
    const article = vendor.getByLabel('Latest insights');
    await expect(article).toContainText('Mock test insights — not real AI');
    await expect(article.getByTestId('ai-insight').first()).toBeVisible();
    // 16. A natural-language analytics question.
    await vendor.getByLabel('Ask about this period').fill('How much money is outstanding?');
    await vendor.getByRole('button', { name: 'Ask' }).click();
    const answer = vendor.getByLabel('Analytics answer');
    const fin = await vendorGet(vendor, '/vendor/analytics/financial?preset=7d');
    await expect(answer).toContainText(
      `Rs ${fin.snapshotAtPeriodEnd.outstandingReceivables.toLocaleString('en-US')}`,
    );
    await expect(answer).toContainText('Data used: Financial summary');
    // 17. A provider failure leaves deterministic analytics working.
    await vendor.getByLabel('Ask about this period').fill(`Revenue? e2e-provider-outage-${run}`);
    await vendor.getByRole('button', { name: 'Ask' }).click();
    await expect(
      vendor.getByText('The AI service is unavailable right now. Please try again later.'),
    ).toBeVisible();
    await expect(vendor.getByTestId('kpi-Net charges assessed')).toBeVisible();
    await vendor.getByRole('tab', { name: 'Demand and customers' }).click();
    await expect(vendor.getByTestId('kpi-Waitlist entries')).toBeVisible();
  });

  test('18. the customer AI assistant still works', async () => {
    await customer.goto('/assistant');
    await customer.getByLabel('Message the assistant').fill(`I need a ${NAME.toLowerCase()}`);
    await customer.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(
      customer
        .getByRole('list', { name: 'Messages' })
        .getByText('Test assistant — deterministic mock, not real AI'),
    ).toBeVisible();
  });
});
