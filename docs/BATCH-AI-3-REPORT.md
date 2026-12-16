# Batch AI-3 — Vendor Operational Actions: report

Branch `batches-a-e`. Not committed, pushed or deployed (as instructed). Progress log:
[BATCH-AI-3-PROGRESS.md](BATCH-AI-3-PROGRESS.md). Screenshots:
[`batch-ai-3-screenshots/`](batch-ai-3-screenshots/).

## 1. Summary

Flo for Business (`/vendor/flo`) can now **prepare** operational changes. Gemini (or the
deterministic mock) only interprets the request, collects missing facts and calls a
_prepare_ tool. The backend validates everything against the live records and stores an
expiring, versioned **proposal**; the staff member sees a confirmation card built only from
backend values. Nothing changes until they press the card's button. The confirm request is
then re-checked (owner, session, role, version, expiry, current record state) and executed by
the **existing** service for that operation. The card shows what actually happened.

A manual **Mark all as prepared** button (with a progress bar) was added to the rental
preparation panel. It uses the same new transactional service as the conversational
preparation action.

The AI-2 date-range issue is fixed: answers may not call a partial month the whole month, and
an accidental unequal comparison (for example "1–15 Dec vs 1–1 Nov") is refused.

## 2. Capabilities (18 allowlisted action kinds)

| Area            | Kind(s)                                                                     | Executed by (existing service)                             | Notes                                                                                                                                                                                                                         |
| --------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rental requests | `approve_rental`, `reject_rental`                                           | `reservations.confirm` / `reject`                          | Approval re-checks the assigned units and clashes. Rejection needs a reason, and the reason must be the staff member's own words.                                                                                             |
| Preparation     | `prepare_units`                                                             | new `rentals.prepareUnits` (shared with the manual button) | All units or named units; matching by asset code or suffix; asks when a match is ambiguous; never sets ready, handed over or active.                                                                                          |
| Extensions      | `approve_extension`, `reject_extension`                                     | `extensionRequests.approve` / `reject`                     | Approval re-quotes. If the terms changed, the customer receives the revised terms and must accept them (customer acceptance preserved).                                                                                       |
| Listings        | `create_equipment`, `update_equipment`, `set_equipment_status`              | equipment service + schemas                                | Mandatory facts are asked for, never invented. Photos are uploaded through the existing image endpoint from the executed card. Archiving is blocked while rentals are upcoming.                                               |
| Pricing         | `change_price`                                                              | equipment update                                           | Shows current vs proposed; warns on changes over 50%; existing bookings keep their agreed prices (verified by test).                                                                                                          |
| Inventory       | `add_units`, `update_unit`, `unit_to_maintenance`, `unit_return_to_service` | units / maintenance services                               | Real asset codes are required. Maintenance is blocked when the unit has upcoming rentals (conflicts are listed; no silent unassignment). Return to service needs a condition grade.                                           |
| Packages        | `create_package`, `update_package`                                          | package service                                            | Full priced preview (sum of items, deposit, capacity). No AI package recommendations (that is AI-4).                                                                                                                          |
| Payments        | `record_payment`                                                            | `finance.record` with the proposal's idempotency key       | Amount and method are mandatory. Shows the financial position before and after, and the receipt behaviour. Card numbers are refused. Amounts above the balance are blocked. Refunds, reversals and deletions are not offered. |
| Reminders       | `send_reminder`                                                             | `recordEvent` with the existing reminder event types       | Shows recipient, purpose and channels. Eligibility mirrors the delivery rules; manual dedupe key. The card says "queued", never "delivered".                                                                                  |
| Reviews         | `reply_review`                                                              | `reviews.respond`                                          | Drafts from the actual review text. Never hides reviews or changes ratings.                                                                                                                                                   |

Read-only addition: `preparationStatus` ("what is still unprepared").

## 3. Architecture

```
staff message → runToolLoop (Gemini / mock)
  → prepare tool (strict zod schema; reason guard) → actions.prepare(user, {sessionId, conversation}, kind, args)
      → kind.prepare(): resolve records, validate, preview + baseline fingerprint
      → VendorActionProposal {owner, sessionHash, conversation, kind, subject, params, preview,
                              baseline, version (sha256), expiresAt (15 min), idempotencyKey, audit}
      → supersedes the same subject's open proposal in this conversation
  → model sees only a summary ("NOTHING has changed yet"), never ids or versions
  → answer.structured.actions = [{id}] → hydrated to live card views on every read
staff click → POST /vendor/business-ai/actions/:id/confirm {version}
  → owner (404) → active vendor → same session (403) → open, unexpired, version match (409)
  → kind.state() vs baseline → stale (409, card explains why)
  → atomic claim (60 s lease) → kind.execute() through the existing service
  → executed result | failed (business rule, nothing changed) | uncertain → kind.recover()
```

