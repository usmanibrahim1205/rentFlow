# Automation, notifications and the smart waitlist (Phase 6)

Express + MongoDB remain the only authority. Every decision — which events notify whom,
consent, content, scheduling, deduplication, waitlist eligibility — is made in
`backend/src/modules/automation/`. Providers (capture, Resend, WAHA) and n8n only carry out
deliveries that RentFlow already decided on. There is no other database or queue.

## Architecture

```
business transaction ──► BusinessEvent (same transaction)
                                │  event processor (lease-claimed)
                                ▼
                 planEvent: in-app Notification(s) + NotificationJob(s) (outbox)
                                │  delivery owner: Express worker  ─or─  n8n
                                ▼
           eligibility re-check → consent re-check → provider → result recorded
```

- **Events** (`BusinessEvent`) are written with `recordEvent(session, …)` inside the same
  MongoDB transaction as the change. If the transaction aborts, the event never existed;
  if it commits, the event cannot be lost — even when every provider is down.
- **Planning** turns an event into in-app notifications (customer and/or every active
  vendor) and outbox jobs for email/WhatsApp. Unique keys (`Notification: recipient +
dedupeKey`, `NotificationJob.jobKey = event + channel + recipient`) make planning
  idempotent: re-processing an event after a crash creates nothing new.
- **Delivery** happens later and separately. A failed delivery never affects the business
  operation, which committed long before.
- The worker (`runner.js`) runs inside the API process every `AUTOMATION_WORKER_SECONDS`
  (default 5). Several API processes can run it at once.
- Nothing is generated for Phase 1–5 history: events exist only for operations performed
  after Phase 6, and reminders ignore moments older than the stale limit.

## Event catalogue

| Event                                                   | Raised by                         | Notifies                                              |
| ------------------------------------------------------- | --------------------------------- | ----------------------------------------------------- |
| `reservation.created`                                   | customer submits                  | customer (acknowledgement), vendors (new request)     |
| `reservation.confirmed` / `rejected` / `cancelled`      | vendor / customer                 | customer                                              |
| `reservation.expired`                                   | hold expiry sweep                 | customer                                              |
| `reservation.affected`                                  | unit put on maintenance hold      | vendors                                               |
| `reservation.reassigned`                                | unit replaced                     | — (waitlist trigger)                                  |
| `rental.preparing`                                      | preparation started               | — (audit)                                             |
| `rental.ready`                                          | ready for pickup                  | customer                                              |
| `rental.checked_out`                                    | checkout                          | customer                                              |
| `rental.extended`                                       | extension                         | customer                                              |
| `rental.overdue`                                        | overdue sweep                     | customer, vendors                                     |
| `rental.missed_pickup`                                  | reminder scheduler                | vendors (+ attention flag)                            |
| `rental.unit_returned` / `rental.returned`              | partial / full return             | customer                                              |
| `rental.completed`                                      | completion                        | customer                                              |
| `inspection.passed` / `inspection.failed`               | inspection                        | — / vendors (waitlist trigger on pass)                |
| `maintenance.opened` / `maintenance.completed`          | maintenance                       | vendors / — (waitlist trigger)                        |
| `payment.recorded`                                      | checkout payment, ledger payment  | customer                                              |
| `charges.approved`                                      | damage / missing-accessory charge | customer                                              |
| `deposit.settled`                                       | deposit fully refunded/deducted   | customer                                              |
| `reminder.pickup` / `return` / `overdue` / `settlement` | scheduler                         | customer (pickup also alerts vendors if not prepared) |
| `reminder.vendor_settlement`                            | scheduler                         | vendors                                               |
| `waitlist.available`                                    | waitlist evaluation               | customer                                              |
| `automation.delivery_failures`                          | daily health check                | vendors                                               |

Each event stores: id, type, related ids (reservation, customer, entity), time, actor,
a minimal payload (reference, amounts, counts, equipment ids — no names, emails or phone
numbers), and processing state (`pending → processing → processed | failed`, attempts,
lease, last error).

## Outbox processing and delivery guarantees

`NotificationJob` states: `pending`, `processing`, `retry`, `delivered`, `failed`,
`suppressed`, and `uncertain` (an explicit extra state, see below).

- **Claiming** is one atomic `findOneAndUpdate` (`pending|retry`, due, owned by me →
  `processing` with a 2-minute lease, a fresh random `claimToken`, and a new attempt
  record). Two workers can never hold the same job.
