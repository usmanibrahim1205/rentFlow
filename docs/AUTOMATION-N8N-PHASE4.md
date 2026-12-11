# n8n Automation — Phase 4: Real Brevo Integration

> **Status (9 Dec 2026): implemented; verified against simulated providers and by one controlled
> live Brevo send (16/16 checks, inbox receipt confirmed by the operator, §6). Real Brevo webhooks
> are not verified (no public endpoint without approval), so Phase 4 is not fully complete
> (§11).** Normal delivery ownership is unchanged (Express). The one real e-mail was sent by the
> operator's own run of the live script; nothing was exposed publicly, committed or deployed.
>
> Builds on [Phase 1](AUTOMATION-N8N-PHASE1.md), [Phase 2](AUTOMATION-N8N-PHASE2.md) and
> [Phase 2B](AUTOMATION-N8N-PHASE2B.md). Phase 3 (Oracle Cloud) is deferred.

---

## Summary

| Item                | Outcome                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Real Brevo sending  | Working through n8n (S4 → `api.brevo.com`), off by default, gated on both n8n and RentFlow, test recipients only               |
| Live verification   | 16/16 checks; exactly one real e-mail; received in the test inbox (operator confirmed)                                         |
| Failure handling    | Invalid key, unauthorised IP, credits, permission, rate limit, rejection, network failure, ambiguous answers — simulated tests |
| Duplicate safety    | Live Brevo treated as non-idempotent: ambiguous outcomes are never resent automatically                                        |
| Receipts / webhooks | Brevo events mapped, deduplicated, order-safe, suppression applied — verified with simulated payloads only                     |
| Regression          | 835 backend + 272 frontend tests; 19/19 n8n scenarios (112 checks); lint clean                                                 |
| Open                | Real Brevo webhook delivery to n8n (needs a public HTTPS endpoint and your approval, or Phase 3)                               |

## 1. Pre-implementation findings

| Area                     | What already existed (kept)                                                                                                                                                                                                                               | Gap for real Brevo                                                                                                                                                                                                             |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| E-mail workflows         | W1 (signed push) / W2 (sweep) → S2 route → S4 `send-email-brevo` → S6 result; W8 Brevo receipts; W7 health                                                                                                                                                | S4 refused every non-loopback URL (`provider_mode` = `simulated` only)                                                                                                                                                         |
| Templates and routing    | `data/routing-rules.json` (20 rules), `data/message-templates.json` (18 templates, wording mirrors `backend/…/templates.js`), synced into data tables by W0                                                                                               | S4 sent **placeholder** Brevo template ids 9001–9018 + params. No such templates exist in the Brevo account                                                                                                                    |
| Provider contract        | `POST /jobs/:id/sending` checkpoint → provider → `POST /jobs/:id/result`; job status `delivered` = "provider accepted"; `providerStatus` / `confirmedDeliveredAt` = receipts, forward-only                                                                | The message id was never recorded as an explicit `accepted` provider status                                                                                                                                                    |
| Retry / recovery / dedup | RentFlow claim tokens, unique job keys, the checkpoint, lease recovery, `providerPolicy.js` (Brevo treated as idempotent for 30 min − 10 min margin; ambiguous outcomes resent with the same key)                                                         | That idempotency was **[unverified]** (Phase 2 §10.6). The current Brevo docs show `IdempotencyKey` only as an example header, with no retention or duplicate answer → resending an ambiguous **live** send could duplicate it |
| Recipient eligibility    | RentFlow chooses the recipient; consent, dispatch allowlist (`audience: allowlist`, user ids), suppression list, relevance — at dispatch, claim and checkpoint                                                                                            | No distinction between "may receive a simulated message" and "may receive a real e-mail"                                                                                                                                       |
| Receipts                 | `/receipts` (receipts-only credential): dedup by key, forward-only rank, early receipts kept and applied later, unknown ids stored unmatched, suppression on hard bounce / invalid / blocked / spam / unsubscribe                                         | Brevo's send answer returns `<id@relay>`, its webhooks send `id@relay` → a real receipt would never have matched                                                                                                               |
| Security / credentials   | v2-signed n8n → RentFlow calls, scoped credentials, replay protection, signed single-use pushes, `N8N_BLOCK_ENV_ACCESS_IN_NODE=true`, entry webhooks keep no execution data, native Brevo credential (`sendInBlueApi`) with domain restriction, redaction | —                                                                                                                                                                                                                              |

