# Vendor analytics (Phase 8)

Deterministic business analytics computed from RentFlow's own records:
`backend/src/modules/analytics/` (`period.js`, `analytics.service.js`). No figure on these
screens is produced by AI. AI only _interprets_ these figures on request (see
[AI-VENDOR.md](AI-VENDOR.md)).

## Reporting periods

| Preset   | Business dates (Asia/Karachi, inclusive) |
| -------- | ---------------------------------------- |
| `7d`     | today − 6 … today                        |
| `30d`    | today − 29 … today (default)             |
| `90d`    | today − 89 … today                       |
| `month`  | 1st of the current month … today         |
| `custom` | `from` … `to` (both required)            |

- Dates are **Pakistan business dates**; they are converted to a half-open UTC interval
  `[local midnight of from, local midnight after to)`. Everything is stored and queried in UTC.
  Example: October 2026 = `2026-09-30T19:00Z` → `2026-10-31T19:00Z`.
- **Previous period** = the same number of days immediately before (`30 Sep` back to `31 Aug`
  for October).
- Limits: at most **366 days**, ending at most 90 days ahead (for scheduled occupancy).
- Comparisons report `previous`, `delta` and `percent`; `percent` is `null` when the previous
  value is 0 (growth from zero is undefined). Ratios with a zero denominator are `null` and
  shown as "—".
- Daily trend series use Karachi dates (`$dateToString` with `timezone: Asia/Karachi`).

## Financial metrics

Source: the append-only **ledger** (`LedgerEntry`), whole rupees. Entries count in the period
in which they were **posted** (`createdAt`).

| Metric                      | Definition                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Charges assessed (by type)  | rental, extension, late fee, damage, missing-accessory, adjustment charges posted                                                                |
| Adjustment credits          | credits posted (reduce charges)                                                                                                                  |
| **Net charges assessed**    | sum of charges − adjustment credits. **Not cash**, not "recognised revenue" in an accounting sense                                               |
| Payments received           | `rental_payment` entries                                                                                                                         |
| Refunds paid                | `refund` entries (overpayments returned)                                                                                                         |
| **Net cash collected**      | payments − refunds                                                                                                                               |
| Settled from deposits       | `deposit_deduction`: deposit money applied to charges — a settlement, **not** a new charge or new cash                                           |
| Deposits collected/refunded | `deposit_collected` / `deposit_refund` — reported separately, **never revenue**                                                                  |
| Deposits applied            | = settled from deposits                                                                                                                          |
| **Outstanding receivables** | snapshot at period end: Σ per reservation of max(0, charges − credits − payments − deposit deductions + refunds) over all entries before the end |
| Customer credit balances    | the opposite: overpaid balances at period end                                                                                                    |
| Deposits held               | snapshot at period end: collected − deducted − refunded                                                                                          |

Rules:

- A payment counts once (only `rental_payment` is cash in; deposit movements are separate).
- Applying a deposit to a damage charge: the damage charge is counted once as a charge; the
  deduction reduces the balance; it is neither revenue nor cash.
- **Cancelled reservations**: no ledger entries are created before checkout, so cancellations
  contribute nothing financially; any entries a vendor did post stay as posted.
- **Partial payments** leave an outstanding balance at period end.
- **Historical adjustments** are new entries (the ledger is append-only); they count in the
  period they were posted, never retroactively.
- **No profit or margin** is reported: RentFlow records no costs (maintenance `actualCost`
  is optional and not a full cost base).

### Worked example (tested in `backend/tests/analytics.test.js`)

Reservation A in October: rental 10,000 · deposit collected 20,000 · payment 6,000 · extension
2,000 · late fee 500 · damage 1,500 · deposit deduction 2,000 · deposit refund 18,000.
Reservation C: rental 1,000 · payment 1,500 · refund 500. Entry E: adjustment 300 (1 Oct
00:30 PKT), payment 3,300 (31 Oct 23:59 PKT), rental 3,000 on 30 Sep 23:59 PKT (previous
period), late fee 999 on 1 Nov (excluded).

| Metric                      | Value                                                   |
| --------------------------- | ------------------------------------------------------- |
| Net charges assessed        | 10,000 + 1,000 + 2,000 + 500 + 1,500 + 300 = **15,300** |
| Net cash collected          | 6,000 + 1,500 + 3,300 − 500 = **10,300**                |
| Settled from deposits       | **2,000** (not cash, not revenue)                       |
| Deposits collected/refunded | 20,000 / 18,000 (not revenue)                           |
| Outstanding at period end   | A: 14,000 − 6,000 − 2,000 = **6,000**                   |
| Deposits held at period end | 20,000 − 2,000 − 18,000 = **0**                         |
| Previous-period comparison  | 15,300 vs 3,000 → +12,300 (+410%)                       |

## Rental activity

