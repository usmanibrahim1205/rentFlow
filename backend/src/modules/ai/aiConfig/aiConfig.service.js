import mongoose from 'mongoose';
import { ApiError } from '../../../utils/ApiError.js';
import { AiProviderConfig } from './aiConfig.model.js';
import { createCredentialCipher, maskKey } from './credentialCipher.js';

/**
 * AI provider configuration (System Settings → AI configuration).
 *
 * RentFlow has ONE AI provider, Google Gemini. Its API key and model can come
 * from two places, in this order:
 *
 *   1. the vendor portal — saved encrypted in MongoDB (aiproviderconfigs);
 *   2. the environment — AI_PROVIDER=gemini with GEMINI_API_KEY + GEMINI_MODEL
 *      (the original configuration, kept as the compatible fallback).
 *
 * AI_PROVIDER=mock (development/tests) always wins outside production, so the
 * deterministic test assistant is never replaced by a real model by accident.
 *
 * The store keeps the decrypted key in this process's memory only, refreshes
 * it from the database at most every `refreshMs` (so several API processes
 * converge on a change), and exposes nothing but masked status to callers
 * outside the AI providers. A new key is checked against Google BEFORE it is
 * saved: a key Google rejects never replaces a working configuration.
 */

export const AI_PROVIDER_INFO = Object.freeze({
  id: 'gemini',
  name: 'Google Gemini',
  api: 'Gemini API (generativelanguage.googleapis.com)',
  keyConsole: 'Google AI Studio → API keys',
});

/** Recommended in docs/AI-CUSTOMER.md ("Model selection"); a suggestion, never applied silently. */
export const RECOMMENDED_MODEL = 'gemini-3.5-flash-lite';
export const MODEL_ID = /^[a-z0-9][a-z0-9.-]{2,80}$/;

const TEST_TIMEOUT_MS = 10_000;

/** User-facing outcomes of a connection test. Provider messages are never passed through. */
export const TEST_MESSAGES = Object.freeze({
  OK: 'Connected. Google accepted the key and the model is available.',
  MOCK: 'The deterministic mock assistant is active (AI_PROVIDER=mock); there is no provider to contact.',
  AUTH_FAILED:
    'Google rejected this API key. Check that it was copied completely and that it belongs to a project with the Gemini API enabled.',
  MODEL_UNAVAILABLE:
    'The key works, but this model is not available to it. Check the model id against Google’s current model list.',
  MODEL_NOT_GENERATIVE: 'This model cannot generate text. Choose a Gemini text model.',
  RATE_LIMITED: 'Google is rate-limiting this key at the moment. Wait a minute and test again.',
  TIMEOUT: 'Google did not answer within 10 seconds. Check the server’s internet connection.',
  PROVIDER_UNREACHABLE: 'RentFlow could not reach Google’s AI service from the server.',
  PROVIDER_ERROR: 'Google’s AI service returned an error. Try again shortly.',
  INVALID_REQUEST: 'Google could not process the test request. Check the key and model id.',
});

const outcome = (code, model, extra = {}) => ({
  ok: code === 'OK' || code === 'MOCK',
  code,
  message: TEST_MESSAGES[code] ?? TEST_MESSAGES.PROVIDER_ERROR,
  model: model ?? null,
  testedAt: new Date().toISOString(),
  ...extra,
});

function classify(status, body) {
  const text = `${body?.error?.status ?? ''} ${body?.error?.message ?? ''} ${JSON.stringify(
    body?.error?.details ?? '',
  )}`;
  if (status === 400 && /API_KEY_INVALID|API key not valid|API key expired/i.test(text)) {
    return 'AUTH_FAILED';
  }
  if (status === 401 || status === 403) return 'AUTH_FAILED';
  if (status === 404) return 'MODEL_UNAVAILABLE';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 408 || status === 504) return 'TIMEOUT';
  if (status === 400) return 'INVALID_REQUEST';
  return 'PROVIDER_ERROR';
}