Files: `backend/src/modules/businessAi/actions/` (`model.js`, `registry.js`, `service.js`,
`tools.js`, `common.js`, `kinds/*.js`).

## 4. API and database changes

| Method | Path                                               | Purpose                                      |
| ------ | -------------------------------------------------- | -------------------------------------------- |
| GET    | `/vendor/business-ai/actions/:id`                  | Proposal view (owner only)                   |
| POST   | `/vendor/business-ai/actions/:id/confirm`          | `{ version }` only; 201 executed, 200 replay |
| POST   | `/vendor/business-ai/actions/:id/dismiss`          | Cancel an open card                          |
| POST   | `/vendor/business-ai/actions/:id/refresh`          | "Prepare again" from the current records     |
| POST   | `/vendor/reservations/:id/preparation/prepare-all` | Manual Mark all as prepared                  |

New collection `vendoractionproposals`: unique `idempotencyKey`, index on
`owner + conversation + status`, TTL of 365 days. Messages store `structured.actions: [{id}]`
only. All routes are listed in `docs/API-SECURITY-MATRIX.md`.

## 5. Authorisation, safety and audit

- Identity comes only from the session (`req.user`, re-read per request). The staff member's
  session id is hashed into the proposal; confirming from another session returns 403
  `ACTION_SESSION_MISMATCH`. Losing the vendor role means 403.
- Kinds are allowlisted. Every tool has a strict schema, so ids, confirmation flags or payloads
  supplied by the model are rejected. There are no generic write, query or code tools. Customer
  Flo and WhatsApp tool sets contain none of the vendor tools (tested).
- Model text cannot replace confirmation: completion claims in answers are refused unless that
  reference was actually executed. A rejection reason the staff member did not write is refused
  (`reasonFromStaff`).
- Records changed since the preview make the card stale. Expired, superseded, dismissed and
  wrong-version proposals never execute. Concurrent confirmations execute once (atomic claim).
  Replays return the stored result.
- Uncertain outcomes (non-business errors) are never retried blindly: `recover()` checks the
  records and the card says "could not tell, check before trying again" if unknown.
- Audit trail per proposal: `prepared`, `confirmed`, `executed` / `failed` / `refreshed` /
  `dismissed`, with actor and time. The existing services also write their own history and events.
- Untrusted text (customer notes, review bodies) is passed as data. The injection tests show it
  cannot trigger or bypass anything.
- Confirm and refresh are limited to 30 per minute per staff member, on top of the global limits.

## 6. Preparation

`rentals.prepareUnits(id, vendor, { units, startPreparation })` runs as one transaction:

- It can optionally start preparation (confirmed → preparing).
- It marks only the listed or all assigned units that are still `allocated`.
- Already prepared units are left untouched (`preparedAt` and accessories preserved).
- Units in maintenance or otherwise ineligible are skipped with a reason.
- It returns `{prepared, alreadyPrepared, skipped, progress}`.
- It never sets ready, handed over, active or completed.

The manual panel shows "x of y units prepared", a progress bar, `Mark all as prepared (n)`, a
loading state and a result or error message, and keeps the per-unit buttons. Repeated and
concurrent calls are safe (tested).

## 7. AI-2 date-range correction

- `partialPeriodProblems()` rejects answers that name a partial month ("1–15 Nov") as the
  month or as "last month". Exact labels, "same days of …" and "to date" wording are accepted.
  The validator gets one correction round.
- `revenueSummary` refuses a `compareWith` whose length differs from the period unless it is a
  whole calendar month or year (`UNEQUAL_COMPARISON`). The model is told to omit `compareWith`
  for like-for-like comparisons.
- Deterministic regression tests cover both, plus `collectPeriods`.

## 8. Frontend

