# Batch B: Rental operations and billing documents (progress)

Started 2026-12-10. Final report: [BATCH-B-REPORT.md](BATCH-B-REPORT.md) (written at completion).
Nothing is committed, pushed, deployed or sent. Automation ownership is unchanged.

## Status

| Step                                    | State |
| --------------------------------------- | ----- |
| 1. Repository audit                     | done  |
| 1a. Flaky concurrent-confirmation test  | done  |
| 2. Rental timeline                      | done  |
| 3. Extension requests                   | done  |
| 4. QR pickup and return                 | done  |
| 5. PDF invoices and receipts            | done  |
| 6. Automation integration               | done  |
| 7. Frontend integration                 | done  |
| 8. Full regression, lint, format, build | done  |
| 9. Report                               | done  |

## 1. Audit (what already exists)

- **Single shop.** Reservations have no vendor field; every `vendor`-role account is staff of the
  one shop and may act on every reservation (`LIFECYCLE.md`: "multi-vendor support" is out of
  scope). "Cross-vendor access" therefore means _customer ↔ staff_ and _customer ↔ customer_
  isolation; there is no second tenant to isolate. This batch does not invent tenancy.
- **Status model** (`reservation.model.js`): `pending_confirmation → confirmed → preparing →
ready_for_pickup → active / overdue / partially_returned → awaiting_inspection → completed`,
  plus terminal `rejected / cancelled / expired`. Post-checkout statuses are derived from the
  per-unit allocation records (`lifecycle.js → effectiveStatus`). `statusHistory[]` records every
  status change with `at`, actor type and reason.
- **Extensions already exist** (`operations/extension.service.js`): server quotation with a
  `quoteVersion`, availability (turnaround buffer) checked inside the transaction, per-unit
  pricing from the line's original price snapshot, overdue policy (Phase 10B), `extensions[]`
  history, `extension_charge` ledger entry, `rental.extended` event. **Customers could extend
  directly** (`POST /customer/reservations/:ref/extend` applied immediately). Batch B requires a
  request that the shop approves, so this direct path is retired (see §3).
- **Pickup / return** (`operations/rental.service.js`): `checkout` (all units, condition,
  accessories, customer acknowledgement, optional payment and deposit, `rental_charge` posted,
  Idempotency-Key) and `recordReturn` (partial or full, late fees finalised). Both are single
  transactions with conditional unit updates.
- **Ledger** (`ledger.model.js`): append-only `LedgerEntry` (Mongoose hooks refuse updates),
  whole-rupee amounts, types `rental_charge, extension_charge, late_fee, damage_charge,
missing_accessory_charge, adjustment_charge, adjustment_credit, rental_payment,
deposit_collected, deposit_deduction, deposit_refund, refund`, per-reservation idempotency keys.
  Payments are recorded manually (no gateway). Several payments per rental are supported.
- **Quotation** exists for bookings (`/catalog/quotes`) and extensions. No invoice, receipt or
  PDF functionality exists. No PDF library is installed.
- **Automation**: `BusinessEvent` recorded inside the business transaction; planner maps events
  to templates; delivery ownership is Express in the normal environment, n8n Phase 2 workflows
  read `integrations/n8n/phase2/data/routing-rules.json` and `message-templates.json`.
  Return reminders are keyed by `endAt` and suppressed at delivery when `endAt` changed, so
  **an extension already invalidates the old return reminder** (no new mechanism needed).
- **Frontend**: customer `ReservationDetailPage` (status, deadlines, a client-derived
  `RentalTimeline`, `CustomerExtension` which extended directly, `CustomerFinance`); vendor
  `VendorReservationDetailPage` with `HandoverForms` (checkout/return forms), `FinancePanel`,
  `StatusTimeline`. Data access uses TanStack Query through `useResource` / feature API modules.
- **AI proposals** (`ai/proposals.js`): the assistant prepares, the customer confirms; confirm
  calls `reservations.create` with a per-proposal idempotency key.

## 1a. Flaky test: `aiAccountAssistant` › repeated and concurrent confirmations

**Classification: a real application race (not test isolation, timing budget or DB contention).**

Reproduced with a temporary stress test (deleted afterwards): 25–60 simultaneous confirmations
never failed, but **staggered** confirmations (12–30 requests, 2–8 ms apart) failed in 5 of 6
rounds with `409 PROPOSAL_UNAVAILABLE`, while exactly one reservation existed.

Root cause, in `proposals.confirm`:

1. request B reads the proposal while it is still `proposed`;
2. request A's reservation transaction commits (A has not yet marked the proposal `submitted`);
3. B re-quotes availability; A's hold occupies the last unit, so B's quote says "unavailable";
4. B answers `409 PROPOSAL_UNAVAILABLE` and stores a **spurious replacement proposal**.

Inventory integrity was never at risk (the idempotency key and the allocation transaction
guarantee one reservation), but a customer's double-click could produce a false "no longer
available" error and an extra proposal. Under full-suite load the window widens, which is why
the test failed only occasionally.

Correction (`backend/src/modules/ai/proposals.js`):

