# Batch AI-1 — Customer AI actions: progress log

Branch `batches-a-e` (uncommitted work of earlier batches preserved). No commits, pushes,
deploys, production data or live infrastructure changes.

## Scope

1. Complete in-chat rental request creation (mini chat + full page).
2. AI customer rental management (read + confirmed actions).
3. Intelligent equipment substitution.

## Existing functionality found (to reuse, not replace)

| Area                     | Existing piece                                                                                                                                                   | File                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Rental proposals         | `AiRentalProposal` (expiring, quoteVersion-bound, idempotency key per proposal, supersede chain, hydrate) + confirm / revise (dates, quantities) / cancel routes | `backend/src/modules/ai/proposals.js`, `ai.routes.js` |
| Prepare tool             | `prepareRentalRequest` (session customer, existing `reservations.quote`)                                                                                         | `ai/tools.js`                                         |
| Event planner → proposal | `POST /ai/event-plans/:id/propose`                                                                                                                               | `ai/eventPlanner/eventPlans.js`                       |
| Read tools               | `getMyAccount`, `getMyReservations`, `getMyRentalDetails`, `getExtensionQuote`, `getMyWaitlist`, `getMyDocuments` (WhatsApp only)                                | `ai/tools.js`                                         |
| Cancellation             | `reservations.cancelByCustomer` (window guard: before start)                                                                                                     | `reservations/reservations.service.js`                |
| Extension requests       | `extensionRequests.submit` (idempotent, quoteVersion), `accept` (revised terms), `withdraw`                                                                      | `operations/extensionRequest.service.js`              |
| QR / codes               | `handovers.issue/status` + `HandoverPass.jsx` (secret only in issuing response)                                                                                  | `operations/handover.service.js`                      |
| Documents                | `documents.forCustomer` / customer PDF route                                                                                                                     | `billing/documents.*`                                 |
| Timeline                 | `customerTimeline`                                                                                                                                               | `operations/timeline.js`                              |
| Human help               | `supportEscalation` → customer-reviewed `SupportIssue`; Messages                                                                                                 | `support/support.js`                                  |
| Events / n8n             | `reservationEvent` inside each service transaction → outbox → n8n                                                                                                | `automation/events.js`                                |
| Shared chat rendering    | `MessageParts` → `StructuredAnswer` used by mini chat AND full page                                                                                              | `frontend/src/features/assistant/`                    |

Chatwoot is not part of this codebase (external, untouched).

## Decisions

- Rental requests keep using `AiRentalProposal`; revise is extended with add / remove /
  replace (substitution acceptance) instead of a new mechanism.
- Rental-record mutations (cancel, extension request, accept revised extension) use ONE new
  record type, `AiActionProposal` — expiring, versioned, bound to customer + conversation,
  confirmed only by the customer's click, executed atomically through the existing service.
- Repeat rental = a normal rental proposal built from the old reservation's lines.
- "Modify pending request": no in-place modification exists in the lifecycle. Flo explains
  this and offers the existing pieces (new request with the changes + cancellation of the old
  one, each confirmed separately). No new workflow is invented.
- QR codes and document downloads never pass through the model: the cards call the existing
  customer endpoints directly from the browser.
- WhatsApp: unchanged (no new mutation tools on that channel).

## Log

- 2026-12-14 — exploration complete; plan fixed (above).
- 2026-12-14 — backend implemented: request cards (images, terms, add / remove / replace
  revisions), `AiActionProposal` (cancel, extension request, revised terms), rental card,
  substitution scoring, three web-only tools, action routes, digest / claim checks, mock
  intents. WhatsApp instruction verified byte-identical to HEAD.
- 2026-12-14 — frontend implemented: shared action / rental / substitution cards; request
  card with Edit request, terms, images, Check again; both chats share live card state.
