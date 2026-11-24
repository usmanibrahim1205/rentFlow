# Reservations and availability (Phase 4)

How RentFlow quotes, allocates and manages reservations without ever double-booking a
physical unit.

## Database requirement: a replica set

Allocation uses **multi-document transactions**, which MongoDB only supports on a replica set
(or a sharded cluster / Atlas). RentFlow never falls back to unsafe logic:

- At startup the API checks the deployment (`hello.setName`) and logs whether transactions
  are available.
- Without them, reservation creation and status changes, and the allocation-sensitive
  inventory operations (archive equipment or category, change unit status), return
  **503 `TRANSACTIONS_UNAVAILABLE`** with instructions. Read-only browsing and quotations
  still work. This is covered by `backend/tests/transactions-unavailable.test.js`.

### Local development

```powershell
npm run db:dev -w backend
```

This starts a persistent single-node replica set named `rs0` on `127.0.0.1:27017`, using the
official `mongod` binary that `mongodb-memory-server` downloads, so no separate MongoDB
install is needed. Data lives in `backend/.mongodb-data` (git-ignored). Stopping it
(Ctrl+C) and starting it again is safe because the replica set is only initiated once.

```
MONGODB_URI=mongodb://127.0.0.1:27017/rentflow?replicaSet=rs0
```

With your own MongoDB install instead:

```powershell
mongod --replSet rs0 --dbpath C:\data\rs0 --port 27017 --bind_ip 127.0.0.1
```

```powershell
mongosh --eval "rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: '127.0.0.1:27017' }] })"
```

**MongoDB Atlas** clusters (including the free tier) are replica sets, so their connection
string works as-is.

### Tests

- Backend tests start one throwaway `MongoMemoryReplSet` (`backend/tests/globalSetup.js`).
- Playwright starts its own in-memory replica set (`e2e/support/test-backend.js`).

## Data model

### Reservation (`reservations`)

| Field                             | Notes                                                                                                                                                    |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `reference`                       | Unique, human-readable `RF-XXXXXX` (no 0/O/1/I/L)                                                                                                        |
| `customer`, `customerSnapshot`    | Owner id + name/email at booking time                                                                                                                    |
| `startAt`, `endAt`                | UTC; the rental period is the half-open interval `[startAt, endAt)`                                                                                      |
| `status`                          | `pending_confirmation`, `confirmed`, `rejected`, `cancelled`, `expired`                                                                                  |
| `items[]`                         | Equipment id + name/slug/brand/model snapshot, quantity, allocated `units`, `unitAssetCodes` snapshot, **pricing snapshot**, optional `package` snapshot |
| `packages[]`                      | Package snapshots (`package`, name, slug, quantity)                                                                                                      |
| `allocatedUnits[]`                | Flattened unit ids (indexed for conflict queries)                                                                                                        |
| `pricing`                         | `billableHours`, `rentalSubtotal`, `depositTotal`, `totalPayable` (integer PKR)                                                                          |
| `holdExpiresAt`                   | Pending holds only; `null` once confirmed                                                                                                                |
| `customerNotes`, `vendorNotes`    | Vendor notes are never sent to customers                                                                                                                 |
| `statusReason`, `statusHistory[]` | `{ from, to, at, actorType, actor, reason }` for every change                                                                                            |
| `idempotencyKey`, `requestHash`   | Customer-scoped creation idempotency                                                                                                                     |
| timestamps                        | `createdAt`, `updatedAt`                                                                                                                                 |

Indexes:

- `reference` (unique)
- `{customer, createdAt}`: customer history
- `{status, startAt}`: vendor lists
- `{startAt, endAt}`: date filters
- `{allocatedUnits, startAt, endAt}`: unit conflicts
- `{items.equipment, status}`: inventory integrity checks
- `holdExpiresAt`, partial on pending: the expiry sweep
- `{customer, idempotencyKey}` (unique, partial)

Reservations are never deleted, so there is no TTL index on them.

**Phase 5 compatibility:** the statuses are an enum plus a transition table
(`RESERVATION_TRANSITIONS`). Preparation, checkout, return and similar states can be added by
extending both; existing documents stay valid.

### RentalPackage (`rentalpackages`)

| Field          | Notes                                                                       |
| -------------- | --------------------------------------------------------------------------- |
| `name`, `slug` | Slug unique and set once                                                    |
| `description`  | Optional                                                                    |
| `components[]` | `{ equipment, quantity 1–20 }`, 1–20 components, each equipment listed once |
| `status`       | `active` \| `archived`                                                      |

Indexes: `slug` (unique), `{status, name}`, `components.equipment`.

