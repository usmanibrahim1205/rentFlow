/**
 * Gemini provider adapter contract tests (no network): controlled fetch
 * responses stand in for the Gemini API. These prove the request we build
 * and how every documented failure is classified — NOT real model quality.
 */
import { describe, expect, it } from 'vitest';
import { EnvValidationError } from '../src/config/env.js';
import { createAiProvider } from '../src/modules/ai/ai.routes.js';
import {
  AiProviderError,
  createGeminiProvider,
  parseGeminiResponse,
  toGeminiContents,
} from '../src/modules/ai/providers.js';
import { testEnv } from './helpers.js';

const KEY = 'test-gemini-key-not-real-0123456789';
const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

function recordingFetch(responses) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = responses.length > 1 ? responses.shift() : responses[0];
    if (typeof next === 'function') return next(url, init);
    if (next instanceof Error) throw next;
    return next;
  };
  return { calls, fetchImpl };
}

const provider = (fetchImpl, extra = {}) =>
  createGeminiProvider({
    apiKey: KEY,
    model: 'gemini-test-flash-lite',
    fetchImpl,
    timeoutMs: 200,
    maxRetries: 1,
    random: () => 0,
    ...extra,
  });

const request = (extra = {}) => ({
  system: 'You are a test.',
  turns: [{ role: 'user', text: 'Hello' }],
  tools: [
    { name: 'searchEquipment', description: 'd', parameters: { type: 'object', properties: {} } },
  ],
  maxOutputTokens: 256,
  ...extra,
});

const success = {
  candidates: [
    {
      content: {
        role: 'model',
        parts: [
          { thought: true, text: 'hidden reasoning must be ignored' },
          {
            functionCall: { id: 'c1', name: 'searchEquipment', args: { query: 'camera' } },
            thoughtSignature: 'sig',
          },
        ],
      },
      finishReason: 'STOP',
    },
  ],
  usageMetadata: {
    promptTokenCount: 120,
    candidatesTokenCount: 30,
    thoughtsTokenCount: 5,
    totalTokenCount: 155,
  },
  modelVersion: 'gemini-test-flash-lite-001',
};

describe('Gemini adapter: request and response', () => {
  it('sends the documented generateContent request with the key in a header only', async () => {
    const { calls, fetchImpl } = recordingFetch([json(200, success)]);
    const result = await provider(fetchImpl).generate(request({ allowedTools: ['respond'] }));
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-test-flash-lite:generateContent',
    );
    expect(calls[0].init.headers['x-goog-api-key']).toBe(KEY);
    expect(calls[0].init.body).not.toContain(KEY);
    expect(calls[0].body).toMatchObject({
      systemInstruction: { parts: [{ text: 'You are a test.' }] },
      contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
      tools: [
        {
          functionDeclarations: [
            { name: 'searchEquipment', parametersJsonSchema: { type: 'object' } },
          ],
        },
      ],
      toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['respond'] } },
      generationConfig: { maxOutputTokens: 256 },
    });
    expect(calls[0].body.generationConfig.temperature).toBeUndefined();
    expect(result.calls).toEqual([
      { id: 'c1', name: 'searchEquipment', args: { query: 'camera' } },
    ]);
    expect(result.text).toBe(''); // thought text is never surfaced
    expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 35, totalTokens: 155 });
    expect(result.model).toBe('gemini-test-flash-lite-001');
  });

  it('echoes the model turn unchanged and sends function results as a user turn', () => {
    const raw = success.candidates[0].content;
    const contents = toGeminiContents([
      { role: 'user', text: 'Hi' },
      { role: 'model', calls: [], raw },
      { role: 'tool', results: [{ id: 'c1', name: 'searchEquipment', response: { ok: true } }] },
    ]);
    expect(contents[1]).toBe(raw); // includes the thought signature
    expect(contents[2]).toEqual({
      role: 'user',
      parts: [{ functionResponse: { name: 'searchEquipment', response: { ok: true }, id: 'c1' } }],
    });
  });
});

