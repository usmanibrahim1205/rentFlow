# Batch B: Rental operations and billing documents (completion report)

Date: 2026-12-10. Working log: [BATCH-B-PROGRESS.md](BATCH-B-PROGRESS.md).

Nothing was committed, pushed, deployed, published or sent. No real customer data was used, no
real email or WhatsApp message was sent, and delivery ownership (Express / n8n) was not changed.
The automated tests and the production build pass. Some parts were **not** checked on real
devices or real providers; §13 lists them. Treat these as not yet production-ready.

---

## 1. Preliminary audit

The full audit is in the progress log, §1. In short:

- **There is one shop.** Every `vendor` account is staff of that shop and can act on every
  reservation. "Cross-vendor access" therefore means customer ↔ staff and customer ↔ customer
  isolation. No tenancy was added.
- **Extensions already existed**, with server quotes, `quoteVersion`, availability and buffer
  checked inside the transaction, the overdue policy (Phase 10B), `extension_charge` ledger
  entries and the `rental.extended` event. Customers could extend on their own; Batch B replaces
  that with a request the shop approves.
- **Checkout and return already existed** as single transactions with Idempotency-Key.
- **The ledger was already append-only** and covered every money movement. No invoices,
  receipts or PDF tooling existed.
- **Automation already existed.** Events are recorded inside business transactions and pass
  through the planner to the outbox, which delivers through Express or n8n Phase 2. Return
  reminders are keyed by `endAt`, so an extension already invalidates the old reminder.
- **Frontend:** the customer `ReservationDetailPage` had a progress stepper built on the client
  and a direct-extend form. The vendor `VendorReservationDetailPage` had `HandoverForms`,
  `FinancePanel` and the status history. All of them use TanStack Query through `useResource`.

## 2. Existing components reused

| Need                       | Reused                                                                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Extension pricing, checks  | `extension.service.js`: the transaction body became `applyExtensionInTx`, shared by vendor extension, approval and acceptance (not copied)                                                       |
| Transactions / concurrency | `runTransaction` (snapshot, write-conflict retry), `persist` (forced version bump), `bumpUnits`, conditional updates                                                                             |
| Pickup / return            | existing `checkout` / `recordReturn`; handover codes are consumed **inside** them                                                                                                                |
| Money facts                | `LedgerEntry` (append-only) is the only source for documents                                                                                                                                     |
| Notifications              | `recordEvent` → planner → outbox → Express / n8n; templates in `templates.js`, n8n data files                                                                                                    |
| Reminder invalidation      | existing `endAt` suppression at delivery                                                                                                                                                         |
| Rate limiting, CSRF, Zod   | `express-rate-limit` (per user), existing CSRF middleware, strict `validate()` schemas                                                                                                           |
| Frontend                   | `useResource`, `useOperation` (idempotency key per form), `Panel`, `Card`, `Dialog`, `ConfirmDialog`, `Notice`, `StatusBadge`, `LoadError`, `EmptyState`, existing `CheckoutForm` / `ReturnForm` |

## 3. Flaky test: root cause and correction

The flaky test was `aiAccountAssistant` › repeated and concurrent confirmations. The cause was
**a real race in the application**, not test isolation or timing. When confirmations arrived a
few milliseconds apart, request B read the proposal while it was still `proposed`. Request A's
reservation then committed, and B's fresh quote saw A's hold as "unavailable". B answered
`409 PROPOSAL_UNAVAILABLE` and stored a spurious replacement proposal. In stress runs this
failed in 5 of 6 rounds; only one reservation was ever created.

The fix is in `ai/proposals.js`:

- Before re-quoting, the code looks up the reservation created with the proposal's idempotency
  key and replays it if it exists.
- If the quote then comes back unavailable or changed, it looks the reservation up again.
- A transient `503` no longer marks the proposal as failed.

A deterministic regression test recreates the exact race window: it fails without the fix and
passes with it. A second test sends staggered duplicates. No timeout was raised, no assertion
was weakened, and no delay or retry was added.

## 4. Rental timeline

- **Endpoints:** `GET /customer/reservations/:reference/timeline` and
  `GET /vendor/reservations/:id/timeline`. The code is in `operations/timeline.js`.
- **No second event store.** The timeline is a read-only projection over records that already
  exist: status history, checkout, return operations (grouped by `returnKey`), extension
  requests and their history, extensions, ledger entries (payments, deposit movements, fees,
  credits, refunds), issued documents, and inspections (staff view only). Handover codes appear
  as "verified with QR code / handover code" on the pickup or return event.
