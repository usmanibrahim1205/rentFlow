# Batch D: Flo AI Event Planner — progress log

Started 2026-12-10. Completion report: [BATCH-D-REPORT.md](BATCH-D-REPORT.md).

Rules followed throughout: no commits, pushes, hosting or deployment; no production data or
infrastructure; no real notifications; unrelated uncommitted work left untouched; no WhatsApp
implementation (Batch E).

## 1. Preliminary audit (done)

Read before writing anything:

- **Flo / Ask RentFlow** (`backend/src/modules/ai/`): one orchestrator
  (`assistant.service.js`) → bounded tool loop (`loop.js`: tool-call cap, provider-call cap
  including retries, wall-clock deadline, per-tool 8 s timeout, identical-call cache, one
  correction round, safe fallback) → strict read-only tools (`tools.js`, Zod `strictObject`
  schemas, customer from the session) → final `respond` call validated and grounded
  (`responses.js`: every slug must come from a tool in this request, every amount of money must
  be a verified figure of what the answer cites, availability claims must be backed by checks,
  "within budget" only with a verified comparison) → backend-built cards.
- System instruction is written as "the RentFlow rental assistant"; the UI brand is
  "Ask RentFlow"; **Flo** is the mascot/persona name used in the batch briefs and docs only.
- Providers: Gemini (`providers.js`, retries, quota → `RATE_LIMITED`, `BILLING_REQUIRED`,
  timeouts), configurable at runtime (`aiConfig/`), deterministic mock (`mockProvider.js`,
  refused in production), disabled provider (503 `AI_DISABLED`, everything else keeps working).
- Account-aware tools: `getMyAccount`, `getMyReservations`, `getMyRentalDetails`,
  `getExtensionQuote`, `getMyWaitlist` — scoped to `ctx.user` (session).
- **Proposal architecture** (`proposals.js`): `prepareRentalRequest` stores an
  `AiRentalProposal` (exact items/packages/dates, quote snapshot, `quoteVersion`, 15 min TTL,
  server-generated idempotency key). Only the customer's click (`POST
