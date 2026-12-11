# n8n Automation — Phase 2B: Final Reliability and Security Hardening

> **Status:** both Phase 2 findings resolved and verified against a real n8n 2.49.6 runtime with
> simulated providers, 8 Dec 2026. **Normal delivery ownership is unchanged (Express).** No real
> e-mail or WhatsApp message was sent, no provider was called, nothing was deployed, no commit was
> made. Phase 3 has **not** been started and needs explicit approval.
>
> Builds on [Phase 2](AUTOMATION-N8N-PHASE2.md) (conditionally accepted) and
> [Phase 1](AUTOMATION-N8N-PHASE1.md).

Evidence legend as in Phase 2: **[runtime]** real n8n process against the real RentFlow API and
an isolated database; **[unit]** backend test; **[static]** checked in generated files.

---

## 1. Root causes

### Finding 1 — WhatsApp pacing was enforced at claim time

RentFlow's atomic pacing gate (`pacing.whatsapp.nextAllowedAt`) was taken in `POST /jobs/claim`.
Between the claim and the WAHA request, S5 renders the message (S3), reads `/config`, checks the
WAHA session and calls the checkpoint, so the request reached WAHA after a **variable** delay.
Two consecutive provider requests were therefore `interval − (delayₙ − delayₙ₊₁)` apart. Phase 2
measured 29.58 s and 29.82 s for a 30 s interval. A slow step (for example a slow session check)
could shrink the gap much further: a message claimed at `t`, delayed 8 s, then sent at `t + 8`,
would let the next one go at `t + 30`, i.e. 22 s later (measured below).

### Finding 2 — a reusable webhook token could persist in n8n's execution storage

The RentFlow → n8n push (W1) was authenticated by a static header (`X-RentFlow-Token`). n8n's
Webhook node copies request headers into the trigger output, so the reusable token was written to
`execution_data` before n8n deleted the unsaved run. Rows were removed by the prune cycle, but the
bytes could survive in SQLite free pages/WAL (Postgres: until vacuum), and anyone who obtained them
could forge pushes indefinitely.

---

## 2. Correction 1 — pacing at the send attempt

n8n stays the only orchestrator and WAHA is still called by n8n's HTTP Request node. There is no
custom sending engine. The existing claim, checkpoint and result endpoints are reused.

| Step                  | Where                                                                   | Behaviour                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claim (advisory only) | `claimMessages`                                                         | No slot is taken. A WhatsApp message is not handed out while the slot is reserved or another WhatsApp message is between claim and result (`blocked.whatsapp = PACING`, with `until`). This avoids needless work, but it is not the authority                                                                                                                                     |
| **Slot taken**        | `checkpoint` (`POST /jobs/:id/sending`), last RentFlow call before WAHA | After every existing re-check (claim, relevance, consent, audience, suppression, pause, provider health, **quiet hours**, address change, window), then the **channel caps**, an atomic compare-and-set on the control document: `nextAllowedAt <= now` → `nextAllowedAt = now + 10 s send window + interval`, `slotHolder = jobId:attempt`. Only then is the checkpoint recorded |
| Not yet               | same                                                                    | `{proceed: false, status: 'paced', attemptUsed: false}`. The claim is handed back **without using a delivery attempt**: the attempt opened by the claim is removed (`$pop`, `attemptCount − 1`), status `deferred`, `nextAttemptAt = nextAllowedAt`, `deferral.reason = PACING` (the deferral counter is not increased). The old claim token can no longer act                    |
| Send window           | S5 `Checkpoint decision` → `Send window guard`                          | The checkpoint answer carries `sendWithinMs` (5 s). The guard runs **immediately before** the HTTP Request node. If the window has passed, nothing is sent and S5 reports `deferred / SEND_WINDOW_MISSED`, which counts as "certainly not sent": the attempt budget is kept, `providerCalledAt` is cleared and the slot is handed back. Otherwise it stamps `sendAttemptAt`       |
| Result                | `POST /jobs/:id/result` → `settleWhatsappSlot`                          | Carries `sendAttemptAt`. RentFlow clamps it to `[checkpoint, checkpoint + 10 s, now]`, stores it on the attempt, and sets `nextAllowedAt = sendAttemptAt + interval`. Only the slot holder can settle the slot                                                                                                                                                                    |
| Crash / no result     | —                                                                       | The conservative reservation (`checkpoint + 10 s + interval`, i.e. measured from the **latest** moment the request may have started) stays. The next message waits for it. Lease recovery is unchanged (WAHA after a checkpoint → `uncertain`, never resent)                                                                                                                      |

