# n8n Automation — Phase 1: Secure Integration Foundation

> **Status:** implemented and tested locally (8 December 2026). There are **no** live Brevo or
> WAHA calls, no real messages, no n8n workflows for the new endpoints, and no deployment.
> Phase 2 has not started and needs approval.
> **Plan:** [AUTOMATION-N8N-ARCHITECTURE-PLAN](AUTOMATION-N8N-ARCHITECTURE-PLAN.md).
> **Tests:** `backend/tests/n8nPhase1.test.js`.

Phase 1 builds the RentFlow side of the n8n architecture. RentFlow stays authoritative for:

- data, rules and authentication;
- consent and recipient choice;
- event persistence and relevance;
- claims, duplicate prevention and delivery records.

n8n owns routing, scheduling, rendering, provider calls, provider health and provider webhooks.

**In-app notifications are unchanged.** The Express worker is still the default delivery owner,
and none of its behaviour changed while it owns delivery.

## 1. Delivery ownership (one sender at a time)

| Setting                                        | Where                                   | Values                      |
| ---------------------------------------------- | --------------------------------------- | --------------------------- |
| `deliveryOwner`                                | `AutomationControl` (`_id: 'delivery'`) | `express` (default), `n8n`  |
| `eventRouting` — who decides an event's routes | same document                           | `rentflow` (default), `n8n` |

The persisted document decides who sends. `DELIVERY_OWNER` in the environment only seeds it, and
it is reconciled once when the server starts. Each process therefore reads one shared value, even
if two processes start with different environments.

- **Express sends only while the persisted owner is `express`.** `deliverJobs` checks this on
  every cycle. Every n8n delivery endpoint answers `409 DELIVERY_OWNER_INACTIVE` unless the owner
  is `n8n`. Neither side can send a job the other owns: claims filter on `owner`.
- **Ownership transfer** (`transferDeliveryOwner`) increases `ownerEpoch` and keeps a history.
  It adopts waiting jobs, which have never reached a provider, for the new owner. It parks jobs
  that reached a provider without a final answer as `uncertain` (`OWNER_CHANGED`). Those are never
  resent automatically. An adoption pass also runs on every worker cycle.
- `eventRouting = n8n` requires owner `n8n` (otherwise `409 OWNER_NOT_N8N`). Moving the owner
  back to `express` resets routing to `rentflow`. Unclaimed or returned events are then planned by
  RentFlow again (`returnHandoffEvents`).
- The existing sender (`worker.js` and the Express provider adapters) is preserved, not deleted.

### Operator controls (CLI only)

```
npm run automation:control -w backend -- show
npm run automation:control -w backend -- owner <express|n8n>
npm run automation:control -w backend -- routing <rentflow|n8n>
npm run automation:control -w backend -- pause [email|whatsapp] [--reason "text"]
npm run automation:control -w backend -- resume [email|whatsapp]
npm run automation:control -w backend -- channel <email|whatsapp> <on|off>
npm run automation:control -w backend -- allow|disallow <email|whatsapp> <customer email>
npm run automation:control -w backend -- quiet <on|off> [--start 21:00 --end 09:00]
```

These controls are **not** in the vendor portal. Every vendor account is effectively an
administrator today, so they need owner/admin authorization first (a Phase 2 prerequisite). The
CLI output never includes addresses: allowlists appear as counts.

## 2. Operational settings (`AutomationControl`)

| Setting                  | Default                                                  | Effect                                                                    |
| ------------------------ | -------------------------------------------------------- | ------------------------------------------------------------------------- |
| `pause.all`              | off                                                      | nothing is claimed or sent (both owners)                                  |
| `channels.<ch>.enabled`  | on                                                       | off ⇒ dispatch skips the channel; queued jobs are suppressed at claim     |
| `channels.<ch>.paused`   | off                                                      | jobs wait (no claim, no send)                                             |
| `channels.<ch>.audience` | `allowlist` (empty)                                      | only allowlisted customers receive external messages (see §7)             |
| `quietHours`             | on, 21:00–09:00 Asia/Karachi, no exemptions              | WhatsApp jobs are deferred to the end of quiet hours                      |
| `pacing.whatsapp`        | 1 per 30 s, 40/h, 200/day                                | atomic `nextAllowedAt` gate, one WhatsApp message per claim call          |
| `pacing.email`           | 100/h, 250/day                                           | claim stops handing out email once the cap is reached                     |
| `recipientLimits`        | email 10/day, WhatsApp 5/day per customer                | over the limit ⇒ `deferred` (`RECIPIENT_LIMIT`)                           |
| `handoff`                | claim 120 s, events older than 24 h expire, 5 claims max | see §3                                                                    |
| provider health          | reported by n8n (`POST /health`)                         | `unavailable` (and fresher than 10 min) ⇒ the channel is held, not failed |