- **No duplicates:** each event id comes from its source record (`status:<i>`, `ledger:<id>`,
  `document:<number>` and so on), so repeated reads return the same ids.
- **Ordering:** by time, then a fixed source order (status → request → extension → checkout →
  return → inspection → ledger → document), then by id. It is fully deterministic.
- **Recorded vs upcoming:** recorded events carry `recorded: true` and their real timestamp.
  `upcoming` is a separate list (awaiting approval, pickup, open extension decision, return due
  or overdue, settlement) with `scheduled: true, recorded: false`. The UI shows these separately
  as "Scheduled …" or "Expected".
- **Legacy rentals:** records without a timestamp are skipped. If a rental has no creation entry
  in its history, the response sets `historyIncomplete`. Nothing is reconstructed.
- **Privacy:** the customer projection has no actor ids, `internal` block, unit ids, asset codes,
  checkout notes, inspections or vendor-only reasons. Tests check for each of these.

## 5. Extension request rules

- **Customer flow:** the customer gets a quote, then sends a request
  (`POST …/extension-requests { endAt, quoteVersion, note? }` with an Idempotency-Key). The
  request stores the quoted terms and **does not change the rental**. While it is open, the
  customer can withdraw it.
- **One open request per rental.** A unique partial index on the `open` flag enforces this, so
  concurrent submissions give one request plus a `409` or a replay.
- **Vendor review** re-quotes the request and lists colliding bookings (reference, customer, start,
  units) and any reason it can no longer apply.
- **Approval** runs inside one transaction. It reloads the rental, checks it can still apply,
  re-quotes, and checks availability and buffer. Then one of three things happens:
  - Terms unchanged: the extension is applied through `applyExtensionInTx`, and the request is
    marked `approved` with links to the extension (`extensions[].request`) in the same
    transaction.
  - Terms changed (time passed, the rental became overdue, units were returned): the request
    becomes `awaiting_customer` with a revised quote. The rental extends only when the customer
    accepts that exact quote version, which is re-checked again. If the terms changed once more,
    the customer gets `409 QUOTE_CHANGED`.
  - The request can no longer apply (completed, requested time passed): it is closed as `expired`
    with a reason, and the API answers `409 REQUEST_EXPIRED`.
- **Rejection** needs a reason, which is shown to the customer.
- **Concurrency:** approve vs withdraw, approve vs approve, approve vs a competing booking, and
  approval replay are all covered by tests. The rental is never extended twice, and a request is
  never both applied and withdrawn.
- **No new fees.** The price is the existing extension formula plus existing late fees for
  overdue time. The deposit is unchanged (`depositAdjustment: 0`).
- **Reminders:** the old return reminder is invalidated by the existing `endAt` suppression.
- The customer `POST …/extend` now answers `410 EXTENSION_REQUEST_REQUIRED`. Vendors keep the
  direct extension.

## 6. QR handover architecture

- **Issuing:** the customer issues a credential in `ready_for_pickup` (pickup), or in
  `active / partially_returned / overdue` (return). Each credential is a 32-byte secret (QR
  token `RFH1.<credential id>.<secret>`) plus an 8-character manual code (`XXXX-XXXX`, with
  ambiguous characters removed).
- **Short-lived and purpose-bound:** a credential lasts 15 minutes and is valid only for its
  purpose.
- **Storage:** only SHA-256 hashes are stored; the code hash is salted with the credential id.
  Comparisons use `timingSafeEqual`. Secrets appear only in the `no-store` issue response.
- **Replacement and lockout:** issuing a new credential supersedes the active one. Five wrong
  manual codes lock it.
- **No personal data in the payload:** the QR holds only the opaque token, with no name, phone,
  reference or amounts.
- **Verification (staff)** is read-only. It returns the rental, the purpose, the expiry, and any
  reason the handover cannot proceed yet (wrong state, before the pickup window). It is limited
  to 30 per minute per user, and wrong codes are counted.
- **Consumption** happens inside the existing checkout or return transaction, through a
  conditional `findOneAndUpdate` on `status: 'active'`. The handover and the code's use commit or
  roll back together, so a code can never be used twice, even concurrently (tested). It works
  only for its own rental and purpose (`CREDENTIAL_OTHER_RENTAL`, `CREDENTIAL_WRONG_PURPOSE`). A
  used, superseded, locked or expired code is refused with a specific code (409, 409, 423, 410).
- **No bypass:** preparation, the pickup window, acknowledgement and return rules are unchanged,
  and a handover without a code still works. Damage assessment and signatures were not added.