Why this holds under concurrency and delays:

- **Concurrent dispatchers:** only one compare-and-set can win per slot; losers are released
  without an attempt. The claim-time check only reduces losers.
- **Variable delays before the checkpoint** (render, config, session check, n8n queueing) no
  longer matter: the slot is taken after them.
- **Variable delays after the checkpoint** are bounded by the 5 s window (n8n side) inside a 10 s
  reservation (RentFlow side). The next slot is measured from the reported start of the request.
  So consecutive send attempts are ≥ interval apart whether or not a result arrives.
- **Unchanged:** channel hourly/daily caps (now also re-checked at the checkpoint), per-recipient
  daily limits (claim), quiet hours / pause / consent / suppression / relevance (claim and
  checkpoint), and uncertain-delivery protection (WAHA is never retried after a checkpoint; the
  second checkpoint for a claim is still refused).
- **Not changed:** the configured interval (30 s default); Brevo e-mail behaviour; legacy jobs.

**Clocks — what is and is not guaranteed.** `sendAttemptAt` is taken from n8n's clock
immediately before its HTTP Request node starts. RentFlow clamps it into the checkpoint window, so
a skewed n8n clock can shift the next slot by at most the window, and only on the cautious side if
n8n runs ahead. On one host (the target deployment) the clocks are the same. What is enforced is
the **application-side send-attempt** spacing. When the request actually **arrives** at WAHA, and
when WhatsApp delivers it, depends on the network and the provider. Those times cannot be
guaranteed. They are measured below on loopback only.

**Files:** `backend/src/modules/automation/n8nDelivery.js` (slot, release, settle),
`n8n.models.js` (`slotHolder`, `slotTakenAt`, `lastSendAttemptAt`), `automation.models.js`
(`attempts.sendAttemptAt`), `automation.schemas.js` (`sendAttemptAt` on results),
`integrations.routes.js` (settle on result), `providerPolicy.js` (`SEND_WINDOW_MISSED` = certainly
not sent); workflows S5 (window guard, `sendAttemptAt`) and S6 (forwards it).

## 3. Correction 2 — signed event pushes

**Mechanism (native n8n, no extra infrastructure):** the Webhook node's built-in **JWT Auth**
(`jwtAuth` credential, passphrase key, algorithm pinned to HS256), available in n8n 2.49.6.

| Layer                                              | Check                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| RentFlow signs (`signEventPush`)                   | One JWT per push: `iss: rentflow`, `aud: rentflow-n8n-event-intake`, `sub`/`evt` = event id, `etype` = event type, `mth: POST`, `jti` = 128-bit random, `iat`, `exp = iat + 60 s`. Sent as `Authorization: Bearer <jwt>`; body stays `{eventId, type}`. The secret (`N8N_EVENT_WEBHOOK_TOKEN`, name kept) is never transmitted                |
| n8n Webhook node (native)                          | Signature, algorithm (HS256 only, `alg: none` refused) and expiry verified with the encrypted credential **before any execution starts**: missing token 401, otherwise 403                                                                                                                                                                    |
| W1 `Check push claims`                             | Issuer, audience, method, lifetime ≤ 60 s, not expired, not issued in the future, jti and event id format, and **body = signed claims** (exactly `eventId`, `type`; nothing extra). Any defect → 401 + report through W12                                                                                                                     |
| RentFlow `POST /events/:id/claim` with `pushToken` | Verifies the JWT **again** with its own copy of the secret (issuer, audience, expiry, lifetime, event id = `:id`), then stores `event-push:<jti>` in the existing unique-key nonce collection (TTL 15 min ≫ 60 s lifetime). A second use → **409 `PUSH_REPLAYED`**, atomically, even for parallel replays. The claim is still v2-signed by S1 |
| W1 answer                                          | `Respond to Webhook` after the claim: 202 (claimed, or a valid push for an event already claimed/dispatched), 409 replay, 401 invalid, 503 RentFlow unreachable (RentFlow re-pushes with a fresh token; W2's sweep remains the fallback)                                                                                                      |

What n8n stores of a push is the single-use JWT, which expires after 60 s and contains only the
event id and type. That is not a reusable credential. The signing secret exists only in RentFlow's
environment and in n8n's encrypted credential store. It does not appear in workflow JSON, Code
nodes, expressions, data tables, execution data or logs (scanned, §5).

**Preserved:** n8n → RentFlow v2 signing (S1, unchanged); `N8N_BLOCK_ENV_ACCESS_IN_NODE=true`;
entry-workflow execution-data settings (W1 still saves nothing in production); the re-push loop
with backoff; the W2 schedule sweep; the sweep claim path without a push token.

**Not changed (out of scope, still a limitation):** the provider webhooks (W8 Brevo, W9 WAHA)
still use provider-defined header tokens (§7).

**Files:** `integrationAuth.js` (`signEventPush`, `consumeEventPush`), `handoff.js` (notifier),
`automation.schemas.js` (`pushToken`), `integrations.routes.js` (`/events/:id/claim`), `env.js`
(comment), `.env.example`, `deploy/env/n8n.env.example`; workflows W1 and `ids.mjs` (credential
`RentFlow → n8n event push – JWT verification (HS256)`, type `jwtAuth`).

**Setup change:** in n8n, replace the old Header Auth credential for the event webhook with a
**JWT Auth** credential: key type _Passphrase_, secret = `N8N_EVENT_WEBHOOK_TOKEN`, algorithm
_HS256_, with the id/name from `ids.mjs`. Then re-import W1. Old (header-token) pushes are refused.

---

## 4. Actual pacing measurements [runtime]

Interval 30 s. "Send attempt" = n8n's timestamp immediately before the WAHA HTTP Request node
(application side). "Arrival" = the simulator's receipt time on 127.0.0.1 (provider side, loopback
only). Source: `evidence/run-2026-12-08-phase2b-final.json`.

