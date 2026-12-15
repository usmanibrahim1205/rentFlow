import { expect, test } from '@playwright/test';
import { E2E_API_URL, E2E_VENDOR_ADVANCED } from './support/constants.js';
import {
  HOUR,
  apiPost,
  createEquipment,
  karachi,
  register,
  reserve,
  vendorLogin,
} from './support/flows.js';

/**
 * Phase 9E — advanced vendor interfaces in a real browser, on the isolated
 * stack (mock AI, capture-only notifications). Inspection AI analysis and
 * review run in vendorAi.spec.js through the same redesigned panel; this spec
 * covers maintenance, analytics, automation, support, settings, profile,
 * notifications and overflow. Settings are re-saved with their loaded values
 * so other specs running in parallel are unaffected.
 */
test.describe.configure({ mode: 'serial' });

const run = Date.now().toString(36);
const CODE = `ADV-${run}-1`.toUpperCase();
const NAME = `Advanced Lens ${run}`;

let vendor;
let customer;
let unitId;
let slug;
let supportRef;

const ok = async (res) => {
  expect(res.status(), await res.text()).toBeLessThan(300);
  return res.json();
};

test.beforeAll(async ({ browser }) => {
  vendor = await (await browser.newContext()).newPage();
  // Its own vendor account: AI allowances are per vendor (Phase 9F test isolation).
  await vendorLogin(vendor, E2E_VENDOR_ADVANCED);
  slug = await createEquipment(vendor, { category: `Advanced ${run}`, name: NAME, codes: [CODE] });
  const list = await ok(
    await vendor.request.get(`${E2E_API_URL}/vendor/equipment?search=${encodeURIComponent(NAME)}`),
  );
  const units = await ok(
    await vendor.request.get(`${E2E_API_URL}/vendor/equipment/${list.items[0].id}/units`),
  );
  unitId = units.items.find((u) => u.assetCode === CODE).id;
  customer = await (await browser.newContext()).newPage();
  await register(customer, 'Advanced Customer', 'advanced-9e');
});

test.afterAll(async () => {
  for (const page of [vendor, customer]) await page?.context().close();
});

test('7. maintenance: report a fault, add a note, start work and complete with verification', async () => {
  await vendor.goto(`/vendor/maintenance?unit=${unitId}`);
  const report = vendor.getByRole('dialog', { name: 'Report a fault' });
  await expect(report.getByLabel('Unit id')).toHaveValue(unitId);
  await report.getByLabel('Fault', { exact: true }).fill('Focus ring grinds');
  await report.getByLabel(/Estimated cost/).fill('2500');
  await report.getByRole('button', { name: 'Open maintenance' }).click();
  await expect(vendor.getByRole('status').filter({ hasText: 'Maintenance opened' })).toBeVisible();

  const row = vendor.getByRole('row', { name: new RegExp(CODE) });
  await expect(row).toContainText('Focus ring grinds');
  await expect(row).toContainText('Open');
  await row.getByRole('button', { name: `Manage ${CODE}` }).click();
  const drawer = vendor.getByRole('dialog', { name: `Maintenance · ${CODE}` });
  await drawer.getByLabel('Work note', { exact: true }).fill('Ordered a replacement ring');
  await drawer.getByRole('button', { name: 'Add note' }).click();
  await expect(drawer.getByText('Ordered a replacement ring')).toBeVisible();
  await drawer.getByRole('button', { name: 'Start work' }).click();
  await expect(drawer.getByText('In progress').first()).toBeVisible();
  await drawer.getByRole('button', { name: 'Complete…' }).click();
  const form = drawer.getByRole('form', { name: `Complete maintenance of ${CODE}` });
  await form.getByLabel(/Actual cost/).fill('2200');
  await form.getByRole('checkbox').check();
  await form.getByRole('button', { name: 'Complete maintenance' }).click();
  await expect(drawer.getByText('Returned to service')).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Complete…' })).toHaveCount(0);
});

test('8–9. equipment health: deterministic indicators with a mock AI interpretation on request', async () => {
  await vendor.goto('/vendor/maintenance?tab=health');
  const row = vendor.getByTestId(`health-${CODE}`);
  await row.getByRole('button', { name: 'Indicators' }).click();
  const drawer = vendor.getByRole('dialog', { name: `Equipment health · ${CODE}` });
  await expect(drawer.getByText('Recorded indicators')).toBeVisible();
  await expect(drawer.getByLabel('AI maintenance interpretation')).toHaveCount(0); // nothing automatic
  await drawer.getByRole('button', { name: 'Explain with AI' }).click();
  const ai = drawer.getByLabel('AI maintenance interpretation');
  await expect(ai).toContainText('Mock test interpretation — not real AI');
  await expect(ai).toContainText('Suggestions to review, not decisions');
  // Nothing changed: the unit is still in service.
  const units = await ok(await vendor.request.get(`${E2E_API_URL}/vendor/units/${unitId}`));
  expect((units.unit ?? units).status).toBe('available');
});

