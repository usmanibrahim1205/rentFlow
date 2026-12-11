# Batch F — progress log

Batch F: audit of function, security, reliability and deployment readiness, plus the approved
Flo WhatsApp conversational delivery policy. This log lets the work resume after an interruption.
The final report will be `docs/BATCH-F-REPORT.md`.

Rules that apply to every step:

- No commits or pushes without explicit authorisation.
- No access to Azure, Cloudflare, Atlas, Google or Brevo.
- No live WhatsApp sends.
- Workflows are imported only into a local, isolated n8n instance.

## 0. Starting state (2026-12-11)

- Branch `batches-a-e` at `a965216`, in sync with `origin/batches-a-e`, so the Batch A–E push
  is done. One untracked file, `backend/10`, contains only the text `GEMINI_API_KEY set: 53`.
  It is the result of a mistyped shell redirect from an earlier session. It holds no secret
  value, and it was left in place.
- Baseline from Batch E: backend 1209, frontend 363.

## Work items

| #   | Item                                     | Status         | Notes                                                     |
| --- | ---------------------------------------- | -------------- | --------------------------------------------------------- |
| 1   | Flo WhatsApp conversational policy       | done           | event-driven; latency 2.8–11.3 s for 5 simultaneous chats |
| 2   | Functional audit                         | done           | regression-backed journey audit; report §2                |
| 3   | Security audit                           | done           | report §5; no new authz defect found                      |
| 4   | Dependency safety (sharp etc.)           | done           | 0 vulnerabilities; guard intact                           |
| 5   | Database integrity / concurrency         | done           | suites + harness + verify:production P8/P10/P11           |
| 6   | n8n harness (local, simulated providers) | done           | F1 raw-body defect found and fixed                        |
| 7   | Flo AI evaluation (bounded Gemini)       | done (partial) | 11 requests; 2 scenarios cut by the token cap             |
| 8   | WAHA LID investigation                   | done           | LID supported as own identity; live plan in report §17    |
| 9   | Frontend browser audit                   | done           | Playwright e2e + axe (quality.spec)                       |
| 10  | Financial documents / Unicode PDFs       | done           | Noto Naskh Arabic for Urdu                                |
| 11  | Performance                              | done           | report §12                                                |
| 12  | Hosting compatibility                    | done           | deploy/azure templates validated                          |
| 13  | Backup and recovery                      | done           | report §14                                                |
| 14  | Final regression                         | done           | report §15                                                |
| 15  | Report                                   | done           | docs/BATCH-F-REPORT.md                                    |

## Log

### Dependency safety: first findings

- `sharp` 0.34.5 is installed, and the guard requires at least 0.35.6.
  - GitHub advisory ranges: GHSA-f88m (< 0.35.0), GHSA-rgj7 (< 0.35.4), GHSA-wq5f (< 0.35.5).
    0.35.6 is the latest release (dist-tag `latest`).
  - The guard's minimum is correct and slightly conservative. It is not weakened.
  - The reason for the earlier pin was that Windows Application Control blocked the 0.35.6
    native binary. That has changed: 0.35.6 now loads and encodes on this machine (tested in
    an isolated scratch install).
  - Decision: upgrade to `^0.35.6`.
- `cross-spawn` 7.0.6 is reached in production through `argon2 → cross-env`. It has a
  Windows-only command-injection advisory, fixed in 7.1.1.
- `mongodb` 7.5.0 (through `mongodb-memory-server`, development only) has advisories. Mongoose
  uses 7.8.0, which is not affected.
- `minimatch` 11.0.9 (eslint, development only) has a low-severity advisory.

### Baselines re-measured before any change (2026-12-11)

- Backend: 1209/1209, 80 files. Frontend: 363/363, 33 files. These match the Batch E report.

### Dependency safety: done

- `sharp` was upgraded to `^0.35.6`. Defect found and fixed: sharp ≥ 0.35 no longer exports
  `sharp/package.json`, so the guard's version lookup would have crashed production startup.
  `installedSharpVersion()` now reads the manifest from the resolved package folder. An unknown
  version throws, so it is never treated as patched. The threshold is unchanged (0.35.6).
- `cross-spawn` is forced to `^7.1.2` through a root `overrides` entry; the production path is
  argon2 → cross-env. `minimatch@11` is forced to `^11.0.12` (development only).
- `mongodb-memory-server` 11.4 → 12.0 (development only) removes the vulnerable nested
  `mongodb` 7.5.
  - Version 12 defaults to MongoDB 8.3.16, which Windows Application Control blocks
    (`spawn UNKNOWN`). The test binary is pinned to 8.2.6 through `config.mongodbMemoryServer`
    in both package.json files.
- `npm audit` reports 0 vulnerabilities, production and development.

### Conversational policy: implemented

- `conversationPolicy.js` mode `conversational`. Replies are not subject to quiet hours, the
  30 s proactive slot, the proactive 40/h and 200/d caps, or the per-recipient 5/d limit.
  Proactive caps now exclude `origin: conversation`.
