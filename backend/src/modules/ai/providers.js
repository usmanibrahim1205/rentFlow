/**
 * Replaceable AI provider adapters (Phase 7). The orchestrator talks to every
 * provider through one neutral interface:
 *
 *   provider.generate({
 *     system,          // system instruction text
 *     turns,           // [{ role: 'user', text }
 *                      //  | { role: 'model', calls: [{ id, name, args }], text, raw }
 *                      //  | { role: 'tool', results: [{ id, name, response }] }]
 *     tools,           // [{ name, description, parameters (JSON Schema) }]
 *     allowedTools,    // optional subset the model may call this round
 *     maxOutputTokens,
 *     signal,          // AbortSignal: the customer went away
 *   }) → { calls, text, raw, usage: { inputTokens, outputTokens, totalTokens }, finishReason, model }
 *
 * Failures are thrown as AiProviderError with a stable `code`. Adapters never
 * log or return credentials. Every provider says what it is (`kind`):
 * 'gemini' = a real model, 'mock' = deterministic test output — never shown
 * to customers as real AI.
 */

export class AiProviderError extends Error {
  constructor(code, message, { retryable = false, status = null } = {}) {
    super(message);
    this.name = 'AiProviderError';
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

/** Codes the rest of the application understands. */
export const AI_ERROR_CODES = Object.freeze([
  'AI_DISABLED',
  'RATE_LIMITED',
  'TIMEOUT',
  'CANCELLED',
  'MODEL_UNAVAILABLE',
  'AUTH_FAILED',
  'BILLING_REQUIRED',
  'SAFETY_BLOCKED',
  'OUTPUT_TRUNCATED',
  'MALFORMED_RESPONSE',
  'INVALID_REQUEST',
  'PROVIDER_ERROR',
]);

const trim = (value, max = 300) => String(value ?? '').slice(0, max);
const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new AiProviderError('CANCELLED', 'The request was cancelled'));
      },
      { once: true },
    );
  });

// ---- disabled ----------------------------------------------------------------------

export function createDisabledAiProvider() {
  return {
    kind: 'disabled',
    model: null,
    describe: () => ({
      provider: 'disabled',
      model: null,
      state: 'disabled',
      detail:
        'AI features are turned off (AI_PROVIDER=disabled). The rest of RentFlow works normally.',
    }),
    async generate() {
      throw new AiProviderError('AI_DISABLED', 'The AI assistant is not enabled');
    },
  };
}

// ---- Google Gemini (REST generateContent) --------------------------------------------

const BLOCKING_FINISH = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
]);
const MALFORMED_FINISH = new Set([
  'MALFORMED_FUNCTION_CALL',
  'UNEXPECTED_TOOL_CALL',
  'TOO_MANY_TOOL_CALLS',
  'MISSING_THOUGHT_SIGNATURE',
  'MALFORMED_RESPONSE',
]);

/** Neutral turns → Gemini `contents`. Model turns are echoed back exactly as received. */
export function toGeminiContents(turns) {
  return turns.map((turn) => {
    if (turn.role === 'user') {
      // Images (multimodal) travel as inline data parts, already validated,
      // size-bounded and stripped of metadata by the caller (see images.js).
      return {
        role: 'user',
        parts: [
          ...(turn.images ?? []).map((img) => ({
            inlineData: { mimeType: img.mimeType, data: img.data },
          })),
          { text: turn.text },
        ],
      };
    }
    if (turn.role === 'model') {
      return (
        turn.raw ?? {
          role: 'model',
          parts: [
            ...(turn.text ? [{ text: turn.text }] : []),
            ...turn.calls.map((c) => ({
              functionCall: { name: c.name, args: c.args, ...(c.id && { id: c.id }) },
            })),
          ],
        }
      );
    }
    // Function results travel in a 'user' content (as the official SDK sends them).
    return {
      role: 'user',
      parts: turn.results.map((r) => ({
        functionResponse: { name: r.name, response: r.response, ...(r.id && { id: r.id }) },
      })),
    };
  });
}