### Added to Phase 3 models

`EquipmentUnit.allocationRevision` and `Equipment.allocationRevision` are integer
concurrency tokens; see below.

## Availability algorithm

`backend/src/modules/reservations/availability.js`:

1. **Candidate units:** `EquipmentUnit` documents of the equipment with
   `status: 'available'`. Maintenance and retired units are never candidates. The cached
   `equipment.unitCounts` is **not** used.
2. **Blocking reservations:** `status: confirmed`, or `status: pending_confirmation` **with
   `holdExpiresAt > now`**. An expired hold stops blocking at that instant, even if the
   cleanup job has not run. Cancelled, rejected and expired reservations never block.
3. **Overlap:** half-open intervals overlap when
   `existing.startAt < requested.endAt AND existing.endAt > requested.startAt`. A booking
   ending at 12:00 and one starting at 12:00 do **not** overlap. Turnaround and inspection
   buffers are a Phase 5 concern.
4. **Free units** = candidates minus units held by an overlapping blocking reservation,
   sorted by asset code, then id, so allocation is deterministic.
5. **Bookable:** the equipment must be active **and** its category active.

Public endpoints return only aggregate numbers (requested, available, a yes/no flag, or
per-day statuses). They never return unit ids, asset codes or other customers' bookings.

All times are stored and compared in UTC. **Asia/Karachi** (PKT, UTC+05:00, no daylight
saving) is the business timezone: calendar days are Karachi days, and the frontend reads
date-time inputs as Karachi wall time.

## Pricing algorithm

`backend/src/modules/reservations/pricing.js`, integer arithmetic only:

- **Billable hours** = ⌈(end − start) / 1 hour⌉. Partial hours round up.
- **Daily-only equipment:** charge ⌈hours / 24⌉ started 24-hour periods × daily rate.
- **Daily + hourly:** for every `d` from ⌈hours/24⌉ down to 0, cost = `d × daily +
max(0, hours − 24d) × hourly`. The cheapest wins; ties go to more days.
- **Line** = unit charge × quantity; **deposit** = security deposit × quantity (separate).
- **Totals** are safe integers, capped at Rs 100 billion (422 `AMOUNT_OUT_OF_RANGE` beyond).
  Client-sent totals are rejected by the strict schema and never used.
- **Packages** = the sum of their component lines. No discounts.

Worked examples (daily Rs 5,000, hourly Rs 800, deposit Rs 20,000):

| Period           | Billable | Cheapest combination          | Rental per unit | ×2 units + deposits      |
| ---------------- | -------- | ----------------------------- | --------------- | ------------------------ |
| 2 h 10 min       | 3 h      | 3 × 800                       | 2,400           | 4,800 + 40,000 = 44,800  |
| 7 h              | 7 h      | 1 day (5,600 hourly > 5,000)  | 5,000           | 10,000 + 40,000 = 50,000 |
| 26 h             | 26 h     | 1 day + 2 × 800               | 6,600           | 13,200 + 40,000 = 53,200 |
| 30 h             | 30 h     | 1 day + 6 × 800 (vs 10,000)   | 9,800           | 19,600 + 40,000 = 59,600 |
| 31 h             | 31 h     | 2 days (1 day + 7 h = 10,600) | 10,000          | 20,000 + 40,000 = 60,000 |
| 26 h, daily-only | 26 h     | 2 started days                | 10,000          | 20,000 + 40,000 = 60,000 |

Each reservation line stores a **pricing snapshot** (rates, days, hours, charges), so later
price changes never alter existing reservations.

### Stale quotations

The quotation returns a `quoteVersion`: a SHA-256 of the period, lines, rates, charges and
total. Submission must echo it. The server re-prices inside the booking transaction, and if
the version differs it aborts with **409 `QUOTE_CHANGED`** and the fresh quotation in
`error.details.quote`. The customer reviews the new total and submits again; nothing is
ever charged at a price they did not see.

## Concurrency strategy (no double bookings)

Every operation that can change whether a unit is free for a period runs inside one
MongoDB transaction (snapshot read concern, majority write concern) and **writes a shared
concurrency token** on the records it depends on.

### Creating a reservation (`reservations.service.js`)

1. Inside the transaction: check idempotency, validate the period, resolve the items and
   packages (re-checking that the equipment and categories are active), re-price, and
   compare the `quoteVersion`.
2. For each equipment item, **in ascending id order**, compute the free units from the
   transaction's snapshot. If any item is short, abort with **409
   `INSUFFICIENT_AVAILABILITY`** (all shortages listed). Nothing has been written, so a
   multi-item reservation is all-or-nothing.
