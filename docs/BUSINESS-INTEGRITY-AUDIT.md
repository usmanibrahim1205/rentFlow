# RentFlow business integrity audit (Phase 10A)

How RentFlow's booking, custody and money rules were checked against the actual implementation.

- Environment and severity scale: as in [SECURITY-AUDIT.md](SECURITY-AUDIT.md).
- Databases: throwaway local MongoDB replica sets only.
- Data: synthetic customers, equipment, reservations and ledger entries only.

"Existing test" below means a Phases 4–9 test that already enforced the rule. "New" means it was
added in Phase 10A.

## Reservation invariants and availability rules

The authoritative engine is `reservations/availability.js`. It never uses the cached
`equipment.unitCounts`.

| Rule                                                                                                             | Evidence                                                                                        |
| ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Half-open periods: `existing.start < requested.end AND existing.end > requested.start`                           | Existing `availability.test.js` (exact boundaries, back-to-back)                                |
| Turnaround buffer `B` widens new bookings, extensions and reassignments (`start < end + B`, `end + B > start`)   | Existing tests. Confirmation re-checks use `B = 0` so grandfathered Phase 4 bookings stay valid |
| Pending holds block only while `holdExpiresAt > now`; expired holds stop blocking at once, even before the sweep | Existing `reservations.test.js`, `concurrency.test.js`                                          |
| Confirmed, preparing, ready, active, overdue and partially returned bookings block                               | `SCHEDULE_HOLDING_STATUSES`; existing tests                                                     |
| Units not on the shelf (with a customer, or awaiting inspection) cannot be booked to start before `now + B`      | Existing tests                                                                                  |
| Returned units leave `allocatedUnits` but stay unbookable through `physicalState` until inspected                | Existing `lifecycle.test.js`                                                                    |
| Maintenance and retired units are never candidates (`status: available` filter)                                  | Existing tests; new booking-vs-retirement race                                                  |
| Archived equipment or category → `ITEMS_UNAVAILABLE`                                                             | Existing tests; existing archive-vs-booking races                                               |
| Packages expand into component lines; demand is summed per equipment before allocation                           | Existing `packages.test.js`; new package-vs-individual race                                     |
| The public stock figure is never used for date-specific availability                                             | Code review (`freeUnits` reads units and reservations only)                                     |
| Midnight, month and year boundaries use Asia/Karachi midnight (UTC+5, no DST)                                    | Existing calendar tests; new period test (month at 01:00 PKT, a year crossing, a leap day)      |

**Documented policy, not a defect:** a unit in an **overdue** rental is still bookable for periods
that start after `now + B`, as for any unit out on rental ("a rented unit is expected back").

- Upcoming bookings of such units are flagged `late_return_risk` for staff.
- The waitlist is stricter: overdue units never trigger a notification.
- Changing this would change the approved availability policy, so it was **not** changed. It is
  recorded for product review.

## Transaction boundaries

`config/transactions.js` `runTransaction`:

- **Isolation:** snapshot read concern and majority write concern.
- **Retries:** a bounded number (8) for `TransientTransactionError` and `WriteConflict`, with
  jittered backoff. When the budget runs out, the caller gets `503 TRY_AGAIN`, never an
  unbounded wait.
- **Commit uncertainty:** an `UnknownTransactionCommitResult` commit is retried up to 3 times.
- **Business conflicts:** `ApiError`s abort and are rethrown. They are never retried as
  conflicts.
- **No replica set:** refused with `503 TRANSACTIONS_UNAVAILABLE` (existing
  `transactions-unavailable.test.js`). There is no non-transactional fallback.

Every consequential multi-document mutation runs inside one transaction with the session passed
to every read and write:

- reservation creation (allocation, unit and equipment revision bumps, waitlist fulfilment,
  automation event);
- every status transition;
- preparation, checkout, return, inspection, charge decision and completion;
- reassignment and extension;
- manual ledger entries;
- maintenance open and complete;
- unit status changes, equipment and category archive;
- hold expiry and the overdue sweep.

How conflicting work is serialised:

- **Locks:** each transaction writes the documents it depends on in **ascending id order**
  (units, then equipment; `persist()` always increments the reservation version). Two
  transactions on the same records therefore write-conflict, and one retries on fresh data.
- **External side effects:** none happens inside a retryable callback. Notifications are outbox
  events committed with the change and delivered later by the worker. Image files are written
  before the database update and removed if it fails.

### BIZ-10A-01: settings created after a transaction's snapshot (Low, fixed)

- **Reproduction:**
  - delete the `businesssettings` document (a fresh or restored database);
  - insert a pending reservation;
  - `POST /vendor/reservations/:id/confirm` returned **500**: `TypeError: Cannot read
properties of null (reading 'version')` in `policySnapshot`.
- **Cause:**
  - `getOperationalSettings(session)` created the default document outside the transaction,
    then re-read it _inside_ the transaction;
  - the snapshot predates the insert, so the read returned `null`.
- **Affected paths:** every transactional path that reads settings first on such a database —
  confirmation, creation, checkout, returns, extensions, reassignment and maintenance
  completion.
- **Impact:**
  - one failed request; a retry succeeded, because the document then existed;
  - no partial state, because the transaction aborted.
- **Fix:**
  - if the re-read inside a transaction still finds nothing, the function raises a synthetic
    write conflict (code 112);
  - `runTransaction` retries once on a fresh snapshot, within its existing retry bound.
- **Verification:** two regression tests (service level and API level) failed before the fix
  and pass after it.

## Concurrency verification matrix

Conditions:

- local single-node replica set (`mongodb-memory-server` 11.4), Windows 11, i5-8365U, Node 26;
- requests released together with `Promise.all`;
- outcome distributions recorded with `CONCURRENCY_REPORT=1 npx vitest run
tests/concurrencyAudit.test.js` (29 Nov 2026).

These bounded local workloads are evidence that the serialisation works. They are **not**
capacity figures.

| Scenario (new, `concurrencyAudit.test.js`)                          | Competing requests | Processes           | Repetitions | Invariant                                | Actual result (every repetition)                                | Database check                                                     |
| ------------------------------------------------------------------- | ------------------ | ------------------- | ----------- | ---------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------ |
| Six customers book the only unit                                    | 6                  | **3** API processes | 5           | exactly one booking                      | `1×201, 5×409 INSUFFICIENT_AVAILABILITY`                        | one pending reservation holds the unit; no double booking anywhere |
| One submission (same Idempotency-Key) sent to all processes         | 6                  | **3**               | 5           | one reservation; replays return it       | `1×201, 5×200` (replays), one reference                         | exactly one reservation for the equipment                          |
| Package (2 units) vs single item, 2 units in stock                  | 2                  | 1                   | 5           | never more units than exist              | `1×201, 1×409 INSUFFICIENT_AVAILABILITY`                        | no double booking                                                  |
| Booking vs retirement of its unit                                   | 2                  | 1                   | 5           | a reservation never holds a retired unit | retirement `200`, booking `409`                                 | no pending reservation on a retired unit                           |
| Confirm vs reject vs customer cancel                                | 3                  | 1                   | 5           | exactly one transition                   | `1×200, 2×409 INVALID_STATUS_TRANSITION`                        | exactly 2 history entries (created + one transition)               |
| Confirmation vs retirement of its unit                              | 2                  | 1                   | 3           | never confirmed on a retired unit        | confirm `200`, retirement `409 UNIT_HAS_RESERVATIONS`           | never retired + confirmed                                          |
| Damage charge approved 3× at once                                   | 3                  | 1                   | 3           | one charge                               | `1×200, 2×409 ALREADY_DECIDED`                                  | exactly one `damage_charge` of Rs 7000                             |
| Four deposit deductions of Rs 3000 (held Rs 20000, balance Rs 5000) | 4                  | 1                   | 3           | Σ deductions ≤ min(held, balance)        | `1×201, 3×422` (only Rs 2000 of balance left)                   | deducted = 3000; held ≥ 0                                          |
| Same payment retried 5× (one key)                                   | 5                  | 1                   | 1           | one entry                                | `1×201, 4×200` (replays)                                        | exactly one `rental_payment`                                       |
| Three extension submissions, different keys                         | 3                  | 1                   | 3           | one extension, one charge                | `1×200, 2×422` (the new end is no longer after the current end) | one extension; one `extension_charge`                              |

