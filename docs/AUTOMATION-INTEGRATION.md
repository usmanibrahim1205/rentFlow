# Automation integration (Phase 10B)

How RentFlow's automation actually works end to end, who owns each responsibility, and what was
verified in Phase 10B — with the **real n8n engine (2.49.6)**, the **real provider adapters**
and a **local provider simulator**. No real email or WhatsApp message was sent; "accepted"
below always means _accepted by the local simulator_. Scenario-level evidence:
[AUTOMATION-TEST-EVIDENCE.md](AUTOMATION-TEST-EVIDENCE.md). Provider readiness:
[PROVIDER-READINESS.md](PROVIDER-READINESS.md). Design background: [AUTOMATION.md](AUTOMATION.md).

## Architecture and ownership

```
business operation (Express transaction) ──► BusinessEvent (same transaction)
                                                  │  worker claims (lease 60 s)
                                                  ▼
                                   planEvent: in-app Notification + NotificationJob (outbox)
                                                  │  unique jobKey = event:channel:recipient
          ┌───────────────────────────────────────┴───────────────────────────────┐
  DELIVERY_OWNER=express                                                  DELIVERY_OWNER=n8n
  Express worker claims job (lease 120 s,                       n8n workflow → POST /integrations/n8n/jobs/claim
  random claim token) → eligibility + consent                    (RentFlow re-checks eligibility + consent,
  re-check → Resend / WAHA adapter → finalize                     renders content, hands over recipient)
                                                                  → n8n HTTP node → provider → POST …/jobs/:id/result
          └───────────────────────────────────────┬───────────────────────────────┘
                                                  ▼
                         NotificationJob: delivered | retry | failed | uncertain | suppressed
                                                  ▼
                         Vendor → Automation: status, jobs, attempts, retry (with acknowledgement)
```

| Responsibility                                         | Owner                                                                 | Durable state                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------- | ----------------------------------------------------------- |
| Business rules (bookings, custody, money, maintenance) | Express + MongoDB                                                     | reservations, units, ledger …                               |
| Event creation                                         | the business transaction itself (`recordEvent(session, …)`)           | `businessevents` — committed or rolled back with the change |
| Planning (who, which channel, which template)          | Express `planEvent`                                                   | `notifications`, `notificationjobs` (unique keys)           |
| Reminder eligibility and scheduling                    | Express `runReminders` (deterministic dedupe keys)                    | events with `dedupeKey`                                     |
| Waitlist evaluation                                    | Express `evaluateWaitlist` (authoritative availability engine)        | `waitlistentries`                                           |
| Claiming / leases / recovery                           | Express (`claimJob`, `recoverExpiredJobs`)                            | job `status`, `leaseUntil`, `claimToken`                    |
| Calling the provider                                   | Express adapters **or** n8n HTTP nodes (never both: `DELIVERY_OWNER`) | `attempts[]`                                                |
| Recording outcomes                                     | Express `finalizeJob` (conditional on the claim token)                | job status, `lastError`, `providerMessageId`                |
| Manual retry                                           | vendor via API, audited (`manualRetries[]`)                           | job                                                         |
| Scheduling n8n runs                                    | n8n schedule / manual triggers                                        | n8n's own execution history only                            |

**n8n never mutates business records.** Its only API is `/api/v1/integrations/n8n`: claim its
own jobs, report results bound to the claim token, and _ask_ RentFlow to run reminders,
waitlist evaluation and lease recovery — all decided by RentFlow. It cannot create jobs, choose
recipients or content, or touch reservations, custody, maintenance or money (verified: the
endpoint inventory, N10 wrong-token run, `n8n.test.js`).

**No competing delivery paths:** with `DELIVERY_OWNER=n8n` the Express worker plans and recovers
but never delivers external jobs; with `express` the n8n claim endpoint returns only
`owner: n8n` jobs (none). Switching owner adopts waiting jobs on start-up.

## Event catalogue (implemented)

