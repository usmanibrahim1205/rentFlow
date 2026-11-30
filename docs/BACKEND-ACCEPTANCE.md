# RentFlow backend acceptance (Phase 10A)

The result of the Phase 10A backend security, correctness and business-integrity audit. Details:

- [SECURITY-AUDIT.md](SECURITY-AUDIT.md);
- [BUSINESS-INTEGRITY-AUDIT.md](BUSINESS-INTEGRITY-AUDIT.md);
- [API-SECURITY-MATRIX.md](API-SECURITY-MATRIX.md);
- [BACKEND-PERFORMANCE.md](BACKEND-PERFORMANCE.md).

This phase added no product features. All work was local: nothing was pushed, deployed,
published or sent, and no live AI quota was used.

## Audited subsystems

- Authentication, sessions, cookies, CSRF and CORS
- Role and ownership enforcement
- Input validation and injection
- Rate limits and resource limits
- Database schemas and indexes, and transaction architecture
- Availability and reservation concurrency
- The reservation state machine and physical custody
- Pricing, extensions and late fees
- The financial ledger and deposits
- Inspection, maintenance and completion
- File uploads and private evidence
- AI capability boundary, usage and privacy
- Automation outbox and workers, and n8n service authentication
- Reminders and the waitlist
- Notifications and support
- Analytics periods and timezone handling
- Restart and failure recovery
- Error handling and logging
- Configuration, secrets and git history
- Dependencies
- Backend performance

## Baseline verification (before any change, commit `4f779be`)

Run sequentially, with no implementation work overlapping:

| Step             | Command                 | Exit | Result                    |
| ---------------- | ----------------------- | ---- | ------------------------- |
| Formatting       | `npm run format:check`  | 0    | clean                     |
| ESLint           | `npm run lint`          | 0    | clean                     |
| Production build | `npm run build`         | 0    | built                     |
| Backend tests    | `npm run test:backend`  | 0    | 38 files, **501 passed**  |
| Frontend tests   | `npm run test:frontend` | 0    | 17 files, **215 passed**  |
| Playwright       | `npx playwright test`   | 0    | **112 passed** (15.9 min) |

Total: 828 passing, matching the reported Phase 9 state.

## Findings by severity

| Severity      | Count | IDs                                                                                            |
| ------------- | ----- | ---------------------------------------------------------------------------------------------- |
| Critical      | 0     | —                                                                                              |
| High          | 0     | —                                                                                              |
| Medium        | 3     | DEP-10A-01 (open), CFG-10A-01 (open, 10D), CFG-10A-02 (open, 10D)                              |
| Low           | 5     | SEC-10A-01 ✔, SEC-10A-02 ✔, BIZ-10A-01 ✔, CFG-10A-03 (documented), DID-10A-01 (recommendation) |
| Informational | 3     | PERF-10A-01 ✔, PERF-10A-02 ✔, CFG-10A-04 (recommendation)                                      |

✔ = fixed with a regression test (or, for performance, a deterministic measurement).

### Fixed

- **SEC-10A-01:** impossible calendar dates (for example `2026-02-31`) silently widened
  analytics periods, including AI-supplied periods. Real calendar dates are now required.
- **SEC-10A-02:** impossible unit acquisition dates were stored as another day. They are now
  refused.
- **BIZ-10A-01:** on a database without the settings document, the first in-transaction
  settings read returned `null` (a `500` on confirmation). It now retries on a fresh snapshot,
  within the existing bound.
- **PERF-10A-01:** duplicate session resolution on `/users/*` (4 → 2 database commands).
- **PERF-10A-02:** the vendor reservation list scanned and sorted every reservation. A new index
  `{ startAt: 1, _id: 1 }` makes it read 20 documents for 20 rows.

### Remaining

- **DEP-10A-01 (Medium):** `sharp@0.34.5` has three HIGH upstream advisories.
  - **Exposure:** limited to private evidence uploaded by authenticated vendors, decoded only
    for AI inspection analysis, after a JPEG/PNG/WebP magic-byte check.
  - **Attempted fix:** the fix (`sharp@0.35.6`) is API-compatible. But **this machine's Windows
    Application Control policy blocked the new native binary**. The policy was not bypassed and
    the upgrade was reverted.
  - **Needs the project lead:** allow the binary or upgrade in the deployment environment, then
    re-run `vendorAi.test.js` and `images.test.js`.