Scenario `whatsapp-pacing`: three WhatsApp messages queued together, with dispatchers firing
repeatedly.

| Gap       | Claim    | Checkpoint (slot) | Send attempt (n8n) | Arrival (simulator) | Attempts used |
| --------- | -------- | ----------------- | ------------------ | ------------------- | ------------- |
| msg 1 → 2 | 33.335 s | 32.111 s          | **32.166 s**       | **32.174 s**        | 1 each        |
| msg 2 → 3 | 31.765 s | 31.547 s          | **31.496 s**       | **31.486 s**        | 1 each        |

Send attempt → arrival latency was 14 ms, 22 ms and 12 ms on loopback. Phase 2 measured 29.58 s and
29.82 s for the same interval; both gaps are now ≥ 30 s. The check is strict: it fails if a gap is
below 30 s.

Extra ~1–3.7 s above 30 s comes from the harness firing dispatchers every 2–3 s (the schedule
granularity), not from the gate.

**Artificial delays** (scenario `whatsapp-pacing-delays`):

| Case                                                                      | Measured                                                                                       | What the old rule would have allowed                 | Result |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ------ |
| Slow step **before** the checkpoint (session check answered 6 s late)     | claim → send 7.357 s for message A; next gap 32.736 s (send attempt) / 32.735 s (arrival)      | Claim-time gate: 30 − 7.357 = **22.643 s**           | pass   |
| Slow step **after** the checkpoint, inside the window (3 s harness delay) | checkpoint → send 3.13 s; next gap 31.187 s (send attempt) / 31.182 s (arrival)                | Checkpoint-only gate without settlement: **26.87 s** | pass   |
| Slow step **after** the checkpoint, **past** the 5 s window (7 s delay)   | not sent: `deferred / SEND_WINDOW_MISSED`, 0 provider calls, no attempt used, slot handed back | Would have sent outside the reserved window          | pass   |

The delays are introduced only by test-profile nodes (`TEST delay? (harness only)`, a Wait node)
and a simulator control (`POST /__session-delay`). Neither exists in the production export.

**Concurrency** (unit and runtime): parallel dispatchers each reached the checkpoint; exactly one
compare-and-set won per slot, the others were released as `paced` with `attemptUsed: false` and
their attempt removed. **Crash** (scenario `crash-recovery`): n8n was killed after a WhatsApp
checkpoint (12:25:10.863 UTC); the next WhatsApp checkpoint came at 12:26:36.874, after the full
reservation (10 s + 30 s) had passed, and the interrupted message was marked `uncertain` and not resent.

## 5. Runtime test results [runtime]

