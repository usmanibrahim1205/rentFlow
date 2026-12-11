# Batch A: Authentication, customer browsing and availability (completion report)

Date: 2026-12-10 (close-out verification the same day). Working notes and the audit are in [BATCH-A-PROGRESS.md](BATCH-A-PROGRESS.md).
**Nothing was committed, pushed, deployed or sent.** Automation ownership is unchanged.

## 1. Summary

| Feature                                               | State                                                                                                                                                                |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google sign-in, sign-up, link, unlink                 | Implemented and tested with a simulated provider. **A real Google account has not been tried:** it needs OAuth credentials ([GOOGLE-SIGN-IN.md](GOOGLE-SIGN-IN.md)). |
| Account wishlist (equipment + packages)               | Implemented and tested                                                                                                                                               |
| Recently viewed (guest + account, merge)              | Implemented and tested                                                                                                                                               |
| Customer availability calendar (equipment + packages) | Implemented and tested                                                                                                                                               |
| Availability alerts (extends the waitlist)            | Implemented and tested with capture providers only                                                                                                                   |

None of this is declared production-ready. See §13.

## 2. Audit findings that shaped the work

- A **device-local** wishlist existed (`features/catalog/wishlist.js`, localStorage). It was
  replaced by the account wishlist. The old list is offered as an explicit, one-time import.
- A read-only equipment calendar existed. Its endpoint was quantity-blind and ignored the
  turnaround buffer and the physical-state rules. It was **extended into the authoritative
  engine**; a second engine was not written.
- **The waitlist already was an availability-alert system**: shortage check, dedupe,
  fairness, cooldown, the planner, the n8n handoff and the periodic reconciliation. It was
  extended, not rebuilt.

## 3. Google OAuth

- The authorization-code flow uses PKCE (S256), `state` and `nonce`, held in single-use
  server-side attempts (10 min) bound to an HTTP-only cookie. The scopes are `openid email
profile` and nothing more.
- The ID token is verified on the server with `google-auth-library`: signature, `iss`,
  `aud`, `azp`, `exp`/`iat`, `nonce` and `email_verified`.
- Accounts are never linked by matching e-mail addresses. Linking needs a signed-in
  customer, the current password, CSRF protection and the same session on the way back.
  Unlinking is refused while Google is the only sign-in method.
- New Google users finish on `/register/google`, which confirms their name and the terms.
  Google-only accounts cannot sign in with a password; the dummy-hash timing protection is
  kept for them.
- `returnTo` must be a same-site path (open-redirect protection). Vendors are excluded.
- When no credentials are configured the feature switches off cleanly: the buttons are
  hidden and the API answers `GOOGLE_AUTH_UNAVAILABLE`.
- The account-security audit log records the new actions `google_signin`,
  `google_signin_failed`, `google_linked`, `google_link_failed` and `google_unlinked`.
- **Pre-hijacking protection (added at close-out, §11a):** a password reset on an account
  whose e-mail was never verified removes any Google link from it, together with all
  sessions. Before this fix, someone could register a victim's address and link their own
  Google account; the real owner's password reset would not have removed that link.
  Verified accounts keep their link.

## 4. Wishlist

- `WishlistEntry` stores `{ customer, kind, target }` with a unique key, so there are no
  duplicates. Each customer can save up to 100 entries.
- Only published listings can be added. Listings that were later archived appear as
  "no longer available" with their name only. Removed listings are dropped from view.
- Data comes from the public catalogue serialisers (current price and status), so no
  vendor-only data is exposed.
- The heart icons on tiles, detail pages and rent panels toggle optimistically and roll back
  on error.
- Guests are sent to sign in. The intended save is kept in sessionStorage for 30 minutes and
  completed after sign-in.
- New page: `/account/wishlist`.

## 5. Recently viewed

- **Guests**: up to 20 items in localStorage (`rentflow.recent`), kept for 30 days.
- **Accounts**: up to 20 items in MongoDB, removed after 90 days by a TTL index.
- After sign-in, the guest list is merged into the account explicitly and then cleared on
  the device. Future timestamps are clamped and entries older than 90 days are ignored.
- Wishlist and history caches are keyed per account, and all queries are cleared when the
  user changes. The guest history is removed from the device before the merge request is
  sent, so even a failed merge cannot hand it to a later account.
