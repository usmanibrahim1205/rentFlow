# Phase 10C live evaluation budget

Written on 2026-11-29, **before** any Phase 10C live provider request.

## Authorisation and provider conditions

- **Credential:** the existing `GEMINI_API_KEY` in `backend/.env`, which the project lead authorised for
  bounded live checks in Phases 7 and 8. It was not requested, displayed, copied or changed. The
  runner reads it from the environment and scrubs it from every log line and result file.
- **Model:** `gemini-3.5-flash-lite` (the configured RentFlow recommendation). RentFlow never
  switches models by itself.
- **Tier:** free (unpaid) tier only. No billing was enabled and no paid service was activated.
  This phase cannot see the project's billing status. If a request fails with `402 BILLING_REQUIRED`,
  the runner stops.
- **Reviewed on 2026-11-29.** The `ai.google.dev` pages now redirect to `aistudio.google.com/docs`:
  - **Rate limits:** the public page lists no free-tier RPM/TPM/RPD figures for this model. Limits
    are per project and visible only in AI Studio, and the page says they "are not guaranteed".
    The runner therefore pauses 6 s between scenarios and stops after three consecutive 429/503
    responses.
  - **Data use, unpaid services:** Google may use prompts and responses to improve its products,
    and human reviewers may read them. The terms say not to submit sensitive, confidential or
    personal information. **Only synthetic data is sent:**
    - fictional users with `@eval.invalid` addresses, which never reach the provider anyway;
    - a seeded synthetic catalogue;
    - drawn SVG inspection images.
  - **Pricing:** 3.5 Flash-Lite input and output are "Free of charge" on the free tier.

## Limits (whichever is reached first)

| Limit                                 | Maximum | Enforcement                                                                                                    |
| ------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------- |
| Live user-level scenarios (Phase 10C) | 18      | `--max-scenarios`; the before/after baseline scenarios count toward the request and token totals               |
| Actual provider HTTP requests         | 100     | Cumulative across all Phase 10C runs (`results/live-ledger.json`). The fetch wrapper refuses to send beyond it |
| Reported input tokens                 | 250,000 | Cumulative across runs. A scenario starts only if 32k (customer) or 16k (vendor) remain                        |
| Requests per scenario                 | 8       | `AI_MAX_PROVIDER_CALLS`, retries included                                                                      |
| Retries per provider call             | 2       | `AI_PROVIDER_MAX_RETRIES`                                                                                      |

These are maximum project budgets. They do not state the provider's available quota. If the
provider's remaining quota turns out to be lower (repeated 429), the run stops at that lower
point. The budget is **not** expanded automatically.

## Planned allocation

1. **Efficiency baseline (before any optimisation):** three comparable scenarios.
   - `L-CON-01`: the wedding camera with dates (the Phase 7/8 REL-01 prompt);
   - `L-PKG-01`: a podcast package with dates;
   - `L-SUP-01`: the customer's own reservation.

   Expected cost: about 15–21 requests and 50–65k input tokens.

2. **Final evaluation:** up to 18 scenarios covering all nine capabilities. The three baseline
   scenarios are re-run identically for the before/after comparison. Coverage also includes:
   - English, Roman Urdu, Urdu script and mixed English/Urdu;
   - budget-exceeded packages;
   - the overdue-extension policy;
   - prompt injection;
   - inspection with and without a checkout photo;
   - maintenance;
   - insights;
   - two analytics questions, one of them unsupported.

   Expected cost: about 40–60 requests and 100–170k input tokens.

Exhaustive coverage, including all adversarial, entity-binding and failure cases, is
deterministic (`node scripts/ai-eval.js`). It sends no provider requests.

## Stop conditions

The run stops on any of:

- three consecutive 429/503 responses;
- the request or token budget;
- an authentication, model, billing or invalid-request error;
- a scenario that could not fit in the remaining budget.

Unexecuted scenarios are reported as **not executed**, never as passed.

## Phase 10D continuation (30 Nov 2026)

Remaining before the run: **48 requests, 102,773 reported input tokens, 9 scenarios**
(52 / 147,227 / 9 consumed in Phase 10C). Same key, model, free tier, synthetic data and
stop conditions; the cumulative ledger enforced the limits.

Run `phase10d`: 9 scenarios (L-CON-03, L-ALT-01, L-SUP-01/02/03, L-VMA-01, L-VBI-01,
L-VAQ-01/02), **25 requests, 57,781 input tokens**, one `429`. The two inspection scenarios
were not run (DEP-10A-01 `sharp` restriction).

| Cumulative after Phase 10D | Used    | Limit   | Left   |
| -------------------------- | ------- | ------- | ------ |
| Provider requests          | 77      | 100     | 23     |
| Reported input tokens      | 205,008 | 250,000 | 44,992 |
| User-level scenarios       | 18      | 18      | 0      |

The scenario allowance is now used up; any further live evaluation needs a new, explicitly
approved budget. No account or key was created, no quota purchased, no billing enabled.