- **Results** are written conditionally on the claim token. A worker whose lease expired
  and was taken over cannot overwrite the newer result.
- **Crash recovery**: an expired lease is recovered by the next worker cycle. If the
  provider was certainly not called (`providerCalledAt` unset) or the channel deduplicates
  (email via Resend's `Idempotency-Key`) **and the key is still inside Resend's
  deduplication window**, the job is retried. Otherwise (WhatsApp — WAHA has no
  idempotency — or an email whose window has closed) it becomes **`uncertain`**: it may
  have been sent, so it is never resent automatically; a vendor decides in Automation.
- **Resend idempotency window** (Phase 7 follow-up): Resend's documentation states
  "Idempotency keys are kept in the system for 24 hours" (resend.com/docs, idempotency keys;
  also the Send Email API reference, checked 2026-11-25). RentFlow records
  `idempotencyWindowStartedAt` the first time a provider call is made with the job's key
  (by the Express worker, or when a job is handed to n8n) and only resends an email
  automatically while it is younger than 24 h minus a 1-hour safety margin. After that the
  worker and the n8n claim endpoint mark it `uncertain` with
  `IDEMPOTENCY_WINDOW_EXPIRED` **without calling the provider**.
- **Retries**: retryable failures back off exponentially — 30 s, 60 s, 2 min, 4 min …,
  capped at 1 h, ±10 % jitter — for at most 6 attempts, then `failed`. Permanent failures
  (bad address, rejected credentials, WhatsApp restrictions 463/475) fail immediately.
  Vendors can retry `failed`/`uncertain` jobs (3 more attempts). Retrying an
  **uncertain** job requires explicit confirmation (`{ "confirmPossibleDuplicate": true }`,
  otherwise `409 CONFIRMATION_REQUIRED`): the UI explains that the original message may
  already have reached the recipient. Every manual retry is recorded in `manualRetries`
  (vendor, time, previous status, decision, acknowledgement). If the deduplication window
  has closed, a manual retry starts a new window.
- **Delivery labels** (Phase 7 follow-up): the _mechanism_ (`express` worker or `n8n`)
  is recorded separately from the _environment_ of the provider endpoint: `captured`
  (recorded locally), `mock` (a local stand-in), `live` (the real provider) or
  `unverified`. Express adapters know their endpoint (Resend is `live` only at
  `https://api.resend.com`). n8n reports `RENTFLOW_DELIVERY_ENVIRONMENT` and the host it
  called; RentFlow accepts `live` only when declared **and**, for email, the host is
  `api.resend.com` — n8n having run never implies live delivery. Vendors see one label:
  Captured / Mock provider / Live provider / Provider not verified / Uncertain outcome.
  Phase 6 records labelled `mode: live` by n8n are shown as "not verified".
- **Eligibility is re-checked at delivery**: e.g. a pickup reminder after checkout or
  cancellation, a return reminder after an extension or full return, a waitlist message
  after the customer already booked → `suppressed` with the reason.
- **Consent is re-checked at delivery**: withdrawn WhatsApp consent or switched-off email
  preferences suppress already-planned jobs.
- **What is not promised**: no external provider offers exactly-once delivery. RentFlow
  guarantees at-most-one _job_ per event/channel/recipient and records every attempt; email
  is effectively deduplicated by the Resend idempotency key within 24 hours; WhatsApp is
  at-most-once (ambiguous outcomes go to review instead of being repeated).
- **Logs** hold masked addresses only (`c•••@example.com`, `+92•••••••567`). Recipients'
  addresses are looked up at delivery time and never stored on jobs or events.

## In-app notifications

`GET /api/v1/notifications?unread=&page=`, `GET /notifications/unread-count`,
`POST /notifications/:id/read`, `POST /notifications/read-all`. Every query is scoped to the
signed-in user; someone else's notification is a 404. Links are relative app paths only.
Vendor alerts are created once per active vendor account. The bell polls the unread count
every 30 s (and on navigation) while the tab is visible — no WebSockets.

## Preferences and consent

`GET/PUT /api/v1/users/me/preferences` (strict schema; own account only).

- Essential reservation/account information always appears in-app.
- Email: reservation updates and reminders can be switched off separately.
- WhatsApp: **off for everyone by default**. Opting in requires a valid mobile number and
  is time-stamped; removing the number withdraws consent. Nobody receives WhatsApp
  messages without both.
- Phone format: stored as E.164. Accepted input: `03001234567`, `923001234567`,
  `00923001234567`, `+923001234567` (Pakistani mobiles must be `+92 3…`), or any other
  `+<country><number>` of 8–15 digits. Spaces, dashes, dots and brackets are ignored.
- No promotional messages exist in the system.

## Templates

`templates.js` — customer: reservation acknowledgement, confirmation, rejection,
cancellation, hold expiry, pickup reminder, ready for pickup, checkout confirmation, return
reminder, extension confirmation, overdue reminder, return acknowledgement, additional
charges, payment received, outstanding balance reminder, deposit settlement, rental
completion, waitlist availability. Vendor: new request, preparation due, missed pickup,
overdue, failed inspection, maintenance, affected reservation, settlement due, delivery
failures.

Templates use the reservation reference, Karachi times (`… PKT`), equipment **names**,
amounts and links built from `APP_BASE_URL`. They never contain asset codes, internal notes,
inspection evidence or other customers' data. Every variable is HTML-escaped in emails;
plain-text and WhatsApp bodies are generated alongside.

## Reminder scheduling

Settings (MongoDB, `GET/PUT /vendor/automation/settings`, versioned):

| Setting                         | Default                                                  |
| ------------------------------- | -------------------------------------------------------- |
| Pickup reminder                 | 24 h before pickup                                       |
| Return reminder                 | 24 h before return                                       |
| Overdue                         | at detection (`rental.overdue`), then at most every 24 h |
| Missed pickup alert             | 60 min after the booked start                            |
| Outstanding settlement reminder | at most every 24 h                                       |
| Stale limit                     | 180 min                                                  |

- All scheduling is UTC; customers see Asia/Karachi times.
- Reminders are derived, not pre-stored: each run records `reminder.*` events with
  deterministic keys that include the moment they refer to (`pickup:<id>:<startAt>`,
  `overdue:<id>:<endAt>:<n>`). Restarts and concurrent workers cannot duplicate them;
  an extension changes `endAt`, so the return reminder is re-planned automatically.
- A reminder whose moment passed more than the stale limit ago is skipped, so downtime
  never produces a backlog.
- **Booked or confirmed inside a reminder window**: no extra reminder — the confirmation
  (or checkout/extension) message already contains the time.
- **Missed pickup**: the reservation gets a `missed_pickup` "needs attention" flag and
  vendors are alerted. Nothing is cancelled and no fee is charged. The flag clears on
  checkout or cancellation.

## Smart waitlist

`POST/GET /api/v1/customer/waitlist`, `GET /customer/waitlist/:id`,
`POST /customer/waitlist/:id/cancel` (own entries only). Vendors: `GET
/vendor/automation/waitlist`, `POST /vendor/automation/waitlist/evaluate`.

- **Joining** validates the period and the equipment/package references with the Phase 4
  rules, expands packages, and refuses selections that are fully available
  (`ALREADY_AVAILABLE`) or identical to an active entry (`WAITLIST_DUPLICATE`). Entries hold
  no units and take no payment.
- **Evaluation** runs after events that can free capacity (cancellation, rejection, hold
  expiry, replacement, passed inspection, completed maintenance) and every 5 minutes as a
  safety net. It checks the _complete_ selection for the whole requested period with the
  authoritative **date-specific** availability engine (turnaround buffer included) — the
  same answer a booking would get, so a unit currently out on an on-time rental **is**
  eligible for a later period (revised in Phase 7; Phase 6 counted only units on the shelf).
  Stricter than booking, it never counts: units **awaiting inspection** (not known to be fit),
  units in **overdue custody**, and units involved in an **unresolved attention flag**
  (late-return risk, maintenance conflict, …). Maintenance and retired units never count.
  Units found for an earlier entry are "virtually claimed", so one freed unit notifies one
  customer, not everyone.
- **Order and starvation**: (1) entries notified within the cooldown keep their claim;
  (2) then never-notified entries, oldest first; (3) then entries whose cooldown passed
  without a booking, fewest notices first. An entry that ignored its notice therefore stops
  blocking newer entries once its cooldown ends, and entries that used all 3 notices claim
  nothing. No automatic holds are created.
- **Notifying** is a conditional update + `waitlist.available` event in one transaction, so
  concurrent evaluations notify an entry once. Re-notification only after the cooldown
  (default 12 h), at most 3 times. The message states that availability is not guaranteed
  until a reservation is submitted.
- **Expiry**: entries whose requested start passed become `expired`.
- **Fulfilment**: inside the reservation-creation transaction, the customer's active
  entries for the same period whose demand the reservation covers become `fulfilled`.
- **Restoring**: the customer's selection is put back into the rental cart; prices and
  availability are re-quoted, and submission goes through the normal Phase 4 allocation.

## n8n workflow setup

Files: `integrations/n8n/` — `docker-compose.yml` (n8n `2.49.6`, optional WAHA, both bound
to 127.0.0.1), `.env.example`, `workflows/*.json` (generated by `build-workflows.mjs`).

1. Set `N8N_SERVICE_TOKEN` (≥ 32 random chars) and `DELIVERY_OWNER=n8n` in `backend/.env`.
2. `cp integrations/n8n/.env.example integrations/n8n/.env`; set the same token as
   `RENTFLOW_SERVICE_TOKEN`, plus `N8N_ENCRYPTION_KEY` and provider settings.
3. `docker compose -f integrations/n8n/docker-compose.yml up -d`, open
   http://127.0.0.1:5678, import the four workflows, review, then activate them.

Workflows: (1) lifecycle notification delivery, (2) scheduled reminders, (3) waitlist
availability, (4) delivery recovery and failure reporting. Each has a schedule trigger and a
"Run now" manual trigger. `RESEND_API_URL` (default `https://api.resend.com`) can point the
email node at a mock for local testing.

### Without Docker (npm)

n8n 2.49.6 requires Node ≥ 24. On Windows with Node 26, `npm install n8n@2.49.6` fails while
building the optional Kafka module (`@confluentinc/kafka-javascript` has no prebuilt binary
and needs C++ build tools). Workaround, outside the project folder:

```powershell
npm install n8n@2.49.6 --ignore-scripts
```

```powershell
npm rebuild sqlite3
```

The Kafka node is then unavailable; RentFlow's workflows do not use it.

### Phase 10B verification (2026-11-29)

n8n 2.49.6 was re-verified with the real engine against the RentFlow API and a local provider
**simulator** (`integrations/n8n/local-verify/phase10b-n8n.mjs`): 4 imports and 11 scenarios
(acceptance, temporary/permanent failure, Retry-After, uncertain, concurrent executions,
duplicate callback, reminders, waitlist, lease recovery, wrong token, restart) — 16/16 checks
passed. Phase 10B also changed delivery behaviour: provider `Retry-After` is honoured (capped at
1 h), Resend `409 invalid_idempotent_request` is _uncertain_ (not failed), "ready for pickup" is
no longer suppressed when preparation finishes after the booked start, and a stand-in provider
endpoint is shown as "Simulated endpoint". Details: [AUTOMATION-INTEGRATION.md](AUTOMATION-INTEGRATION.md),
[AUTOMATION-TEST-EVIDENCE.md](AUTOMATION-TEST-EVIDENCE.md), [PROVIDER-READINESS.md](PROVIDER-READINESS.md).

### Local verification run (performed 2026-11-25)

`integrations/n8n/local-verify/harness.mjs` starts the real API on an in-memory MongoDB with
`DELIVERY_OWNER=n8n`, a **mock** Resend/WAHA server on 127.0.0.1, and seed data for all four
workflows. With n8n 2.49.6 (npm install as above) the four workflows were imported with
`n8n import:workflow` and executed with `n8n execute --id …`. Results:

- all four executions reported "Execution was successful";
- 16 jobs planned by RentFlow (email + WhatsApp: acknowledgements, confirmations,
  rejection, waitlist availability, pickup reminder) were claimed by n8n, sent through n8n's
  HTTP Request nodes to the mock, and reported back — each delivered exactly once
  (16 provider calls, 0 duplicates), with provider message ids recorded;
- every email request carried its `Idempotency-Key` and Authorization header; WhatsApp
  requests used `chatId` `923001234567@c.us` and the `X-Api-Key` header;
- the Express worker delivered nothing itself (ownership respected);
- a seeded abandoned n8n claim was recovered and delivered once (`abandoned → delivered`);
  a seeded failed job stayed failed (no automatic resend);
- a run with nothing left to claim succeeded without provider calls.

Because results come from n8n, jobs record `mode: live` even though the provider here was a
mock. **No real email or WhatsApp message was sent**; live Resend/WAHA delivery remains
unverified.

**Ownership**: with `DELIVERY_OWNER=express` the built-in worker delivers; with `n8n`, jobs
are created for n8n and the Express worker never sends them. On start-up the API adopts
waiting jobs for the configured owner, so switching back to Express recovers everything n8n
left pending. If n8n stops, jobs simply wait; expired n8n claims are recovered.

**Integration API** (`/api/v1/integrations/n8n`, disabled unless `N8N_SERVICE_TOKEN` is set):
`GET /health`, `POST /jobs/claim`, `POST /jobs/:id/result`, `POST /reminders/run`,
`POST /waitlist/evaluate`, `POST /jobs/recover`. Every request needs
`Authorization: Bearer <token>`, `X-RentFlow-Timestamp` (±5 min) and
`X-RentFlow-Signature = hex(HMAC-SHA256(token, "<timestamp>.<raw body>"))`. Results are
bound to the claim token; a repeated result returns `duplicate: true` and changes nothing.
n8n cannot choose recipients, write content, send arbitrary messages, or touch
reservations or money. These endpoints are not browser endpoints (no cookies/CSRF) and
answer 404 for anything else.

## Resend configuration (live email)

Prerequisites (not done by RentFlow): a Resend account, a verified sending domain (DNS
records), and an API key. Then in `backend/.env`:

```
EMAIL_PROVIDER=resend
RESEND_API_KEY=re_…            # never commit
EMAIL_FROM=RentFlow <notifications@your-verified-domain>
APP_BASE_URL=https://your-app-url
```

The adapter calls `POST https://api.resend.com/emails` with HTML + text and an
`Idempotency-Key`; 429/5xx/timeouts are retried, 4xx are permanent. **Live delivery has not
been verified** — it was tested only against controlled mock responses.

## WAHA configuration and risks

WAHA is an **unofficial** WhatsApp HTTP API. WhatsApp does not allow unofficial clients;
accounts used this way can be restricted or banned, and WhatsApp limits messages to people
who have not contacted you (WAHA errors 463/475). Use only a dedicated test number, only with
customers who opted in, never for marketing. RentFlow never connects an account by itself.

```
WHATSAPP_PROVIDER=waha
WAHA_BASE_URL=http://127.0.0.1:3000
WAHA_SESSION=default
WAHA_API_KEY=…
```

The adapter sends `POST /api/sendText {session, chatId: "<digits>@c.us", text}` with
`X-Api-Key` (per the WAHA docs). The docs do not define where the message id is in the
response, so it is read defensively. Keep the WAHA port on 127.0.0.1; its management API must
never be public. **Real WhatsApp delivery is disabled and unverified** until a test account
is explicitly authorised and connected.

## Development capture mode

Default: `EMAIL_PROVIDER=capture`, `WHATSAPP_PROVIDER=disabled`. Captured messages are stored
in `CapturedMessage` (masked address, subject, text, HTML) and shown under **Automation →
Captured messages**, labelled "Captured (not sent)". Jobs record `mode: captured` vs
`mode: live`; the UI never shows capture as "connected" or "sent". Automated tests use
capture providers only.

## Security considerations

- Notifications, preferences and waitlist entries are always scoped to the signed-in user.
- Vendor automation endpoints are vendor-only; there is no free-form "send message" API.
- n8n uses separate service authentication (token + timestamped HMAC), claim tokens prevent
  forged or replayed results, and unknown integration paths are 404.
- Email HTML escapes every variable; links are relative app paths joined to `APP_BASE_URL`.
- Secrets live only in ignored `.env` files; provider errors are trimmed and never include
  credentials; vendor views show masked addresses and no idempotency keys or claim tokens.

## Troubleshooting

| Symptom                   | Check                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------- |
| No notifications at all   | `AUTOMATION_WORKER_ENABLED`, MongoDB replica set, Automation → status (failed events) |
| Jobs stay `pending`       | `DELIVERY_OWNER=n8n` but n8n not running (switch back to `express` to adopt them)     |
| Many `failed` email jobs  | `RESEND_API_KEY`, verified sender domain, `lastError` in Automation                   |
| `uncertain` WhatsApp jobs | check the phone; retry only if the message did not arrive                             |
| n8n gets 401              | same token in both `.env` files; machine clocks within 5 minutes                      |
| Customer gets no WhatsApp | phone number + opt-in in their profile; `WHATSAPP_PROVIDER`                           |
| Waitlist never notifies   | the whole selection must be free _and on the shelf_; check Automation → Waitlist      |