function classifyHttpError(status, body) {
  const message = trim(body?.error?.message ?? `HTTP ${status}`);
  if (status === 429)
    return new AiProviderError('RATE_LIMITED', message, { retryable: true, status });
  if (status === 408 || status === 504)
    return new AiProviderError('TIMEOUT', message, { retryable: true, status });
  if (status === 500 || status === 503)
    return new AiProviderError('PROVIDER_ERROR', message, { retryable: true, status });
  if (status === 404) return new AiProviderError('MODEL_UNAVAILABLE', message, { status });
  if (status === 401 || status === 403)
    return new AiProviderError('AUTH_FAILED', message, { status });
  if (status === 402) return new AiProviderError('BILLING_REQUIRED', message, { status });
  if (status === 400) return new AiProviderError('INVALID_REQUEST', message, { status });
  return new AiProviderError('PROVIDER_ERROR', message, { retryable: status >= 500, status });
}

/** Parses a generateContent response body into the neutral result. */
export function parseGeminiResponse(body, model) {
  if (!body || typeof body !== 'object') {
    throw new AiProviderError('MALFORMED_RESPONSE', 'The AI provider returned no JSON body');
  }
  if (body.promptFeedback?.blockReason) {
    throw new AiProviderError(
      'SAFETY_BLOCKED',
      `The request was blocked by the provider (${trim(body.promptFeedback.blockReason, 40)})`,
    );
  }
  const candidate = Array.isArray(body.candidates) ? body.candidates[0] : null;
  if (!candidate) throw new AiProviderError('MALFORMED_RESPONSE', 'No candidate in the response');
  const finishReason = typeof candidate.finishReason === 'string' ? candidate.finishReason : null;
  if (BLOCKING_FINISH.has(finishReason)) {
    throw new AiProviderError('SAFETY_BLOCKED', `The response was blocked (${finishReason})`);
  }
  if (MALFORMED_FINISH.has(finishReason)) {
    throw new AiProviderError(
      'MALFORMED_RESPONSE',
      `The model produced an invalid call (${finishReason})`,
      {
        retryable: true,
      },
    );
  }
  const parts = Array.isArray(candidate.content?.parts) ? candidate.content.parts : [];
  const calls = [];
  let text = '';
  for (const part of parts) {
    if (!part || typeof part !== 'object' || part.thought === true) continue;
    if (part.functionCall) {
      const { name, args, id } = part.functionCall;
      if (
        typeof name !== 'string' ||
        (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args)))
      ) {
        throw new AiProviderError('MALFORMED_RESPONSE', 'Malformed function call');
      }
      calls.push({ id: typeof id === 'string' ? id : null, name, args: args ?? {} });
    } else if (typeof part.text === 'string') {
      text += part.text;
    }
  }
  if (calls.length === 0 && finishReason === 'MAX_TOKENS') {
    throw new AiProviderError('OUTPUT_TRUNCATED', 'The response exceeded the output limit');
  }
  if (calls.length === 0 && !text.trim()) {
    throw new AiProviderError('MALFORMED_RESPONSE', 'The response contained no usable content');
  }
  const u = body.usageMetadata ?? {};
  const num = (v) => (Number.isFinite(v) ? v : null);
  return {
    calls,
    text,
    // Echoed back unchanged in the next round of THIS request (thought
    // signatures); never stored.
    raw: candidate.content?.role ? candidate.content : { role: 'model', parts },
    finishReason,
    model: typeof body.modelVersion === 'string' ? body.modelVersion : model,
    usage: {
      inputTokens: num(u.promptTokenCount),
      outputTokens:
        num(u.candidatesTokenCount) !== null || num(u.thoughtsTokenCount) !== null
          ? (num(u.candidatesTokenCount) ?? 0) + (num(u.thoughtsTokenCount) ?? 0)
          : null,
      totalTokens: num(u.totalTokenCount),
    },
  };
}

/**
 * POST {base}/v1beta/models/{model}:generateContent with `x-goog-api-key`
 * (field names verified against the official @google/genai SDK 3.6.1 and the
 * Gemini API reference). Function calling is forced (mode ANY): the model
 * either calls a catalogue tool or the final `respond` tool, so its answer is
 * always structured. Sampling parameters are deliberately not sent (newer
 * Gemini models ignore or reject custom temperature values).
 */