Final run: `integrations/n8n/phase2/evidence/run-2026-12-08-phase2b-final.json`. n8n 2.49.6 (SQLite),
real RentFlow API on 127.0.0.1, an in-memory MongoDB replica set and the provider simulator. 8 Dec 2026,
12:12–12:30 UTC, 1,114 n8n executions. **19/19 scenarios, 112/112 checks passed.**

| Scenario                | Checks | Scenario                 | Checks |
| ----------------------- | ------ | ------------------------ | ------ |
| setup-config-sync       | 3/3    | whatsapp-pacing-delays ★ | 7/7    |
| signing                 | 5/5    | brevo-retries            | 9/9    |
| webhook-intake          | 7/7    | waha-failures            | 7/7    |
| missed-webhook-fallback | 3/3    | receipts                 | 8/8    |
| concurrent-intake       | 4/4    | workflow-errors          | 5/5    |
| signed-push-security ★  | 7/7    | lifecycle                | 6/6    |
| policy-gates            | 5/5    | crash-recovery           | 10/10  |
| provider-health         | 7/7    | ownership-switch         | 5/5    |
| quiet-hours             | 3/3    | security-final           | 6/6    |
| whatsapp-pacing         | 5/5    |                          |        |

★ = new in Phase 2B. The original 17 scenarios now have 98 checks; Phase 2 had 91. The extra checks
are the strict pacing gaps, the crash reservation checks and the push-token checks.

**Signed pushes** (scenario `signed-push-security`, sent to the real W1 webhook):

| Push                                         | n8n answer                | Event claimed?      |
| -------------------------------------------- | ------------------------- | ------------------- |
| No token                                     | 401 (Webhook node)        | no                  |
| Wrong key                                    | 403 (Webhook node)        | no                  |
| Expired                                      | 403 (Webhook node)        | no                  |
| Tampered claims (signature broken)           | 403 (Webhook node)        | no                  |
| `alg: none`                                  | 403 (Webhook node)        | no                  |
| Correctly signed, lifetime > 60 s            | 401 (`Check push claims`) | no                  |
| Valid token, body changed / extra body field | 401 (`Check push claims`) | no                  |
| Valid                                        | 202                       | yes, once           |
| Same token replayed                          | 409 `PUSH_REPLAYED`       | no (`claimCount` 1) |
| Event whose push expired (missed webhook)    | —                         | yes, by W2's sweep  |

**Secret leakage** (scenario `security-final`, scanning the n8n SQLite database including WAL,
logs, workflow JSON, data tables and execution data): the event-push signing secret was found
**nowhere**. 55 push JWTs were found, all in S1 execution data (the test profile saves successful
executions; production does not), all with a 60 s lifetime, all expired or already consumed. The
harness test-trigger token appears in the test database; it exists only in the test profile. The
Brevo/WAHA header tokens are still measured as before (limitation 4).

**Changed assertions** (each a consequence of the corrections, not a relaxation):

- The notifier test now checks for a verifiable JWT and that the secret is **absent** from headers
  (previously it checked for `X-RentFlow-Token`).
- The concurrent-claim unit test previously expected exactly one claimed WhatsApp message. The
  claim is now advisory, so the test asserts one **checkpoint** winner instead.
- `workflow-errors`: a malformed push is now refused with 401 by `Check push claims`.
- `crash-recovery`: the round with two WhatsApp messages in flight is split into two sequential
  rounds, because only one can now be in flight. Reservation checks were added.
- `security-final`: the old header-token check was replaced by the signing-secret scan and the
  JWT lifetime / consumed-or-expired check.

## 6. Regression test results

Run one after another on 8 Dec 2026:

| Suite                              | Result                                                                                                                                 |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Backend (`vitest run`)             | **56 files, 806 tests passed** (includes 36 in `n8nPhase1.test.js`: pacing, settlement, crash reservation, caps, 10 signed-push cases) |
| Frontend (`vitest run`)            | **25 files, 272 tests passed**                                                                                                         |
| Lint (`eslint .`)                  | clean                                                                                                                                  |
| Format (`prettier --check .`)      | clean except the root `README.md`, which already failed before this phase and was not touched                                          |
| Production build (`npm run build`) | succeeded                                                                                                                              |
| n8n runtime harness                | 19/19 scenarios, 112/112 checks (§5)                                                                                                   |

The production workflow export was regenerated (17 workflows) and contains none of the test-profile
nodes.

## 7. Remaining limitations