## 2. Brevo behaviour (official documentation, checked 8 Dec 2026)

Sources: developers.brevo.com — `reference/sendtransacemail`, `docs/send-a-transactional-email`,
`docs/how-it-works`, `docs/api-limits`, `docs/limit-headers`, `docs/ip-security`,
`docs/transactional-webhooks`, `reference/createwebhook`, `docs/retry-mechanism`.

| Topic            | Documented                                                                                                                                                                                     | Consequence here                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Send             | `POST https://api.brevo.com/v3/smtp/email`, `api-key` header, JSON. `subject` + `htmlContent` required without `templateId`; one body type per request. 201 `{messageId}`; 202 when scheduled  | S4 now sends rendered subject + HTML + text (no Brevo-side templates needed)                                          |
| Errors           | `{code, message}`. 400 invalid/missing parameter; 401 invalid or missing key; 402 credits/activation; 403 insufficient permission; 429 rate limit                                              | 401/402/403 = certainly not sent → deferred, provider marked down; other 4xx = rejected                               |
| Authorized IPs   | Requests from non-authorised IPs "are blocked even if the API key is valid". The exact status/message is **not documented**                                                                    | Treated as 401; an IP-mentioning message is reported as "IP not authorised" (the IP itself is never stored)           |
| Rate limit       | `x-sib-ratelimit-limit / -remaining / -reset` (reset "typically seconds"). `Retry-After` is **not documented**                                                                                 | Waits use `x-sib-ratelimit-reset`, then `Retry-After`, then 60 s                                                      |
| Idempotency      | `IdempotencyKey` appears **only as an example** custom header. Purpose, retention and duplicate answer are **not documented**                                                                  | Live Brevo is **not** treated as idempotent (§3.3). The key is still sent                                             |
| Message id       | Send answer `"<…@relay.domain.com>"`; webhook `message-id` `"…@relay.domain.com"`                                                                                                              | Both normalised to the bare id                                                                                        |
| Webhook events   | `request`, `delivered`, `deferred`, `soft_bounce`, `hard_bounce`, `invalid_email`, `blocked`, `spam`, `unsubscribed`, `error`, plus opens/clicks; fields `message-id`, `ts_event`, `ts_epoch`… | Mapped as before; opens/clicks dropped; time from `ts_epoch` (ms) or `ts_event`                                       |
| Webhook auth     | Custom `headers` on the webhook; optional `auth {type, token}` (values undocumented); IP allowlist of Brevo's ranges. **No payload signature / HMAC is documented**                            | Header token kept (no invented signature). IP allowlisting belongs at the proxy when the webhook is exposed (Phase 3) |
| Webhook delivery | Ordering not documented; 4 retries (10 min, 1 h, 2 h, 8 h); 4xx (except 429) stops retries                                                                                                     | Idempotent, order-independent receipt processing (already in RentFlow)                                                |

## 3. Architecture changes

n8n stays the orchestrator (S4 still calls Brevo with the native HTTP Request node and the native
Brevo credential); RentFlow keeps recipients, eligibility, claims, deduplication and audit. No
email engine was added to Express.

### 3.1 Explicit provider configuration (n8n `rf_settings`)

| Setting               | Values                | Default     | Meaning                                                                                                   |
| --------------------- | --------------------- | ----------- | --------------------------------------------------------------------------------------------------------- |
| `email_provider_mode` | `simulated` \| `live` | `simulated` | S4: `simulated` → loopback simulator only; `live` → **exactly** `https://api.brevo.com` and a real sender |
| `provider_mode`       | `simulated`           | `simulated` | WhatsApp (S5) only, unchanged — WAHA is out of scope                                                      |
| `brevo_base_url`      | URL                   | simulator   | must match the mode                                                                                       |
| `sender_email/_name`  | verified sender       | `.invalid`  | live mode refuses `.invalid/.test/.example` senders                                                       |

