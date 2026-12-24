# Chatwoot support desk (RentFlow)

Self-hosted Chatwoot Community Edition is RentFlow's inbox for human support. It does **not**
replace any existing part: the RentFlow API keeps the business logic, Gemini stays Flo's
model, n8n stays the only WhatsApp sender (through WAHA), and Brevo stays the transactional
email provider. Chatwoot is where people read conversations, take them over, and reply.

- URL: https://support.rentflow.software (Chatwoot v4.20.3-ce)
- Account: **RentFlow** (id 1). Administrator: the RentFlow owner (user 1, super admin).
- Bridge user **RentFlow** (user 2): the API identity RentFlow uses to write into Chatwoot.
- Agent bot **Flo** (bot 1): Flo's own messages are posted as this bot.

## Inboxes

| Inbox | Id | Type | What lands there |
| --- | --- | --- | --- |
| RentFlow WhatsApp | 1 | API | Every WhatsApp message to Flo and every reply sent (Flo, notices, people) |
| RentFlow Web AI | 2 | API | Ask Flo conversations on the website (mini chat and full page) |
| RentFlow Customer Support | 3 | API | Customer ↔ shop messages and support requests |
| RentFlow Email | 4 | Email | Mail sent to support@rentflow.software |

Labels: `flo-ai`, `human-support`, `whatsapp`, `web`, `email`, `rental-inquiry`,
`account-support`, `customer-support`.

## Architecture

```
WhatsApp ─ WAHA ─ n8n F1 ─▶ RentFlow API ──(outbox, ordered, retried)──▶ Chatwoot API
                     ▲            ▲  │                                       │
                     │            │  └─ NotificationJob ─▶ n8n F3/S5X ─▶ WAHA ─▶ customer
                     │            └──── signed webhooks (message_created, status) ◀─┘
Website (Flo, Messages) ◀─────────┘
support@ ─ Cloudflare Email Routing ─ Worker ─┬─▶ Gmail (unchanged copy)
                                              └─▶ Chatwoot relay (ActionMailbox) ─▶ Email inbox
Chatwoot replies by email ─▶ Brevo SMTP relay (from support@rentflow.software)
```

Code: `backend/src/modules/chatwoot/`

- `client.js`: the REST calls (contacts, conversations, messages, labels, assignment, status).
- `bridge.js`: `ChatwootOutbox`, an outbox with one ordered stream per conversation
  (`wa:<contact>`, `web:<aiConversation>`, `msg:<conversation>`, `issue:<issue>`).
  - Message text is sealed at rest.
  - Keys are idempotent. Exponential backoff, up to 25 attempts.
  - A retry first looks for the message it may already have posted (`source_id rf:<key>`).
  - A conversation deleted in Chatwoot is replaced: the next message (or a handoff) opens a new
    one, with the same contact and labels. Earlier messages are not copied again. Notes, status
    changes and delivery states for the deleted one are skipped.
- `chatwoot.service.js`:
  - Webhook verification: HMAC-SHA256 over `timestamp.body`, a 5-minute window, a per-inbox secret.
  - Deduplication of webhook deliveries (`ChatwootWebhookEvent`).
  - Handoff, pause and resume.
  - Delivery and read status sync from NotificationJob to Chatwoot.
- `handoff.js`: detection (English, Roman Urdu, Urdu), customer-facing copy, and the
  persistent `FloHandoff` pause (one active per stream, unique index).
- `supportDesk.js`: two-way sync of customer ↔ shop messages and support requests, plus a one-time history copy.
- `worker.js`: drains the outbox every 3 s and sweeps every 30 s (expiries, delivery states).

Loop prevention: RentFlow acts on a webhook only when all of these hold:
- It is a public **outgoing** message.
- It was sent by a Chatwoot **user** (a person).
- It was not sent by the bridge user.
- It carries no `content_attributes.rentflow` marker.

Messages RentFlow writes are never echoed back. A reply stored from Chatwoot is marked
`fromChatwoot` and is not mirrored again.

### Human handoff (WhatsApp and website)