3. **Conflicting write:** `$inc: { allocationRevision: 1 }` on every chosen unit (ascending
   id, `status: 'available'`) and on every involved equipment document. If the matched
   count differs from what was read, the transaction aborts and retries.
4. Insert the reservation (`pending_confirmation`, `holdExpiresAt = now + hold`). Commit.

**Why this prevents overlaps.** Two transactions that pick the same unit both write that
unit's document. MongoDB's snapshot isolation rejects the second write with a
**WriteConflict** (if the first is uncommitted, or committed after the second's snapshot
began). The loser aborts and retries; its new snapshot includes the winner's reservation,
so the unit is now busy, and it either takes another unit or returns 409. A plain
find-then-insert, or a transaction without the conflicting write, would let both commit,
because neither writes anything the other read. Unique indexes cannot express "overlapping
interval".

### Other operations writing the same tokens

| Operation                          | Writes                                                                     | Effect                                                                                                                                                                             |
| ---------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Confirm / reject / cancel          | reservation (conditional on status) + `allocationRevision` of its units    | Confirmation re-checks hold validity, unit status and clashes, and serialises with allocations. A late confirmation of an expired hold cannot race a new booking of the same unit. |
| Unit → maintenance / retired       | unit `allocationRevision` + status, after checking for active reservations | 409 `UNIT_HAS_RESERVATIONS`, or the booking retries and sees the unit out of service                                                                                               |
| Archive equipment                  | equipment `allocationRevision` + status                                    | 409 `EQUIPMENT_HAS_RESERVATIONS`, or the booking retries and sees it archived                                                                                                      |
| Archive category                   | `allocationRevision` of every equipment in it + category                   | 409 `CATEGORY_HAS_RESERVATIONS`, or the booking retries                                                                                                                            |
| Move equipment to another category | target category document + equipment                                       | serialises with archiving that category                                                                                                                                            |

**Expiry** is the exception: the sweep only marks reservations whose hold has _already_
passed, and those stopped blocking the moment the hold ended. It is a single conditional
update (`status: pending AND holdExpiresAt <= now`), so it can never undo a confirmation
(which requires `holdExpiresAt > now`).

### Retries

`runTransaction()` (`backend/src/config/transactions.js`):

- It retries `TransientTransactionError` / WriteConflict up to **8 attempts** with
  exponential backoff plus jitter (≈10 → 400 ms).
- It retries an unknown commit result up to 3 times.
- When the retries run out, the client gets **503 `TRY_AGAIN`** rather than waiting
  indefinitely.
- Other errors abort the transaction with no partial writes.

### Idempotency

`POST /customer/reservations` requires an `Idempotency-Key` header (16–100 characters).

- The same customer, key and request returns the original reservation (`200`,
  `replayed: true`).
- The same key with a different request returns **422 `IDEMPOTENCY_KEY_REUSED`**.
- Simultaneous duplicates converge on one reservation through the in-transaction check and
  the unique `{customer, idempotencyKey}` index.
- The frontend generates one key per reviewed quotation and reuses it for retries and
  double-clicks.

### Verified by tests (`backend/tests/concurrency.test.js`)

- Two customers racing for one unit: exactly 1 succeeds, 1 gets 409.
- Ten customers racing for three units: exactly 3 succeed, 7 get 409, every unit used once.
- Mixed overlapping periods racing for two units: no unit is double-booked.
- Multi-item requests in opposite orders: every reservation is complete, with no partial
  allocations.
- Booking vs. unit → maintenance, vs. equipment archive, vs. category archive (repeated
  rounds): never both succeed.
- Confirm vs. cancel: exactly one applies, with exactly one history entry.
- Expiry sweep vs. confirmation (elapsed and live holds), and a late confirmation vs. a new
  booking.
- Rollback leaves no reservation and no revision bumps; bounded retries (4 attempts → 503);
  no retry for ordinary errors.

After each race, a database invariant check confirms that no unit is held by two
overlapping blocking reservations.

## Status transitions

```
pending_confirmation ──confirm──► confirmed ──cancel──► cancelled
        │  ├──reject──► rejected
        │  ├──cancel──► cancelled
        └──(hold passes)──► expired
```

- **Customers** can cancel their own pending or confirmed reservations before the rental
  starts (409 `CANCELLATION_WINDOW_CLOSED` after that). They cannot confirm.
- **Vendors** can confirm or reject pending reservations and cancel pending or confirmed
  ones before the rental ends. Rejecting and cancelling require a reason.
- **Terminal statuses** (rejected, cancelled, expired) cannot be reopened (409
  `INVALID_STATUS_TRANSITION`).