Already covered by existing suites and re-run green in this phase:

- **`concurrency.test.js`:**
  - two customers, one unit;
  - ten customers, three units;
  - overlapping periods;
  - multi-item all-or-nothing;
  - maintenance, archive and category archive vs booking;
  - confirm vs cancel;
  - expiry sweep vs confirmation (both orders);
  - rollback of partial multi-item writes;
  - bounded retry.
- **`lifecycleConcurrency.test.js`:**
  - checkout vs checkout;
  - return vs duplicate return;
  - extension vs new booking;
  - maintenance hold vs booking;
  - replacement vs booking;
  - concurrent deposit refunds and payments;
  - concurrent completion;
  - completion vs late payment.
- **`automationConcurrency.test.js`:** several workers and processes — delivery exactly once,
  events planned once, reminders once, waitlist notified once, a crashed worker recovered.

**No double allocation, partial reservation, duplicate charge or invalid transition was
observed in any repetition.**

## Lifecycle transitions

`RESERVATION_TRANSITIONS` is the single allow-list, used both by `transition()` and by
`setStatus()`:

- `pending_confirmation` → `confirmed` | `rejected` | `cancelled` | `expired`
- `confirmed` → `preparing` | `cancelled`
- `preparing` → `ready_for_pickup` | `cancelled`
- `ready_for_pickup` → `active` | `preparing` | `cancelled`
- `active` ↔ `overdue` ↔ `partially_returned` → `awaiting_inspection` (derived from allocations)
- `awaiting_inspection` → `completed`
- `completed`, `rejected`, `cancelled` and `expired` are terminal (no outgoing edges)

How the transitions are protected:

- **Updates:** every transition is conditional on the current status (and, for confirmation,
  on the hold still being live), and every transition appends `statusHistory`.
- **Cancellation:** cancelling or rejecting a reservation whose units are with the customer is
  impossible — `active` and later states have no `cancelled` edge. Existing tests send these
  transitions directly to the API and get `409 INVALID_STATUS_TRANSITION`.
- **Completion:**
  - completion is refused twice (`ALREADY_COMPLETED`);
  - completed rentals refuse ledger entries (`FINANCE_CLOSED`);
  - no endpoint reopens a terminal reservation.
- **History consistency:** the integrity audit (below) checks that the last history entry
  equals the stored status.

## Physical custody

Custody (`EquipmentUnit.physicalState` and `custodyReservation`) is kept separately from the
reservation status, and is changed only by conditional updates inside the lifecycle
transactions:

- **Checkout:** requires `ready_for_pickup`, every unit `prepared`, and each unit `available`,
  `in_stock` and `custodyReservation: null`. A `matchedCount` mismatch aborts the whole checkout
  (`UNIT_NOT_READY`).
- **Return:** requires `checked_out` with `custodyReservation` equal to this rental. A replay with
  the same key returns `replayed: true`. An already-returned unit gives `ALREADY_RETURNED`. The
  return time is the server clock.
- **Inspection:** requires `returned` and `awaiting_inspection`. The unique index
  `(reservation, allocation)` prevents duplicates. Pass puts the unit back on the shelf; fail
  opens maintenance.
- **Partial returns:** change only the listed allocations (existing tests; new partial-return
  late-fee test).
- **Reassignment:** keeps `allocationHistory`, and re-checks that the new unit is free including
  the buffer.
- **Stale screens:** the server state decides, never the UI. Covered by existing concurrent
  checkout and return races.

## Pricing

`reservations/pricing.js` keeps pricing in safe whole rupees:

- **Unit price:** billable hours are rounded up. Daily-only equipment charges every started 24
  h. Daily + hourly picks the cheapest whole-days + remaining-hours split.
