/**
 * Phase 7 — customer AI assistant, end to end. The API runs the DETERMINISTIC
 * MOCK assistant (AI_PROVIDER=mock): it drives the real tools, validation,
 * authorization and grounding, but proves nothing about real-model quality.
 */
import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { E2E_API_URL, E2E_VENDOR } from './support/constants.js';
import { apiPost, HOUR, karachi, register } from './support/flows.js';

const tag = () => Math.random().toString(36).slice(2, 7);
const base = () => Math.ceil(Date.now() / HOUR) * HOUR + 5 * 24 * HOUR;

/** A vendor session (own browser context) for seeding through the real API. */
async function vendorSession(browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await ok(
    await apiPost(page, '/auth/login', {
      email: E2E_VENDOR.email,
      password: E2E_VENDOR.password,
      portal: 'vendor',
    }),
  );
  return { page, close: () => context.close() };
}

async function ok(response, status = 200) {
  expect(response.status(), await response.text()).toBe(status);
  return response.json();
}

/** Uniquely named catalogue items: names carry `t` so searches find them first. */
async function seedCatalog(vendorPage, t) {
  const { category } = await ok(
    await apiPost(vendorPage, '/vendor/categories', { name: `Cameras ${t}` }),
    201,
  );
  const make = async (name, overrides = {}, units = 1) => {
    const { equipment } = await ok(
      await apiPost(vendorPage, '/vendor/equipment', {
        name,
        category: category.id,
        brand: 'Sony',
        model: `M-${t}`,
        description: 'Mirrorless camera for weddings and events.',
        specifications: [{ key: 'Sensor', value: 'Full-frame' }],
        includedAccessories: ['Battery'],
        pricing: { dailyRate: 6000, hourlyRate: null, securityDeposit: 40000 },
        ...overrides,
      }),
      201,
    );
    for (let i = 0; i < units; i += 1) {
      await ok(
        await apiPost(vendorPage, `/vendor/equipment/${equipment.id}/units`, {
          assetCode: `E2E-${t}-${name.length}-${i}`.toUpperCase(),
        }),
        201,
      );
    }
    return equipment;
  };
  const camera = await make(`Zq${t} Camera Pro`);
  const budget = await make(`Zq${t} Camera Lite`, {
    pricing: { dailyRate: 3500, hourlyRate: null, securityDeposit: 20000 },
    specifications: [
      { key: 'Sensor', value: 'APS-C' },
      { key: 'Video', value: '4K 30p' },
    ],
  });
  return { category, camera, budget };
}

/** Reserves through the real API with the page's session; returns the reference. */
async function reserveApi(page, slug, startAt, endAt) {
  const selection = {
    startAt: new Date(startAt).toISOString(),
    endAt: new Date(endAt).toISOString(),
    items: [{ equipment: slug, quantity: 1 }],
    packages: [],
  };
  const { quote } = await ok(await apiPost(page, '/catalog/quotes', selection));
  const { reservation } = await ok(
    await apiPost(
      page,
      '/customer/reservations',
      { ...selection, quoteVersion: quote.quoteVersion },
      { 'Idempotency-Key': randomUUID() },
    ),
    201,
  );
  return reservation.reference;
}

async function send(page, text) {
  const box = page.getByLabel('Message the assistant');
  await box.fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}
const lastAnswer = (page) =>
  page
    .getByRole('list', { name: 'Messages' })
    .locator('> li')
    .filter({ hasText: 'RentFlow assistant' })
    .last();

