import { AiProviderError } from './providers.js';

/**
 * The one bounded tool loop used by every AI feature (customer assistant,
 * vendor analytics questions, inspection, maintenance and insight analysis).
 *
 *   provider round → tool calls → authorised tools → … → final tool
 *   → (mandatory data) → validation → result | one correction | safe fallback
 *
 * Bounds: tool calls, provider HTTP calls INCLUDING retries
 * (`maxProviderCalls`), a wall-clock deadline, one correction attempt, and a
 * per-tool timeout. Identical tool calls in one request are answered from a
 * cache instead of re-executing (and never re-sent as new work).
 */

const TOOL_TIMEOUT_MS = 8000;
const MAX_CORRECTIONS = 1;

const withTimeout = (promise, ms, onTimeout) =>
  Promise.race([
    promise,
    new Promise((resolve) => {
      setTimeout(() => resolve(onTimeout()), ms).unref?.();
    }),
  ]);

const add = (a, b) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

export async function runToolLoop({
  provider,
  system,
  turns,
  tools, // declarations sent to the provider (must include finalTool)
  finalTool = 'respond',
  execute, // async (call) => { ok, data } | { ok:false, error }
  isKnownTool,
  beforeValidate = async () => {}, // mandatory data (may run tools via `log`)
  validate, // async (args) => { response } | { problems }
  fallback, // () => safe response
  limits,
  signal,
  progress = {},
  // Optional per-tool caps, e.g. { searchEquipment: 2 } (live run: one search per round).
  perToolLimits = {},
}) {
  const toolLog = [];
  const usage = { inputTokens: null, outputTokens: null, totalTokens: null };
  Object.assign(progress, { usage, toolLog, providerCalls: 0, httpAttempts: 0 });
  const cache = new Map();
  const deadlineAt = Date.now() + limits.deadlineMs;
  let model = provider.model;
  let corrections = 0;
  let forceFinal = false;
  const dataCalls = () =>
    toolLog.filter((t) => !t.cached && !t.auto && t.name !== finalTool).length;
  const done = (response, degraded, reason = null) => ({
    response,
    degraded,
    reason,
    toolLog,
    usage,
    providerCalls: progress.providerCalls,
    httpAttempts: progress.httpAttempts,
    model,
  });

  for (let round = 0; round < limits.maxToolCalls + MAX_CORRECTIONS + 2; round += 1) {
    if (signal?.aborted) throw new AiProviderError('CANCELLED', 'The request was cancelled');
    const remaining = limits.maxProviderCalls - progress.httpAttempts;
    if (remaining <= 0) return done(fallback(), true, 'PROVIDER_CALL_BUDGET');
    if (Date.now() >= deadlineAt)
      throw new AiProviderError('TIMEOUT', 'The request deadline was reached');

    let result;
    try {
      result = await provider.generate({
        system,
        turns,
        tools,
        allowedTools: forceFinal ? [finalTool] : undefined,
        maxOutputTokens: limits.maxOutputTokens,
        signal,
        maxRetries: Math.max(0, Math.min(limits.maxRetries, remaining - 1)),
        deadlineAt,
      });
    } catch (error) {
      progress.httpAttempts += error?.attempts ?? 1;
      throw error;
    }
    progress.httpAttempts += result.attempts ?? 1;
    progress.providerCalls += 1;
    model = result.model ?? model;
    usage.inputTokens = add(usage.inputTokens, result.usage?.inputTokens ?? null);
    usage.outputTokens = add(usage.outputTokens, result.usage?.outputTokens ?? null);
    usage.totalTokens = add(usage.totalTokens, result.usage?.totalTokens ?? null);

    const calls = (result.calls ?? []).slice(0, 8);
    const finalCall =
      calls.find((c) => c.name === finalTool) ??
      (calls.length === 0 ? { id: null, name: finalTool, args: { message: result.text } } : null);
    if (calls.length) turns.push({ role: 'model', calls, text: result.text, raw: result.raw });

    if (finalCall) {
      await beforeValidate(finalCall.args ?? {}, (entry) => toolLog.push(entry));
      const checked = await validate(finalCall.args ?? {});
      if (checked.response) return done(checked.response, false);
      if (corrections >= MAX_CORRECTIONS || !calls.length)
        return done(fallback(), true, 'UNVERIFIABLE');
      corrections += 1;
      toolLog.push({ name: finalTool, ok: false, errorCode: 'RESPONSE_REJECTED', durationMs: 0 });
      forceFinal = true; // the correction must be an answer, not more exploration
      turns.push({
        role: 'tool',
        results: calls.map((c) => ({
          id: c.id,
          name: c.name,
          response:
            c === finalCall
              ? {
                  ok: false,
                  error: {
                    code: 'RESPONSE_REJECTED',
                    message: `Rejected. Fix these and call ${finalTool} again using only tool results.`,
                    problems: checked.problems,
                  },
                }
              : { ok: false, error: { code: 'SKIPPED', message: 'Not executed' } },
        })),
      });
      continue;
    }

    const results = [];
    for (const call of calls) {
      const started = Date.now();
      const signature = `${call.name}:${JSON.stringify(call.args ?? {})}`;
      let response;
      let cached = false;
      if (cache.has(signature)) {
        // Same call in the same request: reuse the result, do not run it again.
        response = { ...cache.get(signature), note: 'Same call already answered; result reused.' };
        cached = true;
        // A repeat brings no new information: the next round must be the answer
        // (live run: repeats otherwise cost whole extra rounds).
        forceFinal = true;
        cache.set(`${signature}#n`, (cache.get(`${signature}#n`) ?? 0) + 1);
      } else if (
        perToolLimits[call.name] !== undefined &&
        toolLog.filter((t) => t.name === call.name && !t.cached && !t.auto).length >=
          perToolLimits[call.name]
      ) {
        response = {
          ok: false,
          error: {
            code: 'TOOL_LIMIT',
            message: `${call.name} was already used enough. Answer with the results you have.`,
          },
        };
        forceFinal = true;
      } else if (dataCalls() >= limits.maxToolCalls) {
        response = {
          ok: false,
          error: { code: 'TOOL_LIMIT', message: `Limit reached. Call ${finalTool} now.` },
        };
        forceFinal = true;
      } else if (!isKnownTool(call.name)) {
        response = {
          ok: false,
          error: { code: 'UNKNOWN_TOOL', message: 'That tool does not exist.' },
        };
      } else {
        response = await withTimeout(execute(call), TOOL_TIMEOUT_MS, () => ({
          ok: false,
          error: { code: 'TOOL_TIMEOUT', message: 'The tool took too long.' },
        }));
        cache.set(signature, response);
      }
      toolLog.push({
        name: String(call.name).slice(0, 60),
        ok: Boolean(response.ok),
        errorCode: response.ok ? null : (response.error?.code ?? 'ERROR'),
        durationMs: Date.now() - started,
        ...(cached && { cached: true }),
      });
      results.push({ id: call.id, name: call.name, response });
    }
    turns.push({ role: 'tool', results });
    if (dataCalls() >= limits.maxToolCalls) forceFinal = true;
  }
  return done(fallback(), true, 'ROUND_LIMIT');
}