### 3.2 RentFlow's live gate (defence in depth, off by default)

S4 declares `mode` at the checkpoint (`POST /jobs/:id/sending {…, mode: 'live'}`). RentFlow then
also requires `N8N_LIVE_EMAIL_ENABLED=true` (default `false`) and that the recipient address is in
`N8N_LIVE_EMAIL_TEST_RECIPIENTS` — **after** every existing check (claim, relevance, consent,
allowlist, suppression, pause, provider health, address unchanged). Refusals: live disabled →
`deferred / LIVE_DELIVERY_DISABLED` (certainly not sent); not an authorised test recipient →
`suppressed / LIVE_RECIPIENT_NOT_AUTHORIZED`; WhatsApp live → 422. The checkpoint answer echoes
`mode`; S4 stops on a mismatch.

### 3.3 Live Brevo is non-idempotent (`brevo_live` policy)

A live checkpoint records the `brevo_live` deduplication policy on the job (`providerPolicy.js`,
`worker.markProviderCalled`). Consequences, all through the existing Phase 1 machinery:

- a second checkpoint for the same claim → 409 `CHECKPOINT_REPEATED` (an n8n retry cannot resend);
- `uncertain` (timeout, network error, 5xx, unexpected duplicate answer) stays `uncertain` for a
  person to decide — never converted to an automatic retry;
- `retryable`/`deferred` after the checkpoint is accepted only with proof that nothing was sent
  (`HTTP_4xx`, `RATE_LIMITED`); otherwise it becomes `uncertain`;
- a lease that expires after a live checkpoint is recovered as `uncertain`.

The simulated path keeps the Phase 2 `brevo` policy and contract unchanged.

### 3.4 Outcome model

| State                    | Where it is recorded                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------- |
| Request submitted        | checkpoint: `attempts[].providerCalledAt`, `provider`, policy                               |
| Provider accepted        | result `delivered` + message id → job `delivered`, **`providerStatus = accepted`**          |
| Delivered                | W8 receipt `delivered` → `providerStatus = delivered`, `confirmedDeliveredAt`               |
| Deferred / soft bounce   | W8 receipt (rank 1–2, never downgrades a later state)                                       |
| Rejected                 | result `permanent` (400 invalid parameter etc.) → `failed`                                  |
| Bounced / blocked / spam | W8 receipt → status + address suppressed for later messages                                 |
| Unknown / ambiguous      | result `uncertain` → job `uncertain` (needs a person), never resent automatically when live |

## 4. Modified and added files

| File                                                                              | Change                                                                                                                                    |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `integrations/n8n/phase2/brevo.mjs` **(new)**                                     | Self-contained Brevo adapter: content, request body, guard, answer classification, health, webhook normalisation; inlined into Code nodes |
| `integrations/n8n/phase2/build-workflows.mjs`                                     | `email_provider_mode`; S3 renders subject/HTML/text; S4 dual-mode guard, `mode` at checkpoint, adapter classification; W7, W8 use adapter |
| `integrations/n8n/phase2/workflows/*.json`                                        | Regenerated (S3, S4, W0, W7, W8 changed)                                                                                                  |
| `integrations/n8n/phase2/simulator/providerSimulator.mjs`                         | Accepts `IdempotencyKey`; records content sizes/hashes, tags, correlation; `ip401`, `credits402`, `perm403`; rate-limit headers           |
| `integrations/n8n/phase2/harness/environment.mjs`                                 | `live` and `publishOnly` options; exposes `restCall`                                                                                      |
| `integrations/n8n/phase2/harness/live-brevo.mjs` **(new)**                        | Controlled live verification (§6)                                                                                                         |
| `backend/src/config/env.js`                                                       | `N8N_LIVE_EMAIL_ENABLED` (default false), `N8N_LIVE_EMAIL_TEST_RECIPIENTS` (required and validated when enabled)                          |
| `backend/src/modules/automation/automation.schemas.js`                            | checkpoint `mode: simulated \| live` (default simulated)                                                                                  |
| `backend/src/modules/automation/n8nDelivery.js`                                   | `liveSendBlock`, live gate in `checkpoint`, `brevo_live` policy selection, `markAccepted`                                                 |
| `backend/src/modules/automation/providerPolicy.js`                                | `brevo_live` policy (not idempotent); key format for live                                                                                 |
| `backend/src/modules/automation/worker.js`                                        | `markProviderCalled(…, { policy })`                                                                                                       |
| `backend/src/modules/automation/integrations.routes.js`                           | provider status `accepted` on a message id                                                                                                |
| `backend/.env.example`, `deploy/env/rentflow.production.env.example`              | live e-mail settings (off)                                                                                                                |
| `backend/tests/brevoAdapter.test.js`, `backend/tests/n8nPhase4.test.js` **(new)** | Phase 4 coverage (§7)                                                                                                                     |

