# Batch AI-4 — Intelligent Automation: report

Branch `batches-a-e`. Not committed, pushed or deployed; no production data or live
infrastructure touched. Progress log: [BATCH-AI-4-PROGRESS.md](BATCH-AI-4-PROGRESS.md).

## 1. Implemented

**Daily Business Briefing** (vendor dashboard card + Flo `dailyBriefing`)

- Deterministic facts for the Asia/Karachi day: today's pickups/returns, rentals to prepare,
  pending rental and extension requests, overdue rentals, outstanding balances (deposits
  excluded), upcoming shortages (7 days), bookings holding units in maintenance.
- Fixed-rule prioritised recommendations, only for issues present in the records. Gemini only
  re-orders them and writes a headline/summary; answers with unknown keys, invented figures,
  action claims or forecasts are rejected (one correction, then deterministic fallback).
- Cached per Karachi day (`BusinessInsight`); refresh has a 60 s cooldown, a 60 s generation
  lease (concurrent refreshes → one model call) and 6/min per staff member. The card shows when
  and how it was generated ("Prioritised by Flo" / "Standard summary (AI unavailable)").
- Daily WhatsApp delivery: enable, one explicitly chosen staff recipient (active vendor with a
  WhatsApp-verified phone; phones masked in the UI), delivery time (PKT).

**Inventory Intelligence** (Equipment page panel + Flo `inventoryInsights`)

- Period selector (last 30/90 days, this/last month, this year); cards for frequently rented,
  high utilization, underutilized, idle, upcoming shortages, too-little-history; evidence-based
  suggestions with equipment links; expandable ranking by rental revenue with share,
  utilization, checkouts and current unit status.
- Historical utilization (AI-2 definition) is kept separate from today's unit status. Items with
  < 14 in-service days per unit are "too little history" and never labelled idle/underutilized.
- Cached per period and day; deterministic fallback; nothing is purchased, re-priced or re-statused.

**Intelligent Package Builder** (Flo `buildPackageDraft` → action kind `build_package`)

- From event type, guests, budget, requirements ("no camera", "affordable", "professional",
  "projector") and optional dates, RentFlow picks actual bookable listings and quantities by
  stated rules, clamps to in-service stock, checks date availability (with turnaround buffer)
  when dates are given, fits the budget (drop optional → cheaper match → lower quantities) or
  says it cannot, and flags packages with identical contents.
- Draft card: name, description, photos (existing images), item lines, sum-of-items daily price,
  rental charges for the dates, refundable deposit, capacity, limitations (coverage and technical
  compatibility are not recorded, quantity rules used).
- Refinement: add / remove / replace / set quantities / budget / name / description on the latest
  draft in the conversation; the new card supersedes the old one.
- Creation and publication only on the staff click (existing `packagesService.create`).
  Execution re-checks name duplicates and every item's status, prices, deposit and stock (stale →
  409). No customer rental request is created.

## 2. Architectural decisions

- All AI-4 calculations are backend-deterministic. The model gets facts as data and may only
  order and explain the recommendations RentFlow already derived.
- Briefing WhatsApp jobs reuse the existing n8n dispatch path (`origin: 'dispatch'`, owner
  `n8n`). The claim, checkpoint, channel switch, audience allowlist/verification, suppression
  list, quiet hours, pacing, budgets and live-send gates apply unchanged. A unique
  `BriefingDelivery` row per Karachi day is written before the job (duplicate prevention +
  audit). The checkpoint re-checks the day, the setting and the recipient. If n8n is not the
  delivery owner, the day is recorded as skipped.
- The scheduler runs inside `runReminders()` (n8n W3 `/reminders/run` and the in-process
  runner) through a runtime registry, so its signature is unchanged.
- Package proposals store a self-contained `request` (kind-provided), so "Prepare again" rebuilds
  the same draft from current records without re-applying refinements.

## 3. New tools, endpoints, configuration

- Flo read-only tools: `dailyBriefing`, `inventoryInsights`. Prepare tool: `buildPackageDraft`.
  None are in customer or WhatsApp Flo (tested).
- Endpoints (vendor session, CSRF; listed in `API-SECURITY-MATRIX.md`):
  `GET /vendor/business-ai/briefing`, `POST …/briefing/refresh`,
  `GET|PUT …/briefing/delivery`, `GET …/inventory-insights?period=`,
  `POST …/inventory-insights/refresh`.
- Collections: `businessinsights`, `briefingdeliverysettings`, `briefingdeliveries`.
- AI usage features `business_briefing`, `inventory_insights` (group `vendor_text`).
- Template `vendor_daily_briefing` in `automation/templates.js` and, locally, in
  `integrations/n8n/phase2/data/message-templates.json`. No workflow was activated or modified.

## 4. Existing services reused

`needsAttention` (dashboard queue counts), `balancesAsOf`, `utilizationAnalytics`,
`revenueByGroup`, `freeUnits` / `isBookable`, operational turnaround setting, `runToolLoop`,
usage limits, the AI-3 proposal service / card / refresh / confirm, `packagesService`,
`packageCreateSchema`, the n8n dispatch/checkpoint pipeline, the Flo mascot and shared UI
components.

## 5. Tests

- New: backend `tests/businessIntelligence.test.js` (15 tests). It covers Karachi day
  boundaries, accuracy against the dashboard, caching, cooldown and the concurrent-refresh
  lease, the Gemini-unavailable and ungrounded fallbacks, interpretation validation, vendor-only
  access, recipient eligibility, version conflicts, phone masking, scheduled duplicate
  prevention (concurrent runs) and the skipped audit. It also covers checkpoint content and
  suppression, insufficient history vs idle, shortage and maintenance-conflict detection, and
  revenue totals. For packages it covers missing facts, real records, prices, stock and
  deposits, budget, refinement, Prepare-again, confirmation-only creation with no rental
  request, other staff (404) and customers (403), stale price, and tool isolation.
- New: frontend `tests/businessIntelligence.test.jsx` (4 tests).
- Updated: `businessActions.test.js` allowlist (+`build_package`).
- Full run (once): backend **1399/1400**, frontend **400/401**. The two failures were caused by
  this batch and were fixed:
  - the AI-3 allowlist expectation;
  - the insights panel's load-error alert, which clashed with the Equipment page's own alert in
    `inventory.test.jsx`. The panel now shows a quiet message instead.

  After the fixes, the affected files were re-run: `businessActions` 48/48, `inventory` +
  `businessIntelligence` frontend 22/22. The complete suites were not re-run.

- `npx eslint .` clean; `npm run build -w frontend` succeeded (re-run after the fix).
  The four-worker backend configuration is unchanged.

## 6. Deferred verification (not done in this batch)

- Browser and visual checks of the briefing card, delivery settings, insights panel and package
  draft cards (desktop/mobile); no screenshots.
- Live Gemini evaluation of briefing/insight interpretations and conversational package building.
- n8n end-to-end: syncing the new template into n8n and a simulated W4 send of a briefing.

## 7. Limitations

- Packages have no draft state in RentFlow: confirming creates and publishes. Archiving after
  creation uses the existing AI-3 `update_package` card.
- Need matching uses equipment names, categories and specifications. Listings with unusual
  names may not be found, and the card then says which needs had no match. Suitability and
  compatibility are never guaranteed.
- The deterministic mock understands fixed phrasings only (Gemini handles free text and
  carries facts between turns).
- The cached briefing reflects its generation time until refreshed (shown on the card).
- Chatwoot metrics are not included (not connected).

## 8. Readiness for Batch AI-5

Ready. No blockers. AI-5 was not started.
