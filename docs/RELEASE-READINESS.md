# Release readiness (Phase 10D)

> **Not production-ready unconditionally. Public deployment is not authorised and has not
> happened.** RentFlow is prepared for deployment and demonstration and verified locally,
> with one open **release blocker** (DEP-10A-01) and several owner decisions outstanding.

## 1. Baseline and current commit

- Baseline commit: `3142347` (Phase 10C). Phase 10D commits: see §15.
- **Baseline (before any change, run sequentially):**

  | Step             | Exit  | Result                                                                                                                                                                                                                                                  |
  | ---------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Formatting       | 0     | clean                                                                                                                                                                                                                                                   |
  | ESLint           | 0     | clean                                                                                                                                                                                                                                                   |
  | Production build | 0     | built                                                                                                                                                                                                                                                   |
  | Backend          | 0     | 711 / 711                                                                                                                                                                                                                                               |
  | Frontend         | **1** | 217 / 218 — `inventory list › lists equipment…` timed out in `findByRole` (1 s). Passed 5/5 when re-run (alone ×3, full suite ×2): a cold lazy-route import under parallel load. Fixed in 10D by a longer async-utility timeout (no assertion changed). |
  | Playwright       | 0     | 112 / 112 (16.4 min)                                                                                                                                                                                                                                    |

## 2. Final verification (exact final tree)

Run sequentially on the final source tree (30 Nov 2026), exit codes preserved:

| Step                                | Command                                            | Exit | Result                                                                 |
| ----------------------------------- | -------------------------------------------------- | ---- | ---------------------------------------------------------------------- |
| Formatting                          | `npm run format:check`                             | 0    | clean                                                                  |
| ESLint                              | `npm run lint`                                     | 0    | clean                                                                  |
| Production build                    | `npm run build`                                    | 0    | built (same-origin `/api/v1` default; no design preview in the bundle) |
| Backend                             | `npm run test:backend`                             | 0    | **757 / 757** (711 existing + 46 new), 54 files                        |
| Frontend                            | `npm run test:frontend`                            | 0    | **221 / 221** (218 existing + 3 new)                                   |
| Playwright                          | `npx playwright test`                              | 0    | **112 / 112** (10.6 min)                                               |
| Deterministic AI evaluation         | `node scripts/ai-eval.js`                          | 0    | 200 / 200 AI tests; 135 / 135 covered scenarios of 154                 |
| Production build in Chromium (new)  | `npm run test:production-build`                    | 0    | 4 / 4                                                                  |
| Demonstration walkthrough (new)     | `npx playwright test -c playwright.demo.config.js` | 0    | 9 / 9 (the 15 demonstration steps)                                     |
| Production startup / recovery (new) | `npm run verify:production`                        | 0    | 14 / 14 scenarios                                                      |
| Dependency audit                    | `npm audit`                                        | 1    | 1 HIGH: `sharp` (DEP-10A-01) — expected, see §4                        |

New regression tests cover production configuration, proxy trust and rate-limit isolation,
health, the sharp guard, same-origin serving, Secure cookies/CSRF/redaction in production
(`productionReadiness.test.js`), public image metadata (`publicImages.test.js`), vendor
provisioning (`vendorProvisioning.test.js`), backup/restore + integrity audit
(`backupRestore.test.js`) and AI grounding (DET-CMP-08, DET-ESS-07/08, DET-SUP-06). The
concurrency and integrity suites are part of the backend run.

**Earlier final-verification attempts (reported, not hidden):** the first attempt failed two
existing backend tests that built a "production" environment from development values. The new
production rules correctly refused it: the test environment now uses https origins, and the
development-only `create-vendor` script now refuses production before validating anything
else (no assertion changed). It also failed DET-SUP-01 once, a real pre-existing defect that is
now fixed (AI-EVALUATION §14.4), and P10 once (the harness waited 30 s for a job whose retry
backoff is 27–33 s; it now waits 90 s). The table above is the complete re-run after those
fixes. While this document was being edited, a shell-quoting mistake accidentally re-ran the
demonstration walkthrough once more (isolated in-memory database; 9 / 9 passed); nothing else
executed and no tracked file changed.

