# Batch AI-3 — Vendor Operational Actions: progress log

Branch `batches-a-e`, uncommitted. Report: [BATCH-AI-3-REPORT.md](BATCH-AI-3-REPORT.md).

## 1. Assessment (done)

Read: Batch AI-1 / AI-2 reports, `ai/rentalActions.js` (customer `AiActionProposal`), Flo for
Business (`businessAi/*`, 24 read-only tools, `runToolLoop`, business mock), vendor routes and
services for reservations, preparation, extension requests, finance, equipment, units,
maintenance, packages, reviews and the reminder / notification pipeline.

Findings that shape the design:

| Area              | Existing behaviour                                                                                                         | Consequence for AI-3                                                                                                                                                                 |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Proposals         | `AiActionProposal` is customer-bound (`customer` field, customer services)                                                 | Vendor actions get their own collection (`VendorActionProposal`) with the same lifecycle (versioned, expiring, atomic claim, audit); no shared documents between customer and staff. |
| Staff permissions | Role `vendor` (all staff) + capability `moderator` (moderation only); role and status re-read from the DB on every request | Execution re-checks role/status and binds the proposal to the originating staff session.                                                                                             |
| Approval          | `reservations.confirm` re-validates allocated units and clashes in its transaction; units are allocated at request time    | Approval card shows the allocated units; execution goes through `confirm`.                                                                                                           |
| Preparation       | `startPreparation`, per-unit `prepareUnit` (requires `preparing`), `markReady`                                             | New transactional bulk operation `prepareUnits` shared by the manual button and Flo; never changes status beyond `preparing`.                                                        |
| Extensions        | `extensionRequests.approve` applies or (when terms changed) sends revised terms to the customer; `reject` needs a reason   | Reused as is. Vendors cannot set a custom extension price in RentFlow → "revised pricing" = the existing system-revised terms only.                                                  |
| Packages          | No own price: priced as the sum of component prices; no images or terms                                                    | Package price changes are unsupported (explained); package actions cover name, description, components and listing status.                                                           |
| Units             | Asset codes are entered by staff; no generator                                                                             | Flo asks for codes; it may suggest the next codes of an existing series, which the vendor must accept.                                                                               |
| Payments          | `finance.record` (limits, idempotency key, events, receipts)                                                               | Rental payments and deposits received only; refunds / deductions / adjustments are not offered.                                                                                      |
| Reminders         | Scheduler-only (`reminders.js`), events with deterministic dedupe keys, delivery-time suppression                          | Manual reminders record the SAME reminder event types through `recordEvent` (n8n, quiet hours, consent, suppression unchanged), with a manual dedupe key.                            |
| Reviews           | `reviews.respond` (published reviews, audit, event)                                                                        | Reused.                                                                                                                                                                              |

## 2. Implementation log

- [x] Bulk preparation service + route + manual UI
- [x] Vendor action proposal model, registry, service, routes
- [x] Action kinds and prepare tools
- [x] Business mock intents
- [x] AI-2 partial-period wording correction
- [x] Frontend action cards
- [x] Tests, regression, ESLint, build
- [x] Live Gemini evaluation
- [x] Browser verification
- [x] Report

## 3. Fixes found during verification

- Live eval run 1: Gemini invented a rejection reason → `reasonFromStaff` guard; Gemini compared
  1–15 Dec with 1–1 Nov → `UNEQUAL_COMPARISON` in `revenueSummary`. Eval checker regex fixed.
- Browser: number grounding now includes backend-written action text; mock follow-up chips
  removed under action cards; mock package parser accepts model numbers; refused "Prepare
  again" message shown on stale cards. Each has a regression test.

## 4. Status

Implementation, tests, live evaluation, browser verification and report complete. Details and
results: [BATCH-AI-3-REPORT.md](BATCH-AI-3-REPORT.md). Batch AI-4 not started.
