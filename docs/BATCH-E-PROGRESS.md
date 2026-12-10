# Batch E: Flo WhatsApp Assistant — progress log

Started 2026-12-10. Report: [BATCH-E-REPORT.md](BATCH-E-REPORT.md) (written at the end).

Rules for this batch: no commits, pushes, deployment, live WhatsApp, live workflow activation,
automation ownership change, production data or paid infrastructure. The many uncommitted
changes from Batches A–D are left untouched except where a file is extended (listed in §4).

## 1. Preliminary audit (what exists and is reused)

| Area                         | Finding                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| WAHA                         | Outbound only. `integrations/n8n/phase2/waha.mjs` (guard, chat ids, answer classification, ack mapping); S5 sends one paced message per claim; W9 maps acks and **ignores incoming messages**; W7 reports session health. No inbound handling existed. WAHA webhook HMAC (`X-Webhook-Hmac`, sha512) is documented but not configured (it would change the operator's session). |
| n8n → RentFlow security      | `integrationAuth.js`: source allowlist, failed-auth limiter, Bearer credential by digest, v2 HMAC over timestamp+nonce+method+path+body, single-use nonces, per-credential rate limit, scopes (`events`, `delivery`, `receipts`, `ops`). Good base; reused unchanged, plus a new `conversation` scope and optional dedicated credential.                                       |
| Delivery ownership           | Persistent `AutomationControl`. n8n endpoints refuse to deliver unless n8n is the owner. Not changed.                                                                                                                                                                                                                                                                          |
| Outbound safety              | `n8nDelivery.js`: claim → pre-send checkpoint (relevance, consent, suppression, pause, provider health, quiet hours 21:00–09:00 PKT, live gate, channel caps 40/h 200/day, atomic 30 s pacing slot, per-recipient 5/day) → result bound to claim token. WAHA is non-idempotent: uncertain results are never retried automatically.                                             |
| Consent                      | `whatsappOptIn` / `whatsappMarketing` on the user; `DeliverySuppression` by address hash; dispatch audience (allowlist/verified). Security messages (`origin: 'security'`) are a precedent for a non-notification origin with a sealed payload wiped after delivery and n8n copies (S1X/S3X/S5X) that keep no execution data.                                                  |
| Account / phone verification | `phoneVerifiedAt`, `emailVerifiedAt`, `passwordChangedAt`; password reset deletes all sessions. `USER_STATUSES` = active, disabled. HKDF-derived keys and AES-256-GCM sealing in `accountSecurity/secrets.js`.                                                                                                                                                                 |
| Flo orchestration            | `assistant.service.js` + `loop.js`: bounded loop, read-only tools, grounding validator, per-tool limits, usage counters (`usage.js`, atomic per user). `tools.js` refuses `requiresCustomer` tools unless `ctx.user.role === 'customer'`. Conversations (`AiConversation`) require a customer.                                                                                 |
| Event Planner                | `eventPlans.js` (`AiEventPlan`, customer required), `eventTools.js` (`findEventEquipment`, `planEvent`). Channel-independent services.                                                                                                                                                                                                                                         |
| Proposals                    | `AiRentalProposal` (15 min TTL, quoteVersion, idempotency key); confirm only via CSRF-protected website request (`/customer/ai/proposals/:id/confirm`); `GET /customer/ai/proposals/:id` (owner only).                                                                                                                                                                         |
| Extensions                   | `getExtensionQuote` tool (quote only); requests are created on the reservation page (Batch B `extensionRequest.service.js`).                                                                                                                                                                                                                                                   |
| Documents                    | `documents.forCustomer(user, reference)`; PDFs only through `/customer/reservations/:ref/documents/:number/pdf` (session).                                                                                                                                                                                                                                                     |
| Customer-shop messaging      | Batch C `messaging` module — separate; Flo will only point to it.                                                                                                                                                                                                                                                                                                              |
| Deployment                   | `deploy/compose.production.yml`, env examples. WAHA and n8n are on a private network.                                                                                                                                                                                                                                                                                          |

## 2. Design decisions

1. **One AI engine.** `assistant.service.js` gains `answerForChannel()` which reuses `runLoop`
   (same provider, loop limits, tools, grounding, `recordProblems`). The caller passes a
   server-built **actor** (`{channel:'whatsapp', user|null, contactId}`); the model never sees or
   chooses identity. Tools gain an explicit `channels` / `access` check in `executeTool`.
2. **Identity.** A WhatsApp sender is a `WhatsappContact` (phone hash for lookup, phone sealed
   with AES-256-GCM). It is linked to an account only through `WhatsappLink`, created by a
   two-sided challenge: website (session + CSRF) issues a code → the code arrives from the
   WhatsApp sender → the website shows the masked sender number and the signed-in user confirms
   (session + CSRF). Matching phone numbers prove nothing.
3. **Inbound authenticity.** n8n forwards the **raw WAHA body** (base64) and WAHA's HMAC header;
   RentFlow verifies the HMAC itself (when `WAHA_WEBHOOK_HMAC_KEY` is configured, required in
   production) and normalises the raw body itself. n8n's own filtering is a pre-filter only.
   Persistent dedup by provider message id; age window; session allowlist.
4. **Ordering and concurrency.** Per-contact sequence numbers, a per-contact lease lock, oldest
   unprocessed message first; messages that arrive while one is being answered are coalesced
   into the next turn (no extra AI call).
5. **Outbound.** Replies are `NotificationJob`s with a new origin `conversation` (owner n8n,
   sealed `{to, text}` payload wiped when the job ends), delivered by the **existing** S5 path
   (through the no-execution-data copies) and the **existing** checkpoint — quiet hours, live
   gate, channel caps, pacing slot, suppression all apply. Per-recipient limits are counted by
   address hash. A reply is cancelled (`SUPERSEDED`) once a newer inbound message exists, or
   after `FLO_WHATSAPP_REPLY_MAX_AGE_MINUTES`.
6. **Conversational policy** lives in its own module (`conversationPolicy.js`), currently
   `inherit_proactive_limits`: it reuses the proactive limits and adds only stricter rules. It
   can later be changed without touching proactive notification code.
7. **Public vs linked.** Unlinked contacts get catalogue/policy/event tools only; public event
   plans are owned by the contact (`AiEventPlan.waContact`) and cannot be proposed. Linked
   customers additionally get account tools, `prepareRentalRequest`, `getExtensionQuote` and a
   new `getMyDocuments`; every private turn re-validates the link and the account.
8. **No mutation from WhatsApp.** Proposal, extension and document flows end in a plain
   website link (no token in it); the website requires normal sign-in and explicit confirmation.

## 3. Progress

- [x] Audit and design (this document).
- [x] Backend: models, inbound normaliser + HMAC, linking service, channel-aware orchestration,
      formatter, conversation jobs in the delivery pipeline, routes, env.
- [x] Frontend: WhatsApp section in account settings, proposal continuation page, extension
      prefill (documents already on the reservation page).
- [x] n8n: F1 inbound intake, F2 processing/recovery sweep, F3 reply dispatcher; `flo_reply`
      template; S1 `conversation` scope; S3 pass-through. Regenerated locally, not imported.
- [x] Tests: backend (`floWhatsapp.test.js`, 56), workflow structure
      (`floWhatsappWorkflows.test.js`), frontend (`floWhatsapp.test.jsx`, 9).
- [x] Full regression, lint, format, build, report (`docs/BATCH-E-REPORT.md`).

## 4. Files changed outside the new module

Backend: `config/env.js`, `api/v1/index.js`, `automation/{integrationAuth, automation.models,
worker, control, serializers, n8nDelivery, integrations.routes, automation.schemas}.js`,
`ai/{usage, ai.models, tools, responses, proposals, assistant.service, mockProvider}.js`,
`ai/eventPlanner/{eventTools, eventPlans}.js`, `accountSecurity/accountSecurity.service.js`,
`tests/securityAdversarial.test.js` (allowlist gains the read-only `getMyDocuments`),
`.env.example`.

Frontend: `features/account/CustomerProfilePage.jsx`, `features/rental/CustomerExtension.jsx`,
`routeTree.gen.ts` (regenerated).

n8n: `phase2/{build-workflows.mjs, ids.mjs, data/message-templates.json,
harness/environment.mjs}`, regenerated `phase2/workflows/*.json`.

Docs/deploy: `docs/API-SECURITY-MATRIX.md`, `deploy/env/rentflow.production.env.example`.
