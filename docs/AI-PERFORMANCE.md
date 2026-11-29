# AI performance and efficiency (Phase 10C)

Measured on 2026-11-29 with `gemini-3.5-flash-lite` (free tier) on a throwaway database and a
synthetic catalogue (`backend/scripts/ai-eval.js --live`).

- **Token counts** are **measured provider usage** (`usageMetadata.promptTokenCount`,
  `candidatesTokenCount` + `thoughtsTokenCount`) unless marked _estimated_.
- **Character counts** are measured from the request bodies or the source.
- **No cost figures** are given. The free tier is free of charge, and no paid price was applied.

## 1. Baseline (before Phase 10C changes)

Two runs on the unchanged Phase 10B code: `results/live-baseline.json` and
`live-baseline-diag.json`.

| Scenario               | Model rounds | HTTP | Input tokens | Output | Elapsed | Outcome                        |
| ---------------------- | ------------ | ---- | ------------ | ------ | ------- | ------------------------------ |
| L-CON-01 (wedding)     | 4            | 4    | 15,974       | 679    | 7.8 s   | **degraded** (answer rejected) |
| L-CON-01 (diagnostic)  | 4            | 4    | 13,111       | 676    | 9.2 s   | **degraded**                   |
| L-PKG-01 (podcast)     | 3            | 3    | 8,338        | 230    | 3.4 s   | ok                             |
| L-SUP-01 (reservation) | 2            | 2    | 4,848        | 123    | 2.2 s   | ok                             |

**Per-round input**, from round 1 onward:

- **Round 1:** 2,246–2,323 tokens. This is the system instruction (2,867 chars), the tool
  declarations (5,720 chars) and the user turn.
- **Growth:** about 300–900 tokens per round, because each round re-sends the conversation including tool results.

Example: L-CON-01 grew 2,283 → 3,971 → 4,658 → 5,062.

The earlier figure ("6–7 rounds, ~20,000 tokens") came from Phase 8, which used a different
catalogue and code. Today's baseline wedding request needed 4 rounds and 13–16k tokens. Two of
those rounds were wasted on validation **rejections**:

- **Rejection 1:** the recommendation was only in the text, so its correct figures were refused.
- **Rejection 2:** the availability claim in the retry was not bound to any structured item.

Repeated identical tool calls were **not** observed. The repeats were different searches.

## 2. Orchestration analysis

| Cause of extra rounds (observed)                                  | Evidence                                                   | Change                                                                                                          |
| ----------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Correct answers rejected by over-strict grounding                 | L-CON-01 baseline: 2 of 4 rounds were rejections           | Items named in the text are cited, and their figures bound to them                                              |
| Model explores one search per round, then asks for a third search | 7 of 9 final scenarios hit the 2-search cap                | Cap kept, since it stops exploration. **Not solved:** the refused round still costs a round                     |
| Model quotes items that RentFlow quotes itself                    | L-CON-01: 2 × `calculateQuote`; L-ESS-01: quote first      | Prompt says the quote and availability are fetched automatically. Gemini still called them (no effect observed) |
| Identical calls with different argument order                     | Not observed live. Possible with a cache keyed on raw JSON | Canonical cache key (DET-EFF-01)                                                                                |
| Tool results re-sent each round                                   | Search result with 5 items: 3,238 chars                    | Image URL and ISO timestamps no longer sent to the model                                                        |
| Unneeded tool declarations                                        | All 13 tools on every round                                | Catalogue intents omit the four customer-record tools                                                           |
| Sequential tool execution within a round                          | Latency only                                               | Read-only calls of one round run concurrently, deduplicated in flight                                           |
| Provider ignoring "answer only"                                   | Scripted (deterministic)                                   | The loop stops at once instead of spending the remaining call budget (DET-EFF-04)                               |

These are not caches across requests. Availability, quotations and reservation facts are fetched
fresh in every request (DET-GRD-04). Validation was not weakened to save rounds, and the new
entity-binding checks are stricter.

## 3. Payload measurements (deterministic, from source)

| Item                                          | Before (2465821) | After (Phase 10C)                          |
| --------------------------------------------- | ---------------- | ------------------------------------------ |
| System instruction                            | 2,867 chars      | **3,505** chars (+638: grounding guidance) |
| Tool declarations, free chat / rental pages   | 5,720            | 5,720                                      |
| Tool declarations, catalogue intents          | 5,720            | **4,995** (−725)                           |
| Fixed per-round payload, free chat            | 8,587            | **9,225** (+638)                           |
| Fixed per-round payload, catalogue intents    | 8,587            | **8,500** (−87)                            |
| `searchEquipment` result, 5 items with images | 3,238            | **2,723** (−16 %)                          |
| `calculateQuote` result, 1 line               | 880              | **649** (−26 %)                            |

The added guidance makes every free-chat round about 160 tokens larger (_estimated_ at 4
characters per token). The result savings apply only once results are in the context. The net
effect per request depends on the round count.

## 4. Final measurements (after the changes) — comparable scenarios

`results/live-final.json`. Identical prompts and seed for the comparable rows.

| Scenario | Rounds (before → after) | Input tokens (before → after) | Elapsed            | Outcome (before → after) |
| -------- | ----------------------- | ----------------------------- | ------------------ | ------------------------ |
| L-CON-01 | 4 → **6**               | 15,974 / 13,111 → **21,788**  | 7.8 / 9.2 → 11.3 s | degraded → **ok**        |
| L-PKG-01 | 3 → 3                   | 8,338 → 8,137 (−2.4 %)        | 3.4 → 3.9 s        | ok → ok                  |
| L-SUP-01 | 2 → _not executed_      | —                             | —                  | —                        |

All final live scenarios:

| Scenario | Rounds | HTTP | Input  | Output | Elapsed | Per-round input                 | Repeated identical calls |
| -------- | ------ | ---- | ------ | ------ | ------- | ------------------------------- | ------------------------ |
| L-CON-01 | 6      | 6    | 21,788 | 794    | 11.3 s  | 2,417 → 4,375                   | 0                        |
| L-CON-02 | 3      | 3    | 8,081  | 392    | 5.1 s   | 2,379 → 2,918                   | 0                        |
| L-CON-03 | 4      | 4    | 13,536 | 655    | 5.2 s   | 2,375 → 4,060                   | 0                        |
| L-PKG-01 | 3      | 3    | 8,137  | 417    | 3.9 s   | 2,274 → 2,959                   | 0                        |
| L-PKG-02 | 2      | 3    | 5,850  | 411    | 5.7 s   | 2,300 → 3,550 (one 429 retried) | 0                        |
| L-ESS-01 | 5      | 5    | 14,123 | 413    | 5.4 s   | 2,293 → 3,178                   | 0                        |
| L-ESS-02 | 6      | 6    | 16,581 | 412    | 6.0 s   | 2,340 → 3,168                   | 0                        |
| L-CMP-01 | 4      | 4    | 11,368 | 1,085  | 5.6 s   | 2,237 → 3,546                   | 0                        |
| L-ALT-01 | 2      | 5    | 5,492  | 38     | 8.7 s   | 2,316 → 3,176, then 3 × 429     | 0                        |

Against the efficiency targets:

- **Simple question, 1–2 rounds:** met in the baseline (L-SUP-01, 2). No final sample.
- **Standard recommendation, 2–4 rounds:**
  - met by L-CON-02 (3) and L-CON-03 (4);
  - **not** met by L-CON-01 (6). Gemini made 3 searches and 2 quotes, one per round, and did not batch.
- **Complex package or comparison, 3–5 rounds:**
  - met by L-PKG-01 (3), L-PKG-02 (2), L-ESS-01 (5) and L-CMP-01 (4);
  - **not** met by L-ESS-02 (6), which spent one round on a rejected answer with an invented slug.

**Conclusion.** The phase removed the _validation-caused_ failures. Comparable answers are now
accepted where the baseline was degraded. It did **not** reduce model rounds or input tokens for
the wedding request: the successful answer cost more than the failed baseline. Every
identical-call repeat was eliminated, but Gemini produced no identical repeats in these runs.

The remaining extra rounds are model behaviour:

- one function call per round;
- quoting despite the guidance;
- a third search request.

No latency or cost improvement is claimed.

## 5. Provider overload and failure handling

Live: one isolated 429 was retried successfully (L-PKG-02). Then three consecutive
`429 "You exceeded your current quota"` responses came back (L-ALT-01). RentFlow surfaced them as
`503 AI_RATE_LIMITED` (retryable), stored nothing, and the runner stopped (`REPEATED_429`).
RentFlow did not switch models or providers.

Deterministic coverage:

- `PROVIDER_ERROR` 503;
- `RATE_LIMITED` and `TIMEOUT`;
- malformed output twice, which falls back to the safe answer;
- an invalid or unknown tool;
- repeated calls;
- tool execution failure;
- request-budget exhaustion with retries (HTTP attempts ≤ budget + 2);
- usage-limit exhaustion under concurrency;
- a provider ignoring the answer-only restriction.

In each of these cases RentFlow gave an honest error or the safe answer, invented nothing, and the
rental workflows kept working (`aiEvaluation.test.js › provider failures`, `aiProvider.test.js`).

## 6. Usage accounting

- Usage counters stay atomic per user, allowance group and bucket.
- Every request reserves a row before it starts.
- `AiRequestLog` records rounds (`providerCalls`), HTTP attempts including retries, tool calls and tokens.

Phase 10C changes:

- **Rejection reasons:** the stored tool-call metadata of an assistant message now records why an
  answer was rejected (`problems`, at most 4 × 160 characters of validation text, no prompts).
- **Final rejection:** a final rejection is now logged too, so `toolCalls` can be one higher for degraded answers.

Concurrent execution within a round does not change the counting: tool limits are decided
before the calls run. The limits and allowances themselves are unchanged (DET-SEC-04).

## 7. Phase 10C provider usage (cumulative ledger)

| Run           | Scenarios                        | HTTP requests | Of which 429 | Input tokens          | Output tokens |
| ------------- | -------------------------------- | ------------- | ------------ | --------------------- | ------------- |
| baseline      | 3                                | 9             | 0            | 29,160                | 1,032         |
| baseline-diag | 1                                | 4             | 0            | 13,111                | 676           |
| final         | 9                                | 39            | 4            | 104,956               | 4,617         |
| **Total**     | 13 runs of 10 distinct scenarios | **52 / 100**  | 4            | **147,227 / 250,000** | 6,325         |

No billing was enabled. The provider's quota, not the project budget, ended the run.

## 8. Remaining bottlenecks and free-tier limits

- Gemini Flash-Lite issues one function call per round and rarely batches. Each extra lookup is
  a full round, and the whole context is re-sent. The next candidate changes have not been tried
  or measured:
  - server-side prefetch of the details or quote for top search results;
  - a single combined "search and quote" tool for dated requests.
- The guidance added to the system instruction costs about 160 tokens per free-chat round.
- **Free-tier quota.** The free-tier quota is not published for this model and was exhausted after about 50 requests in
  about 35 minutes. Under real use, expect `AI_RATE_LIMITED` errors. A production deployment needs
  a paid tier, a shared quota guard, or both (Phase 10D).
- **Measurement scope.** Latency figures are single runs on one machine and include the in-memory database. They are
  not load measurements.
