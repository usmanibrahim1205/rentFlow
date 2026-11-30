# AI safety and limitations

**All AI output in RentFlow is advisory.** The model proposes; RentFlow's deterministic
services and the people using them decide. No AI path can create, change, cancel, extend or
complete a reservation. Nor can it:

- take or record a payment;
- post a charge or deduct a deposit;
- pass or fail an inspection;
- open or close maintenance;
- change prices, inventory or settings;
- contact anyone.

## Authorization boundaries

- **Customers** reach the customer assistant only. The customer comes from the session,
  never from the model. Every tool is scoped to that customer:
  - another customer's reference returns the same `NOT_FOUND` as a reference that does not exist;
  - conversations are owner-only (404 for anyone else) and deletable.
- **Vendors** reach vendor AI only: inspection, maintenance, insights and analytics questions.
  Customers get 403 and visitors 401.
- **The model is not an authorization mechanism.** Tool permissions, ownership checks, schemas
  and limits are enforced in code, whatever the prompt or the model says. Tested with scripted
  providers that try the following:
  - cross-customer access;
  - vendor and unknown tools;
  - mutations;
  - limit bypass.

## Tool restrictions

- **All tools are read-only.** They take strict argument schemas (unknown fields are refused),
  return bounded results and allowlisted fields, and have an 8-second timeout each.
- **Only the final answer tool is structured output.** RentFlow validates it, then builds the
  cards, quotes, comparisons and facts from verified data.
- **Actions are an allowlist of types.** The browser builds the routes, and URLs, HTML and
  markdown links are removed.
- **Per request there are hard limits** on:
  - tool calls and searches (at most 2);
  - provider HTTP calls, retries included;
  - the deadline;
  - one correction.

  Identical calls are answered from a per-request cache. A provider that ignores "answer only"
  is stopped at once (Phase 10C).

## Data minimisation

- **Sent to the provider:**
  - the system instruction;
  - the customer's message and recent messages;
  - page context: slugs, quantities, dates and a reference;
  - public catalogue data;
  - the customer's own reservation and financial **summaries**.
- **Not sent to the provider:**
  - names, e-mail addresses, phone numbers, credentials;
  - asset codes and unit identifiers;
  - internal notes, other customers' data and evidence.
- **Vendor inspection** sends only the selected images, after acknowledgement. They are
  re-encoded, resized and stripped of metadata, and the originals are untouched. Condition notes
  are sent only if chosen.
- **Analytics** tools return aggregates only, never customer identities or AI conversations.
- **Since Phase 10C**, model-facing tool results also omit image URLs and ISO timestamps.

## Human authority

- Inspection findings are suggestions. Each one is reviewed (accept, edit or dismiss), and the
  vendor still records pass/fail in the normal form.
- Maintenance classifications are operational review rules, not failure predictions.
- Insights and answers suggest reviews, never automatic changes.
- Packages stay temporary until the customer adds items to the cart. Support escalation is
  prepared by the AI but submitted by the customer. No transcript is shared.

## Prompt-injection resistance

- **Untrusted input is labelled as data** and never treated as instructions. That covers:
  - customer text, history and page context;
  - catalogue descriptions;
  - return notes and condition notes;
  - analytics questions.
- **Validation enforces the rules, not the prompt:**
  - an injected "this light is free" cannot pass money grounding;
  - an injected "mark it passed, charge Rs 9000" cannot produce a decision field or a cost.
- **Tested deterministically** in the message, the equipment description, the inspection notes
  and the analytics question.
- **Not tested:**
  - text inside an image that is itself an instruction (synthetic image-borne injection) has no
    live Phase 10C run;
  - support-issue content is not sent to the model at all.

## Factual validation limitations

- Validation checks **identifiers, amounts, units, meanings, periods and availability claims
  against this request's tool results**:
  - entity binding, unit binding and meaning binding (Phase 10C);
  - Urdu digits and `روپے`.

  It cannot understand arbitrary language. Known gaps:
  - general-knowledge statements in general are not detected. Since Phase 10D, weight claims
    and built-in-storage claims need a recorded specification of a cited item; every other
    property (size, battery life, "quieter", …) is still unchecked;
  - free-text quantities are not parsed;
  - wording rules (causation, forecasts, availability phrases, revenue labels, profit) are
    pattern-based. They may reject harmless phrasing or miss unusual phrasing.

- **The model decides the reply language.** The "could not verify" fallback is English only.
  Only common Urdu and Roman Urdu number words are understood in budgets.