describe('Gemini adapter: failures', () => {
  const failsWith = async (responses, code, extra) => {
    const { fetchImpl, calls } = recordingFetch(responses);
    const error = await provider(fetchImpl, extra)
      .generate(request())
      .catch((e) => e);
    expect(error).toBeInstanceOf(AiProviderError);
    expect(error.code).toBe(code);
    expect(String(error.message)).not.toContain(KEY);
    return calls;
  };

  it('rate limiting is retried a bounded number of times, then reported', async () => {
    const calls = await failsWith(
      [json(429, { error: { message: 'Resource exhausted' } })],
      'RATE_LIMITED',
    );
    expect(calls).toHaveLength(2); // 1 + maxRetries
    const once = await failsWith([json(429, {})], 'RATE_LIMITED', { maxRetries: 0 });
    expect(once).toHaveLength(1);
  });

  it('a transient error followed by success succeeds', async () => {
    const { fetchImpl, calls } = recordingFetch([json(503, {}), json(200, success)]);
    const result = await provider(fetchImpl).generate(request());
    expect(calls).toHaveLength(2);
    expect(result.calls[0].name).toBe('searchEquipment');
  });

  it('times out a request that never answers', async () => {
    const hang = (url, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    await failsWith([hang], 'TIMEOUT', { maxRetries: 0, timeoutMs: 30 });
  });

  it('cancels when the customer goes away', async () => {
    const controller = new AbortController();
    const hang = (url, init) =>
      new Promise((_, reject) =>
        init.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      );
    const { fetchImpl } = recordingFetch([hang]);
    const pending = provider(fetchImpl, { timeoutMs: 5000 }).generate(
      request({ signal: controller.signal }),
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('classifies unavailable models, auth, billing and invalid requests (no retry)', async () => {
    expect(
      await failsWith([json(404, { error: { message: 'model not found' } })], 'MODEL_UNAVAILABLE'),
    ).toHaveLength(1);
    expect(await failsWith([json(403, {})], 'AUTH_FAILED')).toHaveLength(1);
    expect(await failsWith([json(402, {})], 'BILLING_REQUIRED')).toHaveLength(1);
    expect(await failsWith([json(400, {})], 'INVALID_REQUEST')).toHaveLength(1);
  });

  it('rejects malformed and safety-blocked responses', async () => {
    await failsWith([new Response('not json', { status: 200 })], 'MALFORMED_RESPONSE');
    await failsWith([json(200, { candidates: [] })], 'MALFORMED_RESPONSE');
    await failsWith(
      [
        json(200, {
          candidates: [{ content: { parts: [{ functionCall: { name: 'x', args: [1] } }] } }],
        }),
      ],
      'MALFORMED_RESPONSE',
    );
    await failsWith([json(200, { promptFeedback: { blockReason: 'SAFETY' } })], 'SAFETY_BLOCKED');
    await failsWith(
      [json(200, { candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }] })],
      'SAFETY_BLOCKED',
    );
    await failsWith(
      [json(200, { candidates: [{ content: { parts: [] }, finishReason: 'MAX_TOKENS' }] })],
      'OUTPUT_TRUNCATED',
    );
  });

  it('overload (503) is retried patiently, honouring Retry-After (found in the live run)', async () => {
    const overloaded = () =>
      json(
        503,
        {
          error: {
            code: 503,
            message: 'This model is currently experiencing high demand.',
            status: 'UNAVAILABLE',
          },
        },
        { 'Retry-After': '0.05' },
      );
    const { fetchImpl, calls } = recordingFetch([overloaded(), overloaded(), json(200, success)]);
    const started = Date.now();
    const result = await provider(fetchImpl, { maxRetries: 2 }).generate(request());
    expect(calls).toHaveLength(3);
    expect(Date.now() - started).toBeLessThan(1500); // used Retry-After, not the long backoff
    expect(result.calls[0].name).toBe('searchEquipment');
  });

  it('network failures are retryable provider errors', async () => {
    const calls = await failsWith([new TypeError('fetch failed')], 'PROVIDER_ERROR');
    expect(calls).toHaveLength(2);
  });

  it('parses responses without usage metadata', () => {
    const parsed = parseGeminiResponse(
      { candidates: [{ content: { parts: [{ text: 'Hello' }] }, finishReason: 'STOP' }] },
      'm',
    );
    expect(parsed).toMatchObject({
      text: 'Hello',
      calls: [],
      usage: { inputTokens: null, totalTokens: null },
    });
  });
});

describe('AI configuration', () => {
  it('requires a key and an explicit model for Gemini; no model is hard-coded', () => {
    expect(() => testEnv({ AI_PROVIDER: 'gemini' })).toThrow(EnvValidationError);
    expect(() => testEnv({ AI_PROVIDER: 'gemini', GEMINI_API_KEY: KEY })).toThrow(/GEMINI_MODEL/);
    const env = testEnv({
      AI_PROVIDER: 'gemini',
      GEMINI_API_KEY: KEY,
      GEMINI_MODEL: 'gemini-x-flash-lite',
    });
    expect(createAiProvider(env).describe()).toMatchObject({
      provider: 'gemini',
      state: 'configured',
    });
    expect(JSON.stringify(createAiProvider(env).describe())).not.toContain(KEY);
  });

  it('defaults to disabled, and the mock provider is refused in production', () => {
    expect(createAiProvider(testEnv()).kind).toBe('disabled');
    expect(() =>
      testEnv({
        NODE_ENV: 'production',
        AI_PROVIDER: 'mock',
        JWT_SECRET: 'p'.repeat(40),
        CSRF_SECRET: 'q'.repeat(40),
      }),
    ).toThrow(/mock AI provider/);
    expect(createAiProvider(testEnv({ AI_PROVIDER: 'mock' })).kind).toBe('mock');
  });
});
