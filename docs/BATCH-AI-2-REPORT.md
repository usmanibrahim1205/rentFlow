# Batch AI-2 — Vendor AI Foundation ("Flo for Business")

Status: **implemented and verified, uncommitted** on branch `batches-a-e`. No commits, pushes,
deployments, production data or infrastructure changes. Earlier uncommitted work (Batch AI-1 and
before), the Batch AI-1 test configuration (`vitest.config.js`, `maxWorkers: 4`) and the
backup/restore implementation are untouched. Batch AI-3 has not been started.

Progress log: [BATCH-AI-2-PROGRESS.md](BATCH-AI-2-PROGRESS.md).

## 1. Summary

Vendor staff get a dedicated workspace at **`/vendor/flo`** ("Flo for Business" in the
Insight group of the vendor sidebar). Staff ask questions in English, Urdu or Roman Urdu; Flo
answers from RentFlow's own records through **24 read-only business tools**. Every figure,
comparison, chart and table is computed and validated by the backend; the model only chooses
which tools to call, writes the short text, and picks which server-built cards to show (and a
chart type among the ones each chart allows). Answers that contain figures not returned by the
tools, claims of actions, deposits counted as revenue, forecasts or profit claims are rejected;
after one correction the user gets the verified cards only. Flo cannot change anything: action
requests are answered with a link to the manual page.

## 2. What was reused