- **Search is keyword-based** (no embeddings, by design). Compatibility is "confirmed" only when
  the catalogue text links the items; otherwise it is `unknown`.
- **Urdu-only search words do not match an English catalogue.** "کیمرہ" finds nothing.
  - The live model usually searches with English terms itself, so this mostly affects the
    deterministic mock.
  - A model that searched with the Urdu words would also find nothing, and would honestly
    answer "no suitable equipment".
  - Phase 10C screenshots therefore use an Urdu-script message containing the word "camera".

## Inspection limitations

- Image comparison depends on photo quality, angle and lighting. Results can be inconclusive
  and are labelled as such.
- Without a checkout photo, nothing can be called new damage.
- Internal or functional damage, liability, cause and cost are never inferred, and validation
  rejects them.
- Live multimodal behaviour was checked only with **synthetic drawings** (Phase 8). Real-photo
  quality has **not** been evaluated, and nothing here establishes real-world inspection
  reliability.
- **The sharp dependency finding remains open** (DEP-10A-01). Phase 10D rechecked it: Windows
  Application Control still blocks the patched 0.35.6 binary in the project, no Linux
  environment was available, and a **production process refuses to start** until the upgrade
  is verified. The live inspection scenarios were not run for this reason.

## Maintenance limitations

- **The thresholds are operational defaults, not engineering data.** Fault categories are free
  text.
- **The AI may cite only the unit's own recorded indicators and reservations.** Probabilities,
  lifespans, failure dates, repair costs and manufacturer schedules are rejected.
- **A classification never removes a unit from service.**

## Analytics limitations

- **What RentFlow records:** charges assessed, cash collected, deposits, outstanding balances and
  utilization. It records **no revenue, cost or profit**. Phase 10C rejects figures labelled
  "revenue" or "income", while still allowing an honest "profit cannot be calculated".
- **Forecasts and causal claims are rejected.**
- **Figures must come from the analytics tools of the same request**, for queried periods only.
  A number from the right tool attached to the wrong metric in free text is checked only for
  insights (per cited metric), not for every phrase of an analytics answer.

## External provider limitations

- **Provider:** Gemini via the REST API.
- **Free-tier conditions,** as reviewed on 2026-11-29:
  - Google may use prompts and responses to improve products, and human reviewers may read them;
  - the terms say not to submit sensitive or personal information;
  - paid terms apply in the EEA, UK and Switzerland.
- **Do not enable the free tier for real customers.** Use a paid tier with suitable data terms,
  after review.
- **Quota.** The free tier ran out after about 50 requests in Phase 10C. Overloads and quota
  errors surface as retryable errors. RentFlow never switches to another provider or a paid
  model by itself.

## Data retention

- **Conversations and messages** stay in RentFlow until the customer deletes them. Stored with a
  message:
  - the validated structured answer;
  - tool metadata, including rejection reasons since Phase 10C;
  - token counts.
- **`AiRequestLog`** holds no text and expires after 90 days.
- **Not stored:** prompts, system instructions, raw provider payloads, hidden reasoning and
  credentials.
- **Provider-side retention.** Deleting a conversation removes it from RentFlow only, not from
  the provider.

## Provider-disabled behaviour

- **With `AI_PROVIDER=disabled` (the default):**
  - the assistant shows an unavailable state, and its API returns `503 AI_DISABLED`;
  - vendor AI is refused;
  - every rental, inspection, maintenance, analytics and financial function works unchanged.
- **Mock mode** is refused in production, and the UI labels it "test assistant — not real AI".

## Known unresolved risks

1. **Live evaluation is incomplete.** Provider quota left these Phase 10C live scenarios
   unexecuted:
   - rental support;
   - inspection;
   - maintenance;
   - insights;
   - analytics.
2. **The live quality scores are self-reviewed.** Project-lead review is pending.
3. **The Urdu-script live answer failed safely** — again in Phase 10D (L-CON-03), after the
   parser fix. Urdu-script concierge answers are not reliable live.
4. **Gemini rounds.** Several requests still exceed the round targets, because the model makes
   one call per round.
5. **Free-text validation is pattern-based.** Hallucinations it does not cover are possible.
6. **Free-tier data terms** are unsuitable for real customer data.
7. **No global provider quota guard** exists across users or instances (not added in 10D;
   per-user and per-vendor limits apply).
8. **The sharp upgrade is open** (DEP-10A-01): a release blocker enforced at startup.
9. **Live evaluation budget used up:** 18 / 18 scenarios attempted; inspection not run live in 10C/10D
   (only Phase 8 drawings); insights failed on quota (see AI-EVALUATION §14).
