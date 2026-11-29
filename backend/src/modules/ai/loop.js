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

/** Order-independent JSON for cache keys: {a,b} and {b,a} are the same call. */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(',')}}`;
  return JSON.stringify(value ?? null);
}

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

    // Phase 10C: once only the final answer is allowed, a provider that still asks for
    // tools is not given more rounds (no loop until the call budget runs out).
    if (forceFinal && !finalCall) return done(fallback(), true, 'FINAL_ANSWER_NOT_GIVEN');

    if (finalCall) {
      await beforeValidate(finalCall.args ?? {}, (entry) => toolLog.push(entry));
      const checked = await validate(finalCall.args ?? {});
      if (checked.response) return done(checked.response, false);
      // Bounded diagnostics: which validation rules rejected the answer (Phase 10C evaluation).
      const rejected = {
        name: finalTool,
        ok: false,
        errorCode: 'RESPONSE_REJECTED',
        durationMs: 0,
        problems: (checked.problems ?? []).slice(0, 4).map((p) => String(p).slice(0, 160)),
      };
      if (corrections >= MAX_CORRECTIONS || !calls.length) {
        toolLog.push(rejected);
        return done(fallback(), true, 'UNVERIFIABLE');
      }
      corrections += 1;
      toolLog.push(rejected);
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

    // Phase 10C: decide every call's disposition in order (limits stay deterministic),
    // then run the authorised read-only calls of this round concurrently. Identical
    // calls (same name and canonical arguments) run once, in this round or earlier.
    const planned = [];
    let plannedRuns = 0;
    const inRound = new Map();
    for (const call of calls) {
      const signature = `${call.name}:${canonical(call.args ?? {})}`;
      const used = (name) =>
        toolLog.filter((t) => t.name === name && !t.cached && !t.auto).length +
        planned.filter((x) => x.kind === 'run' && x.call.name === name).length;
      if (cache.has(signature) || inRound.has(signature)) {
        // A repeat brings no new information: the next round must be the answer
        // (live run: repeats otherwise cost whole extra rounds).
        forceFinal = true;
        planned.push({ call, signature, kind: 'cached' });
      } else if (
        perToolLimits[call.name] !== undefined &&
        used(call.name) >= perToolLimits[call.name]
      ) {
        forceFinal = true;
        planned.push({
          call,
          kind: 'refused',
          response: {
            ok: false,
            error: {
              code: 'TOOL_LIMIT',
              message: `${call.name} was already used enough. Answer with the results you have.`,
            },
          },
        });
      } else if (dataCalls() + plannedRuns >= limits.maxToolCalls) {
        forceFinal = true;
        planned.push({
          call,
          kind: 'refused',
          response: {
            ok: false,
            error: { code: 'TOOL_LIMIT', message: `Limit reached. Call ${finalTool} now.` },
          },
        });
      } else if (!isKnownTool(call.name)) {
        planned.push({
          call,
          kind: 'refused',
          response: {
            ok: false,
            error: { code: 'UNKNOWN_TOOL', message: 'That tool does not exist.' },
          },
        });
      } else {
        plannedRuns += 1;
        const started = Date.now();
        const pending = withTimeout(execute(call), TOOL_TIMEOUT_MS, () => ({
          ok: false,
          error: { code: 'TOOL_TIMEOUT', message: 'The tool took too long.' },
        })).then((response) => ({ response, durationMs: Date.now() - started }));
        inRound.set(signature, pending);
        planned.push({ call, signature, kind: 'run', pending });
      }
    }
    const settled = await Promise.all(planned.map((x) => (x.kind === 'run' ? x.pending : null)));
    planned.forEach((x, i) => {
      if (x.kind === 'run') cache.set(x.signature, settled[i].response);
    });
    const results = [];
    for (const [i, x] of planned.entries()) {
      let response;
      let durationMs = 0;
      if (x.kind === 'run') ({ response, durationMs } = settled[i]);
      else if (x.kind === 'cached')
        // Same call in the same request: reuse the result, do not run it again.
        response = {
          ...cache.get(x.signature),
          note: 'Same call already answered; result reused.',
        };
      else response = x.response;
      toolLog.push({
        name: String(x.call.name).slice(0, 60),
        ok: Boolean(response.ok),
        errorCode: response.ok ? null : (response.error?.code ?? 'ERROR'),
        durationMs,
        ...(x.kind === 'cached' && { cached: true }),
      });
      results.push({ id: x.call.id, name: x.call.name, response });
    }
    turns.push({ role: 'tool', results });
    if (dataCalls() >= limits.maxToolCalls) forceFinal = true;
  }
  return done(fallback(), true, 'ROUND_LIMIT');
}