Hygiene: no committed secrets (template placeholders only; generated demo credentials are
git-ignored and were deleted); no production test helper (the e2e control server, the
production/demo serve scripts and the verification harnesses are separate processes, not
routes); the design preview is not in the production build; no message was sent; no paid
billing; no real customer data; the development database was not touched (all runs used
in-memory or scratch replica sets); no security control bypassed; no deployment; no push.

## 3. Verification levels

| Level                                     | Items                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Locally verified**                      | production configuration rules; reverse-proxy trust; minimal health/readiness; public-image metadata stripping; same-origin serving (supertest + Chromium); Secure `__Host-` cookies, CSRF and error redaction in production mode; production startup, failure, DB interruption, graceful shutdown, restart and duplicate-worker recovery (14 scenarios); vendor provisioning; backup → restore → integrity audit (test + CLI on demo data); demo seed (integrity 0/0/0) and the 15-step walkthrough; AI factual-grounding tests; terminology |
| **Simulator verified**                    | the four n8n workflows with the real n8n 2.49.6 engine against the provider simulator (re-run in 10D); Resend and WAHA contracts (Phase 10B)                                                                                                                                                                                                                                                                                                                                                                                                  |
| **Live verified**                         | 6 more Gemini free-tier scenarios on synthetic data (13 of 18 across 10C/10D passed automated checks; developer-reviewed only)                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Configuration prepared but unexecuted** | Dockerfile, Compose, Caddyfile, nginx, systemd, MongoDB init, environment templates, OCI/Render procedures, Resend one-email test, sharp upgrade on Linux                                                                                                                                                                                                                                                                                                                                                                                     |
| **Blocked**                               | DEP-10A-01 (`sharp` 0.35.6 native binary blocked by Windows Application Control; no Linux environment)                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| **Deferred**                              | live Resend email (needs authorisation); WAHA (disabled; unofficial); live inspection evaluation; Firefox/WebKit and real-device testing; shared rate-limit store; global AI quota guard; HA database                                                                                                                                                                                                                                                                                                                                         |

## 4. Dependency status

