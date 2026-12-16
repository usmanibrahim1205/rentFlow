# Batch AI-5 — Unified AI Experience: report

Branch `batches-a-e`. Not committed, pushed or deployed; no production data or live
infrastructure touched. Progress log: [BATCH-AI-5-PROGRESS.md](BATCH-AI-5-PROGRESS.md).
Codex handoff: [AI-EXPANSION-VERIFICATION-HANDOFF.md](AI-EXPANSION-VERIFICATION-HANDOFF.md).

This was a light consistency pass under a strict token budget. There was no repository-wide
audit, no browser or screenshot work and no live Gemini run. Components that already met the
requirements were left as they were.

## 1. Changes (narrow)

| File                                                          | Change                                                                                                                                                                                                                                                       |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `frontend/src/features/assistant/actions/CustomerActionCards.jsx` | Closed customer cards (dismissed / superseded / expired) now say "Nothing was changed", using the same wording as the vendor cards. The line is hidden while the live "terms changed" notice is shown. |
| `frontend/src/features/business-assistant/BusinessAssistantPage.jsx` | Vendor answers used only `error`/`idle` Flo poses. The new `vendorMascotState` picks the pose from the real answer state: error → `error`, an executing card → `processing`, an executed card → `success`, cards or figures → `explaining`, otherwise `idle`. |
| `frontend/src/features/business-assistant/DailyBriefingCard.jsx` | Flo pose follows the briefing state: loading or refresh → `processing`, load error → `error`, briefing shown → `explaining`. |
| `frontend/src/features/inventory/InventoryInsights.jsx`       | Flo pose: loading or refresh → `searching`, load error → `error`, insights shown → `explaining`.                                                                                                                                                        |
| `backend/src/modules/businessAi/service.js`                   | One line was added to the vendor system instruction, matching the customer prompt. It asks for one- or two-sentence answers to simple questions, only a short acknowledgement for a standalone thanks, and mirroring of English/Roman Urdu code-switching. |

Mascot changes reuse the existing `AssistantAvatar` and approved assets (no new art). The
existing reduced-motion rule (`.rf-assistant-avatar img { animation: none }`) still applies.

## 2. Reviewed and left unchanged (already consistent)

- **Status labels and tones:** customer and vendor cards use the same labels for proposed,
  working, done, not completed and expired. Customer proposals have no `stale` state by
  design: changed terms produce a superseding card with a notice.
- **Money:** every card uses `formatPKR`.
- **Rental status labels:** rental cards use `RESERVATION_STATUS_LABELS`/`TONES`.
- **Shared components:** both sides use the shared `Button` (pill, with `loading`/`disabled`),
  `StatusBadge`, `FormMessage` and `Card`.
- **Confirmation copy:** both sides say "Nothing changes until you confirm".
- **Results and controls:** success and failure blocks are shown, and controls use
  `flex-wrap`, so they wrap on small screens.
- **Customer Flo mascot states:** these were already driven by real states through
  `messageMascotState` and the event-plan states.
- **Prompts:** both prompts already cover language matching (en / ur / roman_ur), no repeated
  greetings, no capability descriptions, no internal status codes and accurate pending vs done
  wording. The UI shows no provider badges; only the deterministic mock is labelled.
- **WhatsApp:** behaviour, prompts and tools are untouched.

## 3. Integration check (code inspection)

- **Customer actions:** `rentalActions.js` executes through `reservations.cancelByCustomer`
  and `extensionRequests.submit`/`accept`.
- **Vendor actions:** `businessAi/actions/kinds/*` execute through the existing operational
  services (see the AI-3 report §2).
- **Briefing delivery:** `intelligence/delivery.js` enqueues the n8n dispatch job
  (`owner: 'n8n'`, `origin: 'dispatch'`). `businessAi` makes no direct HTTP or WAHA calls.
- **Inventory insights:** these use `utilizationAnalytics` and the other authoritative
  analytics.
- **Packages:** the package builder and package kinds create packages through
  `packagesService.create`/`update`.

## 4. Verification run

- **Frontend tests:** `customerAiActions`, `businessActions`, `businessIntelligence` and
  `businessAssistant` — **30/30 passed**.
- **Backend tests:** `tests/businessAi.test.js` — **64/64 passed**.
- **ESLint:** clean on the 5 modified files.
- **Frontend build:** `npm run build -w frontend` succeeded.

Deferred to Batch AI-6: full suites, browser and visual checks, and the live Gemini
evaluation (see the handoff).

## 5. Limitations

- The vendor mascot pose reflects the action statuses stored on the message. A card confirmed
  in this session keeps its local card state, and the pose catches up on the next reload.
- Mascot `success` reuses the approved `excited` artwork, as before.