- before re-quoting, look up the reservation created with this proposal's idempotency key and
  replay it if it exists;
- if the fresh quote is unavailable or changed, look it up **again** before declaring
  unavailability. Any reservation that made the quote unavailable committed before the quote
  was read, so this second lookup is guaranteed to see our own;
- a transient `503 TRY_AGAIN` no longer marks the proposal `failed` (the customer can retry).

Regression tests (in `aiAccountAssistant.test.js`): a deterministic test that recreates the
exact window (reservation committed, proposal still `proposed`) — **fails without the fix,
passes with it** — and a staggered-duplicates test. No timeout was raised and no assertion
weakened.

## 2–5. Design decisions

### Timeline (one projection, no second event store)

`GET /customer/reservations/:reference/timeline` and `GET /vendor/reservations/:id/timeline`
build the timeline from the authoritative records: `statusHistory`, `checkout`, allocation
return times, `extensions[]`, extension requests, ledger entries (payments, deposits, refunds),
handover verifications, issued documents and `completion`. Each event carries a stable id
derived from its source record, so retries can never duplicate an event, and the order is
deterministic (time, then source order). Upcoming items (scheduled pickup, return due, pending
extension decision) are returned separately as `upcoming` with `kind: 'scheduled'`. Legacy
rentals: anything not recorded is simply absent (a flag `historyIncomplete` is set when the
creation entry is missing) — no timestamps are reconstructed. (Implemented: upcoming items carry
`scheduled: true, recorded: false`.)
Customer projection: no asset codes, staff names, internal notes, inspection details or
vendor-only reasons. Vendor projection: actors, units, methods and internal references.

### Extension requests

New `ExtensionRequest` collection; the existing extension engine stays the only way a rental
is extended (its transaction body is shared, not copied).

- Customer: quote → request (Idempotency-Key) → pending; withdraw while pending.
- Vendor: review (fresh quote + conflicts) → approve (re-quoted and re-checked inside the
  transaction) or reject (reason required).
- Approval with unchanged terms applies the extension atomically and marks the request
  `approved` in the same transaction. Changed terms (time passed, rental became overdue,
  units returned) → `awaiting_customer` with the revised quote; the customer accepts (applied
  atomically, re-checked again) or withdraws.
- One open request per rental (unique partial index on an `open` flag).
- The direct customer `/extend` endpoint now answers `410 EXTENSION_REQUEST_REQUIRED`.
  Vendors keep their direct extension.
- No new fees, deposits or pricing rules: price = the existing extension formula.

### QR handover credentials

New `HandoverCredential` collection: `purpose` (`pickup` | `return`), reservation, customer,
SHA-256 hashes of a 32-byte secret (QR) and of an 8-character manual code, 15-minute expiry,
single use, superseded on regeneration, 5 failed manual attempts lock the credential.
QR payload `RFH1.<credential id (24 hex)>.<secret (43 base64url)>` — no personal or payment data. Verification is
read-only; **consumption happens inside the existing checkout / return transaction**, so the
credential and the state change commit or roll back together. QR is an optional extra proof:
the existing staff checkout without a phone still works.

### Financial documents

New `FinancialDocument` (immutable snapshot, append-only hooks) and `DocumentCounter`
(per-type, per-year sequence inside the issuing transaction). Each document has a unique
`sourceKey` (e.g. `invoice:<reservation>`, `receipt:<ledger entry>`), so retries can never issue
twice. Issuance follows the ledger: rental invoice once the rental charge is posted (checkout),
receipts for each recorded payment and deposit collection, a supplementary invoice per charged
extension, billing adjustments for later charges/credits, and a deposit-refund receipt only for
an actual `deposit_refund` entry. PDFs are rendered on request from the snapshot with `pdfkit`
and an embedded DejaVu Sans font (no external assets, no PDF storage). No tax, discounts or
commissions; documents state they are not tax invoices.

## Changes to existing behaviour (deliberate)

| Change                                                    | Why                                                     |
| --------------------------------------------------------- | ------------------------------------------------------- |
| Customer direct extension retired (`410`)                 | Batch B: a request must not modify the rental by itself |
| AI proposal confirm replays a committed reservation first | Root-cause fix for the flaky test (§1a)                 |

## Log

- 2026-12-10: audit; flaky test root cause found and fixed; design recorded.
- 2026-12-10: extension requests, handover credentials, financial documents + PDF, timeline
  (backend) implemented with tests (`extensionRequests`, `handover`, `documents`, `timeline`,
  `batchBNotifications`); existing suites moved from customer `/extend` to request + approve.
- 2026-12-10: n8n routing rules / templates `2026-12-10.1` (three rules, email-only documents);
  workflows regenerated, ownership unchanged.
- 2026-12-10: frontend: customer extension requests, pickup/return code (QR + manual), activity
  timeline, documents; vendor code verification (camera + manual) feeding the existing checkout /
  return forms, extension request review, timeline, documents, dashboard request queue.
- 2026-12-10: regression — backend 75 files / 1058 tests, frontend 30 files / 324 tests, lint
  clean, production build OK. Report written: [BATCH-B-REPORT.md](BATCH-B-REPORT.md).