| Item            | Status                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sharp` 0.34.5  | **3 HIGH upstream advisories** (libvips GHSA-f88m-g3jw-g9cj, libheif GHSA-rgj7-g3m4-5g8c, librsvg GHSA-wq5f-xc86-pv6w). Fixed in 0.35.6 (28 Nov 2026). **Application exposure:** decoding only by authenticated vendors (catalogue photos, AI inspection copies), after a JPEG/PNG/WebP magic-byte check; HEIF and SVG loaders not reachable through RentFlow's checks. **Release blocker**, enforced: production refuses to start. |
| Everything else | `npm audit`: no other finding, production or development (final run, 30 Nov 2026)                                                                                                                                                                                                                                                                                                                                                   |
| Node.js         | `engines >= 22.22`; developed and verified on Node 26.13.0; the Docker image uses Node 22 LTS (unexecuted)                                                                                                                                                                                                                                                                                                                          |
| MongoDB         | 7+ replica set; tests and verification use the binary from `mongodb-memory-server`; images reference `mongo:8.0` (unexecuted)                                                                                                                                                                                                                                                                                                       |
| n8n             | pinned 2.49.6 (verified via npm CLI); no change needed                                                                                                                                                                                                                                                                                                                                                                              |
| Lockfile        | unchanged by Phase 10D (`npm ci` reproduces it; the trial `sharp` upgrade was reverted)                                                                                                                                                                                                                                                                                                                                             |

## 5. Security configuration

CFG-10A-02 **resolved** (explicit production configuration), CFG-10A-01 **resolved on the
application side** (`TRUST_PROXY`; host value pending), CFG-10A-04 **resolved** (minimal
health), DID-10A-01 **resolved** (metadata stripped), CFG-10A-03 documented (per-process
limits). Details: [SECURITY-AUDIT](SECURITY-AUDIT.md#phase-10d-follow-up-30-nov-2026).

## 6. Database readiness

Replica set required and enforced (production refuses standalone); connection/transaction
failure behaviour verified; app-user-only credentials in the templates; single-node replica
set ≠ high availability. [DEPLOYMENT-GUIDE §5](DEPLOYMENT-GUIDE.md#5-database).

## 7. Persistent storage readiness

Local storage adapter on a persistent volume; restart keeps files (verified); private
evidence never served statically (verified); backup/restore covers both areas.

## 8. Worker readiness

In-process workers start in production mode (verified), stop gracefully (verified), recover
after restart (verified) and are safe with two processes (verified). They require a host
that does not sleep — Render's free tier is unsuitable.

## 9. Provider readiness

Email `capture` by default; one real Resend test prepared, **not sent**. WhatsApp
**disabled**; WAHA unofficial and unverified live. n8n optional; four workflows re-verified
with the real engine; the Phase 10B concurrent-CLI failure explained (fixed task-broker
port; not applicable to a deployed `n8n start`). AI `disabled` in production until a
data-handling review; demo uses labelled mock.

## 10. AI evaluation status

Deterministic: 200 / 200 AI tests, 135 / 135 covered scenarios (154 in the dataset). Live: 18 / 18 planned scenarios attempted within budget (77 /
100 requests, 205,008 / 250,000 tokens) — 13 passed automated checks, 1 failed (Urdu-script
L-CON-03), 2 request failures, 2 not executed (inspection, `sharp` restriction). Scores are
developer-reviewed; **independent human evaluation has not happened**. Phase 10C remains
**conditionally accepted**. [AI-EVALUATION §14](AI-EVALUATION.md#14-phase-10d-addendum-remaining-live-scenarios-and-factual-grounding).

## 11. Backup and recovery status

Snapshot backup, checksum-verified restore into empty targets only, held delivery, indexes
and files restored, integrity audit 0 inconsistencies on the restored copy (test + CLI on the
demo dataset). Off-site storage and encryption of backups are owner decisions; not tested on
a server.

## 12. Browser and device verification

| Environment                           | Tested                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------ |
| Desktop Chromium (Playwright 1255)    | **yes** — 112 e2e (dev server), 4 production-build, 9 demo walkthrough               |
| Mobile viewports (Chromium emulation) | **yes** — the existing 320–1920 px responsive matrix (emulation, not a device)       |
| Firefox, WebKit                       | **no** — browsers not installed; not installed without authorisation                 |
| Real Android / iOS devices            | **no** — physical devices were not accessed; no real-device compatibility is claimed |

## 13. Demonstration readiness

Ready for a **local** demonstration: reproducible synthetic dataset, demo accounts with a
generated password, offline fallback (mock AI, captured messages), reset with database
identity confirmation, and a verified 15-step walkthrough. [DEMO-SETUP](DEMO-SETUP.md).

## 14. Production performance (local lab)

Lab snapshot (production build, local API, throttled mobile profile, median of 3): LCP
2.1–3.2 s on all 12 measured pages, CLS ≤ 0.021 (Phase 9F stability preserved), 3–7 API
requests per page, 130–154 KB JavaScript transferred. The large difference from Phase 9F is
not attributed to Phase 10D and no speed improvement is claimed. Deployment-dependent latency
(region, TLS, network) is unmeasured. Details: [FRONTEND-PERFORMANCE](FRONTEND-PERFORMANCE.md#phase-10d-lab-snapshot-30-nov-2026).

## 15. Outstanding blockers, decisions and authorisation

**Blockers**

1. **DEP-10A-01** — upgrade `sharp` to ≥ 0.35.6 and run the image suites on a Linux host
   (DEPLOYMENT-GUIDE §1). Until then production refuses to start.

**Required user decisions**

1. Hosting: OCI Always Free VM (recommended) or Render + Atlas; accept or mitigate OCI idle
   reclamation; domain.
2. Authorise a Linux environment for the `sharp` verification (the OCI VM itself, WSL or
   Docker on another machine), or allow the 0.35.6 binary through Application Control.
3. Backup destination and encryption.
4. Whether to send the one Resend test email, and to which recipient (§ PROVIDER-READINESS).
5. AI in production: stay `disabled`, or start a data-handling review for Gemini.
6. Project-lead / independent review of the live AI evaluation.
7. Whether further live AI evaluation is wanted (needs a new budget).

**Deployment authorisation status:** **not authorised.** Nothing was deployed, published,
pushed, purchased or created in any cloud; no real email or WhatsApp message was sent; no paid
billing was enabled; no real customer data was transmitted; the development database was not
modified; no operating-system security control was bypassed.

## 16. Commits

Local commits only (no push). Code, tests, tooling and packaging are in the commit titled
"feat(deploy): Phase 10D — …"; this document and the other Phase 10D documentation are in the
following "docs: Phase 10D …" commit. See `git log`.
