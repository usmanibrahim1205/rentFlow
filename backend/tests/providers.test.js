import { describe, expect, it, vi } from 'vitest';
import {
  createProviders,
  createResendProvider,
  createWahaProvider,
} from '../src/modules/automation/providers.js';
import { loadEnv } from '../src/config/env.js';
import { TEST_SECRETS } from './helpers.js';

/**
 * Contract tests with controlled HTTP responses. No request leaves the machine:
 * `fetch` is replaced by a mock that records what would have been sent.
 */

const job = { _id: 'job1', idempotencyKey: 'rentflow-abc123', template: 'reservation_confirmed' };
const email = { to: 'casey@example.com', subject: 'Hi', text: 'Plain', html: '<p>Plain</p>' };
const API_KEY = 're_test_not_a_real_key_000000';

const respond = (status, body) =>
  vi.fn(
    async () =>
      new Response(body === undefined ? '' : JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  );

describe('Resend adapter', () => {
  const make = (fetchImpl) =>
    createResendProvider({ apiKey: API_KEY, from: 'RentFlow <n@example.test>', fetchImpl });

  it('sends the documented request with an idempotency key', async () => {
    const fetchImpl = respond(200, { id: 'msg_123' });
    const result = await make(fetchImpl).send(email, job);
    expect(result).toEqual({
      outcome: 'delivered',
      environment: 'live', // the official endpoint
      provider: 'resend',
      providerMessageId: 'msg_123',
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://api.resend.com/emails');
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${API_KEY}`,
      'Idempotency-Key': 'rentflow-abc123',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(init.body)).toEqual({
      from: 'RentFlow <n@example.test>',
      to: ['casey@example.com'],
      subject: 'Hi',
      html: '<p>Plain</p>',
      text: 'Plain',
    });
  });

  it.each([
    [429, { name: 'rate_limit_exceeded', message: 'Too many requests' }, 'retryable'],
    [500, { name: 'internal_server_error', message: 'oops' }, 'retryable'],
    [503, undefined, 'retryable'],
    [409, { name: 'concurrent_idempotent_requests', message: 'in flight' }, 'retryable'],
    // Phase 10B (AUTO-10B-02): Resend already processed a request with this key, so the
    // original email may have been sent — never classified as definitely unsent.
    [409, { name: 'invalid_idempotent_request', message: 'different payload' }, 'uncertain'],
    [422, { name: 'validation_error', message: 'Invalid `to` field' }, 'permanent'],
    [401, { name: 'missing_api_key', message: 'Missing API key' }, 'permanent'],
    [403, { name: 'invalid_api_key', message: 'API key is invalid' }, 'permanent'],
  ])('HTTP %i → %s', async (status, body, outcome) => {
    const result = await make(respond(status, body)).send(email, job);
    expect(result.outcome).toBe(outcome);
    expect(JSON.stringify(result)).not.toContain(API_KEY);
  });

  it('treats a 200 without a message id as uncertain', async () => {
    expect((await make(respond(200, {})).send(email, job)).outcome).toBe('uncertain');
  });

  it('timeouts and network errors are retryable (safe with the idempotency key)', async () => {
    const timeout = vi.fn(async () => {
      throw Object.assign(new Error('The operation was aborted due to timeout'), {
        name: 'TimeoutError',
      });
    });
    expect(await make(timeout).send(email, job)).toMatchObject({
      outcome: 'retryable',
      errorCode: 'TIMEOUT',
    });
    const network = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    expect((await make(network).send(email, job)).outcome).toBe('retryable');
  });
});

describe('WAHA adapter', () => {
  const make = (fetchImpl, apiKey = 'waha-test-key') =>
    createWahaProvider({
      baseUrl: 'http://127.0.0.1:3000/',
      session: 'default',
      apiKey,
      fetchImpl,
    });
  const wa = { to: '+923001234567', text: 'Your reservation is confirmed' };

  it('calls POST /api/sendText with session, chatId and X-Api-Key', async () => {
    const fetchImpl = respond(201, { id: { _serialized: 'true_923001234567@c.us_ABC' } });
    const result = await make(fetchImpl).send(wa, job);
    expect(result).toMatchObject({
      outcome: 'delivered',
      provider: 'waha',
      providerMessageId: 'true_923001234567@c.us_ABC',
    });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:3000/api/sendText');
    expect(init.headers['X-Api-Key']).toBe('waha-test-key');
    expect(JSON.parse(init.body)).toEqual({
      session: 'default',
      chatId: '923001234567@c.us',
      text: 'Your reservation is confirmed',
    });
  });

  it('reads the message id defensively (shape not fixed by the docs)', async () => {
    expect((await make(respond(200, { id: 'plain-id' })).send(wa, job)).providerMessageId).toBe(
      'plain-id',
    );
    expect((await make(respond(200, { key: { id: 'k1' } })).send(wa, job)).providerMessageId).toBe(
      'k1',
    );
    expect((await make(respond(200, {})).send(wa, job)).outcome).toBe('delivered');
  });

  it('refuses invalid numbers without calling WAHA', async () => {
    const fetchImpl = respond(200, {});
    expect((await make(fetchImpl).send({ ...wa, to: 'abc' }, job)).errorCode).toBe('INVALID_PHONE');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [401, 'permanent'],
    [422, 'permanent'],
    [463, 'permanent'], // WhatsApp reach-out timelock: never retried automatically
    [475, 'permanent'], // account capped
    [429, 'retryable'],
    [500, 'uncertain'], // may have been sent; WAHA has no idempotency key
  ])('HTTP %i → %s', async (status, outcome) => {
    expect((await make(respond(status, { message: 'x' })).send(wa, job)).outcome).toBe(outcome);
  });

  it('a refused connection is retryable; a timeout is uncertain', async () => {
    const refused = vi.fn(async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    });
    expect((await make(refused).send(wa, job)).outcome).toBe('retryable');
    const timeout = vi.fn(async () => {
      throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
    });
    expect((await make(timeout).send(wa, job)).outcome).toBe('uncertain');
  });
});

describe('provider selection and configuration', () => {
  const base = { MONGODB_URI: 'mongodb://127.0.0.1/x', ...TEST_SECRETS };

  it('defaults to email capture and WhatsApp disabled; nothing live without explicit config', () => {
    const env = loadEnv(base);
    const providers = createProviders(env);
    expect(providers.email.name).toBe('capture');
    expect(providers.whatsapp.name).toBe('disabled');
    expect(env.DELIVERY_OWNER).toBe('express');
  });

  it('requires credentials for live providers and a token for n8n ownership', () => {
    expect(() => loadEnv({ ...base, EMAIL_PROVIDER: 'resend' })).toThrow(/RESEND_API_KEY/);
    expect(() => loadEnv({ ...base, WHATSAPP_PROVIDER: 'waha' })).toThrow(/WAHA_BASE_URL/);
    expect(() => loadEnv({ ...base, DELIVERY_OWNER: 'n8n' })).toThrow(/N8N_SERVICE_TOKEN/);
    expect(() => loadEnv({ ...base, N8N_SERVICE_TOKEN: 'short' })).toThrow(/32 characters/);
  });

  it('describes configured live providers without claiming they work', () => {
    const env = loadEnv({
      ...base,
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: API_KEY,
      WHATSAPP_PROVIDER: 'waha',
      WAHA_BASE_URL: 'http://127.0.0.1:3000',
    });
    const providers = createProviders(env);
    for (const provider of [providers.email, providers.whatsapp]) {
      const described = provider.describe();
      expect(described.state).toBe('configured');
      expect(described.detail).toMatch(/not verified/);
      expect(JSON.stringify(described)).not.toContain(API_KEY);
    }
  });
});