- Unpublished listings are excluded, and the customer can clear the history.
- A reusable section appears on the home page, the equipment page and the package page.

## 6. Availability calendar

- The engine gained `dailyAvailability()` in `reservations/availability.js`:
  - It answers each day with 2 queries, applies the turnaround buffer on both sides and the
    physical-state rule, and starts no earlier than "now".
  - Each day is `available` (free all day), `limited` (free for part of the day), `unavailable`
    or `past`, for the quantity requested.
- Endpoints:
  - `GET /catalog/equipment/:slug/calendar?month&quantity`
  - `GET /catalog/packages/:slug/calendar?month&quantity` (packages are computed through
    their components)
  - Both accept months from the current Pakistan month up to 12 months ahead, are limited to
    60 requests per minute per IP, and return aggregate counts only.
- UI: an interactive `role="grid"` calendar inside both rent panels.
  - Clicking dates sets pickup and return dates in the shared rental period; the times
    already chosen are kept.
  - It follows the panel's quantity.
  - Keyboard: arrow keys, Home/End and PageUp/PageDown.
  - Statuses have a text label and a legend, so colour is never the only signal.
  - Touch targets are at least 40 px on mobile.
  - All dates use Pakistan time (Asia/Karachi).
  - The calendar is informational: the quote and the reservation request are still the
    authoritative checks.

## 7. Availability alerts

- Each alert has its own channels, `channels { email, whatsapp }`. In-app is always on. The
  account's consent, WhatsApp opt-in and verified number still apply, so an alert's channels
  can only **narrow** delivery.
  - The planner applies them when it creates jobs.
  - n8n `/dispatch` and delivery-time suppression apply them again before sending.
  - Alerts created before this batch have no `channels` and keep following the account
    preferences.
- `expiresAt` is set to the requested start; expiry runs on it. Each customer can keep up to
  20 active alerts (`ALERT_LIMIT`).
- New trigger `inventory.available`. It is recorded best effort after the commit when:
  - a unit returns to service, or a unit is added;
  - equipment, a category or a package is restored.

  Together with the existing triggers (cancellation, rejection, expiry, reassignment,
  passed inspection, completed maintenance, periodic reconciliation), it starts the bounded
  `evaluateWaitlist`.

- Alerts never notify about an unpublished listing. Evaluation skips them without claiming
  capacity, and a queued message is suppressed when the listing has been archived since.
- The UI uses "Notify me when available" with channel choices. The page
  `/account/waitlist` is titled "Availability alerts" and shows each alert's channels,
  expiry, creation date and history, with a cancel action.
- RentFlow still owns eligibility, consent, dedupe and audit. No n8n workflow and no
  delivery-ownership setting was changed.

## 8. Frontend integration

- Data goes through TanStack Query hooks in feature modules (`browsing.api.js`,
  `useWishlist.js`, `useRecentlyViewed.js`, `useGoogleSignIn.js`, `rental.api.js`). Pure
  logic lives in `calendarSelection.js` and `browsingStorage.js`. Components handle
  presentation.
- New file routes: `/register/google` and `/account/wishlist`. `routeTree.gen.ts` was
  regenerated by the build.
- Navigation now includes Wishlist, and "Waitlist" was renamed "Availability alerts" in
  the account menu and sidebar.
- Existing design-system components were reused; no unrelated interface was redesigned.

## 9. Security

- New endpoints are classified in `securityApiMatrix.test.js`, so an unclassified route
  fails the suite. They are listed in [API-SECURITY-MATRIX.md](API-SECURITY-MATRIX.md).
- Every state-changing endpoint is CSRF-protected. All filters go through `op()`
  (`sanitizeFilter` is on). Schemas are strict Zod schemas.
- Limits: a per-user limiter for wishlist and recently viewed, a per-IP limiter for the
  calendar and for Google sign-in starts, and bounded list sizes.
- No secrets in the repository, the logs or the frontend. The env examples carry empty
  `GOOGLE_*` values.

## 10. Files

- **Backend, new**:
  - `modules/auth/google/{provider,google.models,google.service,google.routes}.js`
  - `modules/auth/browserSession.js`
  - `modules/browsing/{browsing.models,listings,browsing.routes}.js`
  - `modules/inventory/availabilitySignals.js`
  - tests `googleAuth`, `browsing`, `calendar`, `availabilityAlerts` and
    `availabilityAlertsN8n`