export function createGeminiProvider({
  apiKey,
  model,
  baseUrl = 'https://generativelanguage.googleapis.com',
  timeoutMs = 25_000,
  maxRetries = 1,
  fetchImpl = fetch,
  random = Math.random,
}) {
  const root = String(baseUrl).replace(/\/+$/, '');
  const url = `${root}/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  async function once(body, signal, attemptTimeoutMs) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch {
      if (signal?.aborted) throw new AiProviderError('CANCELLED', 'The request was cancelled');
      if (controller.signal.aborted) {
        throw new AiProviderError('TIMEOUT', `No response within ${attemptTimeoutMs} ms`, {
          retryable: true,
        });
      }
      throw new AiProviderError('PROVIDER_ERROR', 'Could not reach the AI provider', {
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    const json = await response.json().catch(() => null);
    if (!response.ok) {
      const error = classifyHttpError(response.status, json);
      const after = Number(response.headers?.get?.('retry-after'));
      if (Number.isFinite(after) && after > 0) error.retryAfterMs = Math.min(after * 1000, 10_000);
      throw error;
    }
    return parseGeminiResponse(json, model);
  }

  return {
    kind: 'gemini',
    model,
    describe: () => ({
      provider: 'gemini',
      model,
      state: apiKey && model ? 'configured' : 'misconfigured',
      detail:
        apiKey && model
          ? `Google Gemini (${model}). Configured — RentFlow reports live status only from real requests.`
          : 'GEMINI_API_KEY or GEMINI_MODEL is missing.',
    }),
    /**
     * Per-call overrides: `maxRetries` (the orchestrator's remaining provider-call
     * budget) and `deadlineAt` (epoch ms; no attempt or backoff runs past it).
     * The result and any thrown error carry `attempts` (HTTP requests made).
     */
    async generate({
      system,
      turns,
      tools,
      allowedTools,
      maxOutputTokens,
      signal,
      maxRetries: retriesOverride,
      deadlineAt = null,
    }) {
      const retryLimit = Math.max(0, Math.min(maxRetries, retriesOverride ?? maxRetries));
      const body = {
        systemInstruction: { parts: [{ text: system }] },
        contents: toGeminiContents(turns),
        tools: [
          {
            functionDeclarations: tools.map((t) => ({
              name: t.name,
              description: t.description,
              parametersJsonSchema: t.parameters,
            })),
          },
        ],
        toolConfig: {
          functionCallingConfig: {
            mode: 'ANY',
            ...(allowedTools?.length && { allowedFunctionNames: allowedTools }),
          },
        },
        generationConfig: { maxOutputTokens },
      };
      let attempt = 0;
      for (;;) {
        const left = deadlineAt ? deadlineAt - Date.now() : timeoutMs;
        if (left <= 0) {
          throw Object.assign(new AiProviderError('TIMEOUT', 'The request deadline was reached'), {
            attempts: attempt,
          });
        }
        try {
          const result = await once(body, signal, Math.min(timeoutMs, left));
          return { ...result, attempts: attempt + 1 };
        } catch (error) {
          error.attempts = attempt + 1;
          const wait =
            error.retryAfterMs ?? Math.round(2000 * 2 ** attempt * (0.8 + random() * 0.4));
          const retry =
            error instanceof AiProviderError &&
            error.retryable &&
            attempt < retryLimit &&
            !signal?.aborted &&
            (!deadlineAt || Date.now() + wait < deadlineAt);
          if (!retry) throw error;
          attempt += 1;
          // Bounded exponential backoff with jitter (~2 s, ~4 s), or the
          // provider's Retry-After (capped at 10 s); never past the deadline.
          await sleep(wait, signal);
        }
      }
    },
  };
}

// ---- scripted (backend tests) ------------------------------------------------------------

/**
 * Test double: each generate() call consumes the next step. A step is a
 * result object, an Error to throw, or a function(request) returning either.
 * Requests are recorded so tests can inspect exactly what was sent.
 */
export function createScriptedAiProvider(steps, { model = 'scripted-test-model' } = {}) {
  const requests = [];
  return {
    kind: 'mock',
    model,
    requests,
    describe: () => ({ provider: 'mock', model, state: 'mock', detail: 'Scripted test provider.' }),
    async generate(request) {
      requests.push(structuredClone({ ...request, signal: undefined }));
      if (request.signal?.aborted) throw new AiProviderError('CANCELLED', 'Cancelled');
      const step = steps.length > 1 ? steps.shift() : steps[0];
      const value = typeof step === 'function' ? await step(request) : step;
      if (value instanceof Error) throw value;
      return {
        calls: [],
        text: '',
        raw: null,
        finishReason: 'STOP',
        model,
        attempts: 1,
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        ...value,
      };
    },
  };
}
