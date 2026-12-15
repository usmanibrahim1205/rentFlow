# AI expansion — verification handoff (for Batch AI-6 / Codex)

Branch `batches-a-e`; all AI-1…AI-5 work is uncommitted. Details live in the batch reports, so
this file only points to them:
[AI-1](BATCH-AI-1-REPORT.md) · [AI-2](BATCH-AI-2-REPORT.md) · [AI-3](BATCH-AI-3-REPORT.md) ·
[AI-4](BATCH-AI-4-REPORT.md) · [AI-5](BATCH-AI-5-REPORT.md). Route security:
[API-SECURITY-MATRIX.md](API-SECURITY-MATRIX.md). Customer AI: [AI-CUSTOMER.md](AI-CUSTOMER.md),
vendor AI: [AI-VENDOR.md](AI-VENDOR.md).

## 1. The nine features

| # | Feature | Batch | Key code |
| - | ------- | ----- | -------- |
| 1 | Customer rental proposals in chat (mini chat + `/assistant`) | AI-1 | `backend/src/modules/ai/rentalActions.js`, `tools.js` (`prepareRentalAction`, `prepareRepeatRental`); `frontend/src/features/assistant/actions/` |
| 2 | Customer rental management cards (cancel, extend, accept revised terms, repeat) | AI-1 | `ai/rentalCard.js`, `rentalActions.js`; `RentalCards.jsx`, `CustomerActionCards.jsx` |
| 3 | Equipment substitution cards | AI-1 | `ai/substitutes.js` (`findSubstitutes`) |
| 4 | Flo for Business, read-only analytics (`/vendor/flo`) | AI-2 | `backend/src/modules/businessAi/{service,tools,blocks,periods}.js`; `frontend/src/features/business-assistant/` |
| 5 | Vendor operational actions (18 kinds) | AI-3 | `businessAi/actions/{model,registry,service,tools}.js`, `kinds/*.js`; `VendorActionCard.jsx` |
| 6 | Daily business briefing (card + WhatsApp delivery) | AI-4 | `businessAi/intelligence/` (incl. `delivery.js`); `DailyBriefingCard.jsx`, `BriefingDeliverySettings.jsx` |
| 7 | Inventory intelligence | AI-4 | `businessAi/intelligence/inventory.js`, `tools/inventory.js`; `features/inventory/InventoryInsights.jsx` |
| 8 | Intelligent package builder | AI-4 | `businessAi/actions/kinds/packageBuilder.js` (`buildPackageDraft` → `build_package`) |
| 9 | Unified AI experience (cards, mascot, prompts) | AI-5 | see the AI-5 report §1 |

## 2. Endpoints (all under `/api/v1`)

- **Customer** (session + CSRF):
  - `GET /customer/ai/actions/:id`
  - `POST /customer/ai/actions/:id/confirm` (body `{version}`)
  - `POST /customer/ai/actions/:id/dismiss`
- **Vendor** (`requireRole('vendor')` + CSRF):
  - `/vendor/business-ai/status`, `…/conversations[/:id[/messages]]`
  - `…/actions/:id` with `/confirm`, `/dismiss`, `/refresh`
  - `…/briefing`, `…/briefing/refresh`, `…/briefing/delivery` (GET/PUT)
  - `…/inventory-insights?period=`, `…/inventory-insights/refresh`
  - `POST /vendor/reservations/:id/preparation/prepare-all`

## 3. Proposal and authorization mechanisms (must be preserved)

- The model only prepares. Both sides store an expiring, versioned proposal: customer
  `AiActionProposal`, vendor `VendorActionProposal` with a 15 min expiry. Cards are rendered
  only from backend values.
- Confirm checks, in order: owner (404) → role → same session (vendor `sessionHash`, 403) →
  open, unexpired and the version matches (409) → state re-checked against the baseline
  (stale, 409) → atomic claim (60 s lease) → execution through the existing service.
  Replays return the stored result. Uncertain outcomes go through `recover()` and are never
  retried blindly.
- Tool sets are isolated: customer web, customer WhatsApp and vendor tools do not overlap
  (tested). Kinds are allowlisted, and tool schemas are strict, so model-supplied ids or
  confirmation flags are rejected.
- Model claims of completion are rejected unless the action actually executed. A rejection
  reason must be the staff member's own words.