1. **Triggers:**
   - An explicit request ("talk to a human", "kisi insan se baat karni hai", "کسی انسان سے بات").
   - Repeated frustration.
   - "yes" after Flo offered a person.
   - Flo failing to resolve twice in a row.

   Unclear messages get a clarifying answer from Flo instead of a handoff.
2. **Chatwoot side:** RentFlow first delivers everything queued for the conversation. It then:
   - opens the conversation and adds `human-support`;
   - assigns it to `CHATWOOT_HANDOFF_ASSIGNEE_ID`;
   - sets custom attributes;
   - writes a private note with the reason.
3. **Flo pauses** for `FLO_HANDOFF_PAUSE_MINUTES` (60). The pause is stored in MongoDB, so it survives restarts.
4. **Customer message:** the customer gets the confirmation in their language. It is sent only once the handoff actually succeeded; otherwise the customer is told support could not be reached.
5. **Admin alerts:** WhatsApp alerts go to each distinct number in `SUPPORT_ALERT_WHATSAPP_NUMBERS`. If the list is unset, `SUPPORT_ALERT_WHATSAPP` supplies the legacy single recipient.
   - Each recipient gets their own n8n `staff_alert` job.
   - It is not subject to quiet hours, superseding or opt-out.
   - It includes customer, contact, channel, reason, time, pause end and conversation link.
   - For email, create a Chatwoot team with the intended admins and set up a **Message created** automation. Match **Private note** and content containing `Human support requested (`. Use **Send an email to team** with that team. Chatwoot uses the team members' account emails and its configured SMTP relay. Add an inbox condition if the rule should cover only WhatsApp.
6. **During the pause:** customer messages are still recorded and mirrored, and Flo does not answer. A repeated request gets one reminder and no second handoff.
7. **Agent replies** reach the customer:
   - WhatsApp: as an `agent` job sent by n8n.
   - Website: as a "RentFlow support team" message.

   Each reply extends the pause while the person is active (up to `FLO_HANDOFF_HUMAN_WINDOW_MINUTES`).
8. **Flo returns** when the conversation is **Resolved** or set to **Pending** in Chatwoot, or when the pause ends with no recent human reply. The sweep never ends a pause during an active human conversation.

WhatsApp and website pauses are separate: the stream decides.

### Identity

- **Contacts:**
  - Signed-in customers are `rf-user:<userId>`.
  - Unlinked WhatsApp numbers are `rf-wa:<contactId>`.
  - No merging by name.
- **Phone numbers:** a contact's phone is set only from a real number. WhatsApp privacy ids (LID) are never turned into a guessed number.

### Customer ↔ shop messages

- **Both directions:** every message and support request is mirrored to the Customer Support inbox. A reply typed there is stored as the shop's message through the same messaging service.
  - It takes the same checks, unread counters and live updates.
  - Staff are never named.
  - The `clientId` is `cw-<messageId>`, so it is idempotent.
- **Moderation:** a conversation locked by moderation refuses the reply and leaves a private note.
- **Read receipts:** customer reads mark the Chatwoot messages as read.
- **Flo:** never involved in this inbox.
- **Vendor portal Messages page:** switched by `CHATWOOT_VENDOR_MESSAGES`.
  - `false` (default): the built-in inbox, as before.
  - `true`: a page that links to the Customer Support inbox.

  Turn it on only after the Chatwoot path is verified. Syncing runs either way.

## Configuration

RentFlow (`/srv/rentflow/config/app/rentflow.azure.env`, merged by the release script from
the Chatwoot setup output; secrets are never printed):

```
CHATWOOT_ENABLED=true
CHATWOOT_API_URL=http://chatwoot-web:3000        # internal (edge network)
CHATWOOT_PUBLIC_URL=https://support.rentflow.software
CHATWOOT_ACCOUNT_ID=1
CHATWOOT_API_TOKEN=…      CHATWOOT_BOT_TOKEN=…
CHATWOOT_BRIDGE_USER_ID=2 CHATWOOT_HANDOFF_ASSIGNEE_ID=1
CHATWOOT_INBOX_WHATSAPP=1 CHATWOOT_INBOX_WEB=2 CHATWOOT_INBOX_SUPPORT=3
CHATWOOT_WEBHOOK_SECRET_WHATSAPP/WEB/SUPPORT=…
CHATWOOT_VENDOR_MESSAGES=false
# optional
SUPPORT_ALERT_WHATSAPP_NUMBERS=+92…,+92…  # comma-separated E.164 numbers, server-side only
FLO_HANDOFF_PAUSE_MINUTES=60  FLO_HANDOFF_HUMAN_WINDOW_MINUTES=720
```