test('10–16. analytics: period controls, sections, data tables and AI insights', async () => {
  await vendor.goto('/vendor/analytics');
  await expect(vendor.getByText(/business dates \(Asia\/Karachi\)/)).toBeVisible();
  await vendor.getByLabel('Reporting period', { exact: true }).selectOption('custom');
  await vendor.getByLabel('From date').fill('2026-11-20');
  await vendor.getByLabel('To date').fill('2026-11-10');
  await expect(vendor.getByText('The start date must be on or before the end date.')).toBeVisible();
  await vendor.getByLabel('To date').fill('2026-11-30');
  await expect(vendor.getByText(/20 Nov 2026 – 30 Nov 2026/).first()).toBeVisible();

  await vendor.getByLabel('Reporting period', { exact: true }).selectOption('7d');
  await vendor.getByRole('tab', { name: 'Financials' }).click();
  await expect(vendor.getByLabel('Security deposits')).toContainText('not revenue');
  const figure = vendor.getByRole('figure', {
    name: 'Charges assessed and cash collected per day',
  });
  if (await figure.getByRole('button', { name: 'Show data table' }).count()) {
    await figure.getByRole('button', { name: 'Show data table' }).click();
    await expect(figure.getByRole('table')).toBeVisible();
  }
  await vendor.getByRole('tab', { name: 'Rental activity' }).click();
  await expect(vendor.getByText(/Counts overlap/)).toBeVisible();
  await vendor.getByRole('tab', { name: 'Utilization' }).click();
  await expect(vendor.getByText('How utilization is measured')).toBeVisible();
  await vendor.getByRole('tab', { name: 'Demand and customers' }).click();
  await expect(vendor.getByRole('table', { name: 'Waitlist demand by equipment' })).toBeVisible();
  await vendor.getByRole('tab', { name: 'Maintenance' }).click();
  await expect(
    vendor.getByRole('table', { name: 'Maintenance downtime in this period' }),
  ).toBeVisible();

  // Uses its own vendor account, so these requests do not share vendorAi.spec.js's allowance.
  await vendor.getByRole('button', { name: 'Generate insights for this period' }).click();
  const insight = vendor.getByLabel('Latest insights');
  await expect(insight).toContainText('Mock test insights — not real AI');
  await expect(insight).toContainText('Reporting period:');
  await vendor.getByRole('button', { name: 'Which equipment needs maintenance review?' }).click();
  await expect(vendor.getByLabel('Analytics answer')).toHaveCount(0); // a starter never sends
  await vendor.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(vendor.getByLabel('Analytics answer')).toContainText(
    'Mock test answer — not real AI',
  );
});

test('18–23. automation: honest provider states, captured jobs, reminders, waitlist, missed pickups', async () => {
  // A reservation request plans a customer acknowledgement (captured, never sent).
  const start = Date.now() + 30 * 24 * HOUR;
  const reference = await reserve(customer, slug, {
    start: karachi(start), end: karachi(start + 24 * HOUR),
  });
  await expect.poll(async () => {
    const response = await vendor.request.get(`${E2E_API_URL}/vendor/automation/jobs?limit=100`);
    const { items } = await ok(response);
    return items.some((job) => job.reference === reference && job.deliveryLabel === 'captured');
  }, { timeout: 20_000 }).toBe(true);
  await vendor.goto('/vendor/automation');
  const captured = vendor.getByTestId('job').filter({ hasText: reference })
    .filter({ hasText: 'Captured (not sent)' }).first();
  const status = vendor.getByRole('region', { name: 'Integration status' });
  await expect(status.getByTestId('provider-Email')).toContainText(
    'Capture only — nothing is sent',
  );
  await expect(status).not.toContainText(/connected/i);
  await expect(captured).toContainText('Captured (not sent)');
  await captured.getByRole('button', { name: 'Details' }).click();
  const detail = vendor.getByRole('dialog', { name: /Delivery job/ });
  await expect(detail).toContainText('Attempts');
  await expect(detail).toContainText('Captured (not sent)');
  await vendor.keyboard.press('Escape');

  await vendor.getByRole('tab', { name: 'Captured messages' }).click();
  await expect(vendor.getByText(/no recipient received them/)).toBeVisible();

  await vendor.getByRole('tab', { name: 'Reminders' }).click();
  const form = vendor.getByRole('form', { name: 'Reminder settings' });
  const pickup = form.getByLabel('Hours before pickup');
  await pickup.fill(await pickup.inputValue()); // re-save the loaded values
  await form.getByRole('button', { name: 'Save reminder settings' }).click();
  await expect(form.getByText('Reminder settings saved.')).toBeVisible();

  await vendor.getByRole('tab', { name: 'Waitlist' }).click();
  await expect(
    vendor.getByText(/no reservation or hold until they submit a request/),
  ).toBeVisible();
  await vendor.getByRole('button', { name: 'Check availability now' }).click();
  await expect(
    vendor.getByRole('status').filter({ hasText: /Checked \d+, notified \d+/ }),
  ).toBeVisible();

  await vendor.getByRole('tab', { name: 'Missed pickups' }).click();
  await expect(vendor.getByText(/Nothing is cancelled or charged automatically/)).toBeVisible();
});

