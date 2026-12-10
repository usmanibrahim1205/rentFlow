# Real WhatsApp through WAHA (automation Milestone B)

> **Status (9 Dec 2026):** implemented and verified against the WAHA simulator in the real-n8n
> harness. **Live delivery is not verified.** The WAHA API key was not available to this session,
> and no live WhatsApp message has been sent. The operator runs the controlled live check
> (`live-waha.mjs`, below). Live mode is off by default on both n8n and RentFlow.

## WAHA facts used (official documentation, read 9 Dec 2026)

Pages read (waha.devlike.pro):

- `docs/how-to/send-messages/`
- `docs/how-to/sessions/`
- `docs/how-to/events/`
- `docs/how-to/webhooks/`
- `docs/how-to/security/`
- `docs/how-to/engines/`
- `docs/how-to/contacts/`
- `docs/how-to/waha-plus/`
- `docs/overview/how-to-avoid-blocking/`
- `swagger/openapi.json`

| Topic           | Documented                                                                                                                                                   | Used here                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Authentication  | API key in header `X-Api-Key`                                                                                                                                | n8n Header Auth credential (`wahaApi`); the key is stored only in n8n's encrypted credential store                     |
| Send            | `POST /api/sendText` with `{session, chatId, text}`. A phone `chatId` is the digits without `+`, followed by `@c.us`. The answer is `201` with a `WAMessage` | S5 sends exactly this. The message id is read from `id` (a string, or `{_serialized}` on WEBJS)                        |
| Session state   | `GET /api/sessions/{session}` gives `status`: `STOPPED`, `STARTING`, `SCAN_QR_CODE`, `WORKING`, `FAILED` (newer versions add `PASSKEY_*` states)             | S5 sends only while `WORKING`; W7 reports the state as provider health                                                 |
| Events          | Webhook envelope `{id, timestamp (ms), event, session, payload}`. `message.ack` acks: `-1` ERROR, `0` PENDING, `1` SERVER, `2` DEVICE, `3` READ, `4` PLAYED  | W9 maps SERVER→sent, DEVICE→delivered, READ/PLAYED→read, ERROR→failed. It ignores other sessions and incoming messages |
| Webhook auth    | Optional HMAC in `X-Webhook-Hmac` (sha512)                                                                                                                   | Not enabled: configuring it would change the operator's session (see "Not done")                                       |
| WhatsApp limits | Errors 463 (reach-out timelock) and 475 (message capping) for new contacts. The session stays `WORKING`                                                      | Classified as permanent failure plus provider marked down; no restart, no retry                                        |
| Exposure        | Never expose WAHA publicly                                                                                                                                   | Live mode accepts only loopback, a Docker service name, a private IPv4 address or https                                |
| Editions        | Core and Plus are merged since 2026.6.1                                                                                                                      | —                                                                                                                      |

**Not documented:** the error status codes and bodies of `sendText`. Answers are therefore
classified conservatively (`waha.mjs` `classifyWahaAnswer`):

| Answer                      | Outcome                                 | Resent automatically?   |
| --------------------------- | --------------------------------------- | ----------------------- |
| 2xx with a message id       | delivered (accepted)                    | —                       |
| 2xx without an id           | **uncertain**                           | never                   |
| 463 / 475                   | permanent failure; provider marked down | never                   |
| 429                         | retry later                             | yes (nothing was sent)  |
| 401 / 403 / 404 / 422       | deferred; provider marked down          | after health recovers   |
| 400                         | permanent failure                       | never                   |
| timeout, 5xx, anything else | **uncertain**                           | never; a person decides |

Staff resolve uncertain messages in the vendor portal ("It arrived" or "Close without
resending"). Neither choice sends anything.

## Configuration

**n8n (`rf_settings` data table):**

- `whatsapp_provider_mode`: `simulated` (default) or `live`.
- `waha_base_url`.
- `waha_session`: must match `^[A-Za-z0-9_-]{1,64}$`.

Simulated mode allows only a loopback http URL. A URL with a path or embedded credentials is
always refused.

**RentFlow** (defence in depth):

- `N8N_LIVE_WHATSAPP_ENABLED=false` by default.
- `N8N_LIVE_WHATSAPP_TEST_RECIPIENTS`: E.164 numbers, comma-separated; required when the gate is
  on.
- At the pre-send checkpoint, a live send to any other number is suppressed with
  `LIVE_RECIPIENT_NOT_AUTHORIZED`. With the gate off, a live send is deferred with
  `LIVE_DELIVERY_DISABLED` (certainly not sent).
- Quiet hours (21:00–09:00 PKT) and WhatsApp pacing (30 s interval, 40 per hour, 200 per day)
  apply at the same checkpoint.

## Verification evidence

| Kind                | Status                                                                                                            |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Unit                | `backend/tests/wahaAdapter.test.js`: guard, chat ids, message ids, state, every answer class, ack mapping, events |
| Simulated, real n8n | Harness scenarios through S5 with the WAHA simulator: pacing, quiet hours, outages, ambiguous answers, acks       |
| Provider acceptance | **Not verified**: needs the operator's API key                                                                    |
| Actual delivery     | **Not verified**                                                                                                  |
| Real webhooks       | **Not verified**: would require changing the session's webhook configuration                                      |

## Controlled live check (operator)

`integrations/n8n/phase2/harness/live-waha.mjs`:

- Sends **one** message to a number you control, through an isolated n8n.
- You type the WAHA key into that n8n's credential yourself; the script never reads it.
- Refuses during quiet hours.
- Never starts, stops, restarts or logs out the session, and never changes its webhooks.
- The acknowledgement it applies is **simulated** and labelled as such.
- The report holds no phone number and no key.

```powershell
$env:RF_LIVE_WHATSAPP_TEST_RECIPIENT = '+92XXXXXXXXXX'
$env:RF_LIVE_WAHA_SESSION = '<your session name>'
$env:RF_LIVE_WHATSAPP_CONFIRM = 'send-one-message'
node integrations/n8n/phase2/harness/live-waha.mjs "$env:LOCALAPPDATA\rentflow-n8n-runtime" integrations/n8n/phase2/evidence/live-waha.json
```

## Not done, deliberately

- No real WAHA webhook. Pointing the session's webhooks at n8n changes your existing session,
  which this work may not do. Production webhooks also need a reachable private address or an
  HTTPS proxy.
- No live send, and no change to the existing session (`rentflow-waha`).