Chatwoot (`/srv/rentflow/chatwoot`, root only): `compose.yml`, `.env` (generated by
`init-env.sh`, mode 600), `setup-workspace.rb`, `set-smtp.sh` and `backup.sh`. Postgres
and Redis are on an internal Docker network with no published ports. Rails and Sidekiq
also join `rentflow-infra_edge`, so Caddy and the RentFlow API reach `chatwoot-web:3000`.

Caddy: the `support.rentflow.software` block is in `deploy/chatwoot/Caddyfile.snippet`. It answers
404 for `/installation/*`, Chatwoot's first-run page.

DNS: `support` A 4.213.227.108, DNS only.

Email:

- **Inbound:** a Cloudflare Worker `rentflow-support-mail` (source in `deploy/chatwoot/email-worker/worker.js`).
  - Variables: `FORWARD_TO`, `RELAY_URL`, secret `RELAY_PASSWORD` (the value of `RAILS_INBOUND_EMAIL_PASSWORD` in Chatwoot's `.env`).
  - The Email Routing rules for support@ and reply@ use the action "Send to a Worker".
  - **Subaddressing** is enabled in Email Routing settings. Chatwoot sends replies with a per-conversation `Reply-To: reply+<uuid>@rentflow.software`, and with subaddressing those reach the reply@ rule. The catch-all stays off.
  - Gmail still receives every message. Only mail addressed to support@ enters Chatwoot.
- **Outbound:** Brevo SMTP relay (`set-smtp.sh`), with a separate SMTP key. This sets Chatwoot's global SMTP and the Email inbox's own SMTP. rentflow.software is already DKIM-authenticated with Brevo.

## Operations

- **Health:**
  - `https://support.rentflow.software/api` returns the version plus `queue_services` and `data_services`.
  - The containers have health checks.
- **Backups:** `/etc/cron.d/rentflow-chatwoot-backup` runs `backup.sh` daily at 02:30 UTC.
  - It writes `pg_dump -Fc`, a storage volume tarball and the `.env` into `/srv/rentflow/backups/chatwoot` (root only), kept for 14 days.
  - **Restore:**
    1. Stop rails and sidekiq.
    2. `pg_restore --clean -d chatwoot_production` inside the postgres container.
    3. Untar the storage archive into the `rentflow-chatwoot_storage_data` volume.
    4. Start the stack.
- **RentFlow release and rollback:**
  - Releases are built and rolled out by `/srv/rentflow/deploy/chatwoot-*/rollout.sh`. It builds a layered image, merges the env, checks readiness and Chatwoot reachability, and restores the previous image and env automatically on failure.
  - The backups it leaves are `compose.rentflow.yml.before-chatwoot-*` and `rentflow.azure.env.before-chatwoot-*`.
  - **Manual rollback:** copy both backups back, then `docker compose -f /srv/rentflow/config/app/compose.rentflow.yml up -d rentflow`.
  - **Quick disable without a rollback:** set `CHATWOOT_ENABLED=false` and recreate the container. Everything else keeps working; queued items wait in the outbox.
- **Before Chatwoot was installed:** `/srv/rentflow/backups/chatwoot-pre-20261213-054109/` holds the config tarball, the live Caddyfile and the app image name, plus a Caddyfile copy taken before the support block.
- **Removing Chatwoot entirely:**
  1. `docker compose --project-directory /srv/rentflow/chatwoot -f /srv/rentflow/chatwoot/compose.yml down` (add `-v` only to delete its data).
  2. Remove the Caddy block.
  3. Point the support@ routing rule back to "Send to an email" with the Gmail address.
- **If Chatwoot is down:**
  - Flo and messaging work as before, and items wait in the outbox.
  - A handoff request is answered honestly ("couldn't reach our support team") and is not recorded as done.
