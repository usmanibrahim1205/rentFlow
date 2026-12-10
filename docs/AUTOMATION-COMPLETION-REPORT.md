# Automation completion report (Milestones A–G)

9 December 2026. Progress log: [AUTOMATION-COMPLETION-PROGRESS](AUTOMATION-COMPLETION-PROGRESS.md).

Nothing was committed, pushed, deployed or exposed. Normal delivery ownership is unchanged
(Express). n8n live delivery is off by default. No live WhatsApp message was sent, and the
existing WAHA session was not touched.

## Summary by milestone

| Milestone                                                    | Status                                     | Evidence                                                                                                                                                  | Not verified / open                                                                                                                               |
| ------------------------------------------------------------ | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A**. E-mail verification, e-mail change, password recovery | **Complete**                               | `accountSecurity.test.js`; harness `security-delivery` and `security-final` (real n8n, simulated Brevo); no secret in any n8n execution row after pruning | Real inbox receipt of a security e-mail. The Phase 4 live Brevo path is the same S4 node, already verified live once (8 Dec)                      |
| **B**. Real WAHA in n8n                                      | **Implemented; live verification pending** | `wahaAdapter.test.js`; harness `waha-failures`, `whatsapp-pacing`, `whatsapp-pacing-delays`, `quiet-hours`, `receipts` against the WAHA simulator         | Provider acceptance, actual delivery and real webhooks: needs your API key (`live-waha.mjs`). Real acks need the session's webhook pointed at n8n |
| **C**. Phone verification, WhatsApp consent                  | **Complete**                               | `phoneVerification.test.js` (12), frontend tests; WhatsApp now needs a verified phone                                                                     | A real code reaching a phone depends on B going live                                                                                              |
| **D**. Scheduled automation                                  | **Complete**                               | `scheduleOwnership.test.js`; `reminders.test.js`; harness `lifecycle`                                                                                     | —                                                                                                                                                 |
| **E**. Vendor/admin interfaces                               | **Complete**                               | `automationConsole.test.js` (8); frontend console test                                                                                                    | Only pause/resume is in the portal. Ownership, routing and allowlists stay operator-CLI only until owner/admin roles exist                        |
| **F**. End-to-end audit                                      | **Complete** (below)                       | evidence table below                                                                                                                                      | Live categories as listed                                                                                                                         |
| **G**. Legacy retirement readiness                           | **Ready; switch not made**                 | `legacyRetirement.test.js`, `n8nPhase1.test.js` ownership tests, harness `ownership-switch`                                                               | The real switch needs your authorization; the legacy path is kept                                                                                 |

## What was built

**A: account security** ([ACCOUNT-SECURITY.md](ACCOUNT-SECURITY.md))

- Single-use link tokens and codes, stored only as keyed hashes.
- Tokens travel in the URL fragment.
- Payloads sealed with AES-256-GCM and destroyed when the job ends.
- Per-IP and per-account limits; superseding; an audit trail without secrets.
- Pages: `/verify-email`, `/forgot-password`, `/reset-password`, and the account e-mail
  section.
- n8n: W13, a signed data-free wake-up plus a 1-minute sweep.
- n8n security copies S1X/S3X/S4X/S5X keep no execution data.

**B: WAHA** ([AUTOMATION-WAHA.md](AUTOMATION-WAHA.md))

- `waha.mjs` adapter, tested and inlined into S5, W7 and W9.
- Native HTTP Request nodes with a Header Auth credential.
- Simulated and live modes.
- RentFlow live gate (`N8N_LIVE_WHATSAPP_ENABLED`, `N8N_LIVE_WHATSAPP_TEST_RECIPIENTS`).
- Conservative answer classification: ambiguous answers are never resent.
- Ack mapping, with a new `sent` receipt status.

**C: phone and consent**

- 6-digit WhatsApp codes (10 min, 5 attempts).
- A number change resets verification and consent.
- Separate marketing consent, with an audited consent history.
- Codes are refused up front during quiet hours or a pause, or when WhatsApp is unavailable.

**D: schedules.** One runner per schedule (`scheduleRunner`): n8n while it routes events and
its scheduler reported within 15 minutes, RentFlow otherwise.

**E: vendor console** (Automation page)

- Health and controls: channel deliverability, pause/resume, quiet hours, pacing, limits, live
  gates, schedule owners, provider and workflow snapshots.
- Suppressed recipients and the control and security audit.
- Resolving uncertain messages without resending, with a duplicate warning.
- An "Account security" label. Security messages cannot be resent.

## F: integration evidence