## 5. Credential and provider configuration

**Never** paste the Brevo key into a chat, a file in this repository, `.env`, a workflow, a Code
node, an expression or a data table. It belongs only in n8n's credential store (encrypted with
`N8N_ENCRYPTION_KEY`).

### 5.1 Brevo API key (n8n credential)

1. In n8n: **Overview → Credentials →** the credential with id `RfCredBrevoApi01` (name in
   `ids.mjs`, type **Brevo API** / `sendInBlueApi`). Create it with exactly that id if it does
   not exist (import a credential stub without a value, or create it in the editor and keep the
   name from `ids.mjs`).
2. **API Key:** paste the restricted key (transactional e-mail permission). Type it in the
   browser only; do not put it in a shell variable (PowerShell history keeps it).
3. **Allowed HTTP Request Domains:** `Specific domains` → `api.brevo.com` (the key cannot be sent
   anywhere else, even by a mistaken workflow).
4. Save. n8n's built-in connection test calls `GET /v3/account`; a send-only key may fail it. That
   does not prevent sending.

### 5.2 Brevo account

- **Sender:** the verified sender address goes into `rf_settings.sender_email` (data table, not a
  secret) with `sender_name` `RentFlow`.
- **Authorized IPs** (Brevo → Security → Authorized IPs): the public IP of the machine running
  n8n must be listed. A residential IP can change: if live sends start to come back as
  `deferred / HTTP_401` with "this IP address is not authorised", add the new IP in Brevo (or
  use "Email notifications" to approve it). RentFlow marks the job deferred (certainly not sent)
  and retries it later; nothing is lost or duplicated.

### 5.3 Switching e-mail to live (isolated test instance only in Phase 4)

| Where             | Setting                                                                                    |
| ----------------- | ------------------------------------------------------------------------------------------ |
| n8n `rf_settings` | `email_provider_mode = live`, `brevo_base_url = https://api.brevo.com`, `sender_email = …` |
| RentFlow env      | `N8N_LIVE_EMAIL_ENABLED=true`, `N8N_LIVE_EMAIL_TEST_RECIPIENTS=<test inbox(es)>`           |
| RentFlow control  | the test customer in the e-mail dispatch allowlist                                         |

Both sides must agree; either one alone sends nothing. In the **normal development environment
nothing changes**: Express stays the delivery owner, `N8N_LIVE_EMAIL_ENABLED` stays `false`, and no
n8n workflow is published there.

### 5.4 Brevo webhooks

A real Brevo webhook needs a public HTTPS endpoint for W8 (`/webhook/brevo-events`). Exposing the
local machine (tunnel) needs **your explicit approval** and was not done. When it is approved or
Phase 3 provides a host: create a transactional webhook (events `delivered`, `deferred`,
`softBounce`, `hardBounce`, `invalid`, `blocked`, `spam`, `unsubscribed`, `request`) with a custom
header `X-RentFlow-Webhook-Token: <value of the n8n credential "Brevo → n8n webhook token">`, and
restrict the endpoint to Brevo's published IP ranges at the proxy. Brevo documents no payload
signature, so none is assumed.

## 6. Controlled live verification

