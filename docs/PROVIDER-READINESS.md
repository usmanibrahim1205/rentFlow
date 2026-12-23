# Provider readiness (Phase 10B)

What it takes to move RentFlow's external notifications from local capture to real providers,
and what has — and has not — been verified. **No real email or WhatsApp message was sent in
Phase 10B.** No provider account was created and no credential was requested or used.

## Verification levels

| Level              | Meaning                                                                                         |
| ------------------ | ----------------------------------------------------------------------------------------------- |
| Implemented        | Code exists                                                                                     |
| Locally verified   | Exercised end to end on this machine with capture providers (nothing leaves the process)        |
| Simulator verified | The real adapter / n8n HTTP node called a local HTTP simulator with scripted provider responses |
| Live verified      | A real provider accepted a real request — **not done for any provider**                         |
| Not verified       | Not exercised                                                                                   |

| Capability                                                                      | Express worker     | n8n workflows      | Live                       |
| ------------------------------------------------------------------------------- | ------------------ | ------------------ | -------------------------- |
| In-app notifications                                                            | Locally verified   | n/a                | n/a (no external provider) |
| Email via Resend adapter                                                        | Simulator verified | Simulator verified | **Not verified**           |
| WhatsApp via WAHA adapter                                                       | Simulator verified | Simulator verified | **Not verified**           |
| Capture mode (development)                                                      | Locally verified   | n/a                | n/a                        |
| Provider status labels (disabled / capture / simulated / configured-unverified) | Locally verified   | —                  | —                          |

## Resend (transactional email)

### Contract checked (official documentation, read 29 Nov 2026)

Sources: resend.com/docs — _Send email_, _Introduction_, _Errors_, _Idempotency keys_, _Rate
limit_, _What email addresses to use for testing_.

| Item                              | Documented contract                                                          | RentFlow adapter (`backend/src/modules/automation/providers.js`)                |
| --------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Endpoint                          | `POST https://api.resend.com/emails`                                         | same (base URL only overridable for tests)                                      |
| Auth                              | `Authorization: Bearer re_…`                                                 | same; key never logged or returned                                              |
| User-Agent                        | requests without one may get `403`                                           | sends `RentFlow-notifications/1.0` (Phase 10B)                                  |
| Fields                            | `from`, `to` (string or ≤ 50), `subject` required; `html`, `text` optional   | `from`, `to: [one]`, `subject`, `html`, `text`                                  |
| Success                           | `{ "id": "<uuid>" }`                                                         | stored as `providerMessageId`; 2xx without id → **uncertain**                   |
| Idempotency                       | `Idempotency-Key` header, ≤ 256 chars, kept **24 hours**                     | one stable key per job (`rentflow-<hash>`), reused on every attempt             |
| Same key, same body               | original response, email not sent again                                      | safe automatic retry (simulator emulates this)                                  |
| Same key, different body          | `409 invalid_idempotent_request`                                             | **uncertain** (Phase 10B fix AUTO-10B-02 — previously "failed")                 |
| Same key in flight                | `409 concurrent_idempotent_requests`                                         | retryable                                                                       |
| Rate limit                        | 10 requests/second per team; `429 rate_limit_exceeded`; `retry-after` header | retryable, **waits ≥ `retry-after`** (Phase 10B fix AUTO-10B-01), capped at 1 h |
| Quotas                            | `429 daily_quota_exceeded` / `monthly_quota_exceeded`                        | retryable within the bounded attempt budget (6), then failed                    |
| Auth / permission / domain errors | `401`/`403` (`missing_api_key`, `validation_error`, `restricted_api_key`, …) | permanent — never retried automatically                                         |
| Validation                        | `400`/`422`                                                                  | permanent                                                                       |
| Server errors                     | `500 application_error`, `503 service_unavailable`                           | retryable (same key ⇒ no duplicate)                                             |
| Timeout / connection lost         | —                                                                            | retryable with the same key while the 24 h window is open                       |

**Retry window.** RentFlow resends an email automatically only while the key is still
deduplicated by Resend, with a one-hour safety margin (23 h after the first provider call);
after that the job becomes **uncertain** and a person decides. The documented 24-hour retention
is unchanged, so the window remains appropriate.

Note: the documentation pages disagree on whether an invalid key returns `401` or `403`; both
are treated as permanent.

### Controlled integration results (simulator verified)

`backend/tests/providerIntegration.test.js` (Express worker) and
`integrations/n8n/local-verify/phase10b-n8n.mjs` (n8n workflows) — see
[AUTOMATION-TEST-EVIDENCE.md](AUTOMATION-TEST-EVIDENCE.md). Verified: authentication header
present, body fields, idempotency key reused across attempts, provider id stored, 503/500
retried once and accepted once, 400/401/403/422 failed once without retry, 429 waits the
`Retry-After`, timeout/dropped-connection retried and **deduplicated** (accepted once),
changed-body replay → uncertain, 2xx without id or non-JSON → uncertain.