1. **Network and provider timing are not guaranteed.** Pacing is enforced for the application-side
   send attempt. Arrival at WAHA and delivery by WhatsApp depend on the network and the provider;
   they were measured on loopback only.
2. **Clock assumption.** `sendAttemptAt` comes from n8n's clock. It is clamped to the checkpoint
   window, so skew can shift a slot by at most 10 s. The target deployment runs both on one host
   (one clock); with separate hosts, NTP is required.
3. **Throughput.** A crashed WhatsApp execution holds the slot for up to 10 s + interval. One
   WhatsApp message is in flight at a time (the Phase 2 crash round with two in flight is now two
   separate rounds, by design).
4. **Provider webhooks (W8/W9)** still authenticate with header tokens chosen by the providers'
   webhook features. The Phase 2 measurement still applies: rows are deleted by the prune cycle,
   but bytes may remain in free pages until reused or vacuumed. Proposal for Phase 3: WAHA's HMAC
   webhooks, Brevo token rotation plus an IP allowlist at the proxy.
5. **Unauthenticated load on W1.** Invalid pushes are refused by the Webhook node before any
   execution, but they still reach n8n. Keep W1 reachable only from RentFlow's network or proxy
   (deployment, Phase 3).
6. **SQLite, not Postgres** for n8n (unchanged from Phase 2); Phase 3 must repeat the harness on
   Postgres.
7. **Accelerated time** in some scenarios (lease expiry moved forward in the isolated database), as
   in Phase 2.
8. Phase 2's **[unverified]** provider behaviours (Brevo idempotency, WAHA status names) still need
   a real sandbox.

## 8. Coursework evidence

Captured from a throw-away local n8n editor (127.0.0.1, test profile, simulated providers). It was
deleted afterwards. The screenshots show canvases only: no data panels, credentials, tokens, phone
numbers or e-mail addresses. Nodes labelled "TEST … (harness only)" exist only in the test profile.

| #   | File                                                                                                        | Shows                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1   | [01-w1-signed-event-intake-and-routing.png](evidence/n8n-phase2b/01-w1-signed-event-intake-and-routing.png) | W1 event intake: JWT-verified webhook, claim check, claim, answer to RentFlow, routing to S2           |
| 2   | [02-s5-reusable-whatsapp-subworkflow.png](evidence/n8n-phase2b/02-s5-reusable-whatsapp-subworkflow.png)     | Reusable provider sub-workflow S5: checkpoint → send window guard → WAHA send → classify → report (S6) |
| 3   | [03-w4-scheduled-whatsapp-dispatcher.png](evidence/n8n-phase2b/03-w4-scheduled-whatsapp-dispatcher.png)     | Scheduled automation W4: schedule trigger → heartbeat and claim (S1) → send through S5                 |
| 4   | [04-s5-successful-simulated-execution.png](evidence/n8n-phase2b/04-s5-successful-simulated-execution.png)   | A successful S5 execution (1.2 s) against the simulator, green path to "Report result"                 |

## 9. Confirmations

- **No real messages were sent.** Every provider request went to the 127.0.0.1 simulator, which has
  no outbound client; S4/S5 refuse non-loopback provider URLs while `provider_mode` is
  `simulated`. No provider account, credential or live API was used.
- **Normal delivery ownership unchanged:** Express remains the active owner and RentFlow the
  router outside the isolated test database; no routing or ownership setting was changed.
- No Oracle provisioning, Docker or PostgreSQL installation, deployment, publishing, commit or
  push. No legacy component deleted, no new product feature, no frontend change.
  `N8N_BLOCK_ENV_ACCESS_IN_NODE` stays `true`.

## 10. Readiness for Phase 3

Both Phase 2 findings are corrected, and every required runtime check passed against a real n8n
runtime. The checks cover send-attempt pacing, concurrent dispatchers, artificial delays, crashes,
signed, expired, tampered and replayed pushes, secret leakage and missed-webhook recovery. All 17
Phase 2 scenarios were re-run, and the regression suites, lint and build pass. **Phase 2 can be
considered complete**, with the limitations in §7.

Proposed Phase 3 scope, to be confirmed:

- repeat the harness on Postgres;
- deploy n8n beside RentFlow on one host, with W1 reachable only internally;
- harden the provider webhooks (limitation 4);
- run provider sandbox checks;
- decide on the delivery-ownership switch.

**Phase 3 has not been started and will not start without your explicit approval.**
