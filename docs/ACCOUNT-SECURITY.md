# Account security: e-mail verification, password recovery, phone verification

Automation Milestones A and C. RentFlow owns every security decision; the delivery mechanism
(the Express worker or n8n) only carries the message.

## Flows

| Flow                     | Start                                                                   | Message                                                     | Finish                                                    |
| ------------------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| E-mail verification      | registration; `POST /auth/email/verification` (resend, signed in)       | e-mail link `/verify-email#token=…` (24 h)                  | `POST /auth/email/verify` (works signed out)              |
| E-mail change            | `POST /auth/email/change` with the current password                     | link to the **new** address; the old address stays in force | same verify endpoint; `DELETE /auth/email/change` cancels |
| Password recovery        | `/forgot-password` → `POST /auth/password/forgot` (same answer for all) | e-mail link `/reset-password#token=…` (30 min)              | `POST /auth/password/reset`; every session is revoked     |
| Phone (WhatsApp) number  | `POST /users/me/phone/verification` (signed in)                         | WhatsApp 6-digit code (10 min)                              | `POST /users/me/phone/verify`; 5 wrong codes end the code |
| WhatsApp consent history | preference changes                                                      | —                                                           | `GET /users/me/consents` (own records only)               |

Lifetimes are set by `EMAIL_VERIFICATION_TTL_HOURS`, `PASSWORD_RESET_TTL_MINUTES` and
`PHONE_CODE_TTL_MINUTES`.

## Secret handling

- Link tokens are 32 random bytes (base64url). Codes are 6 digits. Only an HMAC of each is
  stored (`AccountChallenge.secretHash`), keyed per purpose from `ACCOUNT_SECURITY_KEY`, or from
  `JWT_SECRET` when that is unset.
- A link token travels in the URL **fragment** (`#token=`). Browsers do not send fragments to
  servers, so the token never appears in access logs or `Referer` headers. The page reads it
  and posts it in the body.
- The message content is sealed with AES-256-GCM in the outbox job's `secret` field. That field
  is excluded from every query by default (`select: false`). The seal is destroyed when the job
  ends, and a sweep destroys it once the challenge expires. Capture-mode messages and
  delivery logs show the secret as withheld.
- Audit records (`SecurityAuditEvent`, kept 400 days) store the action, the outcome and short
  hashes of the address and the IP. They never store a token, code, password or full address.
- No API response contains a token or code. The test-only `secretForTests` value is returned
  only to in-process callers when `NODE_ENV=test`; no route includes it.

## Abuse limits

- Per IP: `ACCOUNT_RECOVERY_RATE_LIMIT_MAX` requests per 15 minutes on the public endpoints.
  For the token endpoints only failed attempts count.
- Per account: a 1-minute cooldown on every purpose, plus hourly and daily caps:

  | Purpose             | Per hour | Per day |
  | ------------------- | -------- | ------- |
  | E-mail verification | 5        | 10      |
  | Password reset      | 3        | 6       |
  | Phone code          | 3        | 6       |

  A throttled request is audited and answers `429` with `retryAfterSeconds`.

- A newer challenge supersedes the older ones for the same purpose, and their undelivered
  messages are withdrawn. Tokens are single-use: consumption is atomic, so two concurrent uses
  cannot both succeed.

## WhatsApp rules (Milestone C)

- WhatsApp messages need `phoneVerifiedAt`. Changing the number clears it, withdraws WhatsApp
  opt-in and marketing consent, and cancels outstanding codes.
- Confirming a code is conditional on the number being unchanged; otherwise it fails with
  `409 PHONE_CHANGED`.
- Marketing (offers and news) requires WhatsApp opt-in. Every change to consent is audited and
  shown in the consent history.
- A code is refused before anything is created when it could not arrive:
  - WhatsApp is disabled while Express owns delivery: `WHATSAPP_UNAVAILABLE`;
  - quiet hours (21:00–09:00 PKT): `WHATSAPP_QUIET_HOURS` with `retryAt`;
  - the channel is paused: `WHATSAPP_UNAVAILABLE`.

## Delivery

- A security message is an outbox job with `origin: 'security'`. It goes to the single active
  delivery owner.
- **Express:** the ordinary worker. Its capture provider withholds the secret.
- **n8n:** workflow W13 wakes on a signed, data-free webhook (`N8N_SECURITY_WEBHOOK_URL`) or a
  1-minute sweep. It claims only `origin: 'security'` jobs through S1X and sends them through
  S3X/S4X/S5X.
  - These "security copies" keep **no execution data**, so the secret never reaches n8n's
    execution history.
- Before sending, RentFlow refuses a message whose challenge has ended, has expired, or would
  expire within a minute.
- Staff cannot resend a security message (`SECURITY_MESSAGE_NOT_RESENDABLE`). The customer
  requests a new one instead.

## Tests

- `backend/tests/accountSecurity.test.js`: verification, change, recovery, limits, supersede,
  concurrency, delivery through capture and n8n, no secret leakage.
- `backend/tests/phoneVerification.test.js`: codes, attempts, number changes, consent and
  marketing, quiet hours and pause refusals.
- Real n8n: the harness scenarios `security-delivery` and `security-final`. They check that no
  execution row holds a one-time secret or wake-up token after pruning.