A `deferred` outcome means the message was certainly not sent. The job waits until
`deferral.until`, and deferrals do not consume delivery attempts. After 200 deferrals the job
fails.

## 3. Event handoff (outbox → n8n)

A `BusinessEvent` is written inside the business transaction, as before. Business operations
never call n8n: the handoff is set afterwards by the automation cycle, and a dead n8n changes
nothing for customers or vendors.

```
                   ┌───────── claim expired (lease) ─────────┐
                   ▼                                          │
processed ──► ready ──claim──► claimed ──dispatch──► dispatched (final)
                │                 │
                │                 └─ too old / too many claims ─► expired | failed (final)
                └── routing back to rentflow ──► returned (planned by RentFlow)
```

- **Ready.** When the cycle processes an event while `eventRouting = n8n` and the event type has
  an external route, the event becomes `handoff.state = ready`. RentFlow still creates the in-app
  notifications.
- **Webhook (best effort).** After the cycle has persisted the event, RentFlow POSTs
  `{eventId, type}` to `N8N_EVENT_WEBHOOK_URL`:
  - the body carries nothing else and no personal data;
  - the header is `X-RentFlow-Token`;
  - redirects are refused and the request has a timeout.

  Failed pushes back off and are retried up to five times. n8n should **also** poll
  `/events/claim`, so a lost webhook only adds latency.

- **Claims.** A claim is an atomic `findOneAndUpdate` that sets a random `claimToken` and a lease
  (`claimedUntil`, 120 s). Concurrent webhook executions and sweep executions therefore cannot
  both hold an event. An expired lease simply makes the event claimable again. Nothing depends on
  how long an n8n execution is estimated to take.
- **Dispatch is repeat-safe.**
  - A repeat with the same `claimToken` returns the stored result (`duplicate: true`) and creates
    nothing.
  - A stale token gets `409 STALE_CLAIM`.
  - An expired lease gets `409 CLAIM_EXPIRED`.
  - A dispatched event cannot be claimed again (`EVENT_ALREADY_DISPATCHED`).
  - Job keys stay unique: `event:channel:recipient`.

### What n8n may and may not decide at dispatch

n8n names a **template**, a template version and the **channels**. RentFlow then decides
everything else:

- **Template.** It must be one of the event type's external templates (`422 TEMPLATE_NOT_ALLOWED`).
- **Recipient.** It comes from the event itself. n8n cannot name or change a recipient, and no
  endpoint modifies business records.
- **Per channel, RentFlow checks:**
  - a contact address exists;
  - the channel is enabled;
  - consent (`notificationPreferences`);
  - audience (allowlist or verified);
  - the suppression list;
  - **relevance**, meaning the reservation is still in the state the event assumed.

  Skipped channels come back with a reason, for example `NO_CONSENT`, `NOT_ALLOWLISTED` or
  `NOT_RELEVANT: …`.

## 4. Message delivery (n8n as owner)

1. **`POST /jobs/claim`** with `{limit, channels?, templates?, eventId?}`. The atomic claim applies
   pause, quiet hours, provider outage, channel caps, the WhatsApp pacing gate, audience and
   recipient limits. It returns `{items, blocked}`.
   - Dispatch-origin items carry only what rendering needs: the recipient's first name and
     address, and `vars` with private keys removed. The address is released only for a message
     that may be sent now. Its hash is recorded on the attempt, so the checkpoint can detect an
     address that changed in the meantime.
   - Legacy (Phase 10B) items keep their rendered content and behaviour.
2. **`POST /jobs/:id/sending`**: the **pre-send checkpoint**, called immediately before the
   provider request.
   - **Re-checks:** the claim token and lease, relevance, consent, audience, suppression, address
     changes, channel or provider blocks, and the provider safety window.
   - **On success it records `providerCalledAt`.** From then on, the job counts as "may have been
     sent".
   - **It returns** the provider idempotency key (Brevo: a deterministic UUID per job), the window
     close time and a new lease.
   - **On refusal it returns** `{proceed: false, status, reason}`, and the job is suppressed or
     deferred.
   - **Repeats.** A second checkpoint for **WAHA** is refused (`409 CHECKPOINT_REPEATED`), because
     it can't be made safe. For Brevo a repeat inside the window returns the same key.
