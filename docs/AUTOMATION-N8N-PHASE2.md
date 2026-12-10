# n8n Automation — Phase 2: Workflow Foundation and Simulated Execution

> **Status:** implemented and verified against a real n8n 2.49.6 runtime with simulated providers,
> 8 Dec 2026. **Normal delivery ownership is unchanged (Express).** No real e-mail or WhatsApp
> message was sent, no provider account or credential was used, nothing was deployed, and no
> commit was made. Phase 3 has not been started.
>
> Builds on [Phase 1](AUTOMATION-N8N-PHASE1.md) (the RentFlow contract, treated as authoritative)
> and the [architecture plan](AUTOMATION-N8N-ARCHITECTURE-PLAN.md).

**Evidence legend** used throughout: **[runtime]** = executed by a real n8n process against the
real RentFlow API and database (isolated); **[unit]** = backend test (Vitest, supertest);
**[static]** = checked in the generated files; **[unverified]** = provider behaviour taken from
documentation that only a real sandbox can confirm.

---

## 1. Secure request signing — the resolved Phase 1 blocker

Phase 1 left one open problem: v2 signatures need the service token, and with
`N8N_BLOCK_ENV_ACCESS_IN_NODE=true` a Code node cannot read it. Phase 2 solves this **with native
n8n nodes and credentials only** — no custom node, no extra signing service, no environment
access, no weaker authentication.

**How S1 (`rentflow-api`) signs every request** (all native nodes):

| Step | Node                            | What it does                                                                                                                                                                                                                                                            |
| ---- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Code "Prepare request"          | Validates method (`GET`/`POST`), path (`/[A-Za-z0-9/_-]+`), scope (`core` / `receipts`; receipts may only `POST /receipts`), origin (https, or loopback/internal http); serialises the body **once** (`bodyText`, `''` for GET). No secret is visible here.             |
| 2    | **Crypto** `generate` (hex, 32) | Fresh nonce for **this attempt**                                                                                                                                                                                                                                        |
| 3    | Set "Canonical request"         | `v2\n<timestamp>\n<nonce>\n<METHOD>\n<path incl. query>\n<bodyText>` — byte-for-byte what RentFlow verifies (`req.originalUrl`, raw body)                                                                                                                               |
| 4    | Switch "Credential scope"       | `core` or `receipts` lane                                                                                                                                                                                                                                               |
| 5    | **Crypto** `hmac` SHA-256 hex   | Secret from an n8n **Crypto credential** (`hmacSecret`), encrypted at rest                                                                                                                                                                                              |
| 6    | **HTTP Request** 4.2            | `httpBearerAuth` credential (same token), credential-level **domain restriction** (`allowedHttpRequestDomains: domains`), headers `X-RentFlow-Timestamp`, `-Nonce`, `-Signature-Version: 2`, `-Signature`; raw body = the signed `bodyText`; no redirects; 15 s timeout |
| 7    | Code "Classify response"        | 2xx ok; 0/429/5xx retried ≤ 3 (Retry-After ≤ 30 s, else 2^n s); 409 conflict; others rejected                                                                                                                                                                           |
| 8    | Wait → back to step 2           | **Each retry gets a new nonce, timestamp and signature**                                                                                                                                                                                                                |

The token therefore exists only in two encrypted n8n credentials per scope (Crypto + Bearer),
**never** in workflow JSON, Code nodes, data tables or expressions. Scoped credentials are
preserved: the receipts-only token (`N8N_RECEIPTS_TOKEN`) has its own credential pair, used by
W8/W9 only, and S1 refuses any other path for that scope before anything is signed.

Two n8n details found during runtime verification (fixed): the HTTP Request option `sendBody`
ignores expressions, so S1 always sends the body (empty for GET) and switches the content type to
`text/plain` for GET so RentFlow does not try to parse an empty JSON body.

**Verification [runtime]** (T1 `auth-probe`, a test-only workflow using the same native chain):

| Check                                               | Result                                                           |
| --------------------------------------------------- | ---------------------------------------------------------------- |
| Valid signed request (`GET /config`)                | 200                                                              |
| Identical request replayed (same nonce + signature) | 401 `REQUEST_REPLAYED`                                           |
| Receipts credential on an operations endpoint       | 403 `SCOPE_FORBIDDEN`                                            |
| Unknown token (correctly signed with it)            | 401                                                              |
| Signature for `/health` sent to `/jobs/claim`       | 401 `SIGNATURE_INVALID`                                          |
| Every S1 POST in all scenarios                      | accepted (fresh nonce per attempt; replay store never hit by S1) |
| `$env` read in a Code node (T3)                     | denied by n8n                                                    |

---

## 2. Local n8n environment

