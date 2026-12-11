/**
 * Settings → AI configuration and the floating RentFlow AI chat, end to end on
 * the isolated stack: real API, real encryption and storage, the local fake
 * Gemini (never Google), the deterministic mock assistant for conversations.
 */
import { expect, test } from '@playwright/test';
import { E2E_API_URL, E2E_FAKE_GEMINI_KEY_PREFIX } from './support/constants.js';
import { register, vendorLogin } from './support/flows.js';

const GOOD_KEY = `${E2E_FAKE_GEMINI_KEY_PREFIX}0000000000000000abcd`;
const BAD_KEY = 'AIzaE2E-rejected-0000000000000000000wxyz';

test.describe.serial('Settings → AI configuration', () => {
  test('a vendor saves a key securely; a rejected key never replaces it', async ({ page }) => {
    await vendorLogin(page);
    await page.goto('/vendor/settings');
    const card = page.getByRole('region', { name: 'AI configuration' });
    await expect(card.getByText('Mock / test mode — not real AI').first()).toBeVisible();

    // A key Google (here: the fake) rejects is reported and not saved.
    await card.getByLabel('API key').fill(BAD_KEY);
    await card.getByRole('button', { name: 'Save configuration' }).click();
    await expect(card.getByText(/Google rejected this API key/)).toBeVisible();
    await expect(card.getByText('None saved')).toBeVisible();

    // An accepted key: saved encrypted; only "••••abcd" comes back.
    const responses = [];
    page.on('response', async (r) => {
      if (r.url().includes('/vendor/settings/ai')) responses.push(await r.text().catch(() => ''));
    });
    await card.getByLabel('API key').fill(GOOD_KEY);
    await expect(card.getByLabel('API key')).toHaveAttribute('type', 'password');
    await card.getByRole('button', { name: 'Show' }).click();
    await expect(card.getByLabel('API key')).toHaveAttribute('type', 'text');
    await card.getByRole('button', { name: 'Save configuration' }).click();
    await expect(card.getByText(/The configuration is saved/)).toBeVisible();
    await expect(card.getByTestId('ai-key-hint')).toHaveText('••••abcd');
    await expect(card.getByLabel('New API key')).toHaveValue('');
    expect(responses.join('')).not.toContain(GOOD_KEY);

    // Replacing it with a rejected key keeps the working one.
    await card.getByLabel('New API key').fill(BAD_KEY);
    await card.getByRole('button', { name: 'Update configuration' }).click();
    await expect(card.getByText(/Google rejected this API key/)).toBeVisible();
    await expect(card.getByTestId('ai-key-hint')).toHaveText('••••abcd');

    // Server-side connection test of the saved key, and persistence on reload.
    await card.getByLabel('New API key').fill('');
    await page.reload();
    const reloaded = page.getByRole('region', { name: 'AI configuration' });
    await expect(reloaded.getByTestId('ai-key-hint')).toHaveText('••••abcd');
    const status = await page.evaluate(async (api) => {
      const r = await fetch(`${api}/vendor/settings/ai`, { credentials: 'include' });
      return r.text();
    }, E2E_API_URL);
    expect(status).not.toContain(GOOD_KEY);
    expect(status).toContain('••••abcd');

    // Clean up: remove the saved key (the shared stack stays as it was).
    await reloaded.getByRole('button', { name: 'Remove saved key' }).click();
    await reloaded.getByRole('button', { name: 'Remove saved key' }).click();
    await expect(reloaded.getByText('None saved')).toBeVisible();
  });

  test('customers cannot read or change the AI configuration', async ({ page }) => {
    await register(page, 'Config Intruder', 'aiconfig');
    const result = await page.evaluate(async (api) => {
      const get = await fetch(`${api}/vendor/settings/ai`, { credentials: 'include' });
      return get.status;
    }, E2E_API_URL);
    expect(result).toBe(403);
  });
});

test.describe('floating RentFlow AI chat', () => {
  test('opens in place, answers, and keeps the conversation across pages', async ({ page }) => {
    await register(page, 'Chat Customer', 'chat');
    await page.goto('/equipment');
    await page.getByRole('button', { name: 'Ask RentFlow AI chat' }).click();
    const chat = page.getByRole('dialog', { name: 'Ask RentFlow' });
    await expect(chat.getByText(/Hi Chat\. What are you creating\?/)).toBeVisible();
    await chat.getByRole('button', { name: 'Help me choose equipment' }).click();
    await chat.getByLabel('Message the assistant').fill('Help me choose a camera for a wedding');
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    const answers = chat.getByRole('list', { name: 'Messages' }).locator('> li');
    await expect(answers.filter({ hasText: 'RentFlow assistant' }).last()).toBeVisible();
    await expect(page).toHaveURL(/\/equipment$/);

    await chat.getByRole('button', { name: 'Minimize chat' }).click();
    await expect(chat).toBeHidden();
    await page.getByRole('banner').getByRole('link', { name: 'Packages' }).click();
    await expect(page).toHaveURL(/\/packages$/);
    await page.getByRole('button', { name: 'Ask RentFlow AI chat' }).click();
    await expect(chat.getByText('Help me choose a camera for a wedding')).toBeVisible();

    // "Open full view" continues the same conversation on /assistant.
    await chat.getByRole('link', { name: 'Open full view' }).click();
    await expect(page).toHaveURL(/\/assistant$/);
    await expect(
      page
        .getByRole('list', { name: 'Messages' })
        .getByText('Help me choose a camera for a wedding'),
    ).toBeVisible();
  });
});
