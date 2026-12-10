# Batch A — Authentication, Customer Browsing & Availability: progress

Working document for the first marketplace-expansion batch. Kept current while the work
happens so it can be resumed after an interruption. The final report is
`docs/BATCH-A-REPORT.md`.

Rules for this batch (from the brief and standing project instructions):
no git commits or pushes; no deploys; no live notification delivery; automation ownership
(`DELIVERY_OWNER`, event routing, schedule ownership) is left exactly as configured; other
uncommitted work in the tree is edited on top of, never reverted.

## 1. Preliminary audit (2026-12-10)

| Area | What already exists | Decision |
| --- | --- | --- |
| Email/password auth | `modules/auth` (argon2id, JWT-referenced server sessions, signed double-submit CSRF, per-IP limiters), e-mail verification, password reset, phone/WhatsApp verification (`accountSecurity`) | Reuse `createSession` / `startSession` for Google sign-in. No second session mechanism. |
| Google / OAuth | Nothing | New: authorization-code flow + PKCE + state + nonce, server-side attempts, `google-auth-library` for ID-token verification. |
| User model | `passwordHash` **required** | Make optional (backward compatible: every existing user has one); add `google { sub, email, linkedAt }` with a partial unique index on `google.sub`. |
| Wishlist | `features/catalog/wishlist.js`: **device-local** list of equipment slugs (localStorage `rentflow.saved`), heart on equipment cards and the rent panel, a "Saved" filter on `/equipment` | Replace with an account-backed wishlist (equipment + packages). The old local list becomes a one-time, explicit "add these to your wishlist / discard" import, never automatic. |
| Recently viewed | Nothing | New: guest list in localStorage, account list in MongoDB, explicit merge after sign-in. |
| Availability engine | `reservations/availability.js` (`freeUnits`, `busyUnitIds`, blocking/overlap filters, turnaround buffer, physical-state rule). `reservationService.customerCalendar(equipment, month)` — equipment only, quantity-blind, ignores buffer and physical state; status `partial` | Extend the **same** calendar function (one engine): quantity-aware, buffer- and physical-state-aware, packages via their components. Status `partial` → `limited`. |
| Customer calendar UI | `features/rental/AvailabilityCalendar.jsx` — read-only month grid on the equipment page | Make it interactive (date selection synced with the rental period, quantity-aware, keyboard grid) and add it to the package page. |
| Availability alerts | **The waitlist is this feature**: `automation/waitlist.js` (join with shortage check, dedupe by selection hash, evaluation against the authoritative engine with fairness + virtual claims, cooldown, max notices, expiry at start), `waitlistFulfillment.js`, `waitlist.available` event → planner (in-app/email/WhatsApp with consent) → Express worker or n8n handoff/dispatch, n8n workflow `03-waitlist-availability.json`, periodic reconciliation in `runner.js`, account page `/account/waitlist`, vendor view | Extend, do not rebuild: per-alert channels, explicit `expiresAt`, per-customer cap, unpublished-listing guard (evaluation + delivery), new `inventory.available` trigger for unit/equipment/category returns to service. Customer-facing name becomes "Availability alerts". |
| Notifications | Planner/outbox/worker, consent (`customerChannels`), quiet hours, pacing, suppression, n8n dispatch audience | Unchanged; alerts' channel choice narrows consent, never widens it. |
| Frontend data layer | TanStack Router file routes, TanStack Query via `useResource`, `api` client with CSRF retry, `useClearQueriesOnUserChange` | New features use TanStack Query hooks in feature `*.api.js` / `use*.js` modules, presentation in components. |

Security implications identified: account-linking CSRF (link must be a CSRF-protected POST and
re-prove the password), email-collision takeover (never auto-link by email), callback replay
(single-use server-side attempt bound to a browser cookie), open redirect (`returnTo` restricted to
same-site paths), Google-only accounts (no password → password login must fail safely, unlinking
needs another method), cross-account data on shared devices (guest history cleared on merge; local
wishlist import is explicit), public calendar load (bounded month range + per-IP limiter).

## 2. Plan and status

- [x] Audit and plan (this document)
- [x] Google OAuth backend (config, provider adapter, attempts, callback, signup completion, link/unlink, methods) — `backend/tests/googleAuth.test.js` 23/23
- [x] Google OAuth frontend (buttons, onboarding page `/register/google`, account "Sign-in methods", error states)
- [x] Wishlist backend + frontend — `backend/tests/browsing.test.js`
- [x] Recently viewed backend + frontend — `backend/tests/browsing.test.js`
- [x] Calendar engine extension + endpoints + interactive calendar — `backend/tests/calendar.test.js`, `frontend/tests/batchA.test.js`
- [x] Availability-alert extensions (channels, expiry, cap, triggers, guards) + UI — `backend/tests/availabilityAlerts.test.js`
- [x] Tests, lint, format, builds (browser verification left to the user — see report §11)
- [x] Final report — `docs/BATCH-A-REPORT.md`

## 3. Progress log

- 2026-12-10 — audit complete; plan recorded.
- 2026-12-10 — Google sign-in done (backend + frontend). Added dependency `google-auth-library` (backend).
- 2026-12-10 — wishlist + recently viewed done. Removed superseded `frontend/src/features/catalog/wishlist.js`
  (device-only list); its storage key is still read for the explicit import on `/account/wishlist`.
- 2026-12-10 — calendar: `dailyAvailability` in the availability engine; equipment + package
  calendar endpoints (quantity, month window, per-IP limiter); interactive keyboard calendar inside
  both rent panels, synced with the rental period and quantity.
- 2026-12-10 — availability alerts: per-alert channels, `expiresAt`, 20-alert cap, unpublished-listing
  guard (evaluation + delivery-time), `inventory.available` trigger; UI renamed "Availability alerts".
- 2026-12-10 — targeted backend (10 files, 164 tests) and frontend (9 files, 113 tests) suites pass;
  eslint + prettier clean on changed files; frontend build passes (route tree regenerated).
- 2026-12-10 — close-out verification: full backend (70 files, 1002 tests) and frontend (29 files,
  314 tests) suites pass. Fixed: Google-link pre-hijacking on password reset of an unverified account;
  per-account wishlist/recent caches and guest history cleared before the merge. Added tests:
  googleAuth (7), calendar (2), availabilityAlerts (8), availabilityAlertsN8n (2), browsingIsolation (3).
- Done. Nothing committed.