- **Backend, changed**:
  - config `env.js`, `app.js`, `api/v1/index.js`
  - users and auth: `user.model.js`, `accountSecurity.models.js`,
    `accountSecurity.service.js` (pre-hijacking fix), `auth.controller.js`, `cookies.js`
  - packages and reservations: `packages.js`, `availability.js`, `reservations.service.js`,
    `reservation.schemas.js`, `reservation.routes.js`
  - inventory: `units.service.js`, `equipment.service.js`, `categories.service.js`
  - automation: `automation.models.js`, `automation.schemas.js`, `waitlist.js`, `worker.js`,
    `dispatch.js`, `planner.js`, `events.js`, `serializers.js`
  - `package.json` (added `google-auth-library`)
  - tests `automation` (the event-count baseline is now taken after stocking) and
    `securityApiMatrix`
- **Frontend, new**:
  - `features/auth/google/*`, `features/browsing/*`, `features/account/SignInMethodsSection.jsx`
  - `features/rental/calendarSelection.js`
  - the routes `register_.google.jsx` and `account/wishlist.jsx`
  - `tests/batchA.test.js`, `tests/browsingIsolation.test.jsx`
- **Frontend, changed**:
  - `AvailabilityCalendar.jsx` (rewritten), `RentPanel.jsx`, `PackagePage.jsx`,
    `PackageTile.jsx`, `rental.api.js`
  - `EquipmentPage.jsx`, `CatalogPage.jsx`, `SaveButton.jsx`
  - `JoinWaitlistButton.jsx`, `WaitlistPage.jsx`
  - login and register pages, `auth.api.js`, profile page, `AccountLayout.jsx`,
    `CustomerShell.jsx`, `CustomerHomePage.jsx`
  - tests `notifications`, `storefront` and `customerAccount` (labels updated)
- **Frontend, removed**: `features/catalog/wishlist.js` (superseded).
- **Docs and config**: `GOOGLE-SIGN-IN.md`, `BATCH-A-PROGRESS.md`, this report,
  `API-SECURITY-MATRIX.md`, `backend/.env.example` and
  `deploy/env/rentflow.production.env.example`.

## 11. Verification

### Full regression (Batch A close-out, 2026-12-10)

| Suite                                              | Result                               |
| -------------------------------------------------- | ------------------------------------ |
| Backend, full (`npx vitest run` in `backend`)      | **70 files, 1002 tests, all passed** |
| Frontend, full (`npx vitest run` in `frontend`)    | **29 files, 314 tests, all passed**  |
| ESLint and Prettier, files changed in Batch A      | clean                                |
| `npm run build` (frontend; route tree regenerated) | passes                               |

A first full backend run (990 tests) had 3 failures:

- **Two Google tests** were picked up while I was still editing them; they pass now.
- **`aiAccountAssistant` › "repeated and concurrent confirmations create exactly one
  reservation"** failed once under full-suite load. It passed 3 times out of 3 in
  isolation, and again in the final full run.
  - It is timing-sensitive concurrency code that Batch A does not change.
  - It is recorded as a pre-existing, load-sensitive test (§13).

### 11a. Close-out verification