- **Lines:** quantity multiplication and deposits are applied per line.
- **Range:** totals are checked against `Number.isSafeInteger` and Rs 100 billion.
- **No client price:** the client sends only slugs, quantities and the period. The server
  recomputes the quote at submission and refuses a changed `quoteVersion`
  (`QUOTE_CHANGED`).
- **Price snapshots:** prices are copied onto each line, so later price edits never change
  existing bookings (existing tests). Extensions price from the original line snapshot:
  `price(new hours) − price(old hours)`, never negative.
- **Tests:** existing `pricing.test.js` covers boundaries and large values. The new adversarial
  test confirms smuggled `pricing` gives `422`, and that the stored total equals the server
  quote.

No discount or new pricing rule was introduced.

## Extensions

- **Eligibility:** only outstanding (`checked_out`) units are extended and charged.
- **Who may extend:** customers may extend active or partially returned rentals. Vendors may
  also extend overdue rentals; customers get `RENTAL_OVERDUE`.
- **Availability:** checked inside the transaction with the turnaround buffer.
- **Quote acceptance:** explicit (`quoteVersion`).
- **Idempotency:** per `Idempotency-Key`.
- **Concurrency:** concurrent different submissions produce exactly one extension (new matrix
  row).
- **Late fees:**
  - a vendor extending an overdue rental first posts the late fee accrued so far
    (`late_fee:<allocation>:ext<n>`), so late fees are never erased;
  - **policy note (resolved in Phase 10B):** at the time of this audit the extension charge was
    priced from the old end, so the overdue hours were covered by both the late fee and the
    extension charge. The project lead approved a correction: rent for an overdue extension now
    starts at approval, and the elapsed time is charged by late fees only. See LIFECYCLE.md,
    "Overdue extensions", and `overdueExtension.test.js`.

## Late fees

Policy: a deductible grace period, then hourly fees.

- `billable = max(0, overdue − grace)`;
- `fee = ⌈billable / 1 h⌉ × fee per unit`;
- calculated per unit from that unit's server return time, using the policy **snapshot taken at
  confirmation**.

| Lateness (grace 30 min, Rs 100/h)  | Expected      | Evidence                                                   |
| ---------------------------------- | ------------- | ---------------------------------------------------------- |
| 15 min                             | Rs 0          | existing unit test (`lateFee.test.js`)                     |
| 30 min                             | Rs 0          | existing unit test                                         |
| 31 min                             | Rs 100        | existing unit test                                         |
| 90 min                             | Rs 100        | existing unit test                                         |
| 91 min                             | Rs 200        | existing unit test                                         |
| 150 min                            | Rs 200        | existing unit test                                         |
| 20 / 60 / 110 min, via real return | 0 / 100 / 200 | **new** API tests (finalised once; a replay posts nothing) |

The new partial-return test:

1. returns one unit at 20 min late (Rs 0);
2. changes the shop policy to grace 0, Rs 999/h;
3. returns the second unit at 110 min late.

The second unit is charged **Rs 200** under the snapshot, linked to the second unit's
allocation.

- Late fees are posted with deterministic keys (`late_fee:<allocation>:return`), so repeated
  processing cannot duplicate them.
- Finalised entries are never rewritten. The pre-Phase 6 formula's entries keep their recorded
  calculation.

## Financial ledger

Rules:

- **Append-only:** `LedgerEntry` refuses every Mongoose update and delete hook. Corrections are
  new entries (adjustment credits). The integrity audit and tests used raw driver access only on
  throwaway test data, to simulate corruption.
- **Integer PKR:** amounts are integers of at least Rs 1 (`Number.isSafeInteger`). The API caps
  input at Rs 100 million.
- **Duplicates:** the unique `(reservation, idempotencyKey)` index plus deterministic system
  keys mean a duplicate request cannot post twice (matrix rows above).
- **Authorization and audit:**
  - manual entries are vendor-only (matrix test);
  - every entry stores `actorType`, `actor` and `createdAt`;
  - card-number-like references are refused.

Deposits:

- Deposits are separate movements and never counted as revenue
  (`summarizeLedger.charges` excludes them).
- `deposit_deduction` moves held deposit onto charges, without adding a new charge or cash
  entry.

Limits, checked against the ledger inside the transaction:

- payment ≤ the expected balance;
- deposit collected ≤ the required deposit;
- deduction ≤ min(held, balance);
- deposit refund ≤ held;
- refund ≤ the overpayment;
- credit ≤ charges.

Balances:

- A negative balance ("refund due") blocks completion until it is refunded.
- A positive balance can be closed only as "outstanding", with an acknowledgement and a note.

All of this is covered by existing `lifecycle.test.js` and `lifecycleConcurrency.test.js`, plus
the new financial races.

## Inspection and maintenance

**Inspection:**

- needs a returned allocation of that reservation, with matching custody;
- evidence must belong to that unit and stage;
- pass releases only that unit;
- fail opens maintenance, or links to the one already open;
- a duplicate inspection gives `409`;
- damage and missing-item charges need an explicit vendor decision with a reason, and only when
  the inspection recorded such a finding;
- AI findings are drafts only and never decide the outcome (existing `vendorAi.test.js`).

**Maintenance:**

- **One active record per unit:** a partial unique index plus a pre-check inside the
  transaction.
- **Opening:**
  - refused for retired, checked-out and awaiting-inspection units;
  - a fault hold flags affected upcoming reservations (`unit_unavailable`) — it never cancels
    or reassigns them;
  - flags stay open until the conflict is really gone (unit back in service, or unit
    reassigned).
- **Completion:**
  - needs an explicit condition verification;
  - `restore` refuses retired units;
  - `keep_out_of_service` leaves the unit unavailable.
- **Replacement allocation:** atomic, with the buffer, and history preserved.
- **Races:** existing races cover maintenance vs booking and replacement vs booking.

## Rental completion

Completion requires:

- every unit inspected;
- every late fee finalised;
- every chargeable finding decided;
- no deposit held;
- no overpayment.

An unpaid balance may remain only as `financialStatus: outstanding`, with an acknowledgement and
a note. This is the approved behaviour; completion is not full payment. Completed rentals refuse
further ledger entries and cannot be reopened.

## Waitlist

- **Joining:**
  - only when the full selection is **not** available (`ALREADY_AVAILABLE`);
  - quantities and periods use the reservation schemas;
  - one active entry per customer, selection and period (`WAITLIST_DUPLICATE`).
- **Ownership:** customer-scoped (new cross-customer test).
- **Matching:** notification uses the authoritative engine plus stricter eligibility (no units
  awaiting inspection, in an overdue rental, or under an unresolved attention flag), with
  cooldown, a maximum of 3 notices, and fair ordering.
- **No hold:** a notification creates no reservation and no hold.
- **Fulfilment:** a matching booking by the same customer fulfils the entry inside the booking
  transaction.
- **Concurrency:** concurrent evaluations notify once (existing test).

No queue-priority feature was added.

## Reminders

Reminders are not stored ahead of time. Each run emits events with a deterministic key that
includes the moment (`pickup:<id>:<startAt>`). As a result:

- repeated or concurrent runs and restarts cannot duplicate a reminder (existing test);
- a changed return date re-plans the reminder for the new time;
- stale reminders past `maxDelayMinutes` are skipped.

Delivery re-checks eligibility and suppresses the message when:

- the reservation was cancelled;
- the pickup time changed or has passed;
- the return time changed (extension);
- the rental was completed;
- nothing is owed any more (`suppressionReason`, code review).

Reminders only emit events. They never create charges or cancellations (code review: no
ledger or status write in `reminders.js`).

## Analytics correctness

- Analytics uses business dates in Asia/Karachi, inclusive at both ends, converted to half-open
  UTC ranges.
- The comparison period has the same length, immediately before.
- Deterministic metrics and the "unavailable is not zero" handling are covered by the existing
  `analytics.test.js` (controlled datasets, independently computed values).
- Phase 10A fixed SEC-10A-01 (impossible dates widened the period) and added an
  independent-timezone boundary test.