| Item               | Phase 2 setting                                                                                                                                                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| n8n version        | **2.49.6** (pinned; same as `deploy/compose.production.yml`)                                                                                                                                                                                                     |
| Install            | `npm install n8n@2.49.6 --ignore-scripts` in `%LOCALAPPDATA%\rentflow-n8n-runtime` (outside the repo, user-level; Docker is not installed on this machine, nothing system-wide was installed)                                                                    |
| Environment access | `N8N_BLOCK_ENV_ACCESS_IN_NODE=true`; the n8n process also receives no variable whose name contains token/secret/key/password                                                                                                                                     |
| Credentials        | Imported once with `n8n import:credentials` from a temporary file that is deleted immediately; stored encrypted with a per-run `N8N_ENCRYPTION_KEY`                                                                                                              |
| Time zone          | `GENERIC_TIMEZONE=Asia/Karachi`, `TZ=Asia/Karachi`, workflow setting `timezone: Asia/Karachi`                                                                                                                                                                    |
| Providers          | Local simulator on 127.0.0.1 only; S4/S5 refuse any non-loopback provider URL while `provider_mode` is `simulated` (the only accepted mode in Phase 2)                                                                                                           |
| Database           | **SQLite** (n8n default) — see "Postgres" below                                                                                                                                                                                                                  |
| Network            | n8n listens on 127.0.0.1:5691, RentFlow API on 127.0.0.1:5241 (isolated MongoDB memory replica set)                                                                                                                                                              |
| Hardening          | public API off, community packages off, diagnostics/templates/personalisation off                                                                                                                                                                                |
| Execution data     | Production profile: success **none**, error all, manual none, 14-day prune, **hard-delete buffer 0 / interval 1 min**; entry webhook workflows (W1/W8/W9) save nothing. The isolated harness keeps successful runs (`all`) so they can be inspected as evidence. |
| Exports            | `integrations/n8n/phase2/workflows/*.json` — no secret, no `$env`/`process.env` (the builder refuses to write one) **[static + runtime scan]**                                                                                                                   |

**Postgres.** Postgres remains the hosted target (architecture plan §8). It was not available
locally (no Docker, no server; installing one system-wide needs approval), so Phase 2 uses n8n's
SQLite database. Differences that matter: SQLite serialises writes (fine for this load), and the
behaviour of deleted rows differs (see Limitations). Data tables, credentials, executions and
workflow activation are database-agnostic in n8n. Phase 3 must repeat the harness on Postgres.

---

## 3. Workflows

All 17 workflows are generated by
[`integrations/n8n/phase2/build-workflows.mjs`](../integrations/n8n/phase2/build-workflows.mjs) from
version-controlled sources, with fixed ids (`ids.mjs`), error workflow W12, caller policy
"workflows from the same owner", and time zone Asia/Karachi.

### Sub-workflows

| ID  | Name                 | Responsibility                                                                                                                                                                                                                                                                                                                            |
| --- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | `rentflow-api`       | Every RentFlow call: validation, native v2 signing, scoped credentials, retries with fresh signatures, normalised result `{ok, kind, status, code, data, attempts}`                                                                                                                                                                       |
| S2  | `route-event`        | Looks up the event type in `rf_routing_rules` and the template in `rf_templates` (data tables) → `/events/:id/dispatch` with template + version + channels → claims the event's e-mail jobs (`origin: dispatch`) → S4. Missing/invalid rule or template → **reported** (`/workflow-errors`), event left claimable (never discarded)       |
| S3  | `render-message`     | Renders WhatsApp text and Brevo template id + params from `rf_templates`: PKT dates (`Intl`, Asia/Karachi), `Rs` amounts, neutralised user content (control characters, WhatsApp formatting, template markers removed, length-capped), template id and version                                                                            |
| S4  | `send-email-brevo`   | Provider guard → checkpoint (`/jobs/:id/sending`, provider `brevo`) → Brevo `POST /v3/smtp/email` with the native **Brevo credential** and the RentFlow idempotency key → classify → ≤ 3 in-execution retries with the **same key** while > 5 min of the safe window remain; 429 honours Retry-After (≤ 20 s in-loop, else reported) → S6 |
| S5  | `send-whatsapp-waha` | Provider guard → `/config` precheck (pause, quiet hours, health — read from RentFlow) → WAHA session status → checkpoint (provider `waha`) → `sendText` (**never retried**, `retryOnFail: false`) → classify: 201 delivered; 429 retry later; 422/401 deferred; other 4xx permanent; **timeout/5xx uncertain** → S6                       |
| S6  | `report-result`      | `POST /jobs/:id/result` with outcome, provider, message id, template id/version, error code, retry hint, environment `mock`, execution id                                                                                                                                                                                                 |