| Event                                                                                      | Customer template (email / WhatsApp / in-app)                                   | Vendor (in-app only)            |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- | ------------------------------- |
| `reservation.created`                                                                      | `reservation_received`                                                          | `vendor_new_reservation`        |
| `reservation.confirmed` / `.rejected` / `.cancelled` / `.expired`                          | `reservation_confirmed` / `_rejected` / `_cancelled` / `hold_expired`           | —                               |
| `reservation.affected`                                                                     | —                                                                               | `vendor_affected_reservation`   |
| `rental.ready` / `.checked_out` / `.extended`                                              | `ready_for_pickup` / `checkout_confirmation` / `extension_confirmation`         | —                               |
| `rental.overdue`                                                                           | `overdue_reminder`                                                              | `vendor_overdue`                |
| `rental.unit_returned` / `.returned`                                                       | `return_acknowledgement`                                                        | —                               |
| `rental.completed`                                                                         | `rental_completed`                                                              | —                               |
| `rental.missed_pickup`                                                                     | —                                                                               | `vendor_missed_pickup`          |
| `payment.recorded`, `charges.approved`, `deposit.settled`, `inspection.*`, `maintenance.*` | per the planner routes (in-app / external as configured)                        | per routes                      |
| `reminder.pickup` / `.return` / `.overdue` / `.settlement`                                 | `pickup_reminder` / `return_reminder` / `overdue_reminder` / `payment_reminder` | settlement / preparation alerts |
| `waitlist.available`                                                                       | `waitlist_available`                                                            | —                               |
| `support.*`                                                                                | support templates                                                               | vendor support alert            |

Verified through genuine operations in `lifecycleNotifications.test.js` (request, confirm,
reject, cancel, hold expiry, ready, checkout, overdue, overdue extension, return, completion,
affected reservation) and an atomic-rollback case (a checkout refused inside its transaction
leaves no event and no job).

## n8n configuration (as verified)

- n8n **2.49.6** (the previously verified, pinned version; not upgraded). Docker is not
  installed on this machine, so n8n ran from npm in a folder **outside** the repository
  (`npm install n8n@2.49.6 --ignore-scripts`, then `npm rebuild sqlite3`) with an
  **isolated user folder** created for the run and deleted afterwards.
- The four committed workflows were imported unchanged (`n8n import:workflow`) and run with the
  n8n CLI (`n8n execute --id`) — the n8n execution engine, Code nodes and HTTP Request nodes.
- Environment: `RENTFLOW_API_URL`, `RENTFLOW_SERVICE_TOKEN` (random per run),
  `RESEND_API_URL` and `WAHA_BASE_URL` pointing at the simulator, dummy provider keys,
  `RENTFLOW_DELIVERY_ENVIRONMENT=mock`, `NODE_FUNCTION_ALLOW_BUILTIN=crypto`,
  `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`, `GENERIC_TIMEZONE=Asia/Karachi`.
- Driver: `integrations/n8n/local-verify/phase10b-n8n.mjs` (re-runnable; every port 127.0.0.1).
- Credentials are read from environment variables by the workflows (no n8n credential objects
  are stored); the service token never appears in a workflow file.

## Provider adapters

`backend/src/modules/automation/providers.js` — capture (development), disabled, **Resend**
(HTTP, idempotency key per job, 15 s timeout), **WAHA** (HTTP, no idempotency). Each `send`
returns `delivered | retryable | permanent | uncertain` plus the environment it really used
(`captured`, `mock`, `live`); a non-official base URL is always `mock`. Contract details and
classification table: [PROVIDER-READINESS.md](PROVIDER-READINESS.md).

## Internal authentication

`Authorization: Bearer <N8N_SERVICE_TOKEN>` (constant-time compare) **and**
`X-RentFlow-Signature = hex(HMAC-SHA256(token, "<timestamp>.<raw body>"))` with
`X-RentFlow-Timestamp` within ±5 minutes. Results are bound to the single-use claim token;
a repeated result answers `duplicate: true` and changes nothing; a stale token answers
`409 STALE_CLAIM`. Re-verified: 401 for missing/bearer-only/browser-session calls on every
integration endpoint (`securityApiMatrix.test.js`), a real n8n run with a wrong token claimed
nothing and sent nothing (N10), duplicate callback (N6).

## Retry policy