test('24–25. support: respond, resolve and reopen', async () => {
  const created = await ok(
    await apiPost(customer, '/customer/support/issues', {
      category: 'deposit',
      description: `When is my deposit returned? ${run}`,
    }),
  );
  supportRef = created.issue.reference;
  await vendor.goto('/vendor/support');
  const table = vendor.getByRole('table', { name: 'Support requests' });
  await expect(table.getByRole('row', { name: new RegExp(supportRef) })).toContainText(
    'No reply yet',
  );
  await table.getByRole('link', { name: supportRef }).click();
  await vendor.getByLabel('Reply to the customer').fill('Deposits are refunded after inspection.');
  await vendor.getByLabel('Mark as resolved').check();
  await vendor.getByRole('button', { name: 'Send reply' }).click();
  await expect(vendor.getByText('Deposits are refunded after inspection.')).toBeVisible();
  await expect(vendor.getByRole('button', { name: 'Reopen' })).toBeVisible();
  await vendor.getByRole('button', { name: 'Reopen' }).click();
  await expect(vendor.getByRole('button', { name: 'Mark resolved' })).toBeVisible();
});

test('26–28. notifications, settings and profile', async () => {
  await vendor.goto('/vendor/notifications');
  await expect(vendor.getByText(/Shop alerts/)).toBeVisible();
  await expect(vendor.getByTestId('notification').first()).toBeVisible();

  await vendor.goto('/vendor/settings');
  await expect(vendor.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
  const form = vendor.getByRole('form', { name: 'Operational settings' });
  await form
    .getByLabel(/Turnaround buffer/)
    .fill(await form.getByLabel(/Turnaround buffer/).inputValue());
  await form.getByRole('button', { name: 'Save settings' }).click();
  await expect(form.getByText('Settings saved.')).toBeVisible();
  await expect(vendor.getByTestId('ai-provider-Vendor image analysis')).toContainText(
    'Mock / test mode — not real AI',
  );
  await expect(
    vendor.getByRole('table', { name: 'AI usage by feature (last 7 days)' }),
  ).toBeVisible();

  await vendor.goto('/vendor/account');
  const name = vendor.getByLabel('Full name');
  const original = await name.inputValue();
  await name.fill(`${original} ${run}`);
  await vendor.getByRole('button', { name: 'Save changes' }).click();
  await expect(vendor.getByText('Profile updated.')).toBeVisible();
  await name.fill(original);
  await vendor.getByRole('button', { name: 'Save changes' }).click();
  await expect(vendor.getByText('Profile updated.')).toBeVisible();
});

test('29. no page-level overflow on advanced vendor routes at 320–1440 px', async () => {
  test.setTimeout(240_000);
  const routes = [
    '/vendor/maintenance?status=all',
    '/vendor/maintenance?tab=health',
    '/vendor/analytics',
    '/vendor/analytics?tab=financial',
    '/vendor/analytics?tab=rentals',
    '/vendor/analytics?tab=utilization',
    '/vendor/analytics?tab=demand',
    '/vendor/analytics?tab=maintenance',
    '/vendor/automation',
    '/vendor/automation?tab=captured',
    '/vendor/automation?tab=reminders',
    '/vendor/automation?tab=waitlist',
    '/vendor/automation?tab=missed',
    '/vendor/support',
    `/vendor/support/${supportRef}`,
    '/vendor/notifications',
    '/vendor/settings',
    '/vendor/account',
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

test('30. the customer account is unaffected', async () => {
  await customer.goto('/account/support');
  await expect(customer.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(customer.getByText(supportRef).first()).toBeVisible();
  await expect(customer.getByRole('navigation', { name: 'Vendor portal' })).toHaveCount(0);
});