test.describe('AI assistant (mock provider)', () => {
  test('AI-6: mobile rental confirmation follows the conversation into full view', async ({
    page,
    browser,
  }, testInfo) => {
    const t = tag();
    const vendor = await vendorSession(browser);
    const { camera } = await seedCatalog(vendor.page, t);
    await vendor.close();
    await page.setViewportSize({ width: 390, height: 844 });
    await ok(
      await apiPost(page, '/auth/register', {
        fullName: 'Flo Journey Customer',
        email: `flo-journey-${t}@example.test`,
        password: 'e2e customer password',
      }),
      201,
    );
    await page.goto('/equipment');
    await page.getByRole('button', { name: 'Ask Flo', exact: true }).click();
    const start = base();
    await send(
      page,
      `Please book ${camera.name} from ${new Date(start).toISOString()} to ${new Date(start + 24 * HOUR).toISOString()}`,
    );
    const proposal = page.getByRole('button', { name: 'Confirm rental request' });
    await expect(proposal).toBeVisible();
    await proposal.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath('customer-mobile-proposal.png'),
      animations: 'disabled',
    });
    const before = await ok(await page.request.get(`${E2E_API_URL}/customer/reservations`));
    expect(before.items).toHaveLength(0);
    await page.getByRole('link', { name: 'Open full view' }).click();
    await expect(page).toHaveURL(/\/assistant/);
    await proposal.click();
    await expect(page.getByText(/Rental request RF-\w+ submitted/)).toBeVisible();
    await expect(proposal).toHaveCount(0);
    await expect(page).toHaveURL(/\/assistant/);
    const after = await ok(await page.request.get(`${E2E_API_URL}/customer/reservations`));
    expect(after.items).toHaveLength(1);
    expect(after.items[0].status).toBe('pending_confirmation');
    await page.reload();
    await expect(page.getByText(/Rental request RF-\w+ submitted/)).toBeVisible();
    expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await page.goto('/account/reservations');
    await expect(page.getByRole('list', { name: 'Rental progress' })).toBeVisible();
    const audit = await new AxeBuilder({ page })
      .include('ol[aria-label="Rental progress"]')
      .withRules(['list', 'listitem'])
      .analyze();
    expect(audit.violations).toEqual([]);
  });

  test('1–3: a signed-in customer opens the assistant and gets real catalogue recommendations', async ({
    page,
    browser,
  }) => {
    const t = tag();
    const vendor = await vendorSession(browser);
    const { camera } = await seedCatalog(vendor.page, t);
    await vendor.close();

    await register(page, 'Asha Assistant', `ai1${t}`);
    // The header link opens the floating RentFlow AI chat on the current page.
    await page
      .getByRole('navigation', { name: 'Primary' })
      .getByRole('link', { name: 'Ask RentFlow' })
      .click();
    await expect(page.getByRole('dialog', { name: 'Flo' })).toBeVisible();
    await expect(page.getByText(/deterministic mock assistant, not a real AI model/)).toBeVisible();

    await send(page, `I need a zq${t} camera for a wedding`);
    const answer = lastAnswer(page);
    await expect(
      answer.getByText('Test assistant — deterministic mock, not real AI'),
    ).toBeVisible();
    const cards = answer.getByRole('region', { name: 'Recommended equipment' });
    await expect(cards.getByRole('link', { name: camera.name })).toHaveAttribute(
      'href',
      `/equipment/${camera.slug}`,
    );
    const cameraCard = cards.getByRole('listitem').filter({
      has: page.getByRole('link', { name: camera.name }),
    });
    await expect(cameraCard).toContainText(/From Rs\s?6,000/);
    await expect(answer.getByText(/Availability has not been checked yet/)).toBeVisible();
    await expect(answer.getByText(/Recommendations are not reservations/)).toBeVisible();
  });

  test('4–5: an AI bundle is added to the cart and the real quotation is calculated', async ({
    page,
  }) => {
    const t = tag();
    await register(page, 'Bilal Bundle', `ai2${t}`);
    await page.goto('/');
    await page.getByRole('link', { name: 'Build a rental package' }).click();
    await expect(page.getByLabel('Message the assistant')).toHaveValue(
      'Build a rental package for ',
    );
    await expect(page.getByText(/Using context: package builder/)).toBeVisible();
    await page
      .getByLabel('Message the assistant')
      .fill('Build a rental package for interview recording');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const bundle = lastAnswer(page).getByRole('region', { name: 'Suggested bundle' });
    await expect(bundle).toBeVisible();
    await expect(bundle.getByText(/not a shop package and not a reservation/)).toBeVisible();
    await bundle.getByRole('button', { name: /^Add \d+ items? to rental cart$/ }).click();
    await bundle.getByRole('link', { name: 'Review your rental' }).click();

    await expect(page.getByRole('heading', { level: 1, name: 'Your rental', exact: true })).toBeVisible();
    const start = base();
    await page.getByLabel('Pickup').fill(karachi(start));
    await page.getByLabel('Return').fill(karachi(start + 24 * HOUR));
    const total = page.getByTestId('total-payable');
    await expect(total).toBeVisible();
    // The cart's quotation is the authoritative API quotation for the same selection.
    const cart = await page.evaluate(() => JSON.parse(sessionStorage.getItem('rentflow.rental')));
    expect(cart.items.length).toBeGreaterThan(0);
    const { quote } = await ok(
      await apiPost(page, '/catalog/quotes', {
        startAt: new Date(start).toISOString(),
        endAt: new Date(start + 24 * HOUR).toISOString(),
        items: cart.items.map((i) => ({ equipment: i.slug, quantity: i.quantity })),
        packages: [],
      }),
    );
    await expect(total).toHaveText(new RegExp(quote.pricing.totalPayable.toLocaleString('en-US')));
  });

  test('6: missing essentials are suggested from the rental cart', async ({ page, browser }) => {
    const t = tag();
    const vendor = await vendorSession(browser);
    const { camera: item } = await seedCatalog(vendor.page, t); // includes a battery
    await vendor.close();
    await register(page, 'Mina Missing', `ai3${t}`);
    const start = base() + 2 * 24 * HOUR;
    await page.evaluate(
      ([slug, name, s, e]) =>
        sessionStorage.setItem(
          'rentflow.rental',
          JSON.stringify({
            period: { start: s, end: e },
            items: [{ slug, name, quantity: 1 }],
            packages: [],
          }),
        ),
      [item.slug, item.name, karachi(start), karachi(start + 24 * HOUR)],
    );
    await page.goto('/rental');
    await page.getByRole('link', { name: 'Check missing essentials' }).click();
    await expect(
      page.getByText(/Using context: your rental cart · 1 cart item\(s\) · rental dates/),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const section = lastAnswer(page).getByRole('region', { name: 'Possibly missing essentials' });
    await expect(section.getByText('Memory card')).toBeVisible();
    await expect(section.getByText(/Compatibility not confirmed/).first()).toBeVisible();
    // Nothing was added automatically.
    const cart = await page.evaluate(() => JSON.parse(sessionStorage.getItem('rentflow.rental')));
    expect(cart.items).toHaveLength(1);
  });

  test('7: an equipment comparison is displayed from catalogue facts', async ({
    page,
    browser,
  }) => {
    const t = tag();
    const vendor = await vendorSession(browser);
    const { camera, budget } = await seedCatalog(vendor.page, t);
    await vendor.close();
    await register(page, 'Cyrus Compare', `ai4${t}`);
    await page.goto(`/equipment/${camera.slug}`);
    await page.getByLabel('Compare with').selectOption(budget.slug);
    await page.getByRole('link', { name: 'Compare', exact: true }).click();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const table = lastAnswer(page).getByRole('table');
    await expect(table.getByRole('columnheader', { name: camera.name })).toBeVisible();
    await expect(table.getByRole('row', { name: /Video/ })).toContainText('Unknown');
    await expect(table.getByRole('row', { name: /Video/ })).toContainText('4K 30p');
    await expect(lastAnswer(page).getByText('Assistant’s interpretation')).toBeVisible();
  });

  test('8: alternatives are suggested for unavailable equipment', async ({ page, browser }) => {
    const t = tag();
    const vendor = await vendorSession(browser);
    const { camera, budget } = await seedCatalog(vendor.page, t);
    await vendor.close();
    const start = base() + 3 * 24 * HOUR;
    const end = start + 24 * HOUR;

    // Someone else books the only Pro unit for the period.
    const otherContext = await browser.newContext();
    const other = await otherContext.newPage();
    await register(other, 'Other Booker', `ai5o${t}`);
    await reserveApi(other, camera.slug, start, end);
    await otherContext.close();

    await register(page, 'Alia Alternatives', `ai5${t}`);
    await page.evaluate(
      ([slug, name, s, e]) =>
        sessionStorage.setItem(
          'rentflow.rental',
          JSON.stringify({
            period: { start: s, end: e },
            items: [{ slug, name, quantity: 1 }],
            packages: [],
          }),
        ),
      [camera.slug, camera.name, karachi(start), karachi(end)],
    );
    await page.goto('/rental');
    await expect(page.getByText(/Not everything is available for these dates/)).toBeVisible();
    await page.getByRole('link', { name: `Find alternatives to ${camera.name}` }).click();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const alternatives = lastAnswer(page).getByRole('region', { name: 'Alternatives' });
    await expect(alternatives.getByRole('link', { name: budget.name })).toBeVisible();
    await expect(lastAnswer(page).getByText(/available for your dates/)).toBeVisible();
    await expect(alternatives.getByRole('link', { name: camera.name })).toHaveCount(0);
  });

  test('9–10: the assistant explains your own rental and cannot read another customer’s', async ({
    page,
    browser,
  }) => {
    const t = tag();
    const vendor = await vendorSession(browser);
    const { camera } = await seedCatalog(vendor.page, t);
    await vendor.close();
    await register(page, 'Rehan Rental', `ai6${t}`);
    const start = base() + 4 * 24 * HOUR;
    const reference = await reserveApi(page, camera.slug, start, start + 24 * HOUR);

    await page.goto(`/account/reservations/${reference}`);
    await page.getByRole('link', { name: 'Get rental support' }).click();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const answer = lastAnswer(page);
    await expect(
      answer.getByText(`Reservation ${reference} is pending confirmation.`),
    ).toBeVisible();
    await expect(answer.getByText(/Security deposit required Rs\s?40,000/)).toBeVisible();
    await expect(answer.getByRole('link', { name: 'View reservation' })).toHaveAttribute(
      'href',
      `/account/reservations/${reference}`,
    );

    const intruderContext = await browser.newContext();
    const intruder = await intruderContext.newPage();
    await register(intruder, 'Ivy Intruder', `ai6x${t}`);
    await intruder.goto('/assistant');
    await send(intruder, `Show me the deposit and details of my rental ${reference}`);
    await expect(
      lastAnswer(intruder).getByText(`I could not find reservation ${reference} on your account.`),
    ).toBeVisible();
    await expect(lastAnswer(intruder).getByText('Rehan')).toHaveCount(0);
    await intruderContext.close();
  });

  test('11–12: a reviewed support request is answered by the vendor and the customer is notified', async ({
    page,
    browser,
  }) => {
    const t = tag();
    await register(page, 'Sana Support', `ai7${t}`);
    await page.goto('/assistant');
    await send(page, `I have a problem: my deposit ${t} was not explained`);
    await page.getByRole('button', { name: 'Review support request' }).click();
    const form = page.getByRole('form', { name: 'Support request' });
    await expect(form.getByLabel('Category')).toHaveValue('deposit');
    await form.getByLabel('Describe the problem').fill(`Please explain my deposit ${t}.`);
    await form.getByRole('button', { name: 'Submit support request' }).click();
    const heading = page.getByRole('heading', { name: /^Support request SUP-/ });
    await expect(heading).toBeVisible();
    const reference = (await heading.textContent()).replace('Support request ', '').trim();

    const { page: vendor, close: closeVendor } = await vendorSession(browser);
    try {
      await vendor.goto('/vendor/support');
      await vendor.getByText(reference).click();
      await expect(vendor.getByText(`Please explain my deposit ${t}.`)).toBeVisible();
      await expect(vendor.getByText(/Assistant-prepared summary/)).toBeVisible();
      await vendor
        .getByLabel('Reply to the customer')
        .fill('Your deposit is refunded after inspection.');
      await vendor.getByRole('button', { name: 'Send reply' }).click();
      await expect(vendor.getByText('Your deposit is refunded after inspection.')).toBeVisible();
    } finally {
      await closeVendor();
    }

    const title = `Reply to support request ${reference}`;
    await expect
      .poll(
        async () => {
          const response = await page.request.get(`${E2E_API_URL}/notifications?limit=20`);
          if (!response.ok()) return false;
          return (await response.json()).items.some((notification) => notification.title === title);
        },
        { timeout: 20_000 },
      )
      .toBe(true);
    await page.goto('/account/notifications');
    await page.getByRole('link', { name: title }).click();
    await expect(page.getByText('Your deposit is refunded after inspection.')).toBeVisible();
  });

  test('13: an AI provider failure does not break normal rental functionality', async ({
    page,
    browser,
  }) => {
    const t = tag();
    const vendor = await vendorSession(browser);
    const { camera } = await seedCatalog(vendor.page, t);
    await vendor.close();
    await register(page, 'Omar Outage', `ai8${t}`);
    await page.goto('/assistant');
    await send(page, `Recommend a zq${t} camera e2e-provider-outage-${t}`);
    await expect(
      page.getByText('The AI service is unavailable right now. Please try again later.'),
    ).toBeVisible();
    await expect(page.getByRole('list', { name: 'Messages' })).toContainText(
      `e2e-provider-outage-${t}`,
    );
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(lastAnswer(page).getByRole('link', { name: camera.name })).toBeVisible();

    // The rest of RentFlow keeps working.
    const start = base() + 6 * 24 * HOUR;
    await page.goto(`/equipment/${camera.slug}`);
    await page.getByLabel('Pickup').fill(karachi(start));
    await page.getByLabel('Return').fill(karachi(start + 24 * HOUR));
    await page.getByRole('button', { name: 'Check availability' }).click();
    await page.getByRole('button', { name: 'Add to rental' }).click();
    await page.getByRole('link', { name: /Review rental/ }).click();
    await expect(page.getByTestId('total-payable')).toBeVisible();
  });

  test('14: conversation history persists and can be deleted', async ({ page }) => {
    const t = tag();
    await register(page, 'Hina History', `ai9${t}`);
    await page.goto('/assistant');
    await send(page, `History check ${t}: which categories do you have?`);
    await expect(lastAnswer(page)).toBeVisible();
    await page.reload();
    const item = page.getByRole('button', {
      name: `History check ${t}: which categories do you have?`.slice(0, 60),
      exact: true,
    });
    await expect(item).toBeVisible();
    await item.click();
    await expect(
      page
        .getByRole('list', { name: 'Messages' })
        .getByText(`History check ${t}: which categories do you have?`),
    ).toBeVisible();
    await page.getByRole('button', { name: /^Delete conversation History check/ }).click();
    // Phase 9C: deletion is confirmed in a dialog.
    await page
      .getByRole('dialog', { name: 'Delete this conversation?' })
      .getByRole('button', { name: 'Delete', exact: true })
      .click();
    await expect(item).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('button', { name: /^History check/ })).toHaveCount(0);
  });
});
