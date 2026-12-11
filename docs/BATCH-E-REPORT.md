# Batch E — Flo WhatsApp Assistant: report

Status: **implemented and verified with deterministic and simulated tests only.** It is not
production-ready until the manual configuration in §16 is done and a supervised live trial on
authorised test numbers has passed. Nothing was committed, deployed, imported into n8n or
activated. No WhatsApp message was sent and no real WAHA, n8n or Gemini service was contacted.
The progress log is `docs/BATCH-E-PROGRESS.md`.

## 1. Preliminary audit

Full table in `docs/BATCH-E-PROGRESS.md` §1. In short:

- **WAHA** was outbound only. S5 sent one paced message per claim, W9 mapped acks and _ignored
  incoming messages_, W7 reported session health. WAHA's webhook HMAC was documented but not
  configured.
- **n8n → RentFlow**: a Bearer credential found by its digest, v2 HMAC over
  timestamp/nonce/method/path/body, single-use nonces, scopes, a source allowlist and
  rate/failed-auth limits. All of it is reused unchanged.
- **Outbound safety**: a pre-send checkpoint (consent, suppression, pause, health, quiet hours
  21:00–09:00 PKT, live gate, 40/hour and 200/day caps, an atomic 30-second pacing slot,
  5/day per recipient). Uncertain WAHA results are never retried automatically.
- **Flo**: one bounded tool loop with grounding, read-only tools and atomic usage counters. Event
  Planner and proposals (website confirmation with `quoteVersion`) already existed.

## 2. Shared AI architecture

There is no second AI layer. `assistant.service.js` gains `answerForChannel()`, which calls the
same `runLoop` the website uses: same provider, limits, tool catalogue, grounding validator,
`recordProblems` and usage counters. WhatsApp differs in only three ways:

- **A server-built actor.** The model receives no identity. On WhatsApp the server passes
  `user` only when an active, revalidated link exists. Otherwise it passes `publicOwner:
{waContact}`.
- **Tool visibility.** `toolDeclarations({channel, linked})` hides account tools from public
  chats. `executeTool` refuses a tool outside its `channels` and refuses `requiresCustomer`
  tools without a user. The one exception is `planEvent`, flagged `publicOwnerAllowed`, which
  creates contact-owned plans. Refusals are audited (`authorization_failed`).
- **Output.** `whatsappInstruction()` adds channel rules: plain text, short, never claims a
  booking. `format.js` renders the grounded result (plan totals, proposal, extension estimate,
  documents, rentals, recommendations) as WhatsApp text with website links only.

One tool was added: `getMyDocuments`. It is read-only, declared only on WhatsApp for linked
chats, and uses the existing `documents.forCustomer`. The tool allowlist test now names it
explicitly, and the "no mutating tool names" assertion is unchanged.

Histories stay separate. WhatsApp turns (`WhatsappTurn`) carry a `contextEpoch`, which is bumped
on link, unlink and reset, so a reassigned number never sees earlier context. Website
`AiConversation`s are untouched.

## 3. Message lifecycle

1. **WAHA → n8n F1.** A `message` webhook arrives with its own header token and the raw body. F1
   drops `fromMe` and non-`message` events. It forwards the raw body as base64, together with
   WAHA's `X-Webhook-Hmac`, to `POST /whatsapp/inbound`, through S1X with the `conversation`
   scope.
2. **RentFlow intake** (`acceptInbound`):
   - The HMAC is verified (401 `WAHA_SIGNATURE_INVALID`) before parsing.
   - `normalizeWahaEvent` rejects events that are not `message`, other sessions, own messages,
     groups, status, broadcast, channels, LID senders, media/location/types other than text,
     empty, future (> 5 min) and stale (> 6 h) messages.
   - Bot loops are blocked: our own number (`me.id`) and ids of our own sent replies are ignored.
   - Persistent dedup by provider message id (unique index).
   - The global queue limit and a 20-message per-contact queue apply.
   - The contact is upserted, a per-contact sequence number is allocated, and the body is sealed
     (AES-256-GCM).
   - Opted-out contacts are ignored unless they send `START`.
3. **Processing** (`POST /whatsapp/inbound/:id/process`, called by F1). This step is held, with
   no AI quota spent, while n8n is not the delivery owner. A per-contact 3-minute lease lock is
   taken, then the oldest pending messages are handled in order. Commands are answered without
   AI. Consecutive texts are coalesced into **one** AI turn. Repeated calls return
   `duplicate: true`. Processed bodies are deleted.