- **Frontend:** the customer page shows a QR code, rendered locally by `qrcode` as an SVG
  data-URL. It also shows the manual code, a live countdown and a "New code" button; the secret
  is held only in component memory. The vendor page offers camera scanning or manual entry,
  shows the details, and the staff member must press "Details match — continue". The proof is
  then sent with the existing checkout or return form, which still needs the same explicit
  submission. Scanning uses `BarcodeDetector` where the browser has it, and otherwise `jsQR`,
  which is loaded only when the camera is used.

## 7. Invoice and receipt rules

| Document               | Prefix | Issued when                                                                      | Source key                                                                |
| ---------------------- | ------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Rental invoice         | `INV`  | the `rental_charge` is posted (checkout)                                         | `invoice:<reservation>`                                                   |
| Supplementary invoice  | `SUP`  | each charged extension (with its `:ext<n>` late fees)                            | `extension:<extension id>`                                                |
| Billing adjustment     | `ADJ`  | late fees at return, damage / missing accessory / adjustment charges and credits | `adjustment:return:<reservation>:<returnKey>` or `adjustment:<ledger id>` |
| Payment receipt        | `RCT`  | each `rental_payment` and `deposit_collected`                                    | `receipt:<ledger id>`                                                     |
| Deposit refund receipt | `DRF`  | only for an actual `deposit_refund` ledger entry                                 | `deposit_refund:<ledger id>`                                              |

- **Immutable:** a `FinancialDocument` stores a JSON snapshot (seller, customer, rental, lines,
  totals, payments) and its SHA-256 `contentHash`. Mongoose hooks refuse updates and deletes,
  and every read re-checks the hash (`500 DOCUMENT_INTEGRITY` on mismatch).
- **Corrections** never edit an issued document; they produce a new `ADJ` or `SUP` document.
- **Numbering:** `PREFIX-YEAR-000001`, per type and per year (Asia/Karachi). The number is
  allocated from `DocumentCounter` inside the issuing transaction, and `number` and `sourceKey`
  are unique. Concurrent issuing was tested: there are no gaps from duplicates and never two
  documents for one source.
- **When issuing happens:** the automation worker issues documents after the relevant business
  events, and opening a rental's document list also issues any that are due. Issuing always
  runs outside the business transaction and is idempotent.
- **No tax.** There is no tax, discount or commission. Every document states that it is not a tax
  invoice and that RentFlow does not charge or show tax.
- **PDF:** rendered on the server by `pdfkit` from the snapshot. Text is real and selectable
  (DejaVu Sans is embedded from the `dejavu-fonts-ttf` package, with no network fonts or remote
  images). Table headers repeat on each page, and a "Page i of n" footer is added. Control and
  bidirectional-override characters are stripped from names and notes. Tests extract the text
  with `pdfjs-dist` and check multi-page output.
- **Downloads:** documents are served with `application/pdf`, as an attachment, with
  `private, no-store` and `nosniff`. A customer download needs number, reference and customer
  to match, otherwise `404`.
- **Email:** the event `document.issued` → template `document_issued` is email only, through the
  existing outbox and Express or n8n; receipts reuse the existing `payment.recorded`
  notification. Only simulated (capture) providers were used. WhatsApp delivery of documents is
  deferred.

## 8. Database changes

All changes add something; no existing data is migrated or rewritten.

- `ExtensionRequest` (new):
  - fields: reservation, customer, reference, status, `open`, requestedEndAt, quote snapshot,
    revisedQuote, customerNote, reason, decidedBy/At, acceptedAt, extension, appliedAt,
    idempotencyKey, history;
  - indexes: unique partial `{reservation}` where `open: true`, unique
    `{customer, idempotencyKey}`, `{reservation, createdAt}`, `{open, createdAt}`.
- `HandoverCredential` (new): reservation, customer, purpose, status, secretHash, codeHash,
  expiresAt, failedAttempts, used/superseded/locked metadata.
- `FinancialDocument` (new, append-only): number (unique), type, reservation, customer,
  sourceKey (unique), ledgerEntries, issuedAt, total, snapshot, contentHash.
- `DocumentCounter` (new): `_id` like `INV-2026`, `seq`.
- `Reservation.extensions[]` gained an optional `request` (ObjectId, default `null`).
- `BusinessEvent` types added: `extension.requested`, `extension.revised`,
  `extension.rejected`, `extension.withdrawn`, `handover.verified`, `document.issued`.

## 9. API endpoints