| Parameter                      | Value                                                                                                                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Max automatic attempts         | 6 per job (`maxAttempts`); a vendor retry grants 3 more                                                                                                                   |
| Backoff                        | 30 s × 2^(n−1), ±10 % jitter, capped at 1 h                                                                                                                               |
| Retry-After                    | honoured: next attempt ≥ provider `Retry-After`, still capped at 1 h (**Phase 10B**)                                                                                      |
| Retryable                      | email: 429, 5xx, timeout, connection loss, 409 concurrent key; WhatsApp: 429, connection refused                                                                          |
| Permanent (no automatic retry) | 400, 401, 403, 404, 422, WAHA 463/475, invalid phone, channel disabled                                                                                                    |
| Uncertain (never automatic)    | WhatsApp timeout / dropped connection / 5xx; email 2xx without id or non-JSON; email `409 invalid_idempotent_request` (**Phase 10B**); email after the 23 h dedupe window |
| Manual retry                   | failed: any vendor; uncertain: only with `confirmPossibleDuplicate: true`, recorded with who/when/acknowledgement; repeated requests while queued → `409 NOT_RETRYABLE`   |
| Restart                        | scheduled retries live in MongoDB (`nextAttemptAt`); any worker process picks them up                                                                                     |

## Lease recovery

Jobs are claimed atomically (`findOneAndUpdate`) with a lease (Express 120 s; n8n claims get
the same) and a random claim token. `recoverExpiredJobs` (worker cycle, or n8n workflow 04)
turns an expired claim into: `retry` if the provider was certainly not called, or if the
channel is email inside its idempotency window; otherwise `uncertain`. Verified with **real
process termination** (`automationRecovery.test.js`: crash after claim, crash after provider
acceptance) and with a real n8n recovery run (N9).

## Idempotency

| Layer                | Mechanism                                                                      |
| -------------------- | ------------------------------------------------------------------------------ |
| Events               | created in the business transaction; scheduler events have unique `dedupeKey`s |
| Jobs                 | unique `jobKey` (event, channel, recipient)                                    |
| Claims               | atomic claim + lease + claim token; results conditional on the token           |
| Email provider       | one `Idempotency-Key` per job reused on every attempt (Resend: 24 h)           |
| WhatsApp provider    | none available → ambiguous outcomes are uncertain, not retried                 |
| Reservations / money | Idempotency-Key headers and deterministic ledger keys (unchanged)              |

## Uncertain delivery