| Metric                                     | Definition                                                                                                                 |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| Created                                    | reservations whose `createdAt` is in the period                                                                            |
| Confirmed / rejected / cancelled / expired | reservations with that status transition (`statusHistory.at`) in the period — each reservation counted **once per status** |
| Cancelled by                               | actor type of the cancellation (customer / vendor)                                                                         |
| Checked out                                | `checkout.at` in the period                                                                                                |
| Completed                                  | `completion.at` in the period                                                                                              |
| Missed pickups                             | `missed_pickup` attention flags detected in the period                                                                     |
| Extensions                                 | extension records in the period (and distinct reservations extended)                                                       |
| Average booked / actual hours              | over rentals completed in the period: booked `endAt − startAt`; actual last return − checkout                              |
| Average rental charge                      | mean rental subtotal of reservations checked out in the period                                                             |
| Cancellation / rejection rate              | cancelled (or rejected) ÷ created                                                                                          |
| Extension rate                             | reservations extended ÷ checkouts                                                                                          |
| Status breakdown                           | **current** effective status of reservations created in the period (mutually exclusive)                                    |
| Snapshot now                               | pending, upcoming, active, overdue, awaiting inspection — at request time                                                  |

Period activity (what happened in the period) and snapshots (state now / at period end) are
always labelled separately.

## Equipment utilization

Per physical unit, then summed per equipment item and category:

- **Service capacity** = hours the unit existed in RentFlow and was not retired, within the
  _elapsed_ part of the period (`[start, min(end, now))`). Capacity starts at the unit's
  `createdAt` (when it was added); `acquiredOn` is not used because it does not say when
  the unit entered service. Retired units stop at `retiredAt`.
- **Maintenance downtime** = overlap of maintenance records `[openedAt, completedAt or now)`.
- **Available service hours** = capacity − maintenance downtime.
- **Checked-out hours** = union of `[checkedOutAt, returnedAt or now)` per unit, clipped to
  the period. Overlapping intervals are merged (`mergeIntervals`) so nothing is counted twice;
  partial returns end per unit; overdue units still out count up to now; extensions are
  covered because the actual return time is used.
- **Utilization %** = checked-out hours ÷ available service hours (`null` when 0).
- **Scheduled future occupancy** = confirmed/preparing/ready bookings in the _future_ part
  of the period ÷ future capacity — reported separately from actual use.
- Frequently rented = most checkouts; underutilized = < 10% with capacity.

**Estimate:** the capacity denominator is flagged `capacityIsEstimate` — status changes made
without a maintenance record (e.g. a unit set to maintenance manually and back) cannot be
reconstructed from history.

Example (tested): a unit in service all October (744 h) with 48 h of maintenance and two
overlapping rentals 5–7 Oct and 6–8 Oct → 72 h checked out (not 96 h).

## Demand and customers

| Metric                           | Definition                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------- |
| Waitlist entries created         | entries created in the period                                                         |
| Active now                       | waiting + notified entries (snapshot)                                                 |
| Fulfilled / expired / cancelled  | entries reaching that state in the period (history), counted once each                |
| Fulfilment rate                  | fulfilled ÷ (fulfilled + expired)                                                     |
| Demand by equipment              | entries created in the period per item; unfulfilled = expired or still active         |
| Notifications sent               | sum of notification counts — a notification is **not** a rental                       |
| Most requested                   | reservation lines created in the period per equipment                                 |
| New accounts                     | customer accounts created in the period                                               |
| Renting / first-time / returning | customers with reservations in the period; returning = also had one before the period |
| Repeat bookers                   | customers with ≥ 2 reservations in the period                                         |

Duplicate waitlist requests are already prevented (one active entry per customer and
selection); repeat notifications of one entry count as notifications, not as new demand.
Analytics return aggregates only — no names, emails or phone numbers.

## API

All vendor-only, GET, `?preset=&from=&to=&category=`:
`/api/v1/vendor/analytics/overview`, `/financial`, `/rentals`, `/utilization`, `/demand`.
Invalid or excessive ranges → `422`.

## Historical data limitations

- Ledger, status history, allocations, maintenance and waitlist history exist from Phase 4–6
  onward; earlier activity (if any) is not reconstructed.
- Unit service history before a unit was added to RentFlow is unknown.
- Fault categories are free text; maintenance analytics cannot group them reliably.
- Average actual durations need both a checkout and a return record.

## Testing methodology

`backend/tests/analytics.test.js` inserts records with exact timestamps (raw inserts; the
ledger's append-only hooks are not bypassed for updates) and checks: Karachi period
boundaries, previous periods, invalid ranges, zero denominators, every money flow above to the
rupee, partial payments, deposit application and refund, cancellations, late and damage
charges, exclusive status breakdowns, interval merging, clipping, partial returns, overdue
units, maintenance downtime, mid-period acquisition and retirement, scheduled occupancy,
waitlist fulfilment/expiry, new/returning customers, empty periods, and API authorization and
validation. Frontend tests cover rendering, period changes, empty states and charts; the
Playwright suite checks that ledger postings appear exactly once and deposits never enter
charges.