/customer/ai/proposals/:id/confirm`, CSRF) submits: ownership → open + unexpired →
  `quoteVersion` match → fresh quote → unchanged → `reservations.create` (same service as the
  cart). Changed terms create a new proposal; concurrent confirmations replay one reservation.
- Catalogue: `searchEquipment` (active equipment in active categories only),
  `searchPackages` (`packagesService.listPublic`: active packages whose every component is
  bookable), `getEquipmentDetails`, `compareEquipment`.
- Pricing/availability: `reservations.quote()` (validatePeriod, resolveSelection — packages
  expand into component lines; `priceLine` / `totals`; `freeUnits` per equipment with the
  turnaround buffer). Packages carry **no discount**: a package's price is the sum of its
  components' charges (`packages.js`).
- Budget: `budget.js` parses budgets deterministically (per day / total, rental / upfront /
  unclear) and compares against authoritative quotes only.
- Conversations: `AiConversation` / `AiMessage`, ownership on every query, a per-conversation
  busy lock, bounded context window + deterministic summary, deletion closes open proposals.
- Frontend: one conversation lifecycle shared by the full page (`AssistantPage.jsx`) and the
  mini chat (`chat/`), shared message rendering (`MessageParts.jsx`), `StructuredAnswer.jsx`
  (normalised by `structured.js`), proposal cards with live shared state (`RentalCards.jsx`).
- **Mascot**: `AssistantAvatar.jsx` + `assistantMascot.js` exist with `src: null` (spark icon
  fallback). The supplied Flo artwork is in `avatars/` (7 transparent PNGs, ~1 MB each, about
  1300 px): Waving, Chibi with scarf, Thoughtful, Curious, Glowing loading panel, Joyful
  celebration, Confused with "no camera" sign. Not yet wired into the app.
- Automation: reservation events are recorded only by `reservations.create` / transitions
  (`reservationEvent` inside the transaction). AI tools record no events.

Reuse decisions: the event planner is a capability of the existing assistant (same loop,
limits, conversation, lock, usage log); plans are priced by `reservations.quote()`; submission
goes through `proposals.prepare` → the existing confirmation card → `proposals.confirm`.

## 2. Concurrency test investigation (done)

`concurrencyAudit` › "confirm vs reject vs cancel on one pending reservation: exactly one
transition" failed intermittently with two successful transitions.

Root cause (verified by reading `transition()` and `runTransaction()`): each transition runs
in a snapshot transaction and conditionally updates the reservation. When the vendor's
**confirm** writes first, the customer's **cancel** gets a `WriteConflict`, `runTransaction`
retries it, the retry re-reads the now **confirmed** reservation, and `confirmed → cancelled`
is a valid transition before the rental starts. So the cancel legitimately succeeds as a
second, sequential transition. The test's "exactly one success" invariant was only true for
two of the three possible commit orders, which made it depend on timing.

Resolution (test only, no production change, no delays, no timeouts raised):

- A controlled barrier (`gateTransitionWrites`) holds the first status write of each
  transition until all three have taken their snapshot read and reached their write, then
  releases them in a fixed order. Each order now has one exact, asserted outcome:
  - confirm first → confirm 200, reject 409 `INVALID_STATUS_TRANSITION`, cancel 200
    (confirmed → cancelled after its retry); history pending → confirmed → cancelled;
  - reject first → reject 200, the other two 409; history pending → rejected;
  - cancel first → cancel 200, the other two 409; history pending → cancelled.
- The free-running race is kept (repeated 5×) with assertions that hold for every
  interleaving: exactly one transition out of `pending_confirmation`, a valid history chain,
  one recorded history entry per successful request, never two terminal outcomes.
- New sequential test: confirm then cancel both succeed; reject then cancel → 409.
- Verified stable: 6 consecutive runs of `concurrencyAudit.test.js` (5 tests each) passed.

## 3. Backend event planner (done)

- `ai/eventPlanner/requirements.js`: deterministic requirement extraction from the customer's
  own messages (event type, guests, venue, budget with basis, dates, duration, needs,
  exclusions, existing equipment, preferences); corrections — later messages win. Dates are
  never guessed: relative dates, a missing time or a missing duration become a question.
- `ai/eventPlanner/eventPlans.js`: `AiEventPlan` (owner + conversation, `planVersion`,
  30 min price validity, supersession), `createEventPlanService` (evaluate / build / revise /
  propose / get / hydrate / closeForConversation), alternatives (same category, whole quantity
  available, one bounded quote), package comparisons (no invented discounts), budget summary
  (rental vs upfront incl. deposits, essentials-only check), catalogue limitations.
- `ai/eventPlanner/eventTools.js`: `findEventEquipment` and `planEvent` (customer-only; a budget
  or guest count must have been stated by the customer).
- Integration: `tools.js` (shared `searchCatalogue`), `responses.js` (plan figures are the only
  money the answer may cite; within-budget claims checked against the plan),
  `assistant.service.js` (event-planning instructions, digest, per-tool limits, guarantee and
  booking claims refused), `ai.routes.js` (3 endpoints, 30/min plan limiter), mock provider
  event flow.
- Discovered defects fixed: `budget.js` money context matched "rs" inside words such as
  "outdoors"/"hours" (now word-bounded); duration phrases like "make it 3 days" were missed.
- Tests: `backend/tests/aiEventPlanner.test.js` (34). Security matrix rows added for the new
  endpoints; `securityApiMatrix.test.js` passes (inventory: 256 endpoints).

## 4. Frontend (done)

- Flo mascot: seven 192 px WebP derivatives of the approved `avatars/` artwork
  (`frontend/src/assets/assistant/flo-*.webp`, 9–12 kB each); `assistantMascot.js` maps the
  states welcome, thinking, searching, explaining, excited, processing, success, error;
  `AssistantAvatar` picks the pose, falls back to the icon per failed image, and fades poses
  in except under `prefers-reduced-motion`.
- "Plan an event" starter (intent `event`) in the full page and the mini chat.
- `assistant.api.js` → `eventPlanApi`; `chat/conversationLifecycle.js` → shared live plan state.
- `features/assistant/eventPlan/eventPlanModel.js` (logic) and `EventPlanCard.jsx`
  (presentation), rendered by `StructuredAnswer` in both chats. The rental request card reports
  its busy state so Flo shows "processing" during confirmation.
- Tests: `frontend/tests/eventPlanner.test.jsx` (19); one existing assertion updated (the full
  page now has 7 starting points).

## 5. Verification (done)

- Backend 78 files / 1144 tests and frontend 32 files / 354 tests pass; lint, Prettier and the
  production build pass. Details and the fixed failures: report §12.
- Bounded live Gemini check (3 requests): report §13.

Batch D complete. Report: [BATCH-D-REPORT.md](BATCH-D-REPORT.md).