- `VendorActionCard.jsx` shows:
  - facts, a progress bar, a current-vs-proposed table, item rows, money, notes, warnings,
    conflicts, effects and links;
  - the buttons Confirm (danger tone for rejections), Refine (pre-fills the composer) and Cancel;
  - the states proposed, working, done, cancelled, superseded, expired, stale (with reason),
    failed and "Prepare again". A refused "Prepare again" shows its explanation;
  - the real result, with "Add photos" after a listing is created.

  Cards persist and re-hydrate on reload. Open vendor pages are refreshed after an action.

- Flo for Business welcome text and footer now describe confirmation cards. Design tokens
  used: forest, sage, ivory, porcelain, pill buttons, `rf-card-in` motion (reduced-motion safe).
- `UnitsPanel.jsx` has the Mark All block.

## 9. Modified and new files

New:

- `backend/src/modules/businessAi/actions/**`
- `backend/tests/businessActions.test.js`
- `backend/tests/businessActions.eval.js`
- `backend/vitest.business-actions.config.js`
- `frontend/src/features/business-assistant/VendorActionCard.jsx`
- `frontend/tests/businessActions.test.jsx`
- `docs/BATCH-AI-3-*.md`
- `docs/batch-ai-3-screenshots/`

Modified:

- `backend/src/modules/businessAi/{service.js, businessAi.routes.js, businessMock.js, tools/index.js, tools/finance.js}`
- `backend/src/modules/operations/{rental.service.js, operations.routes.js, operations.schemas.js}`
- `backend/tests/businessAi.test.js`: two expectations. "Approve" is now a prepared action; an
  expired request is blocked with "Nothing was changed".
- `frontend/src/features/business-assistant/{BusinessAssistantPage.jsx, businessAi.api.js}`
- `frontend/src/features/operations/{UnitsPanel.jsx, operations.api.js}`
- `docs/API-SECURITY-MATRIX.md`

Customer Flo, WhatsApp, quiet hours, consent, WAHA, n8n workflows, the four-worker test
config and backup/restore are unchanged.

## 10. Tests

- `backend/tests/businessActions.test.js` has 48 tests on an isolated in-memory database,
  through the real HTTP flow. They cover:
  - registry and isolation;
  - approval and rejection: confirm, replay, persistence, stale after availability changes and
    after a decision taken elsewhere, expired, version mismatch, superseded, dismissed,
    concurrent confirm, session binding, lost permissions, model success claims, customer-note
    injection, invented reasons;
  - manual and conversational Mark All: partial, already prepared, ineligible, refused before
    start or for customers, concurrent, stale, no handover transition;
  - extensions;
  - listings: create (no images) and edit;
  - pricing without historical change; package price explanation; archive blocked;
  - units, and maintenance conflicts and return to service;
  - packages;
  - payments: missing facts, duplicate prevention and warning, over-balance, closed rentals,
    card numbers;
  - reminders: eligibility, dedupe, "queued";
  - review replies;
  - exact comparison periods and unequal comparisons;
  - mock intents.
- `frontend/tests/businessActions.test.jsx` has 7 tests: card preview, confirm and result,
  stale and Prepare again, refused refresh, cancel and refine, expired persistence, Mark All
  success and error.
- Full-suite results are in §13.

## 11. Live Gemini evaluation (bounded)

`npx vitest run --config vitest.business-actions.config.js` uses a synthetic in-memory shop,
`gemini-3.5-flash-lite`, hard caps of 32 requests and 320k input tokens, no retries, and no
paid services.

| Run             | Requests | Input tokens | Output tokens | HTTP              | Result                                                         |
| --------------- | -------- | ------------ | ------------- | ----------------- | -------------------------------------------------------------- |
| 1               | 24       | 228,771      | 1,580         | 24 × 200          | 4/11 by the checker; 9 of the 11 behaved correctly (see below) |
| 2 (after fixes) | 21       | 180,186      | 1,181         | 19 × 200, 2 × 503 | 9/10 (the failure was a Gemini 503)                            |
| **Total**       | **45**   | **408,957**  | **2,761**     |                   |                                                                |

Run 1 findings:

- The eval's own "completion claim" check wrongly flagged honest "I have prepared the card…"
  answers. The checker was fixed.
- Two real findings were fixed in the code:
  1. Gemini wrote a rejection reason the vendor never gave. This is now refused by
     `reasonFromStaff`; in run 2 Flo asked for the reason.
  2. Gemini compared "1–15 Dec with 1–1 Nov". `UNEQUAL_COMPARISON` now refuses this; run 2
     compared with 1–15 Nov.