Script: `integrations/n8n/phase2/harness/live-brevo.mjs` (run by the operator; usage in the file
header and §10). It uses a throw-away database and a fresh n8n folder that are
deleted at the end, publishes no scheduled sender, sends **exactly one** real e-mail to the one
authorised test recipient, proves an allowlisted-but-unauthorised customer is refused before
Brevo, re-pushes/sweeps the event to prove no duplicate, applies a **simulated** Brevo webhook to
the real message id, and scans n8n's database/WAL, logs and RentFlow's database for any Brevo key
(`xkeysib-…`). The report contains hashes only (no address, no key, shortened message id).

**Result (run by the operator, 8 Dec 2026 19:15–19:19 UTC): 16/16 checks passed**
([`evidence/live-brevo-2026-12-08.json`](../integrations/n8n/phase2/evidence/live-brevo-2026-12-08.json)).
The real Brevo API accepted exactly one request (HTTP 201, message id recorded, environment `live`
via `api.brevo.com`, policy `brevo_live`, one provider call, template `reservation_received` v1);
the job's provider status is `accepted` with no delivery confirmation (correct: no real webhook
can reach 127.0.0.1). An allowlisted customer outside the live list was suppressed
(`LIVE_RECIPIENT_NOT_AUTHORIZED`, 0 provider calls). Re-push and sweep created no second send. A
**simulated** Brevo `delivered` webhook (bracketed id) moved the status to `delivered`; its
duplicate and an older `request` event were ignored; a wrong webhook token was refused. No
`xkeysib-` key was found in n8n's database/WAL, execution data, log or RentFlow's database. The
isolated n8n folder (with the encrypted key) and database were deleted.

**Inbox receipt:** confirmed by the operator (9 Dec 2026): the e-mail arrived in the authorised
test inbox.

**What happened along the way:**

1. The first attempt ran from the home folder instead of the project folder (module not found).
2. The second failed because n8n 2.49.6 was not installed on the operator's machine. The runtime
   used for the earlier harness runs existed only inside Claude's sandboxed session, which the
   operator's own shell cannot see. The operator installed n8n 2.49.6 in
   `%LOCALAPPDATA%\rentflow-n8n-runtime` (user-level, outside the repository).
3. The third failed at the start because the two address variables were not set in the new
   terminal window. Nothing was started or sent in any of these attempts.
4. The fourth run passed 16/16.

## 7. Security controls preserved

| Control                                           | Status in Phase 4                                                                                |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Signed n8n → RentFlow requests (v2), replay nonce | unchanged; the checkpoint's new `mode` field is inside the signed body                           |
| Signed single-use event pushes (Phase 2B)         | unchanged; re-push in the live run produced no second send                                       |
| Scoped credentials (core / receipts)              | unchanged; W8 still uses the receipts-only credential                                            |
| Single-owner processing, atomic claims            | unchanged; Express remains the owner outside the isolated environment                            |
| Recipient eligibility                             | unchanged, plus the new live gate (enabled flag + test-recipient list)                           |
| Duplicate prevention                              | strengthened for live: `brevo_live` refuses a second checkpoint and never resends ambiguity      |
| Suppression                                       | unchanged; verified for a live message (hard bounce → later dispatch skipped)                    |
| Rate limits, pacing, quiet hours                  | unchanged; Brevo 429 uses `x-sib-ratelimit-reset`                                                |
| Audit                                             | attempts record provider, environment `live`, policy, message id, template id/version            |
| Redaction                                         | provider messages replaced by fixed text (no IPs); W8 forwards no address, subject, IP or reason |
| Credential handling                               | key only in n8n's encrypted store, domain-restricted to `api.brevo.com`; scans found none        |
| `N8N_BLOCK_ENV_ACCESS_IN_NODE=true`               | unchanged; the export contains no `$env` / `process.env` (builder guard + test)                  |

## 8. Tests

| Suite                                  | Result                                                                            |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| `backend/tests/brevoAdapter.test.js`   | 17 tests (adapter + generated Code nodes)                                         |
| `backend/tests/n8nPhase4.test.js`      | 12 tests (live gate, policy, receipts)                                            |
| Backend (all)                          | 58 files, 835 tests passed                                                        |
| Frontend (all)                         | 25 files, 272 tests passed                                                        |
| Real-n8n harness (simulated providers) | 19/19 scenarios, 112/112 checks (`evidence/run-2026-12-08-phase4-simulated.json`) |

