# RentFlow frontend acceptance (end of Phase 9)

Handover of the React frontend into Phase 10. The backend (API contracts, schemas, rules) was
not changed in Phase 9. Every Phase 9 commit is local only — nothing was pushed, deployed or
published.

## Route inventory

| Area              | Routes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Public storefront | `/` · `/equipment` · `/equipment/:slug` · `/packages` · `/packages/:slug` · `/rental` · `/login` · `/register`                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Customer account  | `/account` · `/account/reservations` · `/account/reservations/:reference` · `/account/notifications` · `/account/waitlist` · `/account/support` · `/account/support/:reference` · `/assistant`                                                                                                                                                                                                                                                                                                                                                                   |
| Vendor workspace  | `/vendor/login` · `/vendor` · `/vendor/reservations` · `/vendor/reservations/:id` · `/vendor/calendar` · `/vendor/inventory` · `/vendor/inventory/new` · `/vendor/inventory/:id` · `/vendor/inventory/:id/edit` · `/vendor/inventory/:id/units/new` · `/vendor/units/:id` · `/vendor/units/:id/edit` · `/vendor/categories` · `/vendor/packages` · `/vendor/overview` · `/vendor/maintenance` · `/vendor/analytics` · `/vendor/automation` · `/vendor/support` · `/vendor/support/:reference` · `/vendor/notifications` · `/vendor/settings` · `/vendor/account` |
| Fallbacks         | Not found (both portals), access denied (wrong role), route error page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Development only  | `/dev/design` (design preview; absent from production builds — verified)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Every route has its own document title (`lib/documentTitle.js`). Customer and vendor areas are
separated by role in the UI (`RequireAuth`), and again by the API (the real authority).

## Customer functionality

- **Storefront:**
  - catalogue with search and filters;
  - equipment and package pages with authoritative, date-specific availability checks;
  - a rental cart re-quoted by the server;
  - reservation submission with idempotency.
- **Account:**
  - profile and notification preferences, including WhatsApp consent;
  - rentals with a progress timeline;
  - extension quotes and conflicts ("cannot be accommodated");
  - charges, kept separate from the refundable deposit;
  - notifications, waitlist, and support requests (Urdu and English text supported).
- **Ask RentFlow:** the AI assistant. Tests use the deterministic mock only. Recommendations
  are added to the cart only on an explicit click.

## Vendor functionality

- **Operations:**
  - dashboard work queue, reservations list and calendar;
  - reservation detail: confirm, reject or cancel with a reason, preparation, checkout with
    payment and deposit, returns (including partial), extensions, overdue handling;
  - inspection with optional AI assist — findings are drafts only, staff record the outcome;
  - unit replacement for affected reservations;
  - ledger, deposit settlement, and completion with its checklist.
- **Inventory:**
  - equipment list, sectioned create and edit forms, images;
  - equipment detail (pricing, deposit, operational stock, units with custody);
  - physical unit forms and detail (status, custody and history kept apart);
  - categories, packages (with contents summary) and stock summary.
- **Advanced:**
  - maintenance records and equipment health, with AI interpretation on request;
  - analytics (six sections, financial definitions, accessible lazy-loaded charts, AI
    insights and questions);
  - automation (honest provider and delivery states, uncertain-retry acknowledgement,
    captured messages, reminders, waitlist, missed pickups);
  - support, notifications, settings (including AI provider status and usage) and profile.

## Shared design system

Tokens, components and patterns are documented in [DESIGN-SYSTEM.md](DESIGN-SYSTEM.md); the
development preview is at `/dev/design`. Legacy aliases and the old button map are gone,
guarded by a unit test. Audit history and per-phase status: [FRONTEND-AUDIT.md](FRONTEND-AUDIT.md).

## Verification (final tree, Phase 9F)

| Check                   | Result                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Formatting (Prettier)   | pass                                                                                                                |
| ESLint                  | pass                                                                                                                |
| Production build        | pass; no design preview or test helpers in `dist`                                                                   |
| Backend tests (Vitest)  | **501 / 501**                                                                                                       |
| Frontend tests (Vitest) | **215 / 215** (207 before 9F + 8 new)                                                                               |
| Playwright              | **112 / 112** (107 before 9F + 5 in `e2e/quality.spec.js`; the quality project runs after the functional specs)     |
| Accessibility           | axe-core WCAG 2.0–2.2 A/AA: 0 violations on 102 scans; keyboard journeys pass ([report](FRONTEND-ACCESSIBILITY.md)) |
| Responsive              | 49 routes × 6 widths (320–1920 px): no page-level overflow, headings not clipped                                    |
| Performance (lab)       | Baseline vs final, measured back to back ([report](FRONTEND-PERFORMANCE.md))                                        |

## Screenshots

`design-review/screenshots/final-frontend/` (local, git-ignored) holds 114 PNGs (57 states,
desktop and mobile). `INDEX.md` lists each with its route, viewport, state, data source and
kind (seeded / genuine / simulated). Regenerate with
`SCREENS_LABEL=final-frontend npm run design:screens`. Earlier phases: `after-9b` … `after-9e`.

## Known frontend limitations

- **Accessibility:** no screen-reader or physical-device testing. All mobile checks used
  Chromium emulation, and the on-screen keyboard was not simulated. Text spacing and 200%
  zoom were not automated. Details in [FRONTEND-ACCESSIBILITY.md](FRONTEND-ACCESSIBILITY.md).
- **Performance:** lab only. Under 4× CPU and 1.6 Mbps throttling, LCP is 4.5–8 s, because
  the client-rendered request chain runs page, then session, then data. No field data and no
  INP.
- **Browsers:** Chromium only (Playwright). Firefox and Safari were not tested.
- **Delivery states:** failed and uncertain delivery jobs are only covered with mocked
  responses (frontend tests) and intercepted responses (screenshots marked _simulated_).
- **AI:** AI features were verified only with the deterministic mock provider; the frontend
  makes no claims about real AI quality.

## Deferred to Phase 10

- Backend security and integrity audit; production configuration review.
- Real provider integration verification:
  - controlled failed-delivery and uncertain-delivery end-to-end testing;
  - n8n integration verification;
  - Resend live integration (subject to authorisation);
  - WAHA feasibility and authorisation.
- AI quality evaluation, a customer-AI efficiency investigation, a scored AI evaluation
  dataset, and live Urdu and Roman Urdu evaluation. Real inspection-image quality limitations.
- Demonstration dataset preparation, final project documentation, deployment planning, and
  presentation and viva preparation.

Backend observations for Phase 10 (not changed in Phase 9): none blocking were found by the
frontend work.

## Final frontend commit

`315274f` on `main` (local only), made after the final verification above.

## Phase 10D changes (30 Nov 2026)

- **Same-origin builds:** `VITE_API_BASE_URL` may now be relative; a production build defaults
  to `/api/v1` on the page's own origin (development keeps `http://localhost:5000/api/v1`).
  Verified in Chromium against the production build served by Express (4 tests,
  `npm run test:production-build`) and by the demo walkthrough (9 tests).
- **Terminology:** the settlement panel says "Total charges" (was "Charges (revenue)"); the
  dashboard link says "Charges, payments and trends are in Analytics".
- **Tests:** `config.test.js` (3 new); the Testing Library async timeout is 5 s (a baseline
  flake from a cold lazy-route import under parallel load); no assertion changed.
- The development design preview is absent from the production build (verified: not in the
  bundle; `/dev/design` renders the not-found page).