An outcome is _uncertain_ when the message may have reached the recipient and resending could
duplicate it. Uncertain jobs are never resent automatically, are counted on the Automation
status ("Uncertain"), listed under _Needs attention_, explained in the row ("The provider may
already have delivered this…"), and can only be resent through the confirmation dialog
("I understand this may send a duplicate message"); the decision is stored on the job.
Screenshots: `design-review/screenshots/phase-10b/05`, `06`, `08` (local, git-ignored).

## Reminder processing

RentFlow evaluates reminders (Express worker every minute, or n8n workflow 02 calling
`/reminders/run`). Deterministic keys include the moment (`pickup:<id>:<startAt>`), so repeated
or concurrent runs and restarts never duplicate; reminders older than `maxDelayMinutes` (180)
are skipped as stale; delivery re-checks eligibility (cancelled, changed time, completed,
settled balance, already picked up). Reminders only create events — never charges,
cancellations or status changes (`waitlistReminders10b.test.js`). Times are absolute UTC
instants; texts are rendered in Asia/Karachi ("… PKT").

## Waitlist processing

Triggered by availability events (cancellation, rejection, expiry, return + inspection,
maintenance completion, reassignment) and a periodic safety net (or n8n workflow 03). Uses the
authoritative availability engine with stricter eligibility (no units awaiting inspection, in
overdue custody, or under an unresolved flag); whole selection only (multi-item and packages);
creation-order fairness with cooldown and a cap of 3 notices; a notice creates **no reservation
and no hold**; a matching booking fulfils the entry.

## Security boundaries

- Service endpoints: token + signature + timestamp; claim-token binding; no browser access.
- n8n receives only what delivery needs: recipient address (only for consented channels),
  rendered subject/text/html, template name, idempotency key — no staff notes, asset codes,
  evidence or other customers' data (`providerIntegration.test.js` privacy check).
- Provider status endpoints show states and details but never keys (tested).
- Logs: request lines (method, path, status) and worker summaries; never message bodies, keys,
  tokens or evidence. The simulator records hashes and field names, not content.

## Integration results (summary)

| Area                                                                    | Result                                            |
| ----------------------------------------------------------------------- | ------------------------------------------------- |
| Express worker + real adapters vs simulator                             | 20 scenarios pass (`providerIntegration.test.js`) |
| Independent worker processes, crashes, stale claims, manual-retry races | 6 scenarios pass (`automationRecovery.test.js`)   |
| Real n8n 2.49.6: import 4 workflows + 11 scenarios                      | 16 / 16 checks pass (`phase10b-n8n.mjs`)          |
| Lifecycle notifications via genuine operations                          | 5 tests pass                                      |
| Waitlist / reminder gaps                                                | 5 tests pass                                      |
| Vendor Automation screen with genuine job states                        | 8 screenshots (simulated provider, labelled)      |

### Defects found and fixed in Phase 10B (automation)

| ID          | Severity | Defect                                                                                                                                                                     | Fix                                                                                                  |
| ----------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| AUTO-10B-01 | Medium   | Provider `Retry-After` ignored: retried after ~30 s when asked to wait 600 s; bounded attempts could be exhausted during a rate-limit window                               | adapters return `retryAfterMs`; worker waits `max(backoff, Retry-After)` (≤ 1 h); n8n reports it too |
| AUTO-10B-02 | Medium   | Resend `409 invalid_idempotent_request` (key already processed) marked **failed** — invites a duplicate manual resend                                                      | classified **uncertain** (adapter + n8n)                                                             |
| AUTO-10B-03 | Low      | "Ready for pickup" suppressed whenever the booked start had passed — late preparation meant no notice                                                                      | the "time has passed" rule now applies to pickup _reminders_ only                                    |
| AUTO-10B-04 | Low      | Templates: request acknowledgement implied an indefinite hold; overdue-extension message omitted late fees; return message promised to settle a deposit that may not exist | hold expiry stated; late fees listed separately; "any deposit"                                       |
| AUTO-10B-05 | Low      | A Resend/WAHA adapter pointed at a stand-in endpoint showed "Configured (not verified)"                                                                                    | new provider state "Simulated endpoint — nothing reaches a real provider"                            |

Also: the adapters now send an explicit `User-Agent` (Resend refuses requests without one;
Node's default was present, so this is hardening, not a defect).

## Known limitations

- **Simulated providers only.** Live Resend and WAHA delivery are not verified (no account,
  domain or authorisation). Provider acceptance never proves that a person received a message.
- WAHA could not be run (no Docker); its contract was verified against the simulator only.
- n8n ran via the npm CLI on Windows, not the Docker image in `docker-compose.yml`. The N5
  observation (one of two concurrent `n8n execute` processes exited with code 1, every job still
  delivered once) was **explained in Phase 10D** (§ below).
- Single machine, single-node MongoDB replica set; no network partitions.
- The `express-rate-limit` stores remain per process (CFG-10A-03).

## Phase 10D: the concurrent n8n process failure explained

`integrations/n8n/local-verify/concurrency-probe.mjs` isolates n8n 2.49.6 from RentFlow (a
Manual Trigger → No Op workflow, temporary user folders, no network) and captures every exit
code and the full output. Two independent runs of six rounds each (30 Nov 2026, Windows 11,
Node 26.13.0):

| Variant                                                   | Run 1 failures | Run 2 failures |
| --------------------------------------------------------- | -------------- | -------------- |
| A. sequential executions                                  | 0 / 6          | 0 / 6          |
| B. two at once, one shared user folder (the N5 situation) | 6 / 12         | 6 / 12         |
| C. two at once, separate user folders (separate SQLite)   | 6 / 12         | 6 / 12         |
| D. as B, each process with its own task-broker port       | not run        | **0 / 12**     |

In every failing pair exactly one process failed, always with "n8n Task Broker's port 5679
is already in use. Do you have another instance of n8n running already?".

**Root cause:** every `n8n execute` CLI process starts its own task broker on the fixed port
5679 (`N8N_RUNNERS_BROKER_PORT`); a second simultaneous CLI process cannot bind it. It is not
SQLite contention (variant C fails the same way) and not RentFlow (no RentFlow process is
involved; in N5 every job was still delivered exactly once).

**Deployment relevance:** none for the prepared topology. In production n8n runs as **one**
long-lived `n8n start` process whose Schedule triggers execute inside it; the CLI `execute`
command is used only by the local verification harness. If the harness ever needs parallel
CLI runs, give each process its own `N8N_RUNNERS_BROKER_PORT` (variant D).

**Phase 10D re-run of the real n8n harness** (`phase10b-n8n.mjs`, n8n 2.49.6, Phase 10D code):
the four workflows imported (exit 0) and **N1–N11 all pass**. N5's two CLI processes again
exited `[1, 0]` — the task-broker port conflict above — with every job delivered exactly once.