### Main workflows

| ID  | Trigger                                                      | Responsibility                                                                                                                                                                           |
| --- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W0  | Manual (once per install / after editing `data/`)            | Creates the three data tables if missing, writes default settings once, upserts routing rules and templates from the repository, disables rules no longer in the repository. Repeat-safe |
| W1  | Webhook `rentflow-event` (header token, replies 202 at once) | `{eventId,type}` → claim that event → S2. Malformed push → Stop and Error → W12                                                                                                          |
| W2  | Schedule, every 2 min                                        | Sweep: claims missed/expired events → S2; claims due e-mail retries (`origin: dispatch`) → S4; heartbeat                                                                                 |
| W3  | Schedule, every 5 min                                        | `/reminders/run` (RentFlow decides which reminders; they flow through W1/W2) + heartbeat                                                                                                 |
| W4  | Schedule, every 1 min                                        | Claims **one** WhatsApp message (RentFlow's atomic pacing gate) → S5 + heartbeat                                                                                                         |
| W5  | Schedule, every 10 min                                       | `/waitlist/evaluate` + heartbeat                                                                                                                                                         |
| W6  | Schedule, every 15 min                                       | `/jobs/recover` + heartbeat                                                                                                                                                              |
| W7  | Schedule, every 2 min                                        | Brevo `/v3/account` and WAHA session probes → `/health` snapshots + heartbeat                                                                                                            |
| W8  | Webhook `brevo-events` (header token)                        | Brevo events → normalised receipts (message id, mapped status, event, time; no address) → `/receipts` with the **receipts** credential                                                   |
| W9  | Webhook `waha-events` (header token)                         | `message.ack` → receipts (receipts credential); `session.status` → provider health (core)                                                                                                |
| W12 | Error Trigger                                                | Any workflow failure → redacted report to `/workflow-errors`                                                                                                                             |

**Deferred:** W10 (test message) and W11 (WAHA session/QR) are not built; there are no admin
test-send or QR controls.

**Scheduling ownership.** The schedule triggers exist in the export, but the workflows are
inactive until someone imports and activates them. In the normal environment RentFlow's own
timers stay in charge (Express owner, `eventRouting: rentflow`); W3/W5/W6 ran only in the
isolated environment, where RentFlow's reminder and waitlist timers were switched off.

### Native functionality used

159 nodes in the production export: Set 38, Execute Sub-workflow 33, Data Table 16, IF 16,
Code 19, HTTP Request 7, Schedule Trigger 6, Execute Workflow Trigger 6, Split Out 6, Webhook 3,
Crypto 3, Wait 2, Switch 1, Stop and Error 1, Error Trigger 1, Manual Trigger 1. Credentials: Crypto
(HMAC), HTTP Bearer, HTTP Header (webhooks, WAHA), **Brevo (`sendInBlueApi`)**.

Code nodes are used only where a native node cannot express the logic: request validation and
response classification (S1), route decision (S2), rendering (S3), provider guards and outcome
classification (S4/S5), report assembly (S6, W12), health/receipt normalisation (W7–W9). None of
them touches a secret or the environment.

### Data tables and template sources

| Table              | Source in repo                                                | Content                                                                                                                            |
| ------------------ | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `rf_routing_rules` | `phase2/data/routing-rules.json` (version `2026-12-08.1`)     | 20 rules from the existing event inventory (no new business events): event type → template, channels                               |
| `rf_templates`     | `phase2/data/message-templates.json` (version `2026-12-08.1`) | 18 templates mirroring RentFlow's wording: WhatsApp lines, Brevo template id (placeholder 9001–9018) and params, link, version `1` |
| `rf_settings`      | builder defaults                                              | RentFlow origin/prefix, provider base URLs, WAHA session, `provider_mode`, sender name — **no secrets**                            |

In-app notifications, recipient choice, consent, suppression, channel availability and relevance
stay in RentFlow; n8n only chooses template + channels for an event type, and RentFlow re-checks
everything at dispatch, claim and checkpoint.

**Batch B (2026-12-10):** both files are now version `2026-12-10.1`. Three rules were added —
`extension.revised → extension_revised` and `extension.rejected → extension_rejected` (email and
WhatsApp), and `document.issued → document_issued` (**email only**: documents are downloaded from
the account and never sent over WhatsApp) — with matching templates (placeholder Brevo ids
9022–9024). `extension.requested` is a vendor (in-app) route and stays in RentFlow. RentFlow
enforces the email-only rule itself as well: the planner skips channels a route does not list
and dispatch refuses them (`CHANNEL_NOT_ROUTED`). Workflows were regenerated with
`build-workflows.mjs`; nothing was imported into a running n8n, and delivery ownership was not
changed.

**Batch C (2026-12-10):** both files are now version `2026-12-10.2`. One rule was added —
`message.unread → message_unread` (**email only**) — with a template (placeholder Brevo id 9025)
whose parameters are the conversation context label and link only; **message text is never sent
outside RentFlow**. RentFlow creates the e-mail job with a 15-minute delay and the worker drops it
when the customer has already read the conversation or it was locked
(`suppressionReason`), so at most one e-mail is sent per unread episode. Review and vendor-side
message events (`review.created`, `review.responded`, `message.inquiry`,
`message.vendor_unread`) are in-app only and have no n8n rule. Workflows were regenerated with
`build-workflows.mjs`; nothing was imported or activated, and delivery ownership was not changed.

---

## 4. Setup (any n8n 2.49.6 instance)

1. Generate and format the export: `node integrations/n8n/phase2/build-workflows.mjs`, then
   `npx prettier --write integrations/n8n/phase2/workflows`.
2. In n8n, create the credentials with **exactly** the ids/names in
   [`ids.mjs`](../integrations/n8n/phase2/ids.mjs) (Credentials → New):
   - Crypto "RentFlow core – request signing (HMAC)" = `N8N_SERVICE_TOKEN`; HTTP Bearer "RentFlow core – bearer" = the same token, **Allowed domains** = the RentFlow API host only;
   - the same pair for receipts with `N8N_RECEIPTS_TOKEN`;
   - HTTP Header credentials for the three webhooks (header `X-RentFlow-Token` for the RentFlow push = `N8N_EVENT_WEBHOOK_TOKEN`; `X-RentFlow-Webhook-Token` for Brevo and WAHA);
   - Brevo API and WAHA API key (in Phase 2: simulator values only).
3. `n8n import:workflow --separate --input=integrations/n8n/phase2/workflows`.
4. Run **W0** once (Manual trigger). Edit `rf_settings` (RentFlow origin, simulator URLs) in the
   data table if the defaults do not fit; `provider_mode` must stay `simulated`.
5. Publish sub-workflows before parents (S1, S6, S3, S4, S5, S2, W12), then the main workflows you
   need. In the normal environment **do not** publish W1–W9: delivery ownership stays with
   Express until an approved cutover (`transferDeliveryOwner('n8n')`, then `setEventRouting('n8n')`).
6. Never import the **test** profile (`--profile test`) into a real instance.

---

## 5. Provider simulator

[`simulator/providerSimulator.mjs`](../integrations/n8n/phase2/simulator/providerSimulator.mjs):
127.0.0.1 only, no outbound HTTP client (it cannot forward anything), records **hashed**
recipients only, scripted per channel.

| Brevo (`POST /v3/smtp/email`, `GET /v3/account`)                                                 | WAHA (`GET /api/sessions/:s`, `POST /api/sendText`)                      |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| accept (201 + `messageId`)                                                                       | WORKING / STOPPED / STARTING / SCAN_QR_CODE / FAILED sessions            |
| duplicate idempotency key → 400 `duplicate_parameter` (automatic within 30 min) **[unverified]** | accept (201 + serialized id)                                             |
| auth failure 401 (send and account probe)                                                        | 400 permanent failure                                                    |
| invalid recipient 400                                                                            | 429 + Retry-After                                                        |
| 429 + Retry-After                                                                                | 422 session not working (also automatic when the session is not WORKING) |
| 500 / 503                                                                                        | 401 auth                                                                 |
| timeout **before** acceptance (held, nothing recorded)                                           | timeout **after** acceptance (uncertain)                                 |
| timeout **after** acceptance (held, recorded)                                                    | held without acceptance (crash before acceptance)                        |
| delivered / hard bounce / complaint receipts → sent to W8 by the harness                         | `message.ack` (server/device/read) and `session.status` → sent to W9     |
| controllable clock                                                                               | session-check hold (crash before checkpoint)                             |

---

## 6. Runtime execution results

**Run:** 8 Dec 2026, 08:48–08:58 UTC (13:48–13:58 PKT). n8n 2.49.6 (SQLite, isolated temporary
folder), Node 26.13.0, RentFlow API + in-memory MongoDB replica set, provider simulator.
**17 scenarios, 91 checks: 90 passed.** The one failed check (WhatsApp provider-side gap 29.58 s,
see §8) was re-run with the corrected measurement: 6/6. Raw reports (no secrets, no addresses):
[`evidence/run-2026-12-08-full.json`](../integrations/n8n/phase2/evidence/run-2026-12-08-full.json),
[`evidence/run-2026-12-08-pacing-rerun.json`](../integrations/n8n/phase2/evidence/run-2026-12-08-pacing-rerun.json).
Re-run with `node integrations/n8n/phase2/harness/run-phase2.mjs <n8n-runtime-dir> <out.json> [scenario…]`.

n8n recorded **816 executions** during the run: 806 success, 9 `crashed` (the runs in flight when
n8n was killed — marked by n8n itself after restart), 1 `error` (the deliberate malformed push).

Every scenario acts through real interfaces — RentFlow's own API (customers book, vendors confirm,
check out, extend; customers cancel), RentFlow's webhook push, n8n schedule triggers, n8n test
triggers (harness-only webhooks that start the same workflows on demand) and provider webhooks into
W8/W9 — then inspects RentFlow's database, the simulator log and n8n's execution table. All
**[runtime]**.