There are 18 new endpoints, and the customer `/extend` is retired (`410`). The full table, with
roles, CSRF and limits, is in
[API-SECURITY-MATRIX.md → Batch B additions](API-SECURITY-MATRIX.md). Summary:

- **Customer:**
  - `GET …/timeline`
  - `GET|POST …/extension-requests`, `POST …/extension-requests/:requestId/withdraw|accept`
  - `GET|POST …/handover-credentials`
  - `GET …/documents`, `GET …/documents/:number/pdf`
- **Vendor:**
  - `GET /reservations/:id/timeline`
  - `GET /extension-requests`, `GET /reservations/:id/extension-requests`,
    `GET /extension-requests/:id`, `POST /extension-requests/:id/approve|reject`
  - `POST /handover/verify`
  - `GET /reservations/:id/documents`, `GET /documents/:number/pdf`
- **Changed:** vendor `checkout` and `returns` accept an optional
  `handover: { token } | { code }`.

## 10. Automation integration

- **New routes:**
  - `extension.requested` → vendor in-app `vendor_extension_request`;
  - `extension.revised` → customer `extension_revised`;
  - `extension.rejected` → customer `extension_rejected`;
  - `document.issued` → customer `document_issued`, email only.
- **Unchanged:** approval still uses `rental.extended` (`extension_confirmation`), and
  withdrawal and handover verification are recorded but not announced.
- **Email-only enforcement:** the planner skips channels a route does not list
  (`externalChannelsFor`), and dispatch refuses them with `CHANNEL_NOT_ROUTED` (tested: no
  WhatsApp job even with WhatsApp consent).
- **Document issuing:** the worker issues due documents after `DOCUMENT_TRIGGERS` events.
  The `document.issued` event is recorded in the issuing transaction.
- **n8n:** `routing-rules.json` and `message-templates.json` are now version `2026-12-10.1`,
  with three rules and templates (placeholder Brevo ids 9022–9024). The workflows were
  regenerated. Nothing was imported into a running n8n, nothing was activated, and ownership is
  unchanged.

## 11. Modified files

**Backend (new):**

- `src/modules/operations/`: `extensionRequest.model.js`, `extensionRequest.service.js`,
  `handover.model.js`, `handover.service.js`, `timeline.js`
- `src/modules/billing/`: `document.model.js`, `documents.service.js`, `documents.routes.js`,
  `pdf.js`
- tests: `extensionRequests.test.js`, `handover.test.js`, `documents.test.js`,
  `timeline.test.js`, `batchBNotifications.test.js`

**Backend (changed):**

- `ai/proposals.js` (flaky race fix)
- `operations/`: `extension.service.js`, `rental.service.js`, `operations.routes.js`,
  `operations.schemas.js`
- `reservations/reservation.model.js`
- `automation/`: `events.js`, `planner.js`, `dispatch.js`, `templates.js`, `worker.js`
- `api/v1/index.js`, `config/env.js`, `.env.example`, `package.json`
- tests: `aiAccountAssistant`, `lifecycle`, `concurrencyAudit`, `lifecycleConcurrency`,
  `reminders`, `securityAdversarial`

**Frontend (new):**

- `features/operations/`: `extensionRequestStatus.js`, `VendorExtensionRequests.jsx`,
  `HandoverVerify.jsx`, `RentalActivity.jsx`, `RentalDocuments.jsx`,
  `dashboard/ExtensionRequestQueue.jsx`
- `features/rental/HandoverPass.jsx`
- `tests/batchB.test.jsx`

**Frontend (changed):**

- `features/operations/`: `operations.api.js`, `HandoverForms.jsx`, `VendorDashboardPage.jsx`
- `features/rental/`: `CustomerExtension.jsx` (rewritten as the request flow),
  `ReservationDetailPage.jsx`
- `features/vendor-reservations/VendorReservationDetailPage.jsx`
- `package.json` (`qrcode`, `jsqr`)
- tests: `operations.test.jsx`, `customerAccount.test.jsx`

**Other:**

- `integrations/n8n/phase2/data/*.json`, `integrations/n8n/phase2/workflows/*` (regenerated)
- `deploy/env/rentflow.production.env.example`
- root `package-lock.json`
- docs: `BATCH-B-PROGRESS.md`, `BATCH-B-REPORT.md`, `API-SECURITY-MATRIX.md`, `LIFECYCLE.md`,
  `AUTOMATION-N8N-PHASE2.md`

**New dependencies (all MIT unless noted):**