export function createAiConfigStore({ env, fetchImpl = fetch, refreshMs = 30_000 } = {}) {
  const cipher = createCredentialCipher(env);
  const baseUrl = String(env.GEMINI_API_BASE_URL ?? 'https://generativelanguage.googleapis.com');
  const root = baseUrl.replace(/\/+$/, '');
  const mockActive = env.AI_PROVIDER === 'mock' && !env.isProduction;
  const envConfigured =
    env.AI_PROVIDER === 'gemini' && Boolean(env.GEMINI_API_KEY && env.GEMINI_MODEL);

  // In-memory state. `portal.apiKey` is the decrypted key (null if it cannot be decrypted).
  let portal = null;
  let envTest = null;
  let loadedAt = 0;
  let pending = null;

  const connected = () => mongoose.connection.readyState === 1;

  async function refresh() {
    if (!connected()) return;
    const doc = await AiProviderConfig.findById('gemini')
      .select('+secret')
      .populate('updatedBy', 'fullName')
      .lean();
    portal = doc
      ? {
          model: doc.model,
          apiKey: cipher.decrypt(doc.secret),
          last4: doc.last4,
          updatedAt: doc.updatedAt,
          updatedBy: doc.updatedBy?.fullName ?? null,
          lastTest: doc.lastTest ?? null,
          version: `${new Date(doc.updatedAt).getTime()}`,
        }
      : null;
    loadedAt = Date.now();
  }

  /** Reloads from the database when the cached copy is older than `refreshMs`. Never throws. */
  function maybeRefresh() {
    if (Date.now() - loadedAt < refreshMs || !connected()) return Promise.resolve();
    pending ??= refresh()
      .catch(() => {
        // Keep the last known configuration; never log the document.
        console.warn('AI configuration could not be reloaded; keeping the previous one.');
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }

  /**
   * What the AI providers use right now. Contains the key: for the provider
   * adapters in this process only — never serialise it.
   */
  function effective() {
    if (mockActive) return { provider: 'mock', source: 'mock', model: null, version: 'mock' };
    if (portal?.apiKey) {
      return {
        provider: 'gemini',
        source: 'portal',
        apiKey: portal.apiKey,
        model: portal.model,
        version: `portal:${portal.version}`,
      };
    }
    if (envConfigured) {
      return {
        provider: 'gemini',
        source: 'environment',
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_MODEL,
        version: 'environment',
      };
    }
    return { provider: 'disabled', source: 'none', model: null, version: 'none' };
  }

  /** Server-side check: GET models/{model} with the key (no tokens are generated). */
  async function testConnection({ apiKey, model }) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TEST_TIMEOUT_MS);
    let response;
    try {
      response = await fetchImpl(`${root}/v1beta/models/${encodeURIComponent(model)}`, {
        method: 'GET',
        headers: { 'x-goog-api-key': apiKey },
        signal: controller.signal,
      });
    } catch {
      return outcome(controller.signal.aborted ? 'TIMEOUT' : 'PROVIDER_UNREACHABLE', model);
    } finally {
      clearTimeout(timer);
    }
    const body = await response.json().catch(() => null);
    if (!response.ok) return outcome(classify(response.status, body), model);
    const methods = body?.supportedGenerationMethods;
    if (Array.isArray(methods) && !methods.includes('generateContent')) {
      return outcome('MODEL_NOT_GENERATIVE', model);
    }
    return outcome('OK', model, {
      ...(typeof body?.displayName === 'string' && { displayName: body.displayName.slice(0, 80) }),
    });
  }

  const testRecord = (result, source) => ({
    ok: result.ok,
    code: result.code,
    model: result.model,
    source,
    at: new Date(result.testedAt),
  });

  /** Masked status for the portal. Never contains a key. */
  function status() {
    const active = effective();
    return {
      provider: AI_PROVIDER_INFO,
      active: {
        source: active.source, // portal | environment | mock | none
        enabled: active.provider !== 'disabled',
        isRealAi: active.provider === 'gemini',
        model: active.model,
        inspectionModel:
          active.provider === 'gemini' ? (env.GEMINI_INSPECTION_MODEL ?? active.model) : null,
      },
      saved: portal
        ? {
            model: portal.model,
            keyHint: maskKey(portal.last4),
            readable: Boolean(portal.apiKey),
            updatedAt: portal.updatedAt,
            updatedBy: portal.updatedBy,
            lastTest: portal.lastTest,
          }
        : null,
      environment: {
        aiProvider: env.AI_PROVIDER,
        configured: envConfigured,
        model: env.GEMINI_MODEL ?? null,
        lastTest: envTest,
      },
      encryption: { algorithm: 'AES-256-GCM', keySource: cipher.source },
      recommendedModel: RECOMMENDED_MODEL,
    };
  }

  function requireDatabase() {
    if (!connected()) {
      throw new ApiError(503, 'DATABASE_UNAVAILABLE', 'The database is not available right now.');
    }
  }

  /** Tests a candidate key (not saved) or, without one, the configuration in use. */
  async function test({ apiKey, model } = {}) {
    await maybeRefresh();
    if (apiKey) {
      return testConnection({
        apiKey,
        model: model ?? portal?.model ?? env.GEMINI_MODEL ?? RECOMMENDED_MODEL,
      });
    }
    const active = effective();
    if (active.provider === 'mock') return outcome('MOCK', null);
    if (active.provider !== 'gemini') {
      throw new ApiError(
        409,
        'AI_NOT_CONFIGURED',
        'No API key is configured yet. Enter a key to test it.',
      );
    }
    const result = await testConnection({ apiKey: active.apiKey, model: model ?? active.model });
    if (active.source === 'portal') {
      await AiProviderConfig.updateOne(
        { _id: 'gemini' },
        { $set: { lastTest: testRecord(result, 'portal') } },
        { timestamps: false },
      );
      await refresh();
    } else {
      envTest = testRecord(result, 'environment');
    }
    return result;
  }

  /**
   * Saves a key and/or model. The combination is tested first; nothing is
   * written unless Google accepts it, so a bad replacement never overwrites a
   * working configuration.
   */
  async function save({ apiKey, model, user }) {
    requireDatabase();
    await refresh();
    const key = apiKey ?? portal?.apiKey;
    if (!key) {
      throw new ApiError(
        400,
        'AI_KEY_REQUIRED',
        portal
          ? 'The saved key can no longer be decrypted on this server. Enter the API key again.'
          : 'Enter an API key to save the configuration.',
      );
    }
    const result = await testConnection({ apiKey: key, model });
    if (!result.ok) {
      throw new ApiError(422, 'AI_KEY_REJECTED', result.message, [
        { location: 'body', path: apiKey ? 'apiKey' : 'model', message: result.message },
        { code: result.code, testedAt: result.testedAt },
      ]);
    }
    const set = {
      model,
      updatedBy: user._id,
      lastTest: testRecord(result, 'portal'),
      ...(apiKey && { secret: cipher.encrypt(apiKey), last4: apiKey.slice(-4) }),
    };
    await AiProviderConfig.updateOne({ _id: 'gemini' }, { $set: set }, { upsert: true });
    await refresh();
    return { configuration: status(), test: result };
  }

  /** Removes the saved key: the environment configuration (if any) takes over again. */
  async function remove() {
    requireDatabase();
    await AiProviderConfig.deleteOne({ _id: 'gemini' });
    await refresh();
    return { configuration: status() };
  }

  return { effective, refresh, maybeRefresh, status, test, save, remove, testConnection };
}