| #   | Scenario                | Checks           | What was shown                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ----------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | setup-config-sync       | 3/3              | W0 creates and fills the data tables; a second run changes nothing (repeat-safe)                                                                                                                                                                                                                                                                                                                                          |
| 2   | signing                 | 5/5              | §1 table                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3   | webhook-intake          | 7/7              | Booking → RentFlow push → W1 → S2 → dispatch → S4 → Brevo simulator (api-key + UUID idempotency key in the body `headers`) → delivered, template `reservation_received` v`1`; W4 → S5 → WAHA → delivered; exactly one acceptance per channel                                                                                                                                                                              |
| 4   | missed-webhook-fallback | 3/3              | Push dropped (`HARNESS_DROPPED`), event stays `ready`; the **schedule-mode** W2 execution dispatched it 115 s later; one e-mail                                                                                                                                                                                                                                                                                           |
| 5   | concurrent-intake       | 4/4              | Same event pushed 3× (202 each) while 2 sweeps ran → 1 claim, 1 dispatch, 1 e-mail job, 1 provider acceptance                                                                                                                                                                                                                                                                                                             |
| 6   | policy-gates            | 5/5              | No WhatsApp consent → no WhatsApp; recipient outside the allowlist → nothing sent; WhatsApp switched off → never sent; e-mail paused → job waits without a provider call, then the **same job** is delivered after unpausing                                                                                                                                                                                              |
| 7   | provider-health         | 7/7              | W9 `session.status` SCAN_QR_CODE → WAHA unavailable → WhatsApp waits, no send; W7 probe → healthy → delivered once; WAHA STOPPED while RentFlow still believed it healthy → S5's own session check deferred it (`SESSION_STOPPED`, no checkpoint, no send) → delivered after recovery; W7 Brevo account 401 → unavailable → healthy                                                                                       |
| 8   | quiet-hours             | 3/3              | Window 13:50–13:56 PKT: WhatsApp waits, e-mail unaffected; at the **end** minute (13:52) it is sent; at the **start** minute it waits (start inclusive, end exclusive) — all read from RentFlow, nothing hard-coded in n8n                                                                                                                                                                                                |
| 9   | whatsapp-pacing         | 1/2 → re-run 3/3 | 6 concurrent W4 runs → exactly **one** send; second claim 30.7 s later (see §8 for the 29.8 s provider-side gap)                                                                                                                                                                                                                                                                                                          |
| 10  | brevo-retries           | 9/9              | see §7                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 11  | waha-failures           | 7/7              | see §7                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 12  | receipts                | 8/8              | Identical Brevo `delivered` stored once; an older `request` (accepted) after `delivered` does not move the status back; `opened` ignored; wrong webhook token → 403 from n8n, nothing recorded; WAHA `read` twice → once, a late server ack does not downgrade `read`; hard bounce → address suppressed → next booking's e-mail skipped at dispatch (`SUPPRESSED_ADDRESS`), Brevo not called; spam complaint → suppressed |
| 13  | workflow-errors         | 5/5              | Malformed push → W1 Stop and Error → **W12 Error Trigger** → `/workflow-errors` (node "Reject malformed push"); routing rule disabled → `ROUTING_RULE_MISSING` reported, event stays `claimed`, no job; template removed → `TEMPLATE_MISSING` same; after restoring the data table, the **same** events were dispatched and delivered                                                                                     |
| 14  | lifecycle               | 6/6              | W3 → pickup reminder (`pickup_reminder`) delivered; second W3 run creates no duplicate; reservation cancelled while its reminder waited → reminder suppressed ("Reservation is cancelled"), cancellation e-mail delivered; rental extended while its return reminder waited → reminder suppressed ("Return time changed (extension)"), `extension_confirmation` delivered                                                 |
| 15  | crash-recovery          | 8/8              | see §7                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 16  | ownership-switch        | 5/5              | see §9                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 17  | security-final          | 4/4              | `$env` → "access to env vars denied"; `process` → "process is not defined"; no outbound credential anywhere; webhook-token rows gone after hard delete (see §10)                                                                                                                                                                                                                                                          |

