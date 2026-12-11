/**
 * AI configuration from the vendor portal (System Settings → AI configuration):
 * encrypted storage, masked responses, vendor-only access, server-side
 * connection tests, "a rejected key never replaces a working one", persistence
 * across a restart, the environment fallback, and — most importantly — that
 * the saved key is the one the real AI providers send to Gemini.
 * Google is replaced by a controlled fetch: no network, no real keys.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createAiProvider } from '../src/modules/ai/ai.routes.js';
import { AiProviderConfig } from '../src/modules/ai/aiConfig/aiConfig.model.js';
import { createAiConfigStore } from '../src/modules/ai/aiConfig/aiConfig.service.js';
import { createCredentialCipher } from '../src/modules/ai/aiConfig/credentialCipher.js';
import { createProviders } from '../src/modules/automation/providers.js';
import { createVendorAiProviders } from '../src/modules/vendorAi/vendorAi.routes.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { signInAs } from './aiHelpers.js';

// Fake, test-only values shaped like Gemini keys. Never real credentials.
const GOOD_KEY = 'AIzaTEST-good-key-not-real-000000000001';
const SECOND_KEY = 'AIzaTEST-good-key-not-real-000000000002';
const BAD_KEY = 'AIzaTEST-rejected-key-not-real-0000099';
const ENV_KEY = 'AIzaTEST-environment-key-not-real-00042';
const ACCEPTED = new Set([GOOD_KEY, SECOND_KEY, ENV_KEY]);
const MODEL = 'gemini-test-flash-lite';

const json = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Stands in for Google: models.get (connection test) and generateContent. */
function fakeGoogle() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const key = init.headers['x-goog-api-key'];
    calls.push({ url: String(url), method: init.method, key });
    if (!ACCEPTED.has(key)) {
      return json(400, {
        error: {
          code: 400,
          message: 'API key not valid. Please pass a valid API key.',
          status: 'INVALID_ARGUMENT',
          details: [{ reason: 'API_KEY_INVALID' }],
        },
      });
    }
    if (String(url).includes('gemini-missing')) {
      return json(404, { error: { code: 404, message: 'not found', status: 'NOT_FOUND' } });
    }
    if (String(url).endsWith(':generateContent')) {
      return json(200, {
        candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 },
      });
    }
    return json(200, {
      name: `models/${MODEL}`,
      displayName: 'Gemini Test Flash-Lite',
      supportedGenerationMethods: ['generateContent', 'countTokens'],
    });
  };
  return { calls, fetchImpl };
}

async function makeApp(overrides = {}, google = fakeGoogle()) {
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-aiconfig-'));
  const env = testEnv({
    UPLOAD_DIR: uploadDir,
    EMAIL_PROVIDER: 'capture',
    WHATSAPP_PROVIDER: 'capture',
    AI_PROVIDER: 'disabled',
    ...overrides,
  });
  const aiConfig = createAiConfigStore({ env, fetchImpl: google.fetchImpl });
  const app = createApp(env, {
    providers: createProviders(env),
    aiConfig,
    aiProvider: createAiProvider(env, { store: aiConfig, fetchImpl: google.fetchImpl }),
    vendorAiProviders: createVendorAiProviders(env, {
      store: aiConfig,
      fetchImpl: google.fetchImpl,
    }),
  });
  await aiConfig.refresh();
  return {
    app,
    env,
    google,
    aiConfig,
    cleanup: () => rm(uploadDir, { recursive: true, force: true }),
  };
}

const generateOnce = (provider) =>
  provider.generate({
    system: 'test',
    turns: [{ role: 'user', text: 'hi' }],
    tools: [{ name: 'respond', description: 'd', parameters: { type: 'object' } }],
    maxOutputTokens: 64,
  });

describe('credential cipher', () => {
  const env = testEnv();
  it('round-trips with a fresh IV and refuses another key or tampering', () => {
    const cipher = createCredentialCipher(env);
    const a = cipher.encrypt(GOOD_KEY);
    const b = cipher.encrypt(GOOD_KEY);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toContain(GOOD_KEY);
    expect(cipher.decrypt(a)).toBe(GOOD_KEY);

    const other = createCredentialCipher(
      testEnv({ AI_CONFIG_ENCRYPTION_KEY: 'another-ai-config-key-0123456789abcdefXYZ' }),
    );
    expect(other.keyId).not.toBe(cipher.keyId);
    expect(other.decrypt(a)).toBeNull();
    expect(other.decrypt({ ...a, keyId: other.keyId })).toBeNull();

    const flipped = Buffer.from(a.ciphertext, 'base64');
    flipped[0] ^= 1;
    expect(cipher.decrypt({ ...a, ciphertext: flipped.toString('base64') })).toBeNull();
  });
});