- No profit or recognised-revenue metric was introduced.

## Restart and failure recovery

| Scenario                              | Behaviour                                                                                                                                                                          | Evidence                            |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| Restart with pending holds            | Availability ignores elapsed holds at once; the sweep marks them `expired` idempotently                                                                                            | existing tests                      |
| Worker crash with claimed jobs        | Lease expiry → retry when safe, else `uncertain` (never assumed failed)                                                                                                            | existing multi-process crash test   |
| Transaction failure mid-operation     | Abort → no partial writes                                                                                                                                                          | existing rollback tests; BIZ-10A-01 |
| Duplicate client retry                | Idempotency keys (reservations, checkout, returns, extensions, ledger)                                                                                                             | new matrix rows; existing tests     |
| Database unavailable / no replica set | `503 TRANSACTIONS_UNAVAILABLE`; startup exits if MongoDB is unreachable within 5 s                                                                                                 | existing tests                      |
| Interrupted upload                    | A file is written before the database update and removed when the update is refused; a crash between the two can orphan a file (harmless: unreferenced, never served for evidence) | code review                         |

No recovery was simulated by manually repairing records.

## Integrity audit utility

`npm run integrity:audit -w backend` (add `-- --json` for machine output).

- **Code:** `backend/src/modules/integrity/integrityAudit.js` and
  `backend/scripts/integrity-audit.js`.
- **Read-only:** it only reads. A test verifies that every collection is byte-for-byte identical
  after a run.
- **Safety:** it refuses `NODE_ENV=production` and non-local databases unless
  `--allow-remote-db` is passed (both refusals verified).
- **Output:** identifiers only — references, ids and asset codes; never names or emails.
- **Exit codes:** 0 when clean, 2 when inconsistencies are found.
- **Checks:**
  - overlapping blocking allocations;
  - duplicate, missing or wrong-equipment units;
  - retired units allocated to upcoming bookings;
  - conflicting, mismatched and orphaned custody;
  - duplicate active maintenance;
  - active maintenance on available units;
  - ledger amounts and orphaned entries;
  - completed rentals with a deposit held, an overpayment, "settled" while owing, or entries
    after completion;
  - completed rentals with uninspected units;
  - closed-before-checkout reservations with custody;
  - rental statuses without custody;
  - status-history mismatches;
  - outbox jobs with missing references.
- **Classification:** `inconsistency` (contradicts an enforced invariant); `review` (possibly
  legitimate — legacy maintenance status, a deleted account); `info` (self-healing state such
  as expired leases or unswept holds).

Results on isolated seeded test data (`integrityAudit.test.js`):

- **0 inconsistencies** on data produced by the real workflows (a completed rental with an
  outstanding balance, an active rental, a confirmed booking);
- every injected corruption was detected: double booking, custody mismatch, deposit held after
  completion, a ledger entry after completion, and a cancelled booking with custody.

It was **not** run against the developer's database or any external database.

## Confirmed defects

| ID         | Severity | Status | Summary                                                             |
| ---------- | -------- | ------ | ------------------------------------------------------------------- |
| BIZ-10A-01 | Low      | Fixed  | First settings use inside a transaction → `500` on a fresh database |
| SEC-10A-01 | Low      | Fixed  | Impossible calendar dates widened analytics periods                 |
| SEC-10A-02 | Low      | Fixed  | Impossible acquisition dates stored as another day                  |

No double booking, partial reservation, custody conflict, duplicate charge, invalid transition
or ledger corruption was reproduced.

## Remaining limitations

- Concurrency was tested on one machine and a single-node replica set. Multi-node failover and
  network partitions were not tested.
- Approved policies recorded for product review:
  - overdue units remain bookable after `now + buffer` (kept; re-verified in Phase 10B);
  - overdue extensions charging both a late fee and extension time — **corrected in Phase 10B**.
- Reminder suppression reasons and the reminders' no-mutation property are verified by code
  review plus the existing reminder tests. Controlled failed or uncertain delivery end-to-end is
  Phase 10B.