### Example execution chain (scenario 3)

`W1 (webhook)` → `S1` claim event → `S2` (data tables: rule + template) → `S1` dispatch →
`S1` claim e-mail jobs (`origin: dispatch`) → `S4` → `S3` render → `S1` checkpoint → Brevo
simulator → `S6` → `S1` result. Then `W4 (test trigger)` → `S1` claim one WhatsApp job → `S5` →
`S3` → `S1` `/config` → WAHA session → `S1` checkpoint → WAHA `sendText` → `S6` → `S1` result.
n8n recorded 18 executions for this scenario (W1 1, W4 1, S1 9, S2 1, S3 2, S4 1, S5 1, S6 2).

## 7. Provider outcomes, crash and recovery

**Brevo (S4)** — each case a real booking; requests as seen by the simulator:

| Case                                      | Requests                    | Result                                                                                                                                   |
| ----------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 503, 503, accept                          | 3, one key                  | delivered, 1 acceptance                                                                                                                  |
| 429 Retry-After 2 s, accept               | 2, one key                  | delivered                                                                                                                                |
| Timeout **after** acceptance, then retry  | `timeoutAfter`, `duplicate` | delivered (`BREVO_DUPLICATE_KEY`), **1 acceptance**                                                                                      |
| Timeout **before** acceptance             | `timeoutBefore`, accept     | delivered, 1 acceptance                                                                                                                  |
| Invalid recipient (400)                   | 1                           | failed, not retried                                                                                                                      |
| Persistent 500 (3 tries)                  | 3, one key                  | `retry` (RentFlow converts "uncertain" to retry inside the window) → a later W2 execution used the **same key** → delivered on attempt 2 |
| Persistent 500, window started 25 min ago | 3, then **0**               | claim parked as `uncertain` for review; Brevo not called again (30-min window − 10-min margin)                                           |
| 401                                       | 1                           | `deferred` (provider problem, not the message)                                                                                           |