| Category                             | Status                                                         | Source                                                                      |
| ------------------------------------ | -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Unit and integration (backend)       | **901/901 pass** (64 files)                                    | `npm run test -w backend`                                                   |
| Frontend                             | **283/283 pass** (26 files)                                    | `npm run test -w frontend`                                                  |
| Lint / format / build                | eslint clean; changed files formatted; `vite build` passes     | —                                                                           |
| Simulated providers, real n8n 2.49.6 | **20/20 scenarios, 122/122 checks** (run after Milestones C–E) | `integrations/n8n/phase2/evidence/run-2026-12-09-completion.json`           |
| Provider acceptance, Brevo           | Verified once (8 Dec, operator run)                            | `evidence/live-brevo-2026-12-08.json`                                       |
| Provider acceptance, WAHA            | **Not verified** (no API key in this session)                  | run `live-waha.mjs`                                                         |
| Actual delivery, e-mail              | Verified once (inbox receipt confirmed by you, 8 Dec)          | Phase 4 report                                                              |
| Actual delivery, WhatsApp            | **Not verified**                                               | `live-waha.mjs`, then confirm on the phone                                  |
| Webhooks, Brevo / WAHA               | **Simulated only**                                             | needs public HTTPS (Brevo), or your session's webhook pointed at n8n (WAHA) |

Simulated delivery is never reported as real: capture and simulator results are recorded as
`simulated` or `capture`. The live script labels its acknowledgement as simulated.

## G: legacy retirement readiness

Proven in isolation (test databases only; the real control document was not changed):

- **Express to n8n and back.**
  - Waiting jobs are adopted by the new owner.
  - A job that may already have reached the old owner's provider is parked as `uncertain`,
    never resent. This includes security messages.
  - Claimed jobs finish under their claim.
  - The losing side refuses claims (`DELIVERY_OWNER_INACTIVE`, `ROUTING_INACTIVE`).
- **Rollback.**
  - Moving to Express also returns event routing and the schedules to RentFlow, even with a
    fresh n8n heartbeat.
  - Undispatched events are returned.
  - Delivery history is kept.
  - Every step is recorded in the control history with who did it.
- **Real n8n** (`ownership-switch`): after losing ownership n8n made no provider call; Express
  (capture) delivered the new message; switching back delivered through n8n again.

To retire the legacy path later, in order:

1. Run with n8n as owner in a non-production environment for an agreed period.
2. Switch production with `npm run automation:control -w backend -- owner n8n`, then
   `routing n8n`.
3. Keep the Express sender as the rollback for at least one release.
4. Only then remove it in a separate change.

## Environment and documentation changes

- `backend/.env.example` and `deploy/env/rentflow.production.env.example`:
  - `ACCOUNT_SECURITY_KEY` and the TTL variables;
  - `ACCOUNT_RECOVERY_RATE_LIMIT_MAX`;
  - `N8N_LIVE_WHATSAPP_ENABLED` (false), `N8N_LIVE_WHATSAPP_TEST_RECIPIENTS`;
  - `N8N_SECURITY_WEBHOOK_URL`.
- `docs/API-SECURITY-MATRIX.md`: 15 new endpoints, 172 in total.
- New docs: `ACCOUNT-SECURITY.md`, `AUTOMATION-WAHA.md`.

## Secret review

- Scanned the changed and new files for API keys, private keys, WAHA key headers and real phone
  numbers. Only documented placeholders (`+923001234567` and similar) and test-only fake keys
  were found.
- Workflow exports contain credential **references** only.
- The live scripts never print or store a key or phone number.

## Your checklist, in order

1. **Review the change** (nothing is committed). Pay particular attention to the account pages
   and the Automation console.
2. **Set `ACCOUNT_SECURITY_KEY`** (32+ random characters) in your local and production env files.
   Without it, keys are derived from `JWT_SECRET`, which works but ties the two together.
3. **Live WhatsApp check** (outside 21:00–09:00 PKT), with your WAHA API key at hand. Follow
   [AUTOMATION-WAHA.md](AUTOMATION-WAHA.md#controlled-live-check-operator). You type the key into
   the temporary n8n yourself. One message goes to your own number; confirm it arrived.
4. **Optional:** run `live-brevo.mjs` again to see a password-reset e-mail in your inbox.
5. **Decide on webhooks.** Real WAHA acks need your session's webhook pointed at n8n (your
   change to make). Brevo webhooks need a public HTTPS endpoint, deferred with Oracle (Phase 3).
6. **Decide on ownership.** The legacy-retirement steps above start only on your explicit
   authorization.
7. **Oracle Cloud deployment:** deferred, as before.