4. **Reply.** A `NotificationJob` with origin `conversation` is created (owner n8n, sealed
   `{to,text}`, jobKey `flo:<inbound>:<kind>`). Older waiting replies to the same contact are
   superseded.
5. **Delivery.** F3 claims `origin: 'conversation'` (limit 1). The flow is S5X → S3X
   (`flo_reply` pass-through) → the **existing checkpoint** → WAHA → result, the same path every
   WhatsApp message takes. The sealed payload is wiped when the job ends.
6. **Recovery.** F2 calls `process-pending` every 2 minutes. It reopens processing stuck past
   the lock, gives up after 3 attempts (`failed`), and processes the oldest waiting senders.

## 4. WAHA inbound security

| Control                                                                               | Where                     |
| ------------------------------------------------------------------------------------- | ------------------------- |
| Webhook token (dedicated `wahaInboundWebhook` credential, separate from receipts)     | n8n F1                    |
| WAHA HMAC-SHA512 over the exact raw bytes, constant-time                              | RentFlow `verifyWahaHmac` |
| HMAC required in production (startup refuses `FLO_WHATSAPP_REQUIRE_HMAC=false`)       | `env.js`                  |
| n8n → RentFlow Bearer + v2 HMAC + single-use nonce, `conversation` scope only         | `integrationAuth.js`      |
| S1/S1X guard: the conversation credential can only call `POST /whatsapp/*`            | S1                        |
| Strict Zod body (`event` base64 ≤ 96 000, `hmac` 128 hex, no extra keys)              | routes                    |
| Session allowlist, age window, length bound (1000 chars), control characters stripped | normaliser                |
| 240/min intake limiter, per-credential limiter, failed-auth limiter                   | routes / auth             |
| No execution data in F1/F2/F3/S1X/S3X/S5X                                             | workflow settings         |
| No message text, phone or code in audit rows or logs                                  | audit / tests             |

**WAHA limitations:**

- The HMAC covers the body only: there is no timestamp or nonce. A captured, correctly signed
  body could be replayed. The replay is neutralised by provider-id dedup and the 6-hour age
  window, not by the signature.
- The HMAC key and webhook token are set in WAHA's session config, which the operator controls.
- WAHA is an unofficial WhatsApp client. See §17.

## 5. Account linking

The flow is two-sided:

1. **Issue.** On the website (session + CSRF, verified e-mail, customer, active account,
   20 requests / 15 min, 5 codes/hour), the customer gets an 8-character code. The code is shown
   once and only its hash is stored. It expires in 10 minutes. Issuing a new code cancels older
   ones.
2. **Claim.** The customer sends `LINK XXXX-XXXX` from WhatsApp. The code is single use. Five
   failures per hour lock the chat. A chat that is already linked elsewhere is refused.
3. **Confirm.** The website shows the claiming number **masked** (`•••• 4567`). The signed-in
   owner confirms or rejects within 10 minutes. Confirmation is an atomic `claimed→confirmed`
   transition. Partial unique indexes allow one active link per user and per contact (a
   concurrent second confirm gets 409). A new context epoch starts.

Protections:

- **CSRF** on every website mutation.
- **Replay and theft.** Codes are single-use and short-lived, and the owner must recognise the
  masked number.
- **Cross-account.** Challenges are found by id _and_ user (404 otherwise).
- **Unauthorised relinking.** A linked account gets 409 `WHATSAPP_ALREADY_LINKED` and must
  disconnect first.
- **Phone reassignment.** Links expire (`FLO_WHATSAPP_LINK_DAYS`, 180), contexts are separated
  by epoch, and DISCONNECT is available from either side.
- **Revalidation.** `activeLinkFor` runs before every private turn. It checks link expiry,
  account status and eligibility, and revokes when `passwordChangedAt > linkedAt`.
- **Password reset** revokes links (`revokeWhatsappLinksForUser`).
- **No account creation.** No account is ever created from WhatsApp, and linking does not sign
  anyone in to the website.

Every state is stored with timestamps and audited: `link_issued`, `link_claimed`,
`link_failed`, `link_confirmed`, `link_rejected`, `link_revoked`. Account settings show the
status and offer disconnect.

## 6. Capabilities

- **Public (not linked).** Catalogue search, details, comparison, availability, quotes,
  policies, packages and event planning. Flo introduces itself as RentFlow's AI assistant
  ("not a person") and guides the customer to register and link.
- **Linked.** Everything public, plus own account summary, rentals and statuses, details and
  timelines (pickup/return), extension estimates and status, waitlist, billing summaries and
  documents. It shows the minimum information: no staff notes and no customer–shop message
  histories (no messaging tool exists).