**WAHA (S5)** — never retried automatically:

| Case                        | Result                                                                 |
| --------------------------- | ---------------------------------------------------------------------- |
| 400                         | failed, 1 request                                                      |
| 429                         | `retry` (definitely not sent) → next execution delivered, 1 acceptance |
| 422 session not working     | `deferred` → delivered after the W7 probe restored health              |
| Timeout after WAHA accepted | `uncertain`; three further W4 runs made **no** new request             |

**Crash and restart** (n8n killed with `taskkill /T /F`, i.e. no graceful shutdown):

| Round | In flight at the kill                                                                       | State at the kill              | After lease expiry (accelerated)                                     | After restart (23 s to ready)                              |
| ----- | ------------------------------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------- | ---------------------------------------------------------- |
| 1     | WhatsApp job held at the WAHA session check (**before checkpoint**)                         | `processing`, 0 provider calls | `retry` (safe)                                                       | delivered once                                             |
| 1     | E-mail **accepted by Brevo, answer lost** (after checkpoint)                                | `processing`, 1 provider call  | `retry` (Brevo idempotent, inside window)                            | same key → `duplicate` → delivered; still **1** acceptance |
| 2     | WhatsApp **accepted by WAHA, answer lost**                                                  | `processing`, checkpointed     | `uncertain`                                                          | not resent                                                 |
| 2     | WhatsApp received by WAHA but **not processed** (crash after checkpoint, before acceptance) | `processing`, checkpointed     | `uncertain` (conservative: cannot be told apart from the case above) | not resent                                                 |

Recovery is RentFlow's (Phase 1 `recoverExpiredJobs`, run by RentFlow's own cycle and also by W6).
The lease expiry was moved forward in the database instead of waiting 2 minutes; nothing else was
simulated. n8n marked the 9 interrupted executions `crashed` after restart. **Nothing was lost and
nothing was sent twice.**

## 8. Duplicate prevention — summary

| Mechanism                                                 | Evidence                                                    |
| --------------------------------------------------------- | ----------------------------------------------------------- |
| Single claim per event (RentFlow claim token)             | concurrent-intake: 3 pushes + 2 sweeps → claimCount 1       |
| Unique job key per event/channel                          | one e-mail job in every scenario                            |
| Pre-send checkpoint (second WAHA checkpoint refused)      | crash round 2; unit test in Phase 1                         |
| Brevo idempotency key, same across retries and executions | brevo-retries, crash round 1                                |
| Safe window cutoff (Brevo) / no automatic retry (WAHA)    | outside-window case; WAHA timeout and crash round 2         |
| WhatsApp atomic pacing gate                               | 6 concurrent W4 runs → 1 send                               |
| Repeat-safe reminders                                     | second W3 run → no second reminder                          |
| Receipts dedup + forward-only status                      | receipts                                                    |
| Express sender delivers nothing while n8n owns delivery   | 0 captured messages, 0 Express deliveries before the switch |