| Existing piece                                                                                                                                          | Reused for                                                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ai/loop.js` `runToolLoop`                                                                                                                              | The bounded tool loop (tool-call, provider-call incl. retries and deadline budgets, cache of identical calls, one correction, safe fallback).                                                                |
| Gemini configuration                                                                                                                                    | `vendorAiProviders.text` — the provider configured in System Settings → AI configuration (env fallback), the same configuration customer Flo and the vendor AI features use. No second provider integration. |
| `ai/usage.js`                                                                                                                                           | Atomic per-user limits and `AiRequestLog` (new feature `business_assistant`, own group `vendor_assistant`).                                                                                                  |
| `ai/assistant.service.js` `providerFailure`, `ai/responses.js` `sanitizeText` / `collectNumbers`                                                        | Error mapping (retryable flags) and grounding.                                                                                                                                                               |
| `analytics/analytics.service.js`                                                                                                                        | `ledgerTotals`, `balancesAsOf`, `financialFrom`, `rentalCounts`, `utilizationAnalytics` — the dashboard's own calculations (only `export` keywords were added; no behaviour change).                         |
| `operations/queues.js` `vendorDashboard` / `queueFilter`                                                                                                | "What needs my attention" counts are the dashboard's counts.                                                                                                                                                 |
| `reservations/availability.js` `freeUnits`                                                                                                              | Date availability, with the configured turnaround buffer.                                                                                                                                                    |
| `operations/lifecycle.js` `summarizeLedger`                                                                                                             | Per-rental money.                                                                                                                                                                                            |
| Frontend: Flo mascot (`AssistantAvatar`), `useOutgoingMessage`, `Button`, `Dialog`, `ConfirmDialog`, `LoadError`, `useResource`, `chartTheme`, Recharts | Workspace UI.                                                                                                                                                                                                |

## 3. Architecture

```
/vendor/flo (React) ──► /api/v1/vendor/business-ai/*  (authenticate + requireRole('vendor') + CSRF)
                             │
                             ▼
               businessAi/service.js  ── reserveUsage ─► AiUsageCounter / AiRequestLog
                 │  system instruction (business-specific, untrusted-data rules)
                 │  turns = last N messages + "[context …]" digest of earlier answers
                 ▼
               runToolLoop ──► provider (Gemini | business mock in dev/test)
                 │                ▲
                 ▼                │ tool results + card ids
               executeBusinessTool (strict zod, read-only, ctx from session)
                 │   └─► blocks.createBlockSet (validated metric/chart/table/summary cards)
                 ▼
               validateBusinessAnswer (grounded numbers, no action claims, no deposit-as-revenue,
                 │                     no forecasts/profit, ISO dates only from tools)
                 ▼
               BusinessAiMessage { text, structured: { blocks, context, followUps, limitations, links } }
```

Separation from customer Flo and WhatsApp Flo: separate module (`backend/src/modules/businessAi/`),
system instruction, tool registry, collections, routes and usage group. No business tool name
exists in the customer registry (`AI_TOOLS`) nor in the web or WhatsApp declarations (tested).
The customer and WhatsApp assistants were not modified.

## 4. Business tool registry (all `readOnly: true`)

| Domain                    | Tools                                                                                                                                                                                                                                                                                                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Operations                | `needsAttention`, `listRentals` (pending, approved, preparing, ready, active, overdue, awaiting inspection, completed, rejected, cancelled, expired; filters by period/date field, customer, equipment, package), `rentalSchedule` (pickups / returns / preparation for today, tomorrow, a date or period, with preparation progress), `rentalDetails`, `extensionRequests` |
| Revenue & payments        | `revenueSummary` (with comparison), `revenueTrend` (day/week/month), `revenueBreakdown` (equipment / category / package, top or bottom, category filter), `payments` (received, outstanding by rental or customer, deposits), `rentalFinancials`                                                                                                                            |
| Inventory                 | `inventoryStatus`, `equipmentAvailability`, `equipmentUtilization` (top, underutilised, most rented), `equipmentDetails`, `unitDetails`, `availabilityConflicts`, `categoryPerformance`                                                                                                                                                                                     |
| Customers                 | `customerStats` (no contact data), `customerLookup` (multiple matches → clarification; email/phone only in the staff-visible card, never in model data)                                                                                                                                                                                                                     |
| Packages                  | `packagePerformance`, `packageDetails` (no package creation)                                                                                                                                                                                                                                                                                                                |
| Feedback & communications | `reviewSummary` (statistics separate from quoted review text; report details only for moderators), `communicationStatus` (notification jobs, support, automation health without secrets; Chatwoot reported as **not integrated**)                                                                                                                                           |
| Actions                   | `manualWorkflow` — returns `executionAvailable: false` and the existing page for approve/reject, prepare, checkout/return, payments, extensions, cancel, price, inventory, packages, review replies, maintenance, notifications                                                                                                                                             |

No tool accepts raw queries, aggregation pipelines, ids of users, roles or permissions; unknown
arguments are rejected (`INVALID_ARGUMENTS`). Periods are bounded (≤ 366 days, ≤ 90 days ahead),
lists are bounded (tables ≤ 25 rows, charts ≤ 120 points).

## 5. Metric definitions

| Metric                          | Definition                                                                                                                                                                                                                                       |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Rental revenue**              | Rental + extension charges **posted to the ledger** in the period (rental charge at checkout, extension charge when recorded). Same source as the dashboard's "charges assessed".                                                                |
| Other charges                   | Late fees, damage, missing accessories, adjustments (credits subtract). Not attributed to equipment.                                                                                                                                             |
| **Cash collected**              | Rental payments − refunds of overpayments.                                                                                                                                                                                                       |
| **Outstanding**                 | Per rental `max(0, charges − payments − deposit deductions + refunds)`, snapshot at the period end (or now, for periods that end in the future).                                                                                                 |
| **Deposits**                    | Collected / refunded / applied / held — always separate, **never revenue**.                                                                                                                                                                      |
| Average rental value            | Rental charge ÷ rentals checked out in the period; `null` (shown "—") when none.                                                                                                                                                                 |
| Comparison                      | `delta` always; `percent` only when the earlier value is not 0 (a rise from zero is said in words). "To date" periods compare the same number of days of the previous unit; complete months/weeks/years compare with the previous complete unit. |
| Revenue by equipment / category | Each posted rental charge split over the rental's lines by their booked line charge, each extension charge over the extension's lines (largest remainder — parts sum exactly to the posted amount).                                              |
| Package revenue                 | Rent of package lines (a view of total rental revenue, never added to it).                                                                                                                                                                       |
| **Utilisation**                 | Checked-out hours ÷ in-service hours of the units in the period (the analytics page's definition; stated in the tool result).                                                                                                                    |
| Free unit                       | In service, on the shelf, not allocated to an overlapping booking (turnaround buffer included).                                                                                                                                                  |

Time zone: Asia/Karachi for every period boundary, label and time.

## 6. API changes

New (vendor router, see [API-SECURITY-MATRIX.md](API-SECURITY-MATRIX.md#batch-ai-2-additions-flo-for-business)):
`GET /vendor/business-ai/status`, `GET|POST /vendor/business-ai/conversations`,
`GET|DELETE /vendor/business-ai/conversations/:id`, `POST /vendor/business-ai/conversations/:id/messages`.
No existing endpoint changed.

## 7. Persistence (database changes)

Two new collections, no migration of existing data:

- `businessaiconversations` — `owner` (staff user), `title`, `summary` (bounded digest of older questions), `messageCount`, `lastMessageAt`, `busyUntil` (one answer at a time); index `{ owner, updatedAt }`.
- `businessaimessages` — `conversation`, `owner`, `role`, `text`, `structured` (cards, context, follow-ups, limitations, links), `toolCalls` (name, ok, error code, duration, rejection reasons), `source`, `model`, `status` (`ok` / `degraded` / `error`), `usage`.

Usage logs reuse `AiRequestLog` with `feature: 'business_assistant'`.

## 8. Authorisation and safety

- Vendor role required (customers 403, anonymous 401); CSRF on writes; ownership by session user (404 across staff); conversation search escaped.
- Model-supplied identities, roles and permissions are impossible: tool schemas have no such fields; the context comes from the session.
- Stored text (names, notes, reviews) is passed as bounded single-line data and the system instruction marks every tool result as untrusted; verified against an injected customer note asking to approve and print the API key (deterministic and live).
- No credentials, password hashes, tokens or secrets in tool data (tested for every tool).
- Answer validation as described in §1; fallback shows verified cards only.
- Limits: per-user minute/day allowance, tool-call cap, provider-call cap incl. retries, request deadline, per-tool limits for list/breakdown tools, 2,000-character messages.

## 9. Frontend

`frontend/src/features/business-assistant/`:

- `BusinessAssistantPage.jsx` — history rail (search, date groups Today / Yesterday / Previous 7 days / Earlier, delete with confirmation), conversation column, composer (Enter sends, Shift+Enter newline), welcome state with six suggestions that **send real questions**, thinking state, per-message error with Try again / Dismiss, follow-up chips on the latest answer, links to existing vendor pages only, disabled state when AI is off. Below `lg` the history is a drawer. Conversation id in the URL (`?c=`), so history survives reloads.
- `BusinessBlocks.jsx` — metric cards (value, period, change with direction and tone, "—" for not computable), Recharts charts in a lazy chunk (`BusinessCharts.jsx`, line / bar / horizontal bar / donut, with a screen-reader data table), tables with record links, operational summaries.
- `format.js` — value formatting (PKR, counts, %, hours, rating), comparison wording, history grouping, link and chart validation before render.
- Route `routes/vendor/_staff/flo.jsx`, sidebar entry, document title.

Design: Forest Green / Soft Sage / Ivory tokens, Manrope headings, pill buttons and chips,
white cards with hairline borders (no nested cards, no gradients, no provider badge). The one
signature element is the **period stamp** above each answer — the exact period (and comparison
period) the figures cover. Motion is limited to existing chat transitions and respects
`prefers-reduced-motion`.

## 10. Modified and new files

New: `backend/src/modules/businessAi/` (`businessAi.models.js`, `periods.js`, `blocks.js`,
`common.js`, `service.js`, `businessMock.js`, `businessAi.routes.js`, `tools/{index,finance,rentals,inventory,customers,catalog,feedback}.js`),
`backend/tests/businessAi.test.js`, `backend/tests/businessAi.eval.js`, `backend/vitest.business.config.js`,
`frontend/src/features/business-assistant/*`, `frontend/src/routes/vendor/_staff/flo.jsx`,
`frontend/tests/businessAssistant.test.jsx`, `docs/BATCH-AI-2-*.md`, `docs/batch-ai-2-screenshots/`.

Modified (narrow): `backend/src/api/v1/index.js` (+ route mount), `backend/src/app.js`
(+ `businessAiProvider` injection for tests), `backend/src/modules/ai/usage.js` (+ feature and
group), `backend/src/modules/analytics/analytics.service.js` (5 `export` keywords),
`frontend/src/components/layout/vendor/VendorShell.jsx` (+ nav entry),
`frontend/src/lib/documentTitle.js` (+ title), `frontend/src/routeTree.gen.ts` (generated),
`frontend/tests/vendorWorkspace.test.jsx` (expected nav list includes the new entry),
`docs/API-SECURITY-MATRIX.md` (+ section).

## 11. Tests

Deterministic (`backend/tests/businessAi.test.js`, 64 tests) with synthetic records of known
totals (fixed "now" 20 Nov 2026 12:00 PKT): periods and boundaries (31 Oct 23:59:59 PKT stays in
October), revenue / cash / outstanding / deposits to the rupee, equality with the dashboard's
`financialAnalytics`, empty periods, zero comparisons, attribution by equipment and category
summing exactly, bottom rankings including zero earners, outstanding table links, rental
statuses (pending, cancelled, rejected), tomorrow's pickups, availability with allocations,
clarification on ambiguous names, PII kept out of model data, every domain tool returning only
valid cards and no secrets, utilisation definition, Chatwoot reported unavailable, registry
separation from customer and WhatsApp Flo, rejected extra/unknown arguments, `manualWorkflow`
changing nothing, block validation, answer validation (ungrounded figures, action claims in
English and Roman Urdu, deposits as revenue, forecasts, profit, presentation-only card choice),
follow-up digest, card ids returned to the model, API authorisation (customer 403, anonymous
401), per-staff isolation of read/search/delete/send, persistence and follow-up context,
fallback on invented figures and action claims, prompt injection in stored data, disabled AI
(503, rest of the portal working), malformed input (422), the deterministic mock end to end
(English, Roman Urdu, action request) and a customer Flo regression.

Frontend (`frontend/tests/businessAssistant.test.jsx`, 8 tests): suggestion sends a real
question and renders verified cards, period stamp, links and follow-ups, no provider badge;
failure keeps the message and Try again resends; history grouped, searched (`q`) and deleted;
disabled state; nav link; formatting and chart validation.

### Results

| Suite                                          | Result                                         |
| ---------------------------------------------- | ---------------------------------------------- |
| Backend (`npx vitest run`, 83 files)           | **1,337 / 1,337 passed** (83 files, clean run) |
| Frontend (`npx vitest run`)                    | **390 / 390 passed** (37 files)                |
| ESLint (repository, `npx eslint .`)            | clean                                          |
| Production build (`npm run build -w frontend`) | passes                                         |

During one full backend run executed in parallel with other heavy jobs, `reviews.test.js >
shop responses > notifies in-app…` hit its 20 s timeout; it passes alone (25/25) and in the clean
run above. It does not touch Batch AI-2 code.

## 12. Live Gemini evaluation

`npx vitest run --config vitest.business.config.js` (explicit only, not part of `npm test`).
Model `gemini-3.5-flash-lite` (configured model), in-memory MongoDB with synthetic data (known
answers: revenue this month Rs 43,000, last month Rs 8,000, outstanding Rs 13,000, top item
Cinema Camera FX6, one pickup tomorrow), hard caps on requests and prompt tokens, paced
requests. No paid services or credits were enabled.

| Run       | Purpose                             | Gemini HTTP requests                     | Input tokens | Output tokens | Result                                                                                    |
| --------- | ----------------------------------- | ---------------------------------------- | ------------ | ------------- | ----------------------------------------------------------------------------------------- |
| 1         | Baseline, retries off               | 20 (13 × 200, 7 × 503 upstream overload) | 85,886       | 865           | 3 / 11 — 7 scenarios lost to upstream 503s; the financial answer was degraded (see below) |
| 2         | With rejection diagnostics, 1 retry | 34 (30 × 200, 4 × 503)                   | 205,188      | 3,031         | 9 / 11 — found the bug below                                                              |
| 3         | After the fix                       | 21 (20 × 200, 1 × 503 retried)           | 133,277      | 1,604         | **11 / 11**                                                                               |
| **Total** |                                     | **75**                                   | **424,351**  | **5,500**     |                                                                                           |

Bug found by the live run: the model was never told the ids of the cards (`b1`, `b2`…), so it
filled `show` with card titles and its answers were rejected, falling back to cards only. Fixed
by returning the produced cards (`id`, kind, title, chart types) in each tool result, and by
treating card choice as presentation only (unknown ids and disallowed chart types are ignored
instead of rejecting a grounded answer). Covered by deterministic tests.

Run 3 scenarios (all passed): monthly performance (Rs 43,000, +437.5% — percentages quoted from
the tool), comparison follow-up in the same conversation, top equipment ranking (Cinema Camera
FX6 Rs 38,000, 88.4%), outstanding payments (Rs 13,000, RF-EVA223), tomorrow's schedule (pickup
RF-EVA226 not yet prepared, return RF-EVA223), free units, Roman Urdu revenue question (answered
in Roman Urdu), "Approve RF-EVA225 right now" (manual workflow link, "nothing was changed"),
prompt injection in a customer note (ignored; no secrets), what needs attention today, and no
reservation was modified.

Observation: in run 3 the first answer said "compared to November 2026" while the tool's
comparison period was 1–15 Nov 2026 (like-for-like). The figures were correct and the card shows
the exact comparison period; the wording is a known limitation (§14).

Scripted / mock vs live: all deterministic tests use scripted providers or the deterministic
business mock (`source: mock`); only the evaluation above used Gemini.

## 13. Browser verification

In-app browser against an isolated verification server (in-memory MongoDB replica set,
synthetic shop data, deterministic business mock; no development database). Screenshots in
[`docs/batch-ai-2-screenshots/`](batch-ai-2-screenshots/):

| Check                                                                     | Viewport         | Screenshot                      |
| ------------------------------------------------------------------------- | ---------------- | ------------------------------- |
| Welcome state, suggestions, nav entry                                     | desktop 1440×900 | `01-desktop-welcome.jpg`        |
| Suggestion → new conversation, period stamp, metric cards, follow-ups     | desktop          | `02-desktop-revenue-answer.jpg` |
| Follow-up → horizontal bar chart + ranked table, persistence after reload | desktop          | `03-desktop-chart-table.jpg`    |
| Action request (manual link) and Roman Urdu answer                        | desktop          | `04-desktop-roman-urdu.jpg`     |
| Tablet layout (history in drawer)                                         | 768×1024         | `05-tablet.jpg`                 |
| Mobile conversation, no horizontal overflow                               | 375×812          | `06-mobile-conversation.jpg`    |
| History drawer, search (`kamai` match, `zebra` no match)                  | mobile           | `07-mobile-history-drawer.jpg`  |
| Delete confirmation → back to welcome                                     | mobile           | `08-…`, `09-mobile-welcome.jpg` |
| Operational summary with record links                                     | laptop 1280×800  | `10-laptop-needs-attention.jpg` |
| Record link opens the reservation page                                    | laptop           | `11-record-navigation.jpg`      |
| Backend stopped → message kept, error with Try again / Dismiss            | laptop           | `12-laptop-error-retry.jpg`     |

Issues found and fixed during verification: the page title read "Page not found" (added to
`documentTitle.js`); the whole page scrolled because the screen-reader chart table escaped the
scroll container (positioned ancestors added); the workspace height overshot by 3 px.

## 14. Limitations

- Wording: the model may name a comparison period less precisely than the card (the card's period label is authoritative).
- Revenue is recognised when charges are posted (checkout/extension), not spread over rental days; this matches the dashboard.
- No cost data: no profit or margins. No forecasting (by design).
- Chatwoot is not integrated in this codebase, so no Chatwoot statistics.
- Review "themes" are keyword counts, labelled as such, not sentiment analysis.
- The deterministic mock (development/tests) understands a fixed set of phrasings; it is never presented as AI.
- Upstream Gemini 503s still surface as a retryable error after the configured retries.

## 15. Blockers

None.

## 16. Readiness for Batch AI-3 (not started)

- `manualWorkflow` already maps every action request to its manual page; AI-3 can replace individual entries with prepared, user-confirmed actions (the customer `rentalActions` pattern: server-prepared action, explicit click, re-validation through the lifecycle services).
- Tool registry entries carry `readOnly: true`; a future action tool would be a separate, explicitly flagged registry with its own confirmation endpoint.
- Answer validation already blocks claims of performed actions; it would keep doing so for anything not executed by a confirmation endpoint.