3. **`POST /jobs/:id/result`** with `{claimToken, outcome, provider, providerMessageId, templateId,
templateVersion, executionId, …}`. The result is conditional on the claim token, so a
   duplicate callback is harmless. Outcomes are normalised by provider policy (§5). Error text is
   redacted (emails, phone numbers, tokens) before it is stored.
4. **`POST /receipts`**: provider events, already normalised by n8n, matched by
   `providerMessageId`.
   - **Repeat-safe:** a unique `receiptKey` prevents duplicates.
   - **Forward-only:** a late `delivered` never overrides `read`.
   - Receipts that arrive before the result are stored and applied when the result lands.
   - **Acceptance ≠ delivery.** `delivered` (provider accepted) is distinct from
     `confirmedDeliveredAt` (delivery receipt).
   - Hard bounces, invalid addresses, blocks, spam complaints and unsubscribes add the address
     (as a SHA-256 hash) to `DeliverySuppression`. Later sends are refused at dispatch and at the
     checkpoint.

`POST /jobs/recover` (legacy) and the worker's own lease sweep return expired sending claims:

- jobs never handed to a provider → `retry`;
- **Brevo** with the provider called → retried only while ≥ 10 minutes of its 30-minute key
  window remain;
- **WAHA** (or Resend outside its window) with the provider called → `uncertain`, never resent
  automatically.

A vendor can still retry an uncertain job explicitly, with the existing duplicate confirmation.

## 5. Provider behaviour (verified against official documentation, 8 Dec 2026)

| Provider                 | Idempotency                                                                               | RentFlow rule                                                                                                                          |
| ------------------------ | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Brevo (`/v3/smtp/email`) | `idempotencyKey` (UUID); a repeat inside **30 min** is refused with `duplicate_parameter` | key = deterministic UUID per job; automatic retries only while ≥ 10 min of the window remain                                           |
| WAHA (`/api/sendText`)   | none                                                                                      | after the checkpoint anything but a definite "not sent" (4xx except 408, 429, session not connected) → `uncertain`; never auto-retried |
| Resend (legacy path)     | 24 h key retention                                                                        | unchanged (1-hour margin)                                                                                                              |