**Finding — WhatsApp pacing is enforced at claim time.** RentFlow's gate (`nextAllowedAt`) is
taken when W4 claims a message. The provider receives it after render, config check, session check
and checkpoint, so the provider-side gap varies with that latency: claim gap 30.73 s, checkpoint gap
29.85 s, provider gap 29.82 s (first run: 29.58 s). The configured minimum (30 s) is therefore met
for claims, and approximately (±1 s) at WAHA. Recommendation for Phase 3 (needs approval: backend
change): take the pacing slot at the checkpoint, or configure the interval with a margin.

## 9. Ownership and migration safety

- **Normal environment unchanged:** no change to `DELIVERY_OWNER`, routing or any normal database.
  Express stays the default owner; RentFlow's timers stay in charge.
- **Isolated DB** for every n8n ownership test (in-memory replica set, deleted at the end); no real
  customer records (generated `*.example.test` users, `+9230…` test numbers that only reach the
  simulator).
- **[runtime] ownership-switch:** while n8n owned delivery the Express sender delivered **0**
  messages (0 captured). Routing → `rentflow`, owner → `express`: n8n test runs of W2/W4 caused no
  provider call; a new booking was delivered by the **Express capture** sender (1 captured, jobs
  owner `express`); the 53 n8n-delivered jobs remained intact. Back to n8n → the next booking went
  through n8n/Brevo simulator again.
- **Backend change (the only one):** `POST /jobs/claim` accepts `origin: "dispatch"`, so the Phase 2
  workflows can never receive legacy jobs that RentFlow pre-rendered for the Phase 10B workflows
  (`automation.schemas.js`, `integrations.routes.js`, `n8nDelivery.js`). Without the field the
  behaviour is unchanged. **[unit]** test added in `backend/tests/n8nPhase1.test.js`.
- **Legacy workflows kept:** `integrations/n8n/workflows/*.json` are renamed
  "LEGACY (Phase 10B, do not activate) – …", their schedule trigger is **disabled** (activating one
  starts nothing; the Phase 10B verification still runs them by hand), and `meta.rentflow.legacy`
  explains why they are incompatible. Nothing was deleted.

## 10. Limitations and unverified assumptions

1. **Webhook tokens at rest, briefly.** n8n's Webhook node puts request headers (including the
   authentication header) into the trigger output. W1/W8/W9 keep no execution data, but n8n writes
   each run first and removes it afterwards (soft delete, then hard delete). With
   `EXECUTIONS_DATA_HARD_DELETE_BUFFER=0` and `EXECUTIONS_DATA_PRUNE_HARD_DELETE_INTERVAL=1` (now in
   the compose file) the rows were gone within the prune cycle (measured: 24/6/3 rows → 0), but the
   bytes can remain in SQLite free pages/WAL until reused (Postgres: until vacuum). Outbound
   credentials (RentFlow signing/bearer, Brevo, WAHA) never appeared anywhere. Proposal for Phase 3:
   signed pushes from RentFlow (HMAC of timestamp + body, verified with the native Crypto node)
   instead of a bare token, WAHA's own HMAC webhooks, Brevo token rotation + IP allowlist at the
   proxy. Not changed now (backend contract change; needs approval).
2. **Pacing measured at claim** — §8.
3. **SQLite, not Postgres** — §2.
4. **Accelerated time** in tests: lease and claim expiry, confirmation/checkout timestamps (reminder
   windows) and the Brevo window start were moved in the isolated database; the 2-minute schedule
   fallback ran in real time.
5. **Brevo template ids** 9001–9018 are placeholders; real templates must be created in Brevo.
6. **[unverified] provider behaviour** (from documentation, simulated only): Brevo idempotency key
   placement in the body `headers`, the `duplicate_parameter` answer for a repeated key and its
   30-minute window, `/v3/account` as a health probe, webhook event names
   (`request`, `delivered`, `hard_bounce`, `spam`, …) and fields (`message-id`, `ts_event`); WAHA
   session status names, 422 for a non-working session, `message.ack` codes (1 server, 2 device,
   3 read, 4 played) and the `session.status` webhook shape.
7. W10/W11, owner/admin authorisation and recipient verification are not part of Phase 2.

## 11. Deviations from the architecture plan

