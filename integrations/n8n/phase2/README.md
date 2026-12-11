# RentFlow n8n workflows — Automation Phase 2

The env-free n8n workflows that replace the Phase 10B workflows in `../workflows` (now marked
LEGACY, schedule switched off). Full description, setup steps and verification results:
[docs/AUTOMATION-N8N-PHASE2.md](../../../docs/AUTOMATION-N8N-PHASE2.md).

| Path                              | What it is                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------- |
| `build-workflows.mjs`             | Generates `workflows/*.json` (production profile). `--profile test` adds harness-only triggers |
| `ids.mjs`                         | Fixed workflow and credential ids/names (no secret values)                                     |
| `workflows/`                      | 6 sub-workflows (S1–S6) and 11 main workflows (W0–W9, W12) for `n8n import:workflow`           |
| `data/routing-rules.json`         | Event type → template and channels (version-controlled source of the `rf_routing_rules` table) |
| `data/message-templates.json`     | WhatsApp text and Brevo template ids/params (source of the `rf_templates` table)               |
| `simulator/providerSimulator.mjs` | Deterministic local Brevo + WAHA simulator (127.0.0.1 only, no outbound client)                |
| `harness/`                        | Real-n8n runtime tests: `node harness/run-phase2.mjs <n8n-runtime-dir> <report.json>`          |

Regenerate after editing the builder or the data files:

```powershell
node integrations/n8n/phase2/build-workflows.mjs
```

```powershell
npx prettier --write integrations/n8n/phase2/workflows
```

Phase 2 is simulation only: the provider guard in S4/S5 refuses any provider base URL that is
not loopback while `provider_mode` is `simulated`. Delivery ownership in the normal environment
stays with Express.

**Phase 2B** ([docs/AUTOMATION-N8N-PHASE2B.md](../../../docs/AUTOMATION-N8N-PHASE2B.md)): W1 now
authenticates RentFlow's event push with the Webhook node's native **JWT Auth** (credential
`RentFlow → n8n event push – JWT verification (HS256)`, passphrase = `N8N_EVENT_WEBHOOK_TOKEN`)
instead of a header token, and S5 enforces the WhatsApp send window right before the WAHA request.
The test profile adds `T4` (sets the harness-only `test_send_delay_ms` setting).

**Phase 4** ([docs/AUTOMATION-N8N-PHASE4.md](../../../docs/AUTOMATION-N8N-PHASE4.md)): real Brevo
e-mail. `brevo.mjs` is the Brevo adapter (inlined into S3/S4/W7/W8 Code nodes, unit-tested in
`backend/tests/brevoAdapter.test.js`). `rf_settings.email_provider_mode` = `simulated` (default)
or `live` (only `https://api.brevo.com`); RentFlow additionally requires
`N8N_LIVE_EMAIL_ENABLED=true` and an authorised test recipient. `harness/live-brevo.mjs` is the
operator-run, single-message live verification.