- **Commands, answered without AI.** HELP, STOP, START, RESET, DISCONNECT, HUMAN and LINK, with
  Roman Urdu variants (e.g. "band karo"). Commands are recognised only as the whole message.
- **HUMAN** points to the existing website messaging (`/account/messages`). There is no staff
  takeover inbox.

## 7. Event Planner reuse

`planEvent` and `findEventEquipment` are reused as they are. On WhatsApp, public plans are owned
by the contact (`AiEventPlan.waContact`, `customer: null`, `channel: 'whatsapp'`), supersede that
contact's previous plan, and can never become proposals. The formatter shows items, rental
charges, refundable deposits, total upfront, budget fit, availability limits and alternatives,
always as "estimate only, not a reservation". Revisions reuse the same plan tools with the
conversation history.

## 8. Continuation flows

- **Rental request** (linked only). `prepareRentalRequest` creates an `AiRentalProposal`
  (`channel: 'whatsapp'`, `waContact`, TTL `FLO_WHATSAPP_PROPOSAL_TTL_MINUTES` = 60). Other open
  WhatsApp proposals of the same customer and chat are superseded. The reply says
  **"NOT submitted yet"** and links to `/account/requests/<id>`.
  - That new page needs sign-in, changes nothing on open, and shows the existing
    `RentalProposalCard`.
  - Submission is the existing `POST /customer/ai/proposals/:id/confirm` (session, CSRF,
    `quoteVersion`, availability/price revalidation, idempotency). The result is
    `pending_confirmation`: the shop still approves.
  - "yes", "ok" or "done" on WhatsApp is just text (tested: no reservation is created).
- **Extension.** `getExtensionQuote` gives an estimate. The reply says "not requested yet / shop
  must approve" and links to `/account/reservations/<REF>?extendTo=<ISO>`. The page only
  pre-fills the date when it is later than the current return. The customer still asks for the
  quote and sends the request, and the shop approves.

## 9. Financial documents

`getMyDocuments` lists the linked customer's own invoices and receipts for a reservation they
own. Replies give the reservation page link only: no PDF, file, token or signed URL is sent.
Receipts exist only for recorded payments (existing document rules). PDFs remain behind the
website session.

## 10. Consent and delivery policy

- **Conversational replies vs proactive notifications.** An inbound message is never treated as
  consent: `whatsappOptIn` and `whatsappMarketing` are untouched (tested).
- **Policy `inherit_proactive_limits`** (`conversationPolicy.js`). Replies go through the
  existing checkpoint, so quiet hours 21:00–09:00 PKT, the 30-second gap, 40/hour, 200/day, the
  live gate, suppression, the channel switch and the never-resend-uncertain rule all apply. The
  per-recipient daily limit is counted by address hash, using the existing
  `recipientLimits.whatsapp.perDay`. Additional reply-only blocks:
  - `REPLY_EXPIRED` (13 h)
  - `SUPERSEDED` (a newer message exists)
  - `CONTACT_GONE` / `CONTACT_BLOCKED`
  - `OPTED_OUT`
  - `LINK_NO_LONGER_ACTIVE` / `ACCOUNT_NOT_ACTIVE` for private replies
- **Opt-out.** STOP sends only a confirmation, after which messages are not stored. START
  reactivates. The AI cannot reverse an opt-out: a plain-text request to resume is ignored
  (tested).
- **Separation from proactive code.** Conversation jobs are excluded from the Express worker,
  from owner-change adoption and from staff retry (`CONVERSATION_REPLY_NOT_RESENDABLE`).
- **UX of delayed replies, a known limitation.** With the inherited limits, replies are slow:
  at most 2 per minute shop-wide, 40/hour and 200/day, sharing the budget with notifications.
  None are sent during quiet hours. A reply still unsent after 13 hours is dropped, as is any
  reply that a newer message supersedes. The default per-recipient limit of 5/day stops a
  conversation quickly. Only one rate-limit notice is sent per window. A separate,
  operator-approved conversational policy is the intended next step (Batch F). Until then this
  is deliberately conservative.

## 11. n8n workflows and routing

