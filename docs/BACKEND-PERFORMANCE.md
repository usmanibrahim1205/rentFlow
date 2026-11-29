# RentFlow backend performance (Phase 10A)

This investigates Phase 9F's finding: on throttled mobile loads (4× CPU, 150 ms RTT, 1.6 Mbps),
LCP was 4.5–8 s ([FRONTEND-PERFORMANCE.md](FRONTEND-PERFORMANCE.md)).

**Local lab measurements only.** They measure server and database processing on one laptop.
They do **not** measure network latency, browser loading or deployment capacity.

## Methodology

- **Tool:** `node backend/scripts/api-perf.js [--runs 30] [--json]`.
  - It starts its **own** throwaway in-memory MongoDB replica set. It never reads
    `MONGODB_URI` or touches an existing database.
  - It seeds through the real API, then calls each endpoint **in process** (Supertest): no TCP
    and no browser.
  - Per endpoint: one warm-up, then 30 timed runs, reporting the median and p90.
- **Counts:** MongoDB commands per request, from the driver's command monitoring (`hello` and
  `ping` excluded).
- **Query plans:** `explain('executionStats')` for the hot queries.
- **Environment:**
  - Windows 11 (10.0.26300), Intel Core i5-8365U at 1.6 GHz, Node v26.13.0;
  - MongoDB from `mongodb-memory-server` 11.4 (single-node replica set, wiredTiger);
  - 29 Nov 2026.
- **Dataset (synthetic):**
  - 5 categories, 40 equipment items, 160 units;
  - 10 customers and 1 vendor;
  - **200 reservations** (half confirmed, half pending), spread over 30 days.

## Representative response times (before → after the Phase 10A changes)

Same dataset and machine. The two runs were taken minutes apart.

| Endpoint                                   | Median ms before | Median ms after | DB commands before → after | Response bytes |
| ------------------------------------------ | ---------------- | --------------- | -------------------------- | -------------- |
| `GET /auth/csrf` (anonymous)               | 3.2              | 4.1             | 0 → 0                      | 59             |
| `GET /auth/me` (session restoration)       | 6.6              | 8.0             | 2 → 2                      | 450            |
| `GET /notifications/unread-count`          | 10.6             | 10.6            | 3 → 3                      | 12             |
| `GET /users/me/preferences`                | 11.7             | 8.3             | **4 → 2**                  | 192            |
| `GET /catalog/categories`                  | 10.5             | 9.5             | 2 → 2                      | 401            |
| `GET /catalog/equipment` (12 per page)     | 14.4             | 14.8            | 4 → 4                      | 3 612          |
| `GET /catalog/equipment/:slug`             | 8.7              | 8.5             | 2 → 2                      | 379            |
| `POST /catalog/quotes` (5 items)           | 39.2             | 49.6            | 13 → 13                    | 2 496          |
| `GET /customer/reservations`               | 21.5             | 27.2            | 4 → 4                      | 11 634         |
| `GET /customer/reservations/:ref/charges`  | 13.8             | 17.0            | 4 → 4                      | 440            |
| `GET /vendor/dashboard`                    | 78.6             | 77.1            | 37 → 37                    | 1 681          |
| `GET /vendor/reservations` (20 per page)   | 39.7             | 43.7            | 4 → 4                      | 43 906         |
| `GET /vendor/reservations?search=…`        | 41.2             | 38.6            | 4 → 4                      | 43 906         |
| `GET /vendor/reservations/:id`             | 11.1             | 11.3            | 3 → 3                      | 2 113          |
| `GET /vendor/reservations/:id/finance`     | 15.8             | 15.5            | 5 → 5                      | 553            |
| `GET /vendor/calendar` (14 days)           | 14.8             | 14.9            | 5 → 5                      | 1 308          |
| `GET /vendor/equipment`                    | 21.6             | 18.1            | 5 → 5                      | 11 066         |
| `GET /vendor/inventory/summary`            | 11.4             | 11.6            | 6 → 6                      | 165            |
| `GET /vendor/analytics/overview` (30 days) | 83.8             | 52.2            | 43 → 43                    | 26 851         |
| `GET /vendor/analytics/utilization` (90 d) | 39.3             | 38.6            | 9 → 9                      | 19 729         |
| `GET /vendor/automation/status`            | 11.8             | 16.6            | 5 → 5                      | 541            |

**Timing reliability:** medians moved by up to ±30% between the two runs, in both directions, on
endpoints whose code did not change. That is laptop noise. Only the deterministic figures —
command counts and documents examined — are claimed as improvements. A smoke run on the same machine with only 3 equipment items and 4 reservations gave the same
command counts for most endpoints. The exceptions:

- dashboard 34 (vs 37) and analytics overview 41 (vs 43): per-queue and per-status work that
  depends on which statuses exist;
- utilization 8 (vs 9);
- the quote 9 (vs 13): it quoted 3 items instead of 5, so the count scales with quoted items,
  as designed.

Going from 4 to 200 reservations barely changed any count. That is **not** an N+1 pattern: the
counts do not grow with the number of records.

## Query analysis

| Query                                             | Plan before                                 | Plan after               | Keys / docs examined (returned) |
| ------------------------------------------------- | ------------------------------------------- | ------------------------ | ------------------------------- |
| Availability: busy units in a period              | IXSCAN `allocatedUnits_1_startAt_1_endAt_1` | unchanged                | 2 / 1 (1)                       |
| Customer history (latest 10)                      | IXSCAN `customer_1_createdAt_-1`            | unchanged                | 20 / 20 (10)                    |
| Vendor list, default order `{ startAt, _id }`, 20 | **COLLSCAN + in-memory sort** (0 / 200)     | IXSCAN `startAt_1__id_1` | 20 / 20 (20)                    |
| Vendor search (case-insensitive "contains")       | COLLSCAN, stops at the limit                | unchanged (by design)    | 0 / 20 (20)                     |

Index findings:

- Every availability, custody, ledger, maintenance and outbox query observed uses an index (the
  Phase 4–8 indexes).
- The vendor reservation list's default sort had no matching index, so it read and sorted
  **every** reservation for each page. This grows linearly with history.
- Escaped-regex search cannot use an index. It is bounded by the 100-character search limit and
  pagination. A text index would change the matching semantics, so it was left for a later
  decision.

## Sequential request findings

The frontend's critical path on a protected page is:

1. **HTML, then the JS bundle** (≈135–150 kB of JS transferred, Phase 9F) — the main cost under
   1.6 Mbps and 4× CPU.
2. **`GET /auth/me`** for session restoration. It cannot be skipped without weakening
   authentication: the cookie is HttpOnly by design. Server cost: about 7 ms and 2 indexed
   reads.
3. **The page's data request(s)**, server cost 10–80 ms.
4. **`GET /auth/csrf`**, lazily and only before the first state-changing request (≈3 ms, no
   database access). It is not on the read path.
5. **`GET /notifications/unread-count`**, polled by the header bell. It runs in parallel and
   does not block content.

Server and database processing account for **well under 0.1 s** of the 4.5–8 s throttled LCP.
The dominant costs are:

- **network:** 150 ms RTT on each of the ≥2 sequential round trips after the bundle, plus slow
  transfer;
- **browser:** JavaScript download, parse and execution under 4× CPU.

Making the backend faster cannot materially reduce that LCP. Possible levers are server-side
rendering, inlining session state, a CDN, HTTP/2 or 3, and compression. All of these are
architecture or infrastructure decisions (Phase 10D).

## Optimisations implemented

1. **PERF-10A-01: duplicate authentication removed.**
   - `/users/*` is served by two routers that each ran `authenticate`, so the session was
     resolved twice.
   - `authenticate` now returns at once when this request was already authenticated
     (`req.user` and `req.auth.sessionId` are only ever set by `authenticate`).
   - Result: `/users/me/preferences` uses 4 → **2** database commands.
   - Authentication semantics are unchanged: the first pass still verifies the JWT, the session
     and the active user.
2. **PERF-10A-02: index `{ startAt: 1, _id: 1 }` on reservations.**
   - It matches the vendor list's default order.
   - Result: documents examined for a 20-row page fell from **200 (all) → 20**, and the
     in-memory sort is gone.

Nothing was cached. Availability, custody and financial data are always read live.

## Remaining bottlenecks and deployment-dependent limitations

- **Dashboard and analytics overview:** about 37 and 43 database commands per request (constant
  per request, not per record), at 50–80 ms locally. They could be consolidated into fewer
  aggregation pipelines if production latency to the database is high. That latency is
  deployment-dependent (Phase 10D).
- **Vendor list payload:** 2.2 kB per row (44 kB for 20). Adequate locally. On slow links a
  slimmer list projection could be considered — an API contract change, so deferred.
- **Database round trips:** a remote database (e.g. Atlas) adds network latency to every
  command, multiplied by these counts. That has to be measured where it is deployed.
- **Process-local limits:** the rate limiter is per process (see SECURITY-AUDIT CFG-10A-03).
- **No load or capacity testing was done.** These numbers are not a capacity figure.