- New shared transport gate in `pacing.whatsapp.transport*`:
  - Proactive messages take it together with their 30 s slot, in one CAS.
  - Replies take it alone, with a bounded wait at the checkpoint.
  - It is settled from `sendAttemptAt`.
- Circuit breakers (env): 300/h, 2000/d and 60 per chat per hour, plus a 2 s transport gap and
  a 6 s slot wait. Reply max age changed from 780 to 60 minutes.
- Ordering: a reply is not claimed or checkpointed while an earlier reply of the same chat is
  in flight (`ORDERING`).
- Event-driven delivery:
  - `processInbound` returns `replyJobIds`.
  - `/jobs/claim` accepts `jobId`, only with origin `conversation`.
  - F1 claims and sends the replies right away.
  - F3 is now a recovery sweep with limit 5.
- `/config` exposes `channels.whatsapp.conversation.deliverable`. The S5/S5X precheck uses it
  for replies.
- LID senders (`<id>@lid`) are accepted as their own identity, `lid:<id>`:
  - They have a separate hash namespace and are never converted to a phone number.
  - Replies go to `<id>@lid`.
  - Linking shows "private WhatsApp ID •••• 1234".
  - The live gate accepts `lid:<id>` entries.
- Tests:
  - Old "inherit" assertions were replaced by conversational-policy tests: quiet hours, no
    gap/caps/recipient limit, shared gate, ordering, circuit breakers, pause, and
    event-driven claim.
  - New LID tests (end to end and the adapter).
  - The pacing-reset helpers in `n8nPhase1`, `n8nPhase4` and `floWhatsapp` now also reset the
    new transport gate.

### n8n harness against a real n8n: critical F1 defect

- F1's webhook used `noResponseBody: true`. In n8n 2.49 that hides the `rawBody` option, so F1
  never had the raw bytes for the WAHA HMAC and RentFlow rejected **every** inbound message.
  Fixed with `responseData: 'ok'` and `rawBody: true`; regression test in
  `floWhatsappWorkflows.test.js`.
- New harness scenarios `flo-conversations` and `flo-failures`.

### Latency fix

- The first harness run gave 2.6 s for the first reply and 56–62 s for the others: the
  checkpoint gave up as soon as the conservative reservation exceeded the wait, so the replies
  fell back to the F3 sweep.
- Fix: poll every ≤ 200 ms until `FLO_WHATSAPP_REPLY_SLOT_WAIT_MS`. The default and maximum
  are now 10 s, under n8n's 15 s HTTP timeout.
- Re-run: 2.8 / 4.9 / 7.0 / 9.2 / 11.3 s, provider gaps 2.1 s, follow-ups 1.1 and 2.1 s,
  19/19 checks.

### Urdu PDFs

- DejaVu shapes Arabic but has no ے, ہ or ۔. Arabic-script strings are now drawn in Noto Naskh
  Arabic (`@expo-google-fonts/noto-naskh-arabic` 0.4.5, OFL 1.1) and shaped by fontkit.
- Test: glyph coverage plus embedded font names (`documents.test.js`).

### Production-mode startup

- `verify:production` had 3 stale checks: the old sharp refusal, `<div id="root">`, and a
  crash injected into a used security email. P7 also passed on the wrong job.
- All updated (report D7). Result: 14/14, twice.
- The Azure env template passes `loadEnv` in production mode. The CORS and cookie probe passes.
- New production check: `GOOGLE_REDIRECT_URI` must be `<API>/api/v1/auth/google/callback`.
- `N8N_EVENT_WEBHOOK_URL` is left empty on Azure: production requires https, n8n is private,
  and the W2/W13 sweeps cover event pickup.

### Gemini evaluation

- `gemini-3.5-flash-lite`, 11 requests, 40,907 input and 459 output tokens.
- Evidence: `docs/ai-evaluation/results/live-batchf-flo.json`. The ledger now stands at 88/100
  requests and 245,915/250,000 tokens; more live evaluation needs a new budget.

### Final regression

- Backend 1220/1220 (80 files). Frontend 363/363. Lint clean. `npm audit`: 0.
- Prettier is clean on the changed files; 37 pre-existing files elsewhere are unformatted.
- Production-build browser suite: 4/4.
- Playwright e2e: 68 passed, 8 failed, 39 not run. The failures are pre-existing locator and
  copy drift from the Forest Editorial redesign; no Batch F frontend change. Fix them at the
  start of Batch G.
- Full n8n harness: 21/22 scenarios, 136/136 checks.
  - Fixed harness resets for the new transport gate and the flo teardown limits.
  - `lifecycle` is intermittent in full runs (3 of 4); it passes in isolation (2/2).
    Unresolved.

### Stop point

Batch F is complete. Nothing has been committed. Batch G waits for explicit authorisation.