### Steps to enable live email (requires the project owner)

1. **Account** — create a Resend account (the owner, not RentFlow).
2. **Domain** — add a domain you control in _Domains_ and publish the DNS records Resend shows
   (SPF/DKIM TXT records, and the return-path / MX record it lists). Wait until it shows
   _Verified_. Without a verified domain, Resend only allows _testing_ emails **to the
   account's own address** (documented `403 validation_error`); recipients at other addresses
   are refused.
3. **API key** — create a key with _Sending access_ only, ideally restricted to that domain.
4. **Configure locally** (never paste the key into chat, tickets or commits): in
   `backend/.env` (git-ignored)
   ```
   EMAIL_PROVIDER=resend
   RESEND_API_KEY=<set locally>
   EMAIL_FROM=RentFlow <notifications@<your-verified-domain>>
   APP_BASE_URL=<the URL customers should open>
   ```
   For n8n delivery set the same values in `integrations/n8n/.env` and
   `RENTFLOW_DELIVERY_ENVIRONMENT=live`.
5. **Restart** the API; _Automation → Email_ must show "Configured (not verified)" — RentFlow
   never claims "live" or "verified" from configuration alone. (While n8n is the delivery owner
   the card describes n8n's sending instead, and `EMAIL_PROVIDER` is not used.)

### Minimal live test (only with explicit authorisation)

- **Recipient:** exactly one address the owner names and controls (without a verified domain:
  the Resend account owner's address).
- **Procedure:** with `DELIVERY_OWNER=express`, create one test customer account using that
  address, make one reservation request (→ "Request received"), let the worker run once, then
  check _Automation → Delivery jobs_ (expect "Accepted by provider", a provider reference, one
  attempt), the Resend dashboard log, and the inbox.
- **Stop conditions:** any `401/403` (fix configuration, do not retry), any unexpected
  recipient, more than one email.
- **Afterwards:** set `EMAIL_PROVIDER=capture` again unless the owner decides otherwise.
- Account limits (free-plan daily quota, 10 req/s) apply; the free daily number is not stated on
  the pages read.

## WAHA (WhatsApp HTTP API) — feasibility

**WAHA is unofficial.** Its own documentation states that it is not affiliated with or
endorsed by WhatsApp, that WhatsApp does not allow bots or unofficial clients, and that a
number may be blocked. It automates a WhatsApp Web session; it is **not** Meta's WhatsApp
Business Platform (Cloud API), which is the official route and requires a Meta business
account, an approved number and pre-approved message templates for business-initiated
messages.

| Item         | Finding (waha.devlike.pro documentation)                                                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Installation | Docker only (`devlikeapro/waha`, tags `latest`, `noweb`, `gows`, …; pin a version tag)                                                                       |
| Engines      | WEBJS (default, runs Chromium), WPP, NOWEB, GOWS (no browser, lighter) — all support `sendText`                                                              |
| Resources    | no minimum stated; browser engines are heavier                                                                                                               |
| Auth         | `X-Api-Key` header (`WAHA_API_KEY`, plain or `sha512:` hash); dashboard / Swagger have separate credentials; "do not expose WhatsApp API on public networks" |
| Session      | a session = one phone number; pairing by QR code (`/api/{session}/auth/qr`) or pairing code; persisted in a mounted `.sessions` volume                       |
| Send         | `POST /api/sendText` `{ session, chatId: "<digits>@c.us", text }` → `201` with a message object                                                              |
| Idempotency  | **none** for sending                                                                                                                                         |
| Restrictions | WhatsApp-side "reachout timelock" (error 463) and message capping (475) for new contacts                                                                     |

RentFlow's adapter matches this contract (simulator verified): `X-Api-Key`, `chatId` from the
consented E.164 phone, message id read defensively. Because WAHA has no idempotency,
**timeouts, dropped connections and 5xx are "uncertain" and never resent automatically**; only
a refused connection (nothing sent) and `429` are retried; `401/403/404/422/463/475` are
permanent.

**Local blocker:** Docker is not installed on this machine, so WAHA itself was not run.
No WhatsApp account was connected, no QR code was scanned.

**Risks to accept before any use:** possible blocking of the number (use a dedicated number,
never the owner's personal one); WhatsApp policy; session expiry and re-pairing; message caps
for new contacts; the session volume holds account credentials (protect it). For production the
official WhatsApp Business Platform is the recommended path; that would be a new adapter and
is outside the approved scope.

`WHATSAPP_PROVIDER` stays **disabled by default**.

## Required user authorisation (none given in Phase 10B)

- Creating a Resend account, verifying a domain, creating an API key.
- One live email to one named address.
- Installing Docker / running WAHA; choosing and pairing a **dedicated** WhatsApp number.
- Any live WhatsApp message.

## Safe deployment configuration

- `EMAIL_PROVIDER=capture` (development) or `resend` with a verified domain; never commit keys.
- `WHATSAPP_PROVIDER=disabled` unless the WAHA risks are accepted in writing.
- `DELIVERY_OWNER=express` unless n8n is operated; with `n8n`, set `N8N_SERVICE_TOKEN` (≥ 32
  random characters) identically in both `.env` files and keep n8n and WAHA bound to
  127.0.0.1 / a private network.
- All API instances (and n8n) must use the **same** `APP_BASE_URL` and sender: a resend whose
  rendered body differs is refused by Resend for the same key (now reported as uncertain).
- `RENTFLOW_DELIVERY_ENVIRONMENT=live` only when n8n really calls the official endpoints.

## Remaining blockers

| Blocker                                                             | Owner         | Phase                      |
| ------------------------------------------------------------------- | ------------- | -------------------------- |
| No Resend account / verified domain / key                           | project owner | live test when authorised  |
| Docker unavailable on this machine (WAHA)                           | project owner | 10D or a different machine |
| WAHA account-policy risk not accepted                               | project owner | —                          |
| `sharp` upgrade blocked by Windows Application Control (DEP-10A-01) | project owner | 10D                        |

## Phase 10D: one authorised real email test

**Status: prepared, not executed.** No real email has been sent and none may be sent without
the owner's separate, explicit authorisation naming the recipient. Credentials are never
requested or shared in chat; the owner enters them directly into the environment file.

1. **Account.** A Resend account owned by the project owner. Without a verified domain the
   only possible sender is `onboarding@resend.dev`, and Resend accepts it **only for the
   email address of the Resend account itself**; any other recipient is refused with `403`
   (Resend knowledge base, read 30 Nov 2026). To send to anyone else, verify a domain you
   control: add the DNS records Resend shows (SPF/DKIM), wait for "Verified" (often minutes,
   up to 72 h), then use any sender on that domain.
2. **API key.** Create a key with **sending access only**, restricted to that domain if a
   domain is used. Put it in the environment file of an **isolated** test environment as
   `RESEND_API_KEY`; never in git, chat, a ticket or a screenshot.
3. **Isolated environment.** A fresh, empty database (e.g. `rentflow_resendtest`) with
   `EMAIL_PROVIDER=resend`, `EMAIL_FROM` = the allowed sender, `WHATSAPP_PROVIDER=disabled`,
   `DELIVERY_OWNER=express`, `AI_PROVIDER=disabled`. Provision one vendor whose email is a
   non-deliverable address (e.g. `vendor@example.invalid`); Resend refuses it and the job
   ends `failed` — no second real email.
4. **Test recipient.** Register exactly one customer with the authorised address and make
   one reservation request. That produces one customer email ("reservation request
   received") and one vendor email (refused, see 3).
5. **Expected provider response.** `200` with `{ "id": "<uuid>" }`; RentFlow records the
   job as `delivered` with mechanism `express`, environment `live`, the provider id and one
   attempt (_Vendor → Automation → Delivery jobs_).
6. **Verify actual receipt.** Provider acceptance is **not** receipt: check the Resend
   dashboard's email log for the id (status delivered/bounced) **and** the recipient's inbox
   (including spam). Record date, recipient (masked), provider id and both observations.
7. **Stop conditions.** `401/403` other than the expected vendor refusal, any unexpected
   recipient, more than one email to the authorised address.
8. **Disable afterwards.** Set `EMAIL_PROVIDER=capture` (or `disabled`), restart, and revoke
   the key in Resend unless the owner decides to keep it for production.

## Phase 10D: WAHA deployment policy

- **Disabled by default** (`WHATSAPP_PROVIDER=disabled`) and **not** part of the production
  Compose file. RentFlow runs fully without it.
- **Implemented:** `providers.js` WAHA adapter (`POST /api/sendText`, `X-Api-Key`), phone
  normalisation, opt-in and consent checks, `uncertain` handling when a send may have happened.
- **Verified:** against the local provider simulator only (Phase 10B). **Live delivery is
  unverified**; no WhatsApp account was connected and none may be without authorisation.
- **Requirements:** Docker (not available on the development machine), a linked phone
  (QR pairing), a persistent sessions volume, and an API key; never exposed publicly.
- **Risk:** unofficial; WhatsApp does not allow unofficial clients and the number may be
  blocked. The official route is Meta's WhatsApp Business Platform (not implemented).