| Workflow                     | Purpose                                                                                     | Execution data |
| ---------------------------- | ------------------------------------------------------------------------------------------- | -------------- |
| F1 `f1-flo-whatsapp-inbound` | WAHA `message` webhook → raw-body hand-over (S1X, conversation) → process if newly accepted | none           |
| F2 `f2-flo-whatsapp-sweep`   | every 2 min: `process-pending` (recovery, oldest first) + heartbeat                         | none           |
| F3 `f3-flo-whatsapp-replies` | every 1 min: claim 1 `conversation` job → S5X (render, checkpoint, send, result)            | none           |
| S1/S1X                       | new `conversation` credential branch, guarded to `POST /whatsapp/*`                         | S1X none       |
| S3/S3X                       | `flo_reply` pass-through (conversation WhatsApp jobs only; control chars stripped; ≤ 1600)  | S3X none       |
| W0                           | syncs the `flo_reply` template row (with `passthrough`)                                     | —              |
| W4                           | unchanged: claims `origin: 'dispatch'` only (never conversation replies)                    | —              |

**Retry safety.** S1 retries transient errors, and that is safe here: intake is deduplicated,
processing is idempotent, and claims are bound to claim tokens. WAHA sends are never retried
blindly, because the checkpoint refuses repeats (`CHECKPOINT_REPEATED`). There is a single
sender (S5/S5X).

**Regeneration.** Regenerate with `node integrations/n8n/phase2/build-workflows.mjs`, then
`npx prettier --write integrations/n8n/phase2/workflows`. The harness
(`harness/environment.mjs`) knows the new credentials and env, but it **was not run**, because
running it imports workflows into a local n8n instance, which was not authorised.

## 12. Models, indexes and endpoints

**Models** (`whatsapp.models.js`):

- `WhatsappContact` (`phoneHash` unique, sealed phone, epoch, opt-out, sequence counters,
  lease lock)
- `WhatsappInbound` (`providerMessageId` unique, `{contact, seq}` unique, sealed body, TTL 30 d)
- `WhatsappTurn` (TTL 30 d)
- `WhatsappLink` (partial unique: one active per user and per contact)
- `WhatsappLinkChallenge` (`codeHash` unique, TTL 1 d)
- `WhatsappAudit` (TTL 180 d)

**Changes to existing models:**

- `NotificationJob`: origin `conversation`, `conversation` sub-document, nullable recipient,
  indexes `{channel, attempts.addressHash, attempts.providerCalledAt}` and partial
  `{conversation.contact, status}`
- `AiRequestLog`: `waContact`, `channel`
- `AiEventPlan`: `waContact`, `channel`, index `{waContact, status}`
- `AiRentalProposal`: `channel`, `waContact`
- `AiUsageCounter`: feature `whatsapp_assistant` and allowance keys

**Endpoints:**

- n8n, `conversation` scope: `POST /integrations/n8n/whatsapp/inbound`,
  `/whatsapp/inbound/:id/process`, `/whatsapp/process-pending`. These return 404 when Flo is
  disabled.
- Customer: `GET /customer/whatsapp`, `POST /customer/whatsapp/link`,
  `POST /customer/whatsapp/link/:id/confirm`, `POST /customer/whatsapp/link/:id/reject`,
  `DELETE /customer/whatsapp/link`.

All rows are in `docs/API-SECURITY-MATRIX.md`. The route-inventory matrix test covers them
automatically.

**Frontend:**

- "Flo on WhatsApp" section on `/account`
- new route `/account/requests/$proposalId`
- `?extendTo=` pre-fill on the reservation page

## 13. Security, abuse limits and privacy

**Limits:**

- Per sender: public 6 / 10 min and 20/day; linked 12 / 10 min and 60/day.
- Global: 60/hour and 300/day.
- AI usage reservations (`whatsapp_assistant`) are returned on failure, so no quota leaks.
- Queue: 500 global and 20 per contact.
- Message length 1000; context = the last turns of the current epoch plus a bounded summary.
- Tool calls and provider calls use the existing loop limits.
- Locking is a per-contact lease. Provider failures produce a graceful reply and an audit row.
- No Redis, no paid infrastructure and no other AI provider were added.

**Audit events:**

- inbound accepted/ignored/rejected, duplicate
- authentication failure
- processed, authorization failed, proposal prepared, reply queued
- provider failure
- opt-out, reactivated
- the link events from §5

Audit rows hold ids, reasons and the last 4 digits only; tests check that no text, number or
code appears.

**Retention:**

- inbound metadata 30 d (bodies deleted on processing)
- turns 30 d
- audit 180 d
- challenges 1 d
- contacts 365 d after the last message

**Encryption claims.** Flo does **not** provide end-to-end encryption: WAHA, n8n memory and
RentFlow handle plaintext in transit between them. The phone number and the message body are
sealed at rest in RentFlow.

**Prompt injection.** The model cannot choose identity, extra tool arguments are rejected
(`INVALID_ARGUMENTS`), and grounding removes invented items and prices (tested).

## 14. Regression results

