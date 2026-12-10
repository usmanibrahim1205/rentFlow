# Rental lifecycle (Phase 5)

This document describes everything that happens to a reservation after it is confirmed:
preparation, pickup (checkout), extensions, overdue handling, returns, inspection,
maintenance, the financial ledger and completion. Code lives in
`backend/src/modules/operations/`; the reservation model is extended in
`backend/src/modules/reservations/reservation.model.js`.

The server owns every rule below. Clients never send timestamps, unit states, reservation
status, late fees, totals, balances or the acting vendor — the request schemas
(`operations.schemas.js`) are strict and reject unknown fields.

## Status model

| Status                             | Meaning                                                 |
| ---------------------------------- | ------------------------------------------------------- |
| `pending_confirmation`             | Requested; units held until the hold expires            |
| `confirmed`                        | Accepted; policy snapshotted                            |
| `preparing`                        | Staff are getting the units ready                       |
| `ready_for_pickup`                 | Every unit prepared and verified on the shelf           |
| `active`                           | All units with the customer, before the expected return |
| `overdue`                          | At least one unit still out after the expected return   |
| `partially_returned`               | Some units back, the rest out and not yet overdue       |
| `awaiting_inspection`              | Every unit back; inspections / settlement pending       |
| `completed`                        | Closed. Never reopened.                                 |
| `rejected`, `cancelled`, `expired` | Terminal (cancellation only before checkout)            |

Allowed transitions (`RESERVATION_TRANSITIONS`); anything else is refused with
`409 INVALID_STATUS_TRANSITION`:

```
pending_confirmation → confirmed | rejected | cancelled | expired
confirmed            → preparing | cancelled
preparing            → ready_for_pickup | cancelled
ready_for_pickup     → active | preparing (unit replaced) | cancelled
active               → overdue | partially_returned | awaiting_inspection
overdue              → active (vendor extension) | partially_returned | awaiting_inspection
partially_returned   → overdue | active | awaiting_inspection
awaiting_inspection  → completed
```

After checkout the status is **derived** from the per-unit allocation records and the clock
(`lifecycle.js → deriveRentalStatus`): any unit out and `endAt ≤ now` → `overdue` (a partial
return never clears overdue); some out / some back → `partially_returned`; all out →
`active`; all back → `awaiting_inspection`. API responses always show the derived status,
so correctness never depends on the background sweep.

## Units: allocation records and physical custody

Each allocated unit has an **allocation record** on the reservation:
`allocated → prepared → checked_out → returned → inspected`, with who/when, outgoing
condition and accessories, returned accessories, server-derived missing accessories,
customer-reported issues, late fee, inspection link and private evidence photos.