## 4. Collections and configuration

- **New collections:**
  - `aiactionproposals`
  - `businessaiconversations`, `businessaimessages`
  - `vendoractionproposals`
  - `businessinsights`, `briefingdeliverysettings`, `briefingdeliveries`
- **Usage features:** `business_assistant`, `business_briefing`, `inventory_insights`
  (group `vendor_text`).
- **Environment** (`backend/.env.example`):
  - `AI_PROVIDER=gemini`, `GEMINI_API_KEY`, `GEMINI_MODEL` (no default)
  - `AI_CONFIG_ENCRYPTION_KEY`, if the key is stored in System Settings
  - `AI_REQUEST_TIMEOUT_MS`, `AI_PROVIDER_MAX_RETRIES`
  - Without a provider, the deterministic mock and fallback paths are used.
- **Template:** `vendor_daily_briefing` in `automation/templates.js` and in
  `integrations/n8n/phase2/data/message-templates.json`.

## 5. Test commands

```sh
# Full deterministic suites (deferred from AI-4/AI-5)
cd backend  && npx vitest run
cd frontend && npx vitest run
npx eslint .
npm run build -w frontend

# Focused AI files
cd backend  && npx vitest run tests/aiCustomerActions.test.js tests/businessAi.test.js tests/businessActions.test.js tests/businessIntelligence.test.js tests/floWhatsapp.test.js
cd frontend && npx vitest run tests/customerAiActions.test.jsx tests/businessAssistant.test.jsx tests/businessActions.test.jsx tests/businessIntelligence.test.jsx tests/eventPlanner.test.jsx tests/assistantLifecycle.test.jsx

# Live Gemini (bounded, needs backend/.env with a key; explicit only)
cd backend && node --env-file=.env scripts/ai-actions-live-check.js        # AI-1 customer actions
cd backend && npx vitest run --config vitest.business.config.js            # AI-2 analytics
cd backend && npx vitest run --config vitest.business-actions.config.js    # AI-3 actions
cd backend && npx vitest run --config vitest.tone.config.js                # Flo tone
```

## 6. Deferred verification

- **Full suites:** the AI-4 full run was done before its two fixes, and only the affected
  files were re-run. AI-5 ran only targeted files.
- **Browser and visual checks (desktop and mobile):**
  - AI-4: briefing card, delivery settings, insights panel, package draft cards.
  - AI-5: the closed customer card copy and the Flo poses in the vendor chat, briefing and
    insights.
- **Live Gemini:** briefing and insight interpretation, conversational package building and
  refinement, and the vendor prompt line added in AI-5.

## 7. n8n template sync and WhatsApp briefing end-to-end (required)

1. Sync `vendor_daily_briefing` from `integrations/n8n/phase2/data/message-templates.json`
   into n8n. No workflow has been activated or modified.
2. End-to-end test: enable delivery for a WhatsApp-verified staff recipient and trigger
   `/reminders/run` (W3). Then check:
   - one `BriefingDelivery` row for the Karachi day;
   - the dispatch job (`owner: n8n`);
   - the checkpoint re-check;
   - a simulated W4 send that honours quiet hours, suppression and pacing;
   - no duplicate when the run is repeated.

   Do this on a test instance only. Do not change quiet hours, consent, suppression, pacing or
   WAHA configuration.

## 8. Known limitations and open issues

- Packages have no draft state, so confirming creates and publishes the package.
- Need matching in the package builder is name, category and specification based.
- The mock provider understands fixed phrasings only.
- A cached briefing reflects its generation time until refreshed. Chatwoot metrics are not
  included.
- Substitution depends on the product-kind lexicon (AI-1 §10.6).
- The vendor Flo pose catches up with in-session card confirmations only on reload.
- The `backupRestore` test duration varies with machine load (AI-1 §10.1).

## 9. Deployment prerequisites

- Commit and review the branch (nothing is committed yet).
- Configure the Gemini provider and key in the environment or System Settings, with an
  encryption key.
- Let the indexes for the new collections build on first start (unique `idempotencyKey`,
  TTLs).
- Sync the n8n template. n8n stays the delivery owner for external notifications.
- Pass the full regression, browser checks and the WhatsApp briefing end-to-end test from §5–§7.