| Requirement                                    | How it was verified                                                                                                                                                                                                                                                   | Result                                                                                           |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Google cannot bypass account restrictions      | Disabled accounts (sign-in and an existing linked session), vendors (link and sign-in), role smuggling at sign-up, a Google session is an ordinary customer session (`403` on vendor endpoints, CSRF still required)                                                  | pass (`googleAuth.test.js`)                                                                      |
| Google cannot bypass verification              | Unverified Google e-mail refused; non-Gmail, non-Workspace addresses are not trusted and get RentFlow's own verification; linking never verifies a different RentFlow address                                                                                         | pass                                                                                             |
| **Found and fixed: account pre-hijacking**     | Squatter-linked Google account on an unverified address survived the owner's password reset. Now removed, with an audit entry `google_unlinked` / `password_reset_unverified_email`. Verified accounts keep their link.                                               | fixed; 3 tests                                                                                   |
| Secure linking and unlinking                   | Password re-check, CSRF, same session at callback, identity owned elsewhere, last sign-in method kept, audit without tokens or codes                                                                                                                                  | pass                                                                                             |
| Wishlist and recently viewed isolation         | Server: per-account ownership (`browsing.test.js`). Client: sign out, then sign in as another account, shows only the new account's wishlist; guest history leaves the device even when the merge fails; a signed-in customer's views are never written to the device | pass (`browsingIsolation.test.jsx`)                                                              |
| **Found and fixed: client-side isolation**     | Account-independent cache keys and a guest list kept after a failed merge could in principle reach a later account on a shared device. Caches are now per account and the guest list is cleared before the merge is sent.                                             | fixed                                                                                            |
| Quantity-dependent availability                | Equipment at quantities 1, 2, 3 and 50, with partial days and the buffer; packages at quantities 1 and 2 match the authoritative quote day by day; quantity validation (`0`, `-1`, `51`, `1.5`, `two` → `422`)                                                        | pass (`calendar.test.js`)                                                                        |
| Alert triggers through the existing automation | Unit added, unit back from maintenance, equipment, category and package restored, vendor rejection, customer cancellation. Each goes event → worker → `evaluateWaitlist` → `waitlist.available` → planner.                                                            | pass (`availabilityAlerts.test.js`)                                                              |
| n8n event routing                              | RentFlow writes the in-app notice and plans no external job. n8n claims the event, and `/dispatch` honours the alert's channels: e-mail chosen, WhatsApp skipped "did not choose" even with full consent. A cancelled alert is refused at dispatch.                   | pass (`availabilityAlertsN8n.test.js`; test-only routing, the project's configuration untouched) |
| Deduplication                                  | Two triggers, double processing and a reconciliation run produce one notice, one `waitlist.available` event, one in-app notification and one e-mail job                                                                                                               | pass                                                                                             |
| Consent enforcement                            | Channels chosen for an alert never override account consent: no e-mail job when e-mail updates are off, and no WhatsApp job without opt-in and a verified number. In-app notices are still sent.                                                                      | pass                                                                                             |
| Subscription cancellation                      | A queued message is suppressed after cancel, and no later notice follows                                                                                                                                                                                              | pass                                                                                             |
| Backward compatibility                         | A raw pre-Batch A document (no `channels`, no `expiresAt`) is listed (`channels: null`, `expiresAt` = start). It is notified using the account settings, its job passes delivery-time checks, and it expires at its start.                                            | pass                                                                                             |

### Not run

- **Browser screenshots and visual checks**: deferred to the frontend redesign, as agreed.
- **Live Google OAuth**: pending until credentials exist.
- **Playwright e2e suite**: not run.

## 12. Setup needed from you

1. Create a Google OAuth client and set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`
   ([GOOGLE-SIGN-IN.md](GOOGLE-SIGN-IN.md)). Register these redirect URIs:
   - `http://localhost:5000/api/v1/auth/google/callback` (development)
   - `https://<domain>/api/v1/auth/google/callback` (production)
2. Run `npm install` in `backend` if it was not already done (new dependency
   `google-auth-library`).

## 13. Limitations and what is not verified

- **Google**: no live round trip with real Google has been run; it needs OAuth credentials.
- **Google-only accounts cannot change their e-mail address**: a change requires the
  current password. Such users first set one through "Forgot your password?".
- **Squatted addresses with a password but no Google link**: the existing account-recovery
  rules handle them. A reset replaces the password and ends every session.
- **`inventory.available`**: recorded after the commit and best effort. If writing it
  fails, the 5-minute reconciliation still picks up the change.
- **Calendar counts**: shown per whole day. `limited` means free for only part of the day,
  and the exact hours come from the quote.
- **Recently viewed and wishlist**: show current catalogue data; prices are not snapshotted.
- **A failed guest-history merge discards that device's guest history** (deliberate: privacy
  over convenience).
- **Older alerts**: alerts created before this batch keep account-wide channel preferences
  until they expire.
- **Load-sensitive test**: `aiAccountAssistant` › concurrent confirmations failed once under
  full-suite load; it is outside Batch A.
- **Not production-ready**: no browser QA, no e2e run and no production configuration has
  been done.

## 14. Follow-ups (not part of this batch)

These were explicitly out of scope and were not started: rental timeline and extensions UI,
QR pickup, PDF invoices, reviews, messaging, the Flo planner and WhatsApp assistant, and the
full redesign.

Possible improvements to Batch A:

- an e2e scenario for the calendar → quote → reserve path;
- a vendor-side view of alert channels;
- a live Google smoke test after the credentials exist.
