/**
 * Vendor Settings → AI configuration: masked status only, password-style key
 * input, server-side test and save, a rejected key reported and kept out of
 * the configuration, and the key cleared from the page once saved.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { signedInVendor } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeEach(() => resetCsrfToken());

const FAKE_KEY = 'AIzaFAKE-test-only-key-000000000000wxyz';

const configuration = (overrides = {}) => ({
  provider: {
    id: 'gemini',
    name: 'Google Gemini',
    api: 'Gemini API (generativelanguage.googleapis.com)',
    keyConsole: 'Google AI Studio → API keys',
  },
  active: { source: 'none', enabled: false, isRealAi: false, model: null, inspectionModel: null },
  saved: null,
  environment: { aiProvider: 'disabled', configured: false, model: null, lastTest: null },
  encryption: { algorithm: 'AES-256-GCM', keySource: 'JWT_SECRET' },
  recommendedModel: 'gemini-3.5-flash-lite',
  ...overrides,
});

const savedConfiguration = configuration({
  active: {
    source: 'portal',
    enabled: true,
    isRealAi: true,
    model: 'gemini-3.5-flash-lite',
    inspectionModel: 'gemini-3.5-flash-lite',
  },
  saved: {
    model: 'gemini-3.5-flash-lite',
    keyHint: '••••wxyz',
    readable: true,
    updatedAt: '2026-12-07T10:00:00.000Z',
    updatedBy: 'Val Vendor',
    lastTest: { ok: true, code: 'OK', at: '2026-12-07T10:00:00.000Z' },
  },
});

const OK_TEST = {
  ok: true,
  code: 'OK',
  message: 'Connected. Google accepted the key and the model is available.',
  model: 'gemini-3.5-flash-lite',
  testedAt: '2026-12-07T10:00:00.000Z',
};

async function aiCard() {
  const heading = await screen.findByRole('heading', { name: 'AI configuration' });
  return heading.closest('section');
}

describe('Settings → AI configuration', () => {
  it('saves a key through the server, shows only the masked hint and clears the input', async () => {
    let current = configuration();
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/settings/ai': () => ({ body: { configuration: current } }),
      'PUT /vendor/settings/ai': () => {
        current = savedConfiguration;
        return { body: { configuration: current, test: OK_TEST } };
      },
    });
    renderApp('/vendor/settings');
    const card = await aiCard();
    expect(within(card).getAllByText('Not configured').length).toBeGreaterThan(0);
    const input = within(card).getByLabelText('API key');
    expect(input.getAttribute('type')).toBe('password');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(within(card).getByLabelText('Model').value).toBe('gemini-3.5-flash-lite');

    fireEvent.change(input, { target: { value: FAKE_KEY } });
    fireEvent.click(within(card).getByRole('button', { name: 'Show' }));
    expect(input.getAttribute('type')).toBe('text');
    fireEvent.click(within(card).getByRole('button', { name: 'Save configuration' }));

    expect(await within(card).findByText(/The configuration is saved and in use/)).toBeTruthy();
    const body = JSON.parse(callsTo(fetchMock, 'PUT /vendor/settings/ai')[0][1].body);
    expect(body).toEqual({ apiKey: FAKE_KEY, model: 'gemini-3.5-flash-lite' });
    expect(within(card).getByTestId('ai-key-hint').textContent).toBe('••••wxyz');
    expect(within(card).getByLabelText('New API key').value).toBe('');
    expect(card.textContent).not.toContain(FAKE_KEY);
    expect(window.localStorage.length).toBe(0);
  });

  it('reports a rejected key and keeps the working configuration', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/settings/ai': { body: { configuration: savedConfiguration } },
      'PUT /vendor/settings/ai': {
        status: 422,
        body: {
          error: {
            code: 'AI_KEY_REJECTED',
            message: 'Google rejected this API key. Check that it was copied completely.',
            details: [{ path: 'apiKey' }, { code: 'AUTH_FAILED' }],
          },
        },
      },
    });
    renderApp('/vendor/settings');
    const card = await aiCard();
    fireEvent.change(within(card).getByLabelText('New API key'), {
      target: { value: 'AIzaWRONG-test-only-key-0000000000000' },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Update configuration' }));
    expect(await within(card).findByText(/Google rejected this API key/)).toBeTruthy();
    expect(within(card).getByTestId('ai-key-hint').textContent).toBe('••••wxyz');
    expect(callsTo(fetchMock, 'PUT /vendor/settings/ai')).toHaveLength(1);
  });

  it('validates the key format before calling the server', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/settings/ai': { body: { configuration: configuration() } },
    });
    renderApp('/vendor/settings');
    const card = await aiCard();
    fireEvent.change(within(card).getByLabelText('API key'), {
      target: { value: 'has spaces in the key value here' },
    });
    fireEvent.click(within(card).getByRole('button', { name: 'Save configuration' }));
    expect(await within(card).findByText(/no spaces/)).toBeTruthy();
    expect(callsTo(fetchMock, 'PUT /vendor/settings/ai')).toHaveLength(0);
  });

  it('tests the saved connection on the server', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/settings/ai': { body: { configuration: savedConfiguration } },
      'POST /vendor/settings/ai/check': {
        body: { test: OK_TEST, configuration: savedConfiguration },
      },
    });
    renderApp('/vendor/settings');
    const card = await aiCard();
    fireEvent.click(within(card).getByRole('button', { name: 'Test connection' }));
    expect(await within(card).findByText(/Connected\. Google accepted the key/)).toBeTruthy();
    await waitFor(() =>
      expect(JSON.parse(callsTo(fetchMock, 'POST /vendor/settings/ai/check')[0][1].body)).toEqual(
        {},
      ),
    );
    expect(screen.getByRole('heading', { name: 'AI providers and usage' })).toBeTruthy();
  });
});