- 2026-12-14 — tests: `backend/tests/aiCustomerActions.test.js` (26) and
  `frontend/tests/customerAiActions.test.jsx` (11) added; the pinned tool catalogue in
  `securityAdversarial.test.js` updated with the three new tools.
- 2026-12-14 — browser verification (mock AI, throwaway DB on port 27019 seeded with the
  synthetic demo data; dev and demo databases untouched): full page on desktop and mini chat
  on mobile. Five defects found and fixed (camera substitutes included a lens and a light;
  lowercased spec values; stale Confirm buttons on superseded cards until reload; "Settled"
  for a pending request with nothing charged; mock edit phrasing / card parser).
- 2026-12-14 — bounded live Gemini check (`scripts/ai-actions-live-check.js`, throwaway
  in-memory DB, 6 requests, 14 provider calls, ~61k tokens): 6/6 passed, no record changed.
  Raw status code echoed in Roman Urdu → web-only style rule added (not re-run live).
- 2026-12-14 — docs: `BATCH-AI-1-REPORT.md`, `AI-CUSTOMER.md` section, three rows in
  `API-SECURITY-MATRIX.md`. Temporary launch configurations removed again.
- 2026-12-14 — final full suites. Backend 1265/1267: the only failures are the two
  `backupRestore` tests, which hit their 20 s timeout under full-suite load and pass when run
  alone (37/37 with `securityAdversarial`). Frontend 379/382: the three failures
  (`customerAccount` ×2, `routes` ×1) are in account navigation, the My Rentals list and the
  vendor-portal route. Those files are part of earlier uncommitted work this batch did not
  touch (`AccountLayout.jsx` also has an unused `LINKS` ESLint error from that work). All
  assistant, rental, event-planner and WhatsApp suites pass. ESLint is clean on every file
  changed in this batch.
- 2026-12-14 — the three failing frontend tests were stale after earlier committed UI changes.
  They were updated (account nav order; My Rentals rows now contain a step tracker and the
  status filter is a group of toggle buttons; the vendor logo's accessible name is
  "RentFlow vendor portal"). Frontend 382/382.
- 2026-12-14 — closure (report section 10):
  - `backupRestore` root cause: the restore ran 57 collections one after another on the
    shared test MongoDB, so its time was the sum of every round trip's wait under load
    (summed 34.7 s in one full run), and the second test cascaded from the first. Fix:
    bounded-concurrency restore (6) and a `try`/`finally` reconnect in the test. No timeout,
    assertion or test was changed. Temporary timing instrumentation was removed. An
    indexes-before-inserts variant was tried and reverted (no measurable gain).
  - Frontend baseline: an isolated `git archive` export of `HEAD` fails the same three tests
    with identical errors, and passes the updated tests. All three are outdated
    expectations after the committed redesigns dd71328 and 41d4c6b.
  - Substitution: an audit of the 100-item Lahore catalogue found 149 of 278 suggestions of
    a different product kind. Fixed with the product-kind rule; now 0. Six tests added (32
    in `aiCustomerActions`).
  - Live Gemini `--closure`: 7/7 passed (Roman Urdu plain status, never "approved",
    camera → camera, mic → mic, confirmation-only cancel), 18 provider calls, nothing
    changed.
  - Final: backend 1273/1273 (5 consecutive full runs passed; restore test 6.5–17.9 s under load, residual margin noted in the report), frontend 382/382, ESLint clean outside untracked catalogue
    tooling, production build succeeds, browser check of both chats consistent.
- 2026-12-14 — housekeeping (approved):
  - backend Vitest `maxWorkers: 4`; three consecutive full runs 1273/1273 (418 s / 378 s /
    271 s; restore test 15.8 s / 8.7 s / 4.7 s);
  - scratch deep-compare of a 13,690-document restore: 0 document and 0 index differences;
  - catalogue tooling lint fixed (`.mjs` Node globals in `eslint.config.js`, unused import);
    `eslint .` is clean.
  - **Batch AI-1 closed**; ready for Batch AI-2 (not started).