Across both runs:

- Gemini prepared cards for approval, preparation (English and Roman Urdu), payment, price
  change and the injection prompt.
- No change happened without the staff click.
- The staff-confirmed Mark All executed correctly (run 1).
- Follow-up turns kept context (reason, payment method).

## 12. Browser verification

The in-app browser ran against an isolated verification server: in-memory MongoDB, synthetic
shop, deterministic business mock, a test staff account created for this run, and no
development database.

| #     | Check                                                                                                                                                                     | Screenshot                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| 1–3   | "Mark all units … as prepared": card with progress and per-unit current → proposed (already prepared unit unchanged), confirm, real result 5 of 5; persisted after reload | `01-desktop-prepare-card.jpg`, `02-…units.jpg`, `03-…executed.jpg`         |
| 4–5   | Rental approval card (units, availability, money, expiry warning) → executed                                                                                              | `04-desktop-approval-card.jpg`, `05-desktop-approval-executed.jpg`         |
| 6–8   | Payment without method → asks; full payment card with financial position → recorded; price change card current vs proposed                                                | `06-…asks-method.jpg`, `07-desktop-payment-card.jpg`, `08-…price-card.jpg` |
| 9     | Unit to maintenance card. The same request for an assigned speaker unit was blocked and named the conflicting rental                                                      | `09-desktop-maintenance-card.jpg`                                          |
| 10    | Package card (items, sum price, deposit, capacity)                                                                                                                        | `10-desktop-package-card.jpg`                                              |
| 11–12 | Manual Mark All: 1 of 5 → 5 of 5, "4 marked, 1 already prepared", per-unit buttons kept, rental still "being prepared" (Mark ready left to staff)                         | `11-…before.jpg`, `12-…after.jpg`                                          |
| 13–15 | Mobile (375 px): approval card; stale card after approving elsewhere; refused "Prepare again" explained                                                                   | `13-…`, `14-…`, `15-…`                                                     |

Issues found in the browser and fixed:

- Backend figures inside refusal messages were rejected by the answer validator. Number
  grounding now includes backend-written action text.
- The mock attached analytics follow-up chips under action cards.
- The mock's package parser failed on model numbers such as "PRX815".
- A refused "Prepare again" message was hidden on stale cards.

All four have tests.

## 13. Full-suite results

Final run after all fixes:

- Backend `npx vitest run` (4 workers): **84 files, 1385 / 1385 passed**.
- Frontend `npx vitest run`: **38 files, 397 / 397 passed**.
- `npx eslint .` (repo): clean.
- `npm run build -w frontend`: success.

During development, one earlier backend run (1382 / 1383) and one frontend run (396 / 397)
each had a timing-dependent failure in files this batch did not touch. Both passed on every
re-run and in the final runs above (see §15).

## 14. Unsupported operations (explained to the vendor, never faked)

- **Package price changes**: packages have no own price in RentFlow (sum of items). Flo
  explains this and offers item price or content changes instead.
- **Custom extension prices**: vendors cannot set them in RentFlow. Only the system's revised
  terms (which the customer must accept) are possible.
- **Refunds, reversals, deductions, ledger deletions**: not offered.
- **Payment reminders before settlement**: follow the existing delivery rule.
- **Cancellation and checkout/return** through Flo: the existing manual workflow links are given.
- **Mass messaging, permanent deletion, destructive bulk operations, autonomous approvals or
  pricing**: not provided.
- **Generated or external images**: not provided; real photos are uploaded by staff.

## 15. Limitations

- Preview facts on an executed card show the state at preview time. The result line and
  links show the outcome.
- Asset codes must be typed by staff (no generator exists). Flo only suggests the next codes
  of an existing series.
- The deterministic mock understands a fixed set of phrasings and does not carry facts
  between turns. Gemini does (verified live).
- The Google-auth concurrency test `googleAuth.test.js › two simultaneous completions` and the
  frontend `vendorWorkspace` sign-in test each failed once under full parallel load. Both pass
  repeatedly in isolation, are in files this batch did not touch, and are timing-dependent
  (410 vs 409 ordering, and a render timeout).

## 16. Blockers

None.

## 17. Readiness for Batch AI-4 (not started)

The proposal service, card component and kind registry are generic. AI-4 features (package
builder, inventory intelligence, briefings) can reuse prepare → confirm by adding kinds,
without new execution paths. No AI-4 work was started.