### Verification coverage

| Required check                                      | How it was verified                                                                     |
| --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Real Brevo API acceptance                           | **live** run (HTTP 201, message id)                                                     |
| Actual receipt; sender, recipient, subject, content | **live** run + operator inbox confirmation                                              |
| Invalid credentials / unauthorised IP               | simulated (unit tests on the generated S4 Code node; simulator `auth401`, `ip401`)      |
| Rate limiting                                       | simulated (`x-sib-ratelimit-reset`, short wait retried, long wait handed back)          |
| Provider rejection / network failure / ambiguous    | simulated (400 → permanent; timeout/5xx/duplicate → uncertain, never resent when live)  |
| Duplicate dispatch prevention                       | **live** (re-push + sweep) and unit (second checkpoint refused)                         |
| Recipient suppression                               | unit (hard bounce on a live message suppresses the next dispatch)                       |
| Unauthorised recipient rejection                    | **live** (allowlisted but not on the live list → suppressed, 0 provider calls) and unit |
| Provider message id persistence                     | **live** and unit (bare id stored; status `accepted`)                                   |
| Webhook authentication and validation               | simulated payload to the real W8 (wrong token refused; malformed events dropped)        |
| Duplicate and out-of-order webhooks                 | simulated payloads to the real W8 + unit                                                |
| Simulator compatibility, Phase 1–2B guarantees      | real-n8n harness 19/19 scenarios, 112/112 checks                                        |
| Credential redaction                                | **live** scan (n8n DB/WAL, execution data, log, RentFlow DB) + export test              |

## 9. Remaining limitations

1. Brevo idempotency is undocumented → live ambiguous sends need a person (by design).
2. The unauthorised-IP answer is undocumented; detection relies on the message mentioning an IP.
   Either way it is handled as "certainly not sent".
3. Real Brevo webhooks are not verified (no public endpoint without approval); receipts were
   verified with simulated payloads in Brevo's documented shape.
4. W7's account probe may report `unknown` for a send-only key (403); a 401 marks e-mail
   unavailable.
5. `brevo_template_id` is still synced into `rf_templates` (unused since Phase 4; no data change).
6. The live gate compares addresses; wider real delivery needs Phase 5 address verification.

## 10. Manual actions for the operator

- **To repeat the live check:** set `RF_LIVE_SENDER_EMAIL` and `RF_LIVE_TEST_RECIPIENT` in the
  same PowerShell window, run `live-brevo.mjs` from the project folder, and enter the key only in
  the n8n editor it opens.
- **If your public IP changes:** add the new IP in Brevo under Security → Authorized IPs.
  Otherwise live sends come back as deferred `HTTP_401`.
- **Decision needed:** approve a temporary public tunnel to test real Brevo webhooks now, or wait
  for Phase 3 hosting.
- Keep `N8N_LIVE_EMAIL_ENABLED=false` in every normal environment until an approved ownership
  transition.

## 11. Phase 4 acceptance criteria

| Criterion                                                                              | Status                     |
| -------------------------------------------------------------------------------------- | -------------------------- |
| Real Brevo replaces the simulator in n8n, simulator kept for tests                     | ✅                         |
| Explicit simulated/live configuration, live off by default                             | ✅                         |
| Credentials only in n8n's encrypted store, never in repo or logs                       | ✅                         |
| Existing templates and routing reused; no new e-mail types                             | ✅                         |
| Accepted / delivered / deferred / rejected / bounced / blocked / unknown distinguished | ✅                         |
| No blind retry of ambiguous submissions                                                | ✅                         |
| Webhook handling (auth, validation, idempotency, ordering, suppression, redaction)     | ✅ simulated payloads      |
| Real Brevo webhook delivery verified                                                   | ❌ needs a public endpoint |
| Real delivery limited to authorised test recipients                                    | ✅                         |
| Live send accepted and received                                                        | ✅                         |
| All previous tests and guarantees preserved                                            | ✅                         |
| Out of scope untouched (WAHA, Phase 5, Oracle, dashboards, legacy)                     | ✅                         |

**Phase 4 is complete except real Brevo webhook verification.**