Sources: [Brevo – send transactional email](https://developers.brevo.com/reference/send-transac-email),
[Brevo – idempotency](https://developers.brevo.com/changelog/email-api-now-supports-idempotency),
[Brevo – batch send (30-min window)](https://developers.brevo.com/docs/batch-send-transactional-emails),
[Brevo – transactional webhooks](https://developers.brevo.com/docs/transactional-webhooks),
[WAHA – events](https://waha.devlike.pro/docs/how-to/events/),
[WAHA – sessions](https://waha.devlike.pro/docs/how-to/sessions).

**Verify in a sandbox (Phase 2):**

- the exact place for Brevo's idempotency key (the request body's `headers` object, as documented);
- the casing of `duplicate_parameter`;
- whether a 30-minute duplicate refusal should be recorded as "already sent".

## 6. Authentication and security

Middleware order on `/api/v1/integrations/n8n`:

1. **Source allowlist** (`N8N_ALLOWED_IPS`, IPs/CIDR, optional) → `403 SOURCE_NOT_ALLOWED`.
2. **Failed-auth limiter** per IP (`N8N_AUTH_FAILURE_LIMIT` per 15 min; only 401/403 count) →
   `429`.
3. **Bearer credential**, looked up by SHA-256 digest in constant time. The token is never stored
   in the database or logged.
   - `n8n-core` (`N8N_SERVICE_TOKEN`) has every scope.
   - `n8n-receipts` (`N8N_RECEIPTS_TOKEN`, optional) has `receipts` only, so the workflow exposed
     to provider webhooks cannot claim or send anything.
4. **Request signature.**
   - **v1 (kept from Phase 10B).** `X-RentFlow-Timestamp` (±5 min) plus `X-RentFlow-Signature` =
     hex HMAC-SHA256(token, `timestamp.rawBody`). It stays in place for the legacy endpoints and
     is not removed.
   - **v2 (required by every Phase 1 endpoint).** It adds `X-RentFlow-Signature-Version: 2` and
     `X-RentFlow-Nonce` (16–100 chars `[A-Za-z0-9_-]`). The signature is HMAC-SHA256 over
     `v2\n<timestamp>\n<nonce>\n<METHOD>\n<path with query>\n<rawBody>`.
   - **Nonces are single-use.** Each is stored for 15 minutes per credential, and a replay gives
     `401 REQUEST_REPLAYED`. A captured request can't be replayed or redirected at another
     endpoint.
5. **Per-credential rate limit** (`N8N_RATE_LIMIT_PER_MINUTE`, default 600).
6. **Scope check** → `403 SCOPE_FORBIDDEN`. A v1 signature on a v2 endpoint →
   `401 SIGNATURE_VERSION_REQUIRED`.

All bodies are strict Zod schemas. Unknown fields give `422`, and state changes are conditional
on claim tokens. Errors never echo tokens, signatures, nonces, addresses or provider credentials.
Workflow errors and health details are redacted before they are stored. `GET /config` returns
operational settings only: no secrets, no allowlisted IDs, no personal data.

**Environment validation** (`config/env.js`):

- tokens are at least 32 characters, and every n8n credential is distinct;
- the webhook URL requires its token;
- the allowlist must parse;
- in production, the tokens must differ from `JWT_SECRET` and `CSRF_SECRET` and pass the
  weak-secret checks.
- In production the webhook URL must be `https://`, even on an internal network. Without TLS
  between the containers, leave it empty and let n8n poll `/events/claim`.

### n8n hardening

- **`N8N_BLOCK_ENV_ACCESS_IN_NODE=true`** in both compose files (`deploy/compose.production.yml`,
  `integrations/n8n/docker-compose.yml`). Code nodes and expressions cannot read environment
  variables.
- **Provider credentials (Brevo, WAHA) and the RentFlow service credentials belong only in
  n8n's encrypted credential store.** They never go in env files, workflow JSON or execution
  data. RentFlow stores no provider credentials. `deploy/env/n8n.env.example` no longer lists
  provider keys.
- **Consequence:** the four Phase 10B workflows read `$env`, so they do not run under the hardened
  setting. They are kept as history. Their env-free replacements are Phase 2, and Express stays the
  delivery owner until those exist and are verified.
- Keep `EXECUTIONS_DATA_PRUNE` on, and keep execution data minimal. Claimed items hold one
  recipient address. Phase 2 workflows should avoid saving successful execution data for the send
  step.

### Network and HTTPS restrictions (deployment)

- **Exposure.**
  - The n8n editor listens on `127.0.0.1` only; open it through an SSH tunnel.
  - Expose only the n8n _webhook_ paths that providers need. Brevo and WAHA receipts go through
    the reverse proxy with TLS, ideally with a provider IP allowlist and a secret path or header.
- **n8n → RentFlow** traffic stays on the internal Docker network. Set `N8N_ALLOWED_IPS` to that
  subnet, and the RentFlow `TRUST_PROXY` setting must be correct so `req.ip` is the real source.
- **RentFlow → n8n** (event webhook): `https://` in production, a dedicated token, redirects
  refused.
- **Outbound.** n8n reaches only `api.brevo.com` and the WAHA host. WAHA stays on the internal
  network and is never exposed publicly.

## 7. Recipient safeguards before live messaging

- **Unrestricted delivery is blocked.**
  - The default audience is `allowlist` and starts empty, so external messages reach only
    explicitly allowlisted test customers.
  - `audience = verified` is refused (`409 LIVE_DELIVERY_NOT_READY`) until RentFlow can verify
    recipient ownership. `RECIPIENT_VERIFICATION_AVAILABLE = false`, because email and phone
    verification is not built.
- **Suppression safeguards exist:** receipt processing, the suppression list, and the checks at
  dispatch and checkpoint. Provider webhook workflows in n8n are Phase 2. Unrestricted live
  messaging still needs them, plus verification.

## 8. Schema changes (all additive; no destructive migration)

- **`BusinessEvent.handoff`:**
  - `state`, `readyAt`, `notify{attempts, lastAttemptAt, notifiedAt, nextAt, lastError}`;
  - `claimToken`, `claimedUntil`, `claimedBy`, `claimCount`, `finalizedClaimToken`;
  - `finishedAt`, `result`, `lastError`;
  - plus indexes.
- **`NotificationJob`:**
  - new status `deferred`;
  - new fields `origin` (`planner`/`dispatch`), `templateId`, `templateVersion`,
    `idempotencyProvider`, `deferral{reason, until, count}`, `providerStatus{state, rank, at}` and
    `confirmedDeliveredAt`;
  - attempts gain `idempotentProvider`, `templateId`, `templateVersion`, `executionId` and
    `addressHash`;
  - indexes for limits and receipt lookup.
- **New collections:**
  - `AutomationControl`;
  - `AutomationHealth`;
  - `WorkflowError` (TTL 30 days);
  - `DeliveryReceipt` (TTL 180 days);
  - `DeliverySuppression`;
  - `IntegrationNonce` (TTL 15 min).
- **Missed-pickup evaluation** moved from the reminder scheduler into the operations sweep
  (`modules/operations/missedPickup.js`, `runOperationsSweep → missedPickups`).

## 9. Endpoints

All endpoints are under `/api/v1/integrations/n8n`. Scopes: `events`, `delivery`, `receipts` and
`ops`.

| Method | Path                   | Signature | Scope    | Purpose                                      |
| ------ | ---------------------- | --------- | -------- | -------------------------------------------- |
| GET    | `/health`              | v1/v2     | ops      | liveness + persisted delivery owner          |
| POST   | `/jobs/claim`          | v1/v2     | delivery | claim messages (n8n owner only)              |
| POST   | `/jobs/:id/sending`    | v2        | delivery | pre-send checkpoint                          |
| POST   | `/jobs/:id/result`     | v1/v2     | delivery | delivery result (claim-token conditional)    |
| POST   | `/jobs/recover`        | v1/v2     | ops      | return expired claims                        |
| POST   | `/events/claim`        | v2        | events   | claim ready events (batch)                   |
| POST   | `/events/:id/claim`    | v2        | events   | claim one event (webhook path)               |
| POST   | `/events/:id/dispatch` | v2        | events   | routing decision → jobs                      |
| POST   | `/receipts`            | v2        | receipts | provider receipts (normalised)               |
| POST   | `/health`              | v2        | ops      | provider health / workflow heartbeat         |
| POST   | `/workflow-errors`     | v2        | ops      | workflow error report (redacted, idempotent) |
| GET    | `/config`              | v2        | ops      | operational settings (no secrets)            |
| POST   | `/reminders/run`       | v1/v2     | ops      | run the reminder scheduler                   |
| POST   | `/waitlist/evaluate`   | v1/v2     | ops      | run waitlist evaluation                      |

## 10. Limitations

- (Phase 1 state) There were no n8n workflows for the Phase 1 endpoints yet — Phase 2 adds them; no live provider has been called.
  Provider behaviour is taken from the documentation and still needs sandbox verification.
- **Resolved in Phase 2** (native Crypto-node HMAC with a Crypto credential; see
  [AUTOMATION-N8N-PHASE2.md](AUTOMATION-N8N-PHASE2.md) §1). Original note: **v2 signatures need the service token inside an n8n Code node.** With env access blocked, the
  token must come from an n8n credential. Phase 2 must solve this, for example with a credential
  read through a custom or HTTP node, or by moving to an n8n-native auth mechanism after a verified
  replacement exists.
- **No owner/admin role.** Sensitive controls are CLI-only. The vendor status view shows the owner,
  routing and handoff counts, read-only.
- Recipient ownership verification is not implemented, so the audience is restricted to the
  allowlist.
- Oracle hosting and VM allocation remain pending decisions. Nothing here was deployed.

## 11. Phase 2 requirements

> Implemented with simulated providers — see [AUTOMATION-N8N-PHASE2.md](AUTOMATION-N8N-PHASE2.md).
> Items 2–6 below remain open for Phase 3 and later.

1. **Env-free n8n workflows:**
   - event intake (webhook and sweep);
   - routing and dispatch;
   - claim → checkpoint → Brevo/WAHA → result;
   - recover;
   - health and heartbeat;
   - error workflow;
   - Brevo and WAHA receipt normalisation.

   Credentials go only in n8n's store, with v2 signing.

2. A Brevo sandbox, to verify:
   - the idempotency header placement and the casing of `duplicate_parameter`;
   - the webhook event names and their mapping to receipt statuses;
   - the webhook authentication.
3. **WAHA:** session-status health reporting, and the `message.ack` → receipt mapping.
4. Owner/admin authorization for automation controls before they are exposed in the portal.
5. Recipient verification (email and phone) before `audience = verified` is allowed.
6. Retire the Phase 10B workflows once the replacements are verified. Only then switch ownership,
   with `owner n8n`, then `routing n8n`.