Each `EquipmentUnit` also has a **physical state**, independent of its operational status:
`in_stock → checked_out → awaiting_inspection → in_stock`, plus `custodyReservation`.
Checkout and return update units with conditional `updateMany` calls (e.g. only units that
are `available`, `in_stock` and in nobody's custody can be checked out); if the matched count
differs, the whole transaction aborts.

- Units with a customer or awaiting inspection cannot be booked to start before
  `now + turnaround` (nobody knows when they will be ready); later bookings remain possible
  and are flagged if the return is late.
- The Phase 3 unit status endpoint refuses any change while a unit is out or awaiting
  inspection (`UNIT_IN_CUSTODY`), and refuses `maintenance → available` while a maintenance
  record is open (`MAINTENANCE_OPEN`).
- Returned units are removed from `allocatedUnits` (they stop holding the schedule) but keep
  their allocation history.

Phase 4 reservations have no allocation records; they are built lazily from `items[].units`
the first time a lifecycle operation touches the reservation. Nothing about the original
booking changes.

## Turnaround buffer

Default **60 minutes** (configurable, `0–1440`). With buffer B, bookings of the same unit
conflict when `existing.startAt < requested.endAt + B` and `existing.endAt + B >
requested.startAt`. The buffer applies to new bookings, quotations, public availability,
extensions and replacements. Confirmation re-checks keep the Phase 4 rule (no buffer), so
existing back-to-back bookings are **not invalidated**; the operations sweep flags them as
`turnaround_risk` instead.

## Preparation and pickup

1. `POST /vendor/reservations/:id/preparation/start` — `confirmed → preparing`.
2. `POST …/units/:unitId/prepare` — refused with `UNIT_NOT_READY` unless the unit is in
   service, on the shelf and in nobody's custody.
3. `POST …/preparation/ready` — every unit prepared and re-verified → `ready_for_pickup`.
4. `POST …/checkout` (Idempotency-Key required) — one transaction:
   - payload must cover **every** unit (condition grade, notes, accessories) and
     `customerAcknowledged: true`;
   - pickup is allowed from 2 hours before the start, and only if no other booking needs
     the units in between;
   - all units move to `checked_out`, the agreed rental charge is posted, and an optional
     payment and deposit (manual: cash, bank transfer, card terminal, mobile wallet, other —
     with a receipt reference, never card data) are recorded;
   - a retry with the same key returns the original result (`replayed: true`).

## Extensions

`POST …/extension-quote` then `POST …/extend { endAt, quoteVersion }` (Idempotency-Key) for
vendors (**active**, **partially returned** and **overdue** rentals).

**Batch B — customers request, the shop decides.** The customer endpoint
`POST /customer/reservations/:reference/extend` now answers `410 EXTENSION_REQUEST_REQUIRED`.
Customers get a quote (`…/extension-quote`) and send
`POST …/extension-requests { endAt, quoteVersion, note? }` (Idempotency-Key). The request is an
`ExtensionRequest` record and changes nothing on the rental:

- one open request per rental (`pending` or `awaiting_customer`; unique partial index);
- the customer may withdraw while it is open;
- the vendor reviews it (`GET /vendor/extension-requests/:id`: fresh quote, colliding bookings,
  whether it can still apply) and approves or rejects it (reason required, shown to the
  customer);
- approval re-quotes and re-checks inside the transaction using the **same** extension engine as
  vendor extensions (`applyExtensionInTx`): unchanged terms → applied atomically, request
  `approved` in the same transaction; changed terms (time passed, now overdue, units returned) →
  `awaiting_customer` with a revised quote, applied only when the customer accepts that exact
  quote version (re-checked again);
- a request that can no longer apply (rental completed, requested time passed) is closed as
  `expired` with a reason;
- no new fees or deposit changes: the price is the existing extension formula, and the old return
  reminder is invalidated by the existing `endAt` check at delivery.

- Price per unit still out = `price(new total hours) − price(current total hours)` using the
  original price snapshot of the line; never negative (no refunds). Returned units are not
  extended or charged.
- Conflicts (other bookings of the outstanding units, including the turnaround buffer) are
  checked inside the transaction, and the units' `allocationRevision` is incremented, so an
  extension and a new booking racing for the same unit cannot both succeed.
- Customers get `409 RENTAL_OVERDUE` for overdue rentals.
- Every extension is stored (`extensions[]`, with `rentFrom`) and charged as an
  `extension_charge` entry.

### Overdue extensions (approved policy, Phase 10B)

An extension approved **after** the current deadline has passed must not charge the elapsed
time twice. The **approval time** is the server's clock when the vendor confirms the
extension.

| Interval                               | Charged by                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------------- |
| Original period `[start, deadline)`    | the original rental charge (unchanged)                                                    |
| Elapsed overdue `[deadline, approval)` | **late fees only**, with deductible grace, per outstanding unit, from the policy snapshot |
| Prospective `[approval, new end)`      | **extension rent only**                                                                   |

- **Extension rent:**
  `price(start → deadline + (new end − approval)) − price(start → deadline)`, using each line's
  original price snapshot. The prospective duration is appended to the original period, so the
  existing cumulative daily/hourly pricing applies. Partial hours round up.
- **Continuity:** before the deadline, the approval time is not used and the formula is
  exactly the previous one. At the deadline the two give the same price.
- **Who is charged:** only units still out (`checked_out`) are charged late fees and rent.
  Returned units are excluded, as before.
- **The quotation** shows `lateFees` (per unit, units, total, overdue minutes, billable hours,
  grace, rate), `rentFrom`, the rent (`totalCharge`) and `totalDue`. Its `quoteVersion` covers
  the billable rent hours and the late fee, not the raw clock.
  - On acceptance everything is recalculated **inside the transaction**, at the acceptance
    time.
  - If more overdue time or fewer prospective hours changed either amount, the answer is
    `409 QUOTE_CHANGED` with the new quotation, and nothing is posted. The vendor reviews and
    accepts again.
  - Unchanged terms a few seconds later are accepted.
- **Availability** is checked for `[approval − buffer, new end + buffer)`. A booking that lay
  entirely in the elapsed overdue time no longer blocks the extension.
- **Finalisation and idempotency:**
  - late fees are finalised once (`late_fee:<allocation>:ext<n>`);
  - replays with the same `Idempotency-Key` post nothing;
  - concurrent submissions produce one extension (the reservation version conflicts).
- **History:**
  - a later late return is measured from the **new** deadline
    (`late_fee:<allocation>:return`), and earlier late fees stay;
  - existing ledger entries are never changed;
  - extensions recorded before Phase 10B show `rentFrom` equal to their old end (rent started
    there under the previous rule).
- **Authorization:** customers still cannot request an extension of an overdue rental online.

**Worked examples.** A 4-hour rental at Rs 800/hour (the daily rate never cheaper here), grace
30 min, Rs 100 per started hour per unit. The vendor approves an extension to 6 hours after
approval.

| Late at approval | Units out | Late fees                      | Extension rent          | Previous rule (for comparison) |
| ---------------- | --------- | ------------------------------ | ----------------------- | ------------------------------ |
| 0 (before)       | 1         | Rs 0                           | 6 h → Rs 4,800          | same                           |
| 20 min           | 1         | Rs 0 (within grace)            | 6 h → Rs 4,800          | 7 h rent → Rs 5,600            |
| 110 min          | 1         | 80 billable min → 2 h → Rs 200 | 6 h → Rs 4,800          | Rs 200 + 8 h rent → Rs 6,400   |
| 110 min          | 2         | Rs 200 × 2 = Rs 400            | Rs 4,800 × 2 = Rs 9,600 | Rs 400 + Rs 12,800             |

Regression tests: `backend/tests/overdueExtension.test.js` (15) and
`frontend/tests/overdueExtensionQuote.test.jsx` (3).

## Overdue detection

- **On read:** status and queues are computed from `endAt` and allocation states.
- **Persisted:** `markOverdueRentals` (every `RESERVATION_SWEEP_SECONDS`) moves
  `active`/`partially_returned` rentals past their end to `overdue` with a `system` history
  entry and `overdueSince` on each outstanding unit. Each update is conditional on the
  status and `endAt` it read, so it is idempotent, safe on several servers, and never
  overwrites a rental returned or extended a moment earlier.
- **Risk flags:** upcoming bookings of an overdue unit starting within `buffer + 24 h` get a
  `late_return_risk` flag; it resolves when the unit comes back.

## Late fees

Policy (stored in MongoDB, vendor-editable, **snapshotted on each reservation at
confirmation**): grace **30 minutes**, **Rs 100 per started hour per outstanding unit**.

```
late     = returnedAt − expectedReturnAt               (server clock)
billable = max(0, late − grace)                        (deductible grace period)
fee      = ⌈billable / 1 h⌉ × hourlyFeePerUnit          (integer rupees)
```

Examples (30 min grace, Rs 100/h): 15 or 30 min → Rs 0; 31 min → Rs 100; 90 min → Rs 100;
91 min → Rs 200; 150 min → Rs 200.

Each late-fee ledger entry records its calculation, including
`method: deductible_grace_hourly_v2`. Phase 5 counted hours from the expected return time
instead; any entry finalised before Phase 6 keeps its recorded amount and calculation
(history is never rewritten — use an `adjustment_credit` with a reason if a correction is
wanted).

Fees are finalised per unit at its return and posted to the ledger with the full
calculation (`late_fee:<allocation>:return`). While units are still out, APIs show an
**estimated** fee separately from **finalised** fees. A fee can only be changed by an
`adjustment_credit` with a reason (optionally linked to the late-fee entry).

## Returns

`POST …/returns { units: [{ unit, returnedAccessories, customerReportedIssues, notes }] }`
(Idempotency-Key). Full or partial. Return time is the server clock; missing accessories
are derived (handed out minus handed back). Units move to `awaiting_inspection`. Returning
a unit twice gives `409 ALREADY_RETURNED`; the same key replays.

## Inspection and maintenance

`POST …/units/:unitId/inspection` creates an `Inspection` (one per unit per reservation):
outgoing and return records copied in, grade, checklist, damage / fault description,
**internal notes** (never shown to customers), before/after photo keys, result.

- **Pass:** unit back `in_stock`, custody cleared, grade updated.
- **Fail:** fault required; unit goes to `maintenance` with a `MaintenanceRecord`
  (`source: inspection`), and every upcoming reservation holding it gets a
  `unit_unavailable` flag. Bookings are never cancelled or swapped silently.

Maintenance records (`open → in_progress → completed`): at most one active record per unit
(unique partial index). Opening one manually is refused for retired units, units with a
customer (`UNIT_IN_CUSTODY`) or awaiting inspection; if upcoming reservations hold the unit
it needs `faultHold: true`, which flags them. Completion requires `conditionVerified: true`
and an outcome: `restore` (back in service; refused for retired units) or
`keep_out_of_service`. Restoring resolves the unit's open flags.

### Replacement

`GET …/units/:unitId/replacements` lists units of the same equipment that are in service and
free for the whole period including the buffer. `POST …/units/:unitId/reassign { unit,
reason }` re-checks availability inside a transaction that touches both units, updates the
allocation, items and `allocatedUnits`, appends to `allocationHistory`, resets preparation
(`ready_for_pickup → preparing`) and resolves flags that no longer apply.

## Financial ledger

`LedgerEntry` documents are **append-only** (Mongoose hooks refuse every update/delete).
Amounts are positive whole rupees; the type says which way money moves:

| Kind    | Types                                                                                                             |
| ------- | ----------------------------------------------------------------------------------------------------------------- |
| charge  | `rental_charge`, `extension_charge`, `late_fee`, `damage_charge`, `missing_accessory_charge`, `adjustment_charge` |
| credit  | `adjustment_credit`                                                                                               |
| payment | `rental_payment`                                                                                                  |
| deposit | `deposit_collected`, `deposit_deduction`, `deposit_refund`                                                        |
| refund  | `refund`                                                                                                          |

```
charges           = rental + extensions + late fees + damage + missing + adj. charges − adj. credits
paid              = payments + deposit deductions − refunds
balance           = charges − paid        (> 0 owed, < 0 refund due)
deposit held      = collected − deducted − refunded      (never revenue)
```

Manual entries (`POST …/ledger`, Idempotency-Key) are validated against the ledger inside a
transaction that also bumps the reservation, so concurrent entries cannot both pass a limit:
payments ≤ amount owed; deposits ≤ required; deductions ≤ min(held, balance); deposit
refunds ≤ held; refunds ≤ overpayment; adjustments need a reason; references that look like
card numbers are rejected.

Damage and missing-accessory charges are posted only through
`POST …/inspections/:inspectionId/charges { decision: charged | waived, reason, … }` —
they need a reason and a matching inspection finding, and are decided once.

## Completion

`POST …/complete { note, acknowledgeOutstanding }` requires: status `awaiting_inspection`,
every unit inspected, late fees finalised, every charge decision recorded, deposit fully
deducted/refunded (`DEPOSIT_UNSETTLED`), no overpayment (`REFUND_DUE`). An unpaid balance
can only be closed with `acknowledgeOutstanding` and a note (`financialStatus:
outstanding`). Completed rentals reject further lifecycle and ledger changes.

## Concurrency

Every lifecycle write runs in a snapshot transaction (`runTransaction`), saves the
reservation with a forced version increment (two transactions on one reservation always
conflict; one retries on fresh data), and increments `allocationRevision` on every unit it
touches in sorted id order — the Phase 4 strategy, extended. Tested races: checkout vs
checkout, return vs duplicate return, extension vs booking, maintenance hold vs booking,
replacement vs booking, concurrent refunds/payments, concurrent completion, completion vs
payment, concurrent overdue sweeps.

## Vendor dashboard and queues

`GET /vendor/dashboard` returns counts and previews; `GET /vendor/reservations?queue=…`
filters by work queue: `preparation`, `pickup`, `returns`, `overdue`, `inspection`,
`attention`, `settlement`.

## Evidence photos

Checkout / return / inspection photos (JPEG, PNG, WebP; max 5 MB; 20 per unit) go through
the image storage adapter into `UPLOAD_DIR/evidence`, which is **not** served statically.
They are available only to signed-in vendors via `GET /vendor/evidence/:key`
(`Cache-Control: private, no-store`), and only for keys recorded on a reservation.

## Settings

`GET/PUT /vendor/settings/operations { version, turnaroundMinutes, lateFee: { graceMinutes,
hourlyFeePerUnit } }`. The version is an optimistic lock (`409 SETTINGS_CHANGED`); every
change is kept in `history`. Existing reservations keep their snapshot.

## API

| Method   | Path (under `/api/v1`)                                                  | Who            |
| -------- | ----------------------------------------------------------------------- | -------------- |
| GET      | `/vendor/dashboard`                                                     | vendor         |
| POST     | `/vendor/reservations/:id/preparation/start`                            | vendor         |
| POST     | `/vendor/reservations/:id/units/:unitId/prepare`                        | vendor         |
| POST     | `/vendor/reservations/:id/preparation/ready`                            | vendor         |
| POST     | `/vendor/reservations/:id/checkout` (Idempotency-Key)                   | vendor         |
| POST     | `/vendor/reservations/:id/extension-quote`, `/extend`                   | vendor         |
| POST     | `/vendor/reservations/:id/returns` (Idempotency-Key)                    | vendor         |
| POST     | `/vendor/reservations/:id/units/:unitId/inspection`                     | vendor         |
| POST     | `/vendor/reservations/:id/inspections/:inspectionId/charges`            | vendor         |
| POST     | `/vendor/reservations/:id/complete`                                     | vendor         |
| GET      | `/vendor/reservations/:id/units/:unitId/replacements`                   | vendor         |
| POST     | `/vendor/reservations/:id/units/:unitId/reassign`                       | vendor         |
| GET      | `/vendor/reservations/:id/finance`                                      | vendor         |
| POST     | `/vendor/reservations/:id/ledger` (Idempotency-Key)                     | vendor         |
| POST     | `/vendor/reservations/:id/units/:unitId/evidence?stage=`                | vendor         |
| GET      | `/vendor/evidence/:key`                                                 | vendor         |
| GET/POST | `/vendor/maintenance`, `/vendor/maintenance/:id/{start,notes,complete}` | vendor         |
| GET/PUT  | `/vendor/settings/operations`                                           | vendor         |
| GET      | `/customer/reservations/:reference/charges`                             | customer (own) |
| POST     | `/customer/reservations/:reference/extension-quote`, `/extend`          | customer (own) |

## Not included (by design in this phase)

Notifications (email, WhatsApp, etc.), waitlists, AI features, online payments or payment
gateways, stored card data, and multi-vendor support.

## Pickup and return codes (Batch B)

At `ready_for_pickup` (pickup) and while equipment is out (return), the customer can show a
short-lived code: `POST /customer/reservations/:reference/handover-credentials` returns a QR
token `RFH1.<credential id>.<secret>` and an 8-character manual code (`XXXX-XXXX`), valid for
15 minutes. Only SHA-256 hashes are stored; issuing a new code supersedes the previous one; five
wrong manual codes lock the credential. The QR contains no personal, rental or payment data.

Staff verify the code (`POST /vendor/handover/verify`, read-only: rental, purpose, expiry and any
reason it cannot proceed yet) and then submit the **existing** checkout or return form with
`handover: { token } | { code }`. The credential is consumed by a conditional update inside that
same transaction, so the handover and the code's use commit or roll back together, a code works
once, and only for its own rental and purpose. A code never bypasses the checkout or return
rules (preparation, pickup window, acknowledgement); handing over without a code still works.

## Rental timeline (Batch B)

`GET /customer/reservations/:reference/timeline` and `GET /vendor/reservations/:id/timeline` are a
read-only projection over the rental's own records (status history, checkout, per-operation
returns, extension requests and extensions, ledger, issued documents, inspections for staff).
Event ids derive from the source records (no duplicates), the order is time → source order → id,
`upcoming` steps are listed separately and never marked as recorded, and a rental created before
status history existed is flagged `historyIncomplete` instead of being reconstructed.

## Invoices and receipts (Batch B)

Documents follow the ledger and are issued once per source (`sourceKey` unique): the rental
invoice (`INV`) when the rental charge is posted at checkout, a supplementary invoice (`SUP`) per
charged extension, billing adjustments (`ADJ`) for charges or credits after pickup, a receipt
(`RCT`) per recorded payment or deposit collection, and a deposit refund receipt (`DRF`) only for
an actual `deposit_refund` entry. Numbers are `TYPE-YEAR-000001` (per type and year, allocated
inside the issuing transaction). Each document stores an immutable snapshot with a SHA-256
content hash; PDFs are rendered on request from it. No tax, discounts or commission; every
document says it is not a tax invoice.