| Check                                                                              | Result                                                                                                  |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Backend full suite (`backend`, `npx vitest run`)                                   | **1209 / 1209 passed**, 80 files (baseline 1144; +56 Flo, +workflow tests, others from earlier batches) |
| Frontend full suite                                                                | **363 / 363 passed**, 33 files (baseline 354; +9 Flo)                                                   |
| ESLint backend (`src tests ../integrations/n8n/phase2`) and frontend (`src tests`) | clean                                                                                                   |
| Prettier on every changed/new file (`--end-of-line auto`)                          | clean                                                                                                   |
| Production frontend build (`npm run build`)                                        | succeeded                                                                                               |

The first full run had one expected failure: the AI tool allowlist now includes the new
read-only `getMyDocuments`. The allowlist was updated explicitly, and the mutating-name check is
unchanged. Earlier work was re-run green, including Google OAuth, wishlist, calendars, timelines
and extensions, QR, documents, reviews, messaging, website Flo, Event Planner, the automation
workflows and delivery ownership.

## 15. Simulated vs live

| Kind          | What                                                                                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Deterministic | the WhatsApp backend suite (mock/scripted AI provider, in-memory replica set), frontend suite (mocked API), normaliser and policy unit tests                                                     |
| Simulated     | n8n calls signed exactly like S1 (v2 HMAC, nonces) via supertest; WAHA envelopes and HMAC built in tests; generated Code-node source run in isolation (F1 hand-over, S1 guard, S3X pass-through) |
| Not run       | the local n8n harness (it would import workflows into an n8n instance), any real WAHA/WhatsApp, any Gemini evaluation (optional, skipped: no live AI calls were made)                            |
| Live          | nothing                                                                                                                                                                                          |

## 16. Manual configuration (before any trial)

1. RentFlow env: `FLO_WHATSAPP_ENABLED=true`, `FLO_WHATSAPP_SESSIONS=<session>`,
   `WAHA_WEBHOOK_HMAC_KEY` (≥ 32 chars, unique), `N8N_CONVERSATION_TOKEN` (unique),
   `FLO_WHATSAPP_REQUIRE_HMAC=true`, and the AI provider configured. Keep `N8N_LIVE_WHATSAPP_ENABLED`
   off or restricted to test recipients.
2. n8n credentials:
   - "RentFlow conversation – request signing (HMAC)" and "– bearer" (= the conversation token)
   - "WAHA → n8n Flo inbound webhook token" (header `X-RentFlow-Webhook-Token`, new random value)
3. Import F1–F3 and the regenerated S1/S1X/S3/S3X/W0 into n8n. Run W0 so `flo_reply` reaches
   `rf_templates`. Activate only after review.
4. WAHA session config: add a webhook to `…/webhook/waha-messages` with events `["message"]`,
   `hmac.key = WAHA_WEBHOOK_HMAC_KEY` and a custom header with the inbound token. Keep the
   existing receipts webhook separate. This changes the operator's WAHA session.
5. Set n8n `EXECUTIONS_DATA_HARD_DELETE_BUFFER=0`, as for W13.
6. Consider raising `recipientLimits.whatsapp.perDay` only once a conversational policy has
   been approved.

## 17. Limitations and WAHA risks

- **WAHA is unofficial.** It automates WhatsApp Web, against WhatsApp's terms. The number can be
  banned at any time, sessions break on WhatsApp updates, and nothing is guaranteed. Use a
  dedicated number, low volume and authorised testers first.
- **LID senders are not supported.** Newer privacy ids without a phone number are ignored, and
  those users cannot use Flo.
- Text only: no voice notes, images or attachments.
- **Reply latency** under the inherited limits (§10) can be minutes, or the next morning during
  quiet hours.
- **HMAC replay** is mitigated by dedup and the age window, not by the signature (§4).
- Linking proves control of the chat at that moment, not long-term ownership. Mitigations are
  link expiry, revocation and revalidation.
- Model quality on Roman Urdu was not evaluated against a live model.

## 18. Batch F readiness

Ready:

- a channel-aware engine
- separated contexts
- a replaceable conversational policy module
- audited linking
- n8n workflows generated and structure-tested

Batch F should:

1. Approve and implement a dedicated conversational delivery policy: its own pacing and caps,
   separate from proactive notifications.
2. Run the local n8n harness with simulated WAHA, then a supervised live trial on authorised
   numbers.
3. Do a bounded Gemini evaluation of WhatsApp answers, including Roman Urdu.
4. Decide on LID support.
5. Optionally add an operator view of WhatsApp audit and health.