- `pdfkit` 0.21
- `dejavu-fonts-ttf` 2.37 (Bitstream Vera / DejaVu font licence)
- `qrcode` 1.5.4
- `jsqr` 1.4.0 (Apache-2.0)
- dev only: `pdfjs-dist` 6.5 (Apache-2.0)

`npm audit` reports a critical `cross-spawn` advisory and a high `sharp` advisory. Neither comes
from these packages, and they were not changed in this batch.

## 12. Regression results

| Check                                 | Result                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backend suite (`vitest run`)          | **75 files, 1058 tests passed.** Batch A ended at 1002; this run includes the new suites. The run finished before the final line-ending fix to 11 edited files, so the 8 affected files were re-run afterwards: 118/118 passed.                                                                                                   |
| Frontend suite                        | **30 files, 324 tests passed** (Batch A: 314)                                                                                                                                                                                                                                                                                     |
| `npm run lint`                        | clean                                                                                                                                                                                                                                                                                                                             |
| `npm run build` (frontend production) | built (client + server bundles, prerender of `/`)                                                                                                                                                                                                                                                                                 |
| `npm run format:check`                | every file changed in Batch B passes. The check still lists 29 files outside Batch B (assistant UI, storefront, `README.md`, `BATCH-A-PROGRESS.md`, older n8n evidence JSON, some backend AI files) that were already non-conforming or use CRLF line endings. They were left alone so other uncommitted work is not overwritten. |

The flaky AI test passed in every full run during this batch. Batch A features (wishlist, recently
viewed, calendars, packages, availability alerts, Google sign-in) passed within the same suites.

## 13. Known limitations and deferred verification

- **[unverified] Camera scanning on real devices.** `getUserMedia`, `BarcodeDetector` and the
  `jsQR` fallback were not tested on phones or tablets, and jsdom has no camera. Browsers allow
  the camera only in a secure context (HTTPS or `localhost`), so scanning will not work over
  plain HTTP on a LAN address. Manual code entry is the fallback and is covered by tests.
- **[unverified] QR readability.** The rendered QR (error correction M, 192 px) was not scanned
  from a real screen. Very low screen brightness or small screens may need the manual code.
- **[unverified] Browser screenshots / Playwright** were deferred as instructed. The PDF layout
  was checked visually by rendering sample PDFs to PNG locally (not committed).
- **[unverified] Real email delivery** of `document_issued` through Brevo was not tested; only
  capture and the simulator were used. The Brevo ids 9022–9024 are placeholders.
- **PDF fonts:** names in scripts that need shaping or right-to-left layout (such as Urdu) are
  not shaped correctly. Latin, Greek and Cyrillic are fine.
- **Documents are issued lazily** (by the worker, or when the list is opened). If the worker is
  stopped, documents appear on the next list read, so the timeline can lag until then.
- **PDF downloads** are plain links that rely on the session cookie. A cross-site setup (API on
  another site) would need `SameSite=None` cookies; the default same-origin deployment is fine.
- **Not implemented, as required:** reviews and ratings, messaging, Flo Event Planner, Flo
  WhatsApp assistant, redesign, payment gateway, digital signatures, damage assessment, and
  WhatsApp delivery of documents. The AI assistant gained no capabilities beyond the proposal
  race fix.

## 14. Manual configuration

- **Seller details on documents:** set `BUSINESS_NAME` (default `RentFlow`), `BUSINESS_ADDRESS`,
  `BUSINESS_PHONE` and `BUSINESS_EMAIL` in `backend/.env` and in the production env file.
  Documents snapshot these at issue time.
- **n8n (only if n8n owns delivery):** run the W0 config-sync workflow to import routing and
  template version `2026-12-10.1`, and create Brevo templates for `extension_revised`,
  `extension_rejected` and `document_issued` to replace placeholders 9022–9024.
- **HTTPS** is needed for camera scanning on staff devices (see §13).
- Run `npm install` at the repository root to pick up the new dependencies. No database migration
  is needed: the new collections and indexes are created by Mongoose on start.

## 15. Readiness for Batch C

Ready to build on:

- the timeline projection, for adding review prompts or message events later;
- `ExtensionRequest`, as a pattern for customer request → staff decision workflows;
- `FinancialDocument`, for future statement exports;
- the email-only channel restriction, which other document-type notifications can reuse.

Before relying on Batch B in production:

- verify camera scanning and QR readability on target devices over HTTPS;
- create the real Brevo templates;
- decide on the font coverage needed for customer names;
- run a browser end-to-end pass (deferred here).