- **CFG-10A-01 (Medium):** `trust proxy` must be set to the exact proxy hop or address when
  deployed behind a proxy. Otherwise every client shares one rate-limit bucket.
- **CFG-10A-02 (Medium):** production must run with `NODE_ENV=production` (Secure `__Host-`
  cookies, no stack traces, mock AI refused).
- **CFG-10A-03 (Low):** rate-limit counters are per process and reset on restart (AI limits
  are not affected).
- **DID-10A-01 (Low):** public equipment images keep their EXIF metadata. Recommended:
  re-encode them after DEP-10A-01.
- **CFG-10A-04 (Informational):** `/health` shows the environment and database name publicly.
- **Policy items for product review:**
  - overdue units remain bookable for periods starting after `now + buffer` (kept);
  - extending an overdue rental charged both the late fee and the extension time for the
    overdue hours — **corrected in Phase 10B** (see "Phase 10B: overdue-extension policy
    correction" below).

## Regression and audit tests added

| File                                        | Tests | Content                                                                                                                                                                                                                                                       |
| ------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backend/tests/securityApiMatrix.test.js`   | 12    | Route inventory recorded from the router; 401, 403, CSRF and service-auth checks on every endpoint; CORS                                                                                                                                                      |
| `backend/tests/securityAdversarial.test.js` | 34    | Tokens, revocation, account state, role authority, hash exposure; cross-customer ownership; injection and validation; private evidence; AI tool catalogue; late fees via real returns; Karachi periods; regressions for SEC-10A-01, SEC-10A-02 and BIZ-10A-01 |
| `backend/tests/concurrencyAudit.test.js`    | 10    | Repeated races, including **three independent API processes**                                                                                                                                                                                                 |
| `backend/tests/integrityAudit.test.js`      | 4     | The integrity utility: clean data, read-only proof, no personal data, corruption detected                                                                                                                                                                     |

Support code:

- `backend/tests/support/routeInventory.js` and `backend/tests/support/apiProcess.js`;
- `backend/scripts/api-inventory.js`, `api-perf.js` and `integrity-audit.js`;
- `backend/src/modules/integrity/integrityAudit.js`.

## Concurrency results

Ten scenarios, repeated 1–5 times each. Every repetition met its invariant and was verified in
the database:

- exactly one winner for a single unit across three processes (5 of 5);
- an idempotent submission across processes produced one reservation;
- package vs individual booking, booking vs retirement, and confirm vs reject vs cancel each
  resolved to one valid outcome;
- confirmation vs retirement never left a confirmed booking on a retired unit;
- no duplicate damage charge, payment or extension;
- deposit deductions stayed within their limit.

The full matrix is in BUSINESS-INTEGRITY-AUDIT.md. The existing concurrency suites were re-run
green.

## Integrity audit results

The audit was run against isolated seeded test data only:

- **0 inconsistencies** on data from the real workflows;
- all five injected corruption types were detected;
- the database was byte-for-byte identical afterwards.

It was not run against the developer's or any external database.

## Performance findings

- Server and database processing is 3–84 ms per endpoint locally (200 reservations).
- Database command counts do not grow with the data (no N+1).
- The 4.5–8 s throttled LCP is dominated by network round trips and JavaScript cost in the
  browser, not by the backend.
- Two narrow fixes were made (PERF-10A-01, PERF-10A-02). Infrastructure levers are deferred to
  10D.

## Configuration requirements for deployment

- **Environment:**
  - `NODE_ENV=production`;
  - `JWT_SECRET` and `CSRF_SECRET` random and distinct (≥ 32 characters);
  - `CLIENT_ORIGINS` set to the exact frontend origin(s).
- **Topology:**
  - frontend and API **same-site** (SameSite=Lax cookies), served over HTTPS (`__Host-`
    cookies need `Secure`);
  - MongoDB as a replica set or Atlas (transactions are required).
- **Proxy:** `trust proxy` configured for the real proxy (CFG-10A-01).
- **Dependencies:** `sharp` upgraded to ≥ 0.35.6 (DEP-10A-01).
- **Optional integrations:** `AI_PROVIDER`, `EMAIL_PROVIDER`, `WHATSAPP_PROVIDER` and
  `N8N_SERVICE_TOKEN` are set deliberately. The mock AI provider is refused in production.

## Final verification (final source tree)

Run sequentially on the final tree (29 Nov 2026):

| Step             | Command                 | Exit | Result                                           |
| ---------------- | ----------------------- | ---- | ------------------------------------------------ |
| Formatting       | `npm run format:check`  | 0    | clean                                            |
| ESLint           | `npm run lint`          | 0    | clean                                            |
| Production build | `npm run build`         | 0    | built                                            |
| Backend tests    | `npm run test:backend`  | 0    | 42 files, **561 passed** (501 existing + 60 new) |
| Frontend tests   | `npm run test:frontend` | 0    | 17 files, **215 passed**                         |
| Playwright       | `npx playwright test`   | 0    | **112 passed** (9.9 min)                         |

Total: **888 passing**.

- The security, concurrency and integrity suites are part of the backend run.
- The performance measurement was taken on the final code (BACKEND-PERFORMANCE.md).
- `npm audit` reports only DEP-10A-01.

Hygiene checks:

- **Secrets:** no real secrets are committed (a full history scan found only synthetic test
  strings).
- **External effects:** no external message was sent, no live AI quota was used, and no
  developer or external database was accessed.
- **Test helpers:** none is reachable through the API (matrix test).
- **Dependencies:** no dependency change remains (the `sharp` upgrade was reverted, and the
  lockfile is unchanged).
- **Artifacts:** no generated artifact is committed (test results and uploads are git-ignored).
- **Edits after verification:** only this report was edited after the run (Markdown, re-checked
  with Prettier).

## Phase 10B: overdue-extension policy correction

Authorised by the project lead. Policy and worked examples: [LIFECYCLE.md](LIFECYCLE.md),
"Overdue extensions".

- **Before:** an overdue extension posted late fees for `[deadline, approval)` **and** charged
  extension rent from the old deadline, so the elapsed interval was charged twice.
- **After:**
  - rent starts at the authoritative approval time;
  - the elapsed interval is charged by deductible-grace late fees only;
  - pre-deadline extensions are unchanged (same formula and the same quote fingerprint);
  - the quotation separates late fees from rent and is revalidated in the transaction;
  - a changed charge returns `QUOTE_CHANGED`.
- **Code:** `operations/extension.service.js`; `rentFrom` on extension records; quote view
  fields `overdue`, `rentFrom`, `lateFees` and `totalDue`; the vendor extension form shows
  the breakdown.
- **Regression evidence:**
  - `backend/tests/overdueExtension.test.js`, 15 tests, covering:
    - before and exactly at the deadline;
    - overdue within and beyond grace;
    - several units and partial returns;
    - unchanged-terms acceptance and a changed quotation;
    - repeated acceptance and concurrent submissions;
    - a conflicting booking, and a booking only in the elapsed interval;
    - customer refusal;
    - a later overdue return, ledger preservation and legacy extension history.
  - 9 of the 15 fail on the previous source and all 15 pass after the change.
  - `frontend/tests/overdueExtensionQuote.test.jsx`: 3 tests.
- Finalised ledger entries were not rewritten.

## Phase 10B: automation and provider integration

Local only; no real email or WhatsApp message, no live AI call, nothing pushed or deployed.

- **Baseline before Phase 10B** (commit `5412279`): format, lint and build exit 0; backend
  exit 1 (560 / 561 — a fixed-minute-bucket timing flake in `aiAssistant.test.js`); frontend
  215 / 215; Playwright exit 1 (107 passed, 1 failed, 4 not run — the accessibility audit ran
  during a dialog fade-in). Both checks were made deterministic without weakening their
  assertions (commit `c6e5010`).
- **Policy correction** (commit `c0b24a2`): see above.
- **Automation defects fixed:** AUTO-10B-01 (Retry-After, Medium), AUTO-10B-02 (Resend
  `invalid_idempotent_request` → uncertain, Medium), AUTO-10B-03 ("ready for pickup"
  suppression, Low), AUTO-10B-04 (three template wording defects, Low), AUTO-10B-05
  ("Simulated endpoint" provider state, Low). One existing expectation
  (`providers.test.js`: `invalid_idempotent_request → permanent`) encoded AUTO-10B-02 and was
  changed to `uncertain`, per the provider's documented contract.
- **Verification:** real n8n 2.49.6 (16 / 16 checks), Express worker + real adapters vs the
  simulator (20 tests), independent worker processes with real termination (6), lifecycle
  notifications (5), waitlist/reminder gaps (5), overdue future bookings (2), genuine vendor UI
  screenshots (8, local). Evidence: [AUTOMATION-TEST-EVIDENCE.md](AUTOMATION-TEST-EVIDENCE.md).
- **Final verification (Phase 10B tree, 29 Nov 2026):**
  - format, lint and build exit 0;
  - frontend **218 / 218**; Playwright **112 / 112** (exit 0);
  - backend **614 / 614** (exit 0, re-run after the last test-only edits).
  - The first full backend run of this tree failed 2 tests:
    - a timing artefact in the new `lifecycleNotifications.test.js` (two clock reads made a
      4-hour period bill as 5 hours) — fixed, together with the same pattern in two
      `overdueExtension.test.js` cases;
    - `aiAssistant.test.js › missing essentials` (Phase 7 code, unchanged in Phase 10B):
      passed in every other run, 3 / 3 isolated re-runs and the final run. **Root cause not
      established**; recorded as intermittent for Phase 10C (AI evaluation).
- **Still not verified:** live Resend, WAHA (no Docker; unofficial — see
  [PROVIDER-READINESS.md](PROVIDER-READINESS.md)). DEP-10A-01, CFG-10A-01 and CFG-10A-02 remain
  **open** for Phase 10D.

## Remaining Phase 10 tasks

- **Phase 10B — done locally** (above). Still outstanding and needing authorisation: one live
  Resend email to a named address; WAHA (Docker, a dedicated number, policy risk acceptance).
- **Phase 10C — AI evaluation: done locally, conditionally.** See
  [AI-EVALUATION.md](AI-EVALUATION.md), [AI-PERFORMANCE.md](AI-PERFORMANCE.md) and
  [AI-SAFETY-AND-LIMITATIONS.md](AI-SAFETY-AND-LIMITATIONS.md).
  - **Done:**
    - deterministic evaluation of all nine capabilities: 154-scenario dataset v3, 196 AI tests pass;
    - the root cause of the `missing essentials` flake;
    - entity, unit and meaning binding;
    - Urdu-script amounts and number words;
    - orchestration fixes;
    - live baseline and final runs.
  - **Open:**
    - 9 of 18 live scenarios were not executed (provider quota), including all vendor capabilities;
    - live scores are developer-reviewed, and project-lead review is pending;
    - real-photo inspection quality is unevaluated.
- **Phase 10D — deployment:**
  - CFG-10A-01, CFG-10A-02 and DEP-10A-01;
  - shared rate-limit storage, if more than one instance is planned (CFG-10A-03);
  - database latency and the dashboard/analytics command counts measured in place;
  - TLS, proxy and CDN;
  - the frontend loading strategy.
  - **Carried over from Phase 10C and earlier phases:**
    - the `sharp` security upgrade in an environment that allows the patched native binary;
    - reverse-proxy trust configuration and explicit production environment configuration;
    - public image metadata hardening (DID-10A-01) and minimising public health-endpoint information (CFG-10A-04);
    - a live Resend test, subject to authorisation;
    - WAHA disabled by default;
    - the deployment architecture, persistent upload storage, and the MongoDB replica-set requirement;
    - production configuration verification;
    - real-device and cross-browser testing where practical;
    - a paid Gemini tier and a shared provider quota guard before real customer use (free-tier
      data terms and quota);
    - re-running the 9 unexecuted live AI scenarios and L-CON-03 after quota resets, within a new
      approved budget.

## Phase 10C: AI evaluation summary

- **Missing-essentials flake.**
  - **Root cause:** the deterministic mock matched keywords as raw substrings. A random base36
    timestamp in a generated test category slug that contained "sd" made the camera look as
    though it already supplied a memory card.
  - **Frequency:** about 0.5 % of runs (0.53 % over 2.57 M simulated identifiers).
  - **Fix:** whole-token matching in `ai/mockProvider.js`. The mock is test-only; production
    refuses `AI_PROVIDER=mock`.
  - **Regression test** `[DET-ESS-01]`: failed before the fix and passes after. The original
    assertion is unchanged.
- **Application changes** (backend `ai/` and `vendorAi/`):
  - **Validation:**
    - items named in the text are now cited;
    - entity, unit and meaning binding of amounts;
    - sentence-level availability binding;
    - Urdu-script money and digits;
    - Urdu and Roman Urdu number-word budgets;
    - negated Urdu availability statements no longer rejected as claims;
    - per-unit maintenance numbers;
    - "revenue" and "income" labels rejected;
    - honest profit limitations allowed.
  - **Orchestration and tools:**
    - a canonical cache key;
    - concurrent read-only calls within a round;
    - a stop when the provider ignores "answer only";
    - capability-relevant tool declarations;
    - leaner model-facing tool results;
    - corrected overdue-extension policy text for the assistant;
    - stored rejection reasons.
- **No new AI capability, dependency, framework or database.** The frontend is unchanged.
- **Baseline (Phase 10B tree, before any change):** format, lint and build exit 0; backend
  614 / 614; frontend 218 / 218; Playwright 112 / 112.
- **Final verification (Phase 10C tree, 30 Nov 2026):**
  - format, lint and build exit 0;
  - backend **711 / 711**: 614 existing plus 97 new;
  - frontend **218 / 218**;
  - Playwright **112 / 112**;
  - `node scripts/ai-eval.js` exit 0, with 196 / 196 AI tests and 135 / 135 covered scenarios
    passing.
- **Hygiene:**
  - no credential in any changed file (the key is scrubbed from all results);
  - synthetic data only;
  - no messages sent, no billing, no deployment or push;
  - no dependency change;
  - the evaluation runner and screenshot spec are development-only;
  - screenshots are local (`design-review/` is git-ignored).

## Acceptance status

**Phase 10A: accepted with documented open items — not production-ready unconditionally.**

- No Critical or High finding was confirmed, so there is no blocker.
- Every confirmed defect is fixed and covered by a regression test.
- **For the project lead to review:**
  - DEP-10A-01 needs a decision (allow the `sharp` 0.35.6 binary locally, or upgrade at
    deployment);
  - CFG-10A-01 and CFG-10A-02 must be satisfied before any production deployment;
  - two policy items are recorded for product review.

Phase 10B and Phase 10C have since been completed locally (sections above). Phase 10D has not
been started; it waits for the project lead's review of the Phase 10C evaluation report.

## Phase 10D: deployment and demonstration readiness (30 Nov 2026)

Full report: [RELEASE-READINESS](RELEASE-READINESS.md). Backend-relevant changes:

- **Configuration:** explicit `NODE_ENV` at the server entry; production-required variables;
  https/origin/secret/provider checks; `TRUST_PROXY`, `HOST`, `FRONTEND_DIST_DIR`,
  `PRODUCTION_LOCAL_VERIFICATION` (CFG-10A-01 app side, CFG-10A-02 resolved).
- **Health:** minimal public responses; readiness includes transactions and shutdown
  (CFG-10A-04 resolved). Production refuses a standalone MongoDB.
- **Images:** public photos re-encoded without metadata (DID-10A-01 resolved); private evidence
  unchanged.
- **DEP-10A-01:** still blocked locally; production start refused until `sharp` ≥ 0.35.6.
- **Same-origin serving** of the React build with SPA fallback that never shadows `/api`,
  `/uploads` or `/assets`.
- **Operator tools:** `provision-vendor.js` (production vendor provisioning, audited),
  `backup.js` / `restore.js` (snapshot backup, checksum-verified restore into empty targets,
  held delivery), `verify-production.js` (14 production-mode scenarios).
- **Terminology:** the ledger summary no longer returns `revenue` (alias of `charges`).
- **AI:** narrow weight / built-in-storage grounding; references no longer parsed as money
  (DET-SUP-06, a pre-existing ~0.13 % false rejection); Phase 10D live run (AI-EVALUATION §14).
- **Demo:** `seed-demo.js` rewritten with demo-database guards, generated password, history,
  waitlist, support, maintenance and captured automation; integrity audit 0/0/0.