describe('System Settings → AI configuration', () => {
  let ctx;
  let vendor;

  beforeAll(async () => {
    await connectTestDatabase();
    ctx = await makeApp();
    vendor = await signInAs(ctx.app, 'vendor', 'Admin Vendor');
  });
  afterAll(async () => {
    await ctx?.cleanup();
    await dropTestDatabase();
  });

  it('is restricted to signed-in vendors', async () => {
    const anonymous = await request(ctx.app).get('/api/v1/vendor/settings/ai');
    expect(anonymous.status).toBe(401);
    const customer = await signInAs(ctx.app, 'customer');
    expect((await customer.api.get('/vendor/settings/ai')).status).toBe(403);
    const put = await customer.api.put('/vendor/settings/ai', { apiKey: GOOD_KEY, model: MODEL });
    expect(put.status).toBe(403);
    // CSRF is required for writes even for a vendor.
    const noCsrf = await vendor.api.agent
      .put('/api/v1/vendor/settings/ai')
      .send({ apiKey: GOOD_KEY, model: MODEL });
    expect(noCsrf.status).toBe(403);
    expect(await AiProviderConfig.countDocuments()).toBe(0);
  });

  it('starts unconfigured: the assistant is off and says so', async () => {
    const res = await vendor.api.get('/vendor/settings/ai');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.configuration).toMatchObject({
      provider: { id: 'gemini', name: 'Google Gemini' },
      active: { source: 'none', enabled: false, isRealAi: false },
      saved: null,
      encryption: { algorithm: 'AES-256-GCM', keySource: 'JWT_SECRET' },
    });
    const customer = await signInAs(ctx.app, 'customer');
    const status = await customer.api.get('/customer/ai/status');
    expect(status.body.status.enabled).toBe(false);
  });

  it('validates input without echoing the submitted key', async () => {
    const res = await vendor.api.put('/vendor/settings/ai', {
      apiKey: 'has spaces in it but is long enough',
      model: MODEL,
    });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).not.toContain('has spaces');
    const badModel = await vendor.api.put('/vendor/settings/ai', {
      apiKey: GOOD_KEY,
      model: 'Not a model!',
    });
    expect(badModel.status).toBe(422);
    expect(JSON.stringify(badModel.body)).not.toContain(GOOD_KEY);
  });

  it('refuses a key Google rejects and saves nothing', async () => {
    const res = await vendor.api.put('/vendor/settings/ai', { apiKey: BAD_KEY, model: MODEL });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('AI_KEY_REJECTED');
    expect(res.body.error.details[1].code).toBe('AUTH_FAILED');
    expect(JSON.stringify(res.body)).not.toContain(BAD_KEY);
    expect(await AiProviderConfig.countDocuments()).toBe(0);
  });

  it('saves an accepted key encrypted, returns only a masked hint, and the AI uses it', async () => {
    const res = await vendor.api.put('/vendor/settings/ai', { apiKey: GOOD_KEY, model: MODEL });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toContain(GOOD_KEY);
    expect(res.body.test).toMatchObject({ ok: true, code: 'OK' });
    expect(res.body.configuration.active).toMatchObject({
      source: 'portal',
      enabled: true,
      isRealAi: true,
      model: MODEL,
    });
    expect(res.body.configuration.saved).toMatchObject({
      model: MODEL,
      keyHint: `••••${GOOD_KEY.slice(-4)}`,
      readable: true,
      updatedBy: 'Admin Vendor',
      lastTest: { ok: true, code: 'OK' },
    });

    // At rest: ciphertext only, and the secret is not selected by default.
    const raw = await AiProviderConfig.collection.findOne({ _id: 'gemini' });
    expect(JSON.stringify(raw)).not.toContain(GOOD_KEY);
    expect(raw.secret).toMatchObject({ iv: expect.any(String), tag: expect.any(String) });
    const plain = await AiProviderConfig.findById('gemini').lean();
    expect(plain.secret).toBeUndefined();

    // The customer assistant and the vendor AI now run on Gemini with THIS key.
    const customer = await signInAs(ctx.app, 'customer');
    const status = await customer.api.get('/customer/ai/status');
    expect(status.body.status).toMatchObject({ enabled: true, isRealAi: true, source: 'gemini' });
    expect(JSON.stringify(status.body)).not.toContain(GOOD_KEY);

    ctx.google.calls.length = 0;
    await generateOnce(ctx.app.locals.aiProvider);
    await generateOnce(ctx.app.locals.vendorAiProviders.text);
    const generations = ctx.google.calls.filter((c) => c.url.endsWith(':generateContent'));
    expect(generations).toHaveLength(2);
    expect(generations.every((c) => c.key === GOOD_KEY && c.url.includes(MODEL))).toBe(true);

    const vendorStatus = await vendor.api.get('/vendor/ai/vendor-status');
    expect(vendorStatus.body.text).toMatchObject({ enabled: true, isRealAi: true, model: MODEL });
  });

  it('never lets a rejected replacement overwrite the working key', async () => {
    const res = await vendor.api.put('/vendor/settings/ai', { apiKey: BAD_KEY, model: MODEL });
    expect(res.status).toBe(422);
    const missingModel = await vendor.api.put('/vendor/settings/ai', { model: 'gemini-missing' });
    expect(missingModel.status).toBe(422);
    expect(missingModel.body.error.details[1].code).toBe('MODEL_UNAVAILABLE');

    const status = await vendor.api.get('/vendor/settings/ai');
    expect(status.body.configuration.saved).toMatchObject({
      model: MODEL,
      keyHint: `••••${GOOD_KEY.slice(-4)}`,
    });
    ctx.google.calls.length = 0;
    await generateOnce(ctx.app.locals.aiProvider);
    expect(ctx.google.calls.at(-1).key).toBe(GOOD_KEY);
  });

  it('tests the saved configuration, or a candidate key without saving it', async () => {
    const saved = await vendor.api.post('/vendor/settings/ai/check', {});
    expect(saved.status).toBe(200);
    expect(saved.body.test).toMatchObject({ ok: true, code: 'OK', model: MODEL });
    expect(saved.body.configuration.saved.lastTest).toMatchObject({ ok: true });

    const candidate = await vendor.api.post('/vendor/settings/ai/check', { apiKey: BAD_KEY });
    expect(candidate.status).toBe(200);
    expect(candidate.body.test).toMatchObject({ ok: false, code: 'AUTH_FAILED' });
    expect(candidate.body.test.message).not.toMatch(/API key not valid/); // our wording only
    expect(candidate.body.configuration.saved.keyHint).toBe(`••••${GOOD_KEY.slice(-4)}`);
  });

  it('updates the model alone with the saved key, and replaces the key when asked', async () => {
    const model = await vendor.api.put('/vendor/settings/ai', { model: 'gemini-other-model' });
    expect(model.status).toBe(200);
    expect(model.body.configuration.saved).toMatchObject({
      model: 'gemini-other-model',
      keyHint: `••••${GOOD_KEY.slice(-4)}`,
    });
    const key = await vendor.api.put('/vendor/settings/ai', { apiKey: SECOND_KEY, model: MODEL });
    expect(key.status).toBe(200);
    expect(key.body.configuration.saved.keyHint).toBe(`••••${SECOND_KEY.slice(-4)}`);
    ctx.google.calls.length = 0;
    await generateOnce(ctx.app.locals.aiProvider);
    expect(ctx.google.calls.at(-1).key).toBe(SECOND_KEY);
  });

  it('persists across a restart, and asks for re-entry when the encryption key changed', async () => {
    const restarted = createAiConfigStore({ env: ctx.env });
    await restarted.refresh();
    expect(restarted.effective()).toMatchObject({ source: 'portal', apiKey: SECOND_KEY });

    const rotated = createAiConfigStore({
      env: testEnv({ JWT_SECRET: 'rotated-jwt-secret-0123456789abcdef0123456789ab' }),
    });
    await rotated.refresh();
    expect(rotated.effective().provider).toBe('disabled');
    expect(rotated.status().saved).toMatchObject({ readable: false });
  });

  it('removing the saved key turns AI off again when the environment has none', async () => {
    const res = await vendor.api.delete('/vendor/settings/ai');
    expect(res.status).toBe(200);
    expect(res.body.configuration).toMatchObject({ saved: null, active: { source: 'none' } });
    expect(await AiProviderConfig.countDocuments()).toBe(0);
    const test = await vendor.api.post('/vendor/settings/ai/check', {});
    expect(test.status).toBe(409);
    expect(test.body.error.code).toBe('AI_NOT_CONFIGURED');
  });
});