| Plan                                          | Phase 2                                           | Why                                                       |
| --------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------- |
| n8n on Postgres                               | SQLite locally                                    | No Postgres/Docker available; installation needs approval |
| Templates under `integrations/n8n/templates/` | `integrations/n8n/phase2/data/`                   | Kept together with the Phase 2 builder                    |
| W4 random 4–9 s gap                           | Not added; RentFlow's atomic pacing gate only     | Pacing must stay RentFlow's single authority              |
| W6 daily 09:00 summary                        | Not built                                         | Vendor alerting is Phase 7                                |
| W7 alerts the vendor on change                | Snapshots only                                    | Alerting is Phase 7                                       |
| Plan Phase 2 scope (S1/S3/S6, W1/W2)          | Also S2, S4, S5, W3–W9, W12 (simulated)           | Requested in the Phase 2 brief                            |
| Native Brevo node                             | HTTP Request with the **native Brevo credential** | The node cannot set the idempotency key                   |

## 12. Regression results

| Gate                               | Result                                                                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Backend tests (Vitest)             | 56 files, 801 tests passed (a first run in parallel with the frontend build timed out twice in `backupRestore.test.js`; that file passed alone and the full suite passed when re-run on its own) |
| Frontend tests (Vitest)            | 25 files, 272 tests passed                                                                                                                                                                       |
| Lint (`eslint .`)                  | clean                                                                                                                                                                                            |
| Formatting (`prettier --check .`)  | clean except the root `README.md`, which already fails at `HEAD` (not touched)                                                                                                                   |
| Production build (`npm run build`) | succeeded                                                                                                                                                                                        |
| Real-n8n harness                   | 90/91 + pacing re-run 6/6 (§6)                                                                                                                                                                   |

## 13. Coursework evidence

- **Workflow inventory and responsibilities:** §3.
- **Native n8n functionality:** Webhook (header auth), Schedule Trigger, Execute Sub-workflow
  (+ trigger), IF, Switch, Set, Split Out, Wait, **Data Table** (create, get, upsert, update),
  **Crypto** (nonce, HMAC), HTTP Request with credential domain restrictions, Stop and Error,
  **Error Trigger**, encrypted credentials (Crypto, Bearer, Header, Brevo).
- **Event-driven orchestration:** W1 (RentFlow push), W8/W9 (provider webhooks).
  **Scheduled orchestration:** W2–W7; the missed-webhook scenario shows a schedule-mode W2 run
  recovering an event whose push was lost.
- **Execution and recovery examples:** §6 example chain, §7 crash table, execution counts per
  scenario in the evidence JSON (`n8nExecutions.byWorkflowModeStatus`).
- **How n8n and RentFlow interact:** n8n → RentFlow only through S1 (signed v2, scoped
  credentials); RentFlow → n8n only through the W1 push; providers → n8n through W8/W9.
- **What stays in RentFlow and why:** recipients, consent, allowlist/suppression, relevance,
  quiet hours, pacing and per-recipient limits, idempotency windows, recovery and ownership — the
  database of record, so a misconfigured or crashed workflow cannot send to the wrong person, send
  twice, or lose a message. n8n owns orchestration: when to run, routing, rendering, provider calls,
  retries inside the safe rules, receipts and health collection.
- **Screenshots:** not taken. The n8n editor was not opened in a browser in this phase; the runtime
  evidence is the execution data and the JSON reports above.

## 14. Phase 3 requirements (not started)

1. Approval for a Brevo account, sending domain (SPF/DKIM) and a sandbox; verify every
   **[unverified]** Brevo item in §10, then one real e-mail to the owner's inbox.
2. Postgres for n8n; repeat this harness on it.
3. Decide on the webhook-token limitation (§10.1) and the pacing point (§8).
4. Replace placeholder Brevo template ids; `provider_mode` beyond `simulated` needs an explicit,
   reviewed change to the S4 guard.
5. Cutover runbook: publish S/W workflows, `transferDeliveryOwner('n8n')`, then
   `setEventRouting('n8n')`; switch off RentFlow's timers only when W3/W5/W6 take over (plan Phase 4).
6. Owner/admin authorisation and recipient verification before widening the audience.

## 15. Confirmations

- **Normal delivery ownership is unchanged:** Express remains the owner and RentFlow the router in
  every non-isolated environment; no ownership, routing or production setting was changed.
- **No real messages were sent:** every provider call went to the 127.0.0.1 simulator, which has no
  outbound client; S4/S5 refuse non-loopback provider URLs. No provider credential exists in this
  work; no live provider API was called.
- No Oracle provisioning, deployment, publishing, commit or push; no destructive database change;
  no legacy component deleted; no frontend change; no e-mail/phone verification or password
  recovery work; `N8N_BLOCK_ENV_ACCESS_IN_NODE` stays `true`.
