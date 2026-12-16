import { expect, test } from '@playwright/test';
import { E2E_API_URL } from './support/constants.js';
import {
  apiPost,
  HOUR,
  karachi,
  openVendorReservation,
  register,
  reserve,
  vendorLogin,
} from './support/flows.js';

test('vendor mini Flo keeps a preparation proposal through navigation and refreshes the rental', async ({
  page,
  browser,
}) => {
  const tag = Date.now().toString(36);
  const customerContext = await browser.newContext();
  try {
    const customer = await customerContext.newPage();
    await vendorLogin(page);
    const { category } = await (
      await apiPost(page, '/vendor/categories', {
        name: `Flo preparation ${tag}`,
      })
    ).json();
    const { equipment } = await (
      await apiPost(page, '/vendor/equipment', {
        category: category.id,
        name: `Flo test camera ${tag}`,
        pricing: { dailyRate: 5000, hourlyRate: null, securityDeposit: 10000 },
      })
    ).json();
    for (const n of [1, 2]) {
      const unit = await apiPost(page, `/vendor/equipment/${equipment.id}/units`, {
        assetCode: `FLO-${tag}-${n}`.toUpperCase(),
      });
      expect(unit.status()).toBe(201);
    }
    await register(customer, 'Flo Preparation Customer', tag);
    const start = Math.ceil(Date.now() / HOUR) * HOUR + 72 * HOUR;
    const reference = await reserve(
      customer,
      equipment.slug,
      { start: karachi(start), end: karachi(start + 24 * HOUR) },
      2,
    );
    await openVendorReservation(page, reference);
    const rentalId = page.url().split('/').at(-1);
    expect((await apiPost(page, `/vendor/reservations/${rentalId}/confirm`, {})).ok()).toBe(true);
    await page.reload();
    await page.getByRole('button', { name: 'Start preparation' }).click();
    await page.getByRole('tab', { name: 'Rental operations' }).click();
    await expect(page.getByRole('button', { name: 'Mark all as prepared' })).toBeVisible();
    await page.getByRole('button', { name: 'Open Flo for Business' }).click();
    await expect(page.getByText('Context · Rental operations')).toBeVisible();
    await page
      .getByRole('button', { name: 'Mark all remaining eligible units as prepared.' })
      .click();
    const card = page.getByRole('region', { name: `Prepare 2 units for ${reference}` });
    await expect(card).toBeVisible();
    const endpoint = `${E2E_API_URL}/vendor/reservations/${rentalId}`;
    const before = (await (await page.request.get(endpoint)).json()).reservation;
    expect(before.allocations.map((unit) => unit.state)).toEqual(['allocated', 'allocated']);

    await page.getByRole('tab', { name: 'Charges & settlement' }).click();
    await expect(page.getByText('Context · Rental payments')).toBeVisible();
    await expect(card).toBeVisible();
    await page.getByRole('tab', { name: 'Rental operations' }).click();
    await expect(page.getByRole('button', { name: 'Mark all as prepared' })).toBeVisible();

    const confirmPath = /business-ai\/actions\/([^/]+)\/confirm$/;
    const confirmed = page.waitForResponse((res) => confirmPath.test(res.url()) && res.ok());
    await card.getByRole('button', { name: 'Mark as prepared' }).click();
    const result = await confirmed;
    await expect(card.getByText('Done', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mark all as prepared' })).toHaveCount(0);
    const after = (await (await page.request.get(endpoint)).json()).reservation;
    expect(after.allocations.map((unit) => unit.state)).toEqual(['prepared', 'prepared']);
    expect(after.status).toBe(before.status);

    const { version } = result.request().postDataJSON();
    const actionId = result.url().match(confirmPath)[1];
    const replay = await apiPost(page, `/vendor/business-ai/actions/${actionId}/confirm`, {
      version,
    });
    expect(replay.status()).toBe(200);
    expect((await replay.json()).replayed).toBe(true);
    await page.getByRole('button', { name: 'Expand Flo for Business' }).click();
    await expect(page).toHaveURL(/\/vendor\/flo\?c=/);
    await expect(page.getByRole('button', { name: 'Open Flo for Business' })).toHaveCount(0);
    await expect(card.getByText('Done', { exact: true })).toBeVisible();
    const mascot = card.locator('xpath=ancestor::li[1]').locator('[data-assistant-avatar]');
    await expect(mascot).toHaveAttribute('data-state', 'success');
    await page.reload();
    await expect(card.getByText('Done', { exact: true })).toBeVisible();
  } finally {
    await customerContext.close();
  }
});

test('vendor Flo uses the business mascot and retains one mobile conversation across surfaces', async ({
  page,
  browser,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await vendorLogin(page);

  const launcher = page.getByRole('button', { name: 'Open Flo for Business' });
  await expect(launcher.locator('img')).toHaveAttribute('src', /flo-business/);
  await launcher.click();
  const mini = page.getByRole('region', { name: 'Flo for Business' });
  await expect(mini.locator('[data-state="welcome"] img')).toHaveAttribute('src', /flo-business/);
  const bounds = await mini.boundingBox();
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(844);
  await expect(page.getByText('Context · Dashboard')).toBeVisible();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page
    .getByRole('navigation', { name: 'Vendor navigation' })
    .getByRole('link', { name: 'Equipment', exact: true })
    .click();
  await expect(page.getByText('Context · Equipment')).toBeVisible();
  await page.getByRole('button', { name: 'Clear context' }).click();
  await expect(page.getByText('Page context off')).toBeVisible();

  const question = 'Show my outstanding payments.';
  const sent = page.waitForRequest(
    (request) =>
      request.method() === 'POST' &&
      /business-ai\/conversations\/[^/]+\/messages$/.test(request.url()),
  );
  await page.getByLabel('Ask Flo about your business').fill(question);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  expect((await sent).postDataJSON()).toEqual({ text: question });
  await page.getByRole('button', { name: 'Minimize Flo for Business' }).click();
  await expect(launcher).toBeFocused();
  await launcher.click();
  await expect(
    mini.getByRole('list', { name: 'Conversation' }).getByText(question, { exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 320, height: 844 });
  const newChat = mini.getByRole('button', { name: 'New chat', exact: true });
  const closeChat = mini.getByRole('button', { name: 'Close Flo for Business' });
  await expect(newChat).toBeEnabled();
  const closeBounds = await closeChat.boundingBox();
  expect(closeBounds.x + closeBounds.width).toBeLessThanOrEqual(320);
  const composer = mini.getByLabel('Ask Flo about your business');
  await composer.fill('Unsent draft');
  await newChat.click();
  await expect(mini.getByRole('heading', { name: 'What would you like to know?' })).toBeVisible();
  await expect(composer).toHaveValue('');
  await expect(mini.getByRole('list', { name: 'Conversation' }).getByText(question)).toHaveCount(0);

  await mini.getByRole('button', { name: 'Conversation history' }).click();
  await page
    .getByRole('navigation', { name: 'Conversation history' })
    .getByRole('button', { name: question, exact: true })
    .click();
  await expect(
    mini.getByRole('list', { name: 'Conversation' }).getByText(question, { exact: true }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Expand Flo for Business' }).click();
  await expect(page.getByRole('heading', { name: 'Flo for Business', level: 1 })).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Conversation' }).getByText(question, { exact: true }),
  ).toBeVisible();
  await expect(launcher).toHaveCount(0);

  const shopper = await browser.newPage();
  try {
    await shopper.goto('/');
    const customerLauncher = shopper.getByRole('button', { name: 'Ask Flo', exact: true });
    await expect(customerLauncher.locator('img')).toHaveAttribute('src', /flo-welcome/);
    await expect(shopper.getByRole('button', { name: 'Open Flo for Business' })).toHaveCount(0);
  } finally {
    await shopper.close();
  }
});

test('AI-6: briefing and inventory filters work on tablet and mobile', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await vendorLogin(page);
  await expect(page.getByTestId('briefing-generated')).toBeVisible();
  await page.getByRole('button', { name: /WhatsApp/ }).click();
  await expect(page.getByRole('form', { name: 'Daily WhatsApp briefing' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('vendor-tablet-briefing.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/vendor/inventory');
  await expect(page.getByText('Inventory insights', { exact: true })).toBeVisible();
  const response = page.waitForResponse(
    (result) => result.url().includes('/inventory-insights?period=last_90_days') && result.ok(),
  );
  const period = page.getByLabel('Period', { exact: true });
  await period.selectOption('last_90_days');
  const { insights } = await (await response).json();
  await expect(period).toHaveValue('last_90_days');
  await expect(
    page.getByText(`${insights.period.label} · generated`, { exact: false }),
  ).toBeVisible();
  expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(390);
});

test('AI-6: Flo refines a package and publishes only after confirmation', async ({
  page,
}, testInfo) => {
  await vendorLogin(page);
  const tag = Date.now().toString(36);
  const { category } = await (
    await apiPost(page, '/vendor/categories', { name: `Seminar gear ${tag}` })
  ).json();
  const gear = [
    ['HD Projector', 4000],
    ['PA Speaker', 3000],
    ['Wireless Microphone Kit', 1000],
  ];
  for (const [name, dailyRate] of gear) {
    const { equipment } = await (
      await apiPost(page, '/vendor/equipment', {
        category: category.id,
        name: `${name} ${tag}`,
        pricing: { dailyRate, hourlyRate: null, securityDeposit: 1000 },
      })
    ).json();
    const result = await apiPost(page, `/vendor/equipment/${equipment.id}/units`, {
      assetCode: `FLO-${equipment.slug}`.toUpperCase(),
    });
    expect(result.status()).toBe(201);
  }
  await page.goto('/vendor/flo');
  const askFlo = async (text) => {
    await page.getByLabel('Ask Flo about your business').fill(text);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
  };
  await askFlo('Build a seminar package for 25 guests with a projector, within PKR 30000.');
  const original = page.getByRole('region', { name: /^Package draft:/ });
  await expect(original.getByText('Package price per day (sum of items)')).toBeVisible();
  const title = `Seminar Essentials ${tag}`;
  await askFlo(`Rename the package draft to ${title}`);
  const updated = page.getByRole('region', { name: `Package draft: ${title}`, exact: true });
  const publish = page.getByRole('button', { name: 'Create and publish package' });
  await expect(updated).toBeVisible();
  await expect(publish).toHaveCount(1);
  const readPackages = async () => {
    const response = await page.request.get(`${E2E_API_URL}/vendor/packages?status=active`);
    expect(response.ok()).toBe(true);
    return (await response.json()).items;
  };
  expect((await readPackages()).some((p) => p.name === title)).toBe(false);
  await publish.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: testInfo.outputPath('vendor-desktop-package-draft.png'),
    animations: 'disabled',
  });
  await publish.click();
  await expect(updated.getByText('Done', { exact: true })).toBeVisible();
  const published = (await readPackages()).find((p) => p.name === title);
  expect(published?.status).toBe('active');
  await page.reload();
  await expect(updated.getByText('Done', { exact: true })).toBeVisible();
});

test('AI-6: vendor analytics shows the server periods and history can be searched and deleted', async ({
  page,
}) => {
  await vendorLogin(page);
  await page.goto('/vendor/flo');
  const question = 'Compare this month with last month.';
  const answer = page.waitForResponse(
    (result) =>
      result.url().includes('/vendor/business-ai/conversations/') &&
      result.url().endsWith('/messages') &&
      result.request().method() === 'POST' &&
      result.ok(),
  );
  await page.getByLabel('Ask Flo about your business').fill(question);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const { messages } = await (await answer).json();
  const { context, blocks } = messages[1].structured;
  expect(context.period.from).toMatch(/^\d{4}-\d{2}-01$/);
  expect(context.comparedWith.from).toMatch(/^\d{4}-\d{2}-01$/);
  expect(context.period.from).not.toBe(context.comparedWith.from);
  const conversation = page.getByRole('list', { name: 'Conversation', exact: true });
  await expect(conversation.getByText(context.period.label, { exact: true }).first()).toBeVisible();
  await expect(
    conversation.getByText(`vs ${context.comparedWith.label}`, { exact: true }).first(),
  ).toBeVisible();
  expect(blocks.length).toBeGreaterThan(0);

  const search = page.getByRole('searchbox', { name: 'Search conversations' });
  const history = page.getByRole('navigation', { name: 'Conversation history' });
  await search.fill('no such conversation');
  await expect(history.getByText('No conversations match your search.')).toBeVisible();
  await search.fill(question);
  const item = history.getByRole('button', { name: question, exact: true });
  await expect(item).toBeVisible();
  await history.getByRole('button', { name: `Delete conversation “${question}”` }).click();
  await page
    .getByRole('dialog', { name: 'Delete this conversation?' })
    .getByRole('button', { name: 'Delete conversation' })
    .click();
  await expect(item).toHaveCount(0);
  await page.reload();
  await expect(item).toHaveCount(0);
});