describe('environment fallback and precedence', () => {
  beforeAll(connectTestDatabase);
  afterAll(dropTestDatabase);

  it('uses the environment key until a portal key is saved, and again after removal', async () => {
    const ctx = await makeApp({
      AI_PROVIDER: 'gemini',
      GEMINI_API_KEY: ENV_KEY,
      GEMINI_MODEL: 'gemini-env-model',
    });
    try {
      const vendor = await signInAs(ctx.app, 'vendor');
      let status = (await vendor.api.get('/vendor/settings/ai')).body.configuration;
      expect(status.active).toMatchObject({ source: 'environment', model: 'gemini-env-model' });
      expect(status.environment).toMatchObject({ configured: true, model: 'gemini-env-model' });
      expect(JSON.stringify(status)).not.toContain(ENV_KEY);

      await generateOnce(ctx.app.locals.aiProvider);
      expect(ctx.google.calls.at(-1).key).toBe(ENV_KEY);

      expect(
        (await vendor.api.put('/vendor/settings/ai', { apiKey: GOOD_KEY, model: MODEL })).status,
      ).toBe(200);
      await generateOnce(ctx.app.locals.aiProvider);
      expect(ctx.google.calls.at(-1).key).toBe(GOOD_KEY);

      status = (await vendor.api.delete('/vendor/settings/ai')).body.configuration;
      expect(status.active.source).toBe('environment');
      await generateOnce(ctx.app.locals.aiProvider);
      expect(ctx.google.calls.at(-1).key).toBe(ENV_KEY);
    } finally {
      await ctx.cleanup();
    }
  });

  it('keeps the deterministic mock in development and tests', () => {
    const env = testEnv({ AI_PROVIDER: 'mock' });
    const store = createAiConfigStore({ env });
    expect(createAiProvider(env, { store }).kind).toBe('mock');
    expect(store.status().active.source).toBe('mock');
  });
});