- Pending reservations past their hold return 409 `HOLD_EXPIRED`.
- Every transition is a conditional update on the current status, inside the transaction
  above, and appends `{ from, to, at, actorType, actor, reason }` to the history.

## Pending holds and expiry

- **Hold length:** `RESERVATION_HOLD_MINUTES` (default 30).
- **Blocking:** pending reservations block their units only while `holdExpiresAt > now`.
  The API also reports them as `expired` immediately.
- **Sweep:** `startExpirySweeper` runs every `RESERVATION_SWEEP_SECONDS` (default 60) and
  once at startup. It marks elapsed holds `expired` with a `system` history entry. It is
  idempotent and restart-safe: overlapping runs are skipped and each update is conditional,
  so running it twice, or on several servers, is harmless.

## Inventory integrity

Phase 3 operations now refuse changes that would silently invalidate active reservations
(confirmed, or pending with a live hold, and not yet ended). The 409 response lists the
affected reservations (`id`, `reference`, `status`, `startAt`, `endAt`), and the vendor UI
links to them. Past, cancelled, rejected and expired reservations do not block.

There is no automatic cancellation or replacement; that belongs to Phases 5 and 6.

## API

### Public (no sign-in)

| Method | Path                                                                  | Purpose                                                                                                                                                  |
| ------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/v1/catalog/quotes`                                              | `{ startAt, endAt, items[{equipment: slug, quantity}], packages[{package: slug, quantity}] }` → quotation with aggregate availability and `quoteVersion` |
| GET    | `/api/v1/catalog/equipment/:slug/availability?startAt&endAt&quantity` | Aggregate availability                                                                                                                                   |
| GET    | `/api/v1/catalog/equipment/:slug/calendar?month=YYYY-MM`              | Per-day `available` / `partial` / `unavailable` / `past` and units free all day                                                                          |
| GET    | `/api/v1/catalog/packages`, `/catalog/packages/:slug`                 | Active, bookable packages                                                                                                                                |

### Customer (signed-in customer, owner only)

| Method | Path                                              | Purpose                                                                                   |
| ------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| POST   | `/api/v1/customer/reservations`                   | Create (+ `quoteVersion`, `customerNotes`; header `Idempotency-Key`) → 201, or 200 replay |
| GET    | `/api/v1/customer/reservations?status&page&limit` | Own reservations                                                                          |
| GET    | `/api/v1/customer/reservations/:reference`        | Own reservation (404 for anyone else's)                                                   |
| POST   | `/api/v1/customer/reservations/:reference/cancel` | Cancel before start                                                                       |

### Vendor

| Method    | Path                                                                | Purpose                                                               |
| --------- | ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| GET       | `/api/v1/vendor/reservations/summary`                               | Pending, upcoming confirmed and starting-today counts                 |
| GET       | `/api/v1/vendor/reservations?status&search&from&to&sort&page&limit` | Server-side filtered list (`status=active` means pending + confirmed) |
| GET       | `/api/v1/vendor/reservations/:id`                                   | Detail: customer, units, pricing, notes, history                      |
| POST      | `/api/v1/vendor/reservations/:id/confirm` · `/reject` · `/cancel`   | Transitions (`reject`/`cancel` need `{ reason }`)                     |
| PATCH     | `/api/v1/vendor/reservations/:id/notes`                             | Private notes                                                         |
| GET       | `/api/v1/vendor/calendar?equipment&from&days`                       | Units with pending/confirmed bookings (≤ 62 days)                     |
| GET/POST  | `/api/v1/vendor/packages`                                           | List / create                                                         |
| GET/PATCH | `/api/v1/vendor/packages/:id`                                       | View / edit                                                           |
| POST      | `/api/v1/vendor/packages/:id/archive` · `/restore`                  | Archive / restore                                                     |

Customer identity, role, units, prices, totals, status and hold expiry are **never**
accepted from the client. The strict schemas reject them, and the server derives each one.

## Known limitations

- **Single-node local replica sets** give transaction semantics but not high availability.
  Use Atlas or a 3-node set in production.
- **No turnaround buffer:** a return at 12:00 and a pickup at 12:00 can share a unit
  (Phase 5).
- **No payments:** "total payable" is informational, and deposits are not collected online.
- **Partial-day bookings:** the customer calendar shows "partly booked" days. The exact
  period check happens in the quotation.
- **Vendor calendar picker:** lists up to 100 active equipment items, and the calendar
  shows up to 200 units and 1,000 bookings per view.
- **Expiry sweep:** runs in the API process. With several API instances each runs it,
  which is safe because it is idempotent, just redundant.
