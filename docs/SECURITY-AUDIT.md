# RentFlow security audit (Phase 10A)

An adversarial security review of the existing backend. It is **not** a penetration test of a
deployed system and **not** a certification. Everything was tested locally against isolated,
throwaway databases with synthetic accounts and records. Business-logic and concurrency
results are in [BUSINESS-INTEGRITY-AUDIT.md](BUSINESS-INTEGRITY-AUDIT.md). Every endpoint is
listed in [API-SECURITY-MATRIX.md](API-SECURITY-MATRIX.md).

## Scope

- **Covered:**
  - the Express API (145 endpoints) and its middleware order;
  - authentication, sessions, cookies, CSRF and CORS;
  - role and ownership checks;
  - input validation and file uploads;
  - private evidence;
  - the AI capability boundary;
  - n8n service authentication;
  - error handling and logging;
  - configuration and secrets, including git history;
  - dependencies.
- **Not covered:**
  - live providers (Resend, WAHA, n8n workflows, Gemini): Phase 10B and 10C;
  - deployment infrastructure (TLS, reverse proxy, hosting): Phase 10D;
  - the frontend beyond what the API enforces.

## Environment

- Windows 11 (10.0.26300), Intel Core i5-8365U, Node v26.13.0.
- MongoDB from `mongodb-memory-server` 11.4: a single-node **replica set** created per test
  run, with a uniquely named database per test file.
- No developer database, external service, live AI provider or real account was contacted.
- No message was sent. Notification providers ran in capture or disabled mode, and AI ran as
  the deterministic mock or disabled.
- The user's `backend/.env` and its development data were not read or modified.

## Methodology

For each subsystem the audit followed these steps:

1. Write down the intended invariants (from the docs and the code).
2. Read the implementation and its existing tests.
3. List realistic failure scenarios.
4. Reproduce each suspected defect with an isolated local test **before** changing code.
5. Classify the finding.
6. Make the smallest fix.
7. Keep the reproduction as a regression test.

Adversarial tests are kept even where the existing code already passed, so the invariants stay
guarded. Findings are classified as:

- confirmed vulnerability;
- confirmed business-logic defect;
- configuration risk;
- defense-in-depth recommendation;
- unverified concern;
- false positive.

Severity is based on actual impact and reproducibility. Critical means unauthorized sensitive
access, authentication bypass, severe financial corruption, double booking or a custody
failure. High means a significant authorization, privacy, transaction or integrity weakness.
Medium, Low and Informational follow.

New test files:

| File                                        | Tests | Purpose                                                                                             |
| ------------------------------------------- | ----- | --------------------------------------------------------------------------------------------------- |
| `backend/tests/securityApiMatrix.test.js`   | 12    | Authentication, role, CSRF and service-auth checks over the whole recorded route list               |
| `backend/tests/securityAdversarial.test.js` | 34    | Token attacks, revocation, ownership, injection, evidence, late fees, AI tool boundary, regressions |
| `backend/tests/concurrencyAudit.test.js`    | 10    | Repeated races, including three independent API processes                                           |
| `backend/tests/integrityAudit.test.js`      | 4     | Read-only integrity audit utility                                                                   |

## Threat model

| Actor                            | Capability assumed                                                                  | Main assets at risk                                                   |
| -------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Anonymous internet user          | Any HTTP request, any origin, scripted                                              | Accounts, catalogue integrity, availability (DoS)                     |
| Signed-in customer (malicious)   | Valid session; guesses or learns other references and ids                           | Other customers' bookings, money, messages, AI history                |
| Hostile web page                 | Victim's browser with cookies; cannot read cross-origin responses                   | Victim's session (CSRF), data (CORS)                                  |
| Compromised or replayed n8n call | Network position between n8n and the API                                            | Notification jobs, outbox state                                       |
| Untrusted content in AI context  | Text in messages, equipment descriptions, support text and notes; mock image output | Tools, other customers' data, business decisions                      |
| Vendor staff                     | Full business access by design (single business)                                    | Not a boundary: staff are trusted, but every action records the actor |

Out of scope:

- a compromised server or database host;
- a malicious vendor account (staff are trusted by design);
- supply-chain compromise beyond the dependency audit.

## Authentication review

| Property                                  | Implementation                                                                                            | Verified by                                                                                      |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Public registration cannot create vendors | Strict schema (a `role` field gives `422`); the server hard-codes `customer`                              | adversarial: no account is created                                                               |
| Password hashing                          | Argon2id, m = 19456 KiB, t = 2, p = 1 (OWASP baseline); 8–128 characters; dummy verify for unknown emails | adversarial: stored hash matches `$argon2id$v=19$m=19456,t=2,p=1$`                               |
| Hashes never exposed                      | `select: false` and stripped in `toJSON`                                                                  | adversarial: 8 responses scanned for `passwordHash` or `$argon2`                                 |
| JWT verification                          | HS256 pinned, issuer, audience, expiry; session `sid` must exist, belong to `sub` and be unexpired        | adversarial: wrong secret, `alg:none`, HS512, wrong audience, issuer, expiry and subject → `401` |
| Revocation                                | Logout deletes the session document; signing in again revokes the previous session                        | adversarial: replaying the old cookie gives `401`                                                |
| Disabled or deleted accounts              | `status: active` is checked on every request                                                              | adversarial: immediate `401`                                                                     |
| Role authority                            | Role is read from MongoDB on every request                                                                | adversarial: demoting a vendor gives `403` at once                                               |
| Portal crossing                           | `portal` only narrows which accounts may sign in; generic `401`                                           | adversarial                                                                                      |
| Session lifetime                          | `SESSION_TTL_DAYS` (default 7, max 30), no sliding expiry; TTL index removes expired sessions             | review                                                                                           |

**Result: no authentication defect found.**

## Cookies, CSRF and CORS

- **Cookies:**
  - `rf_session` and `rf_csrf` are HttpOnly, SameSite=Lax and Path=/;
  - in production they are `Secure` and use the `__Host-` prefix (no Domain);
  - in development they are not `Secure` (plain HTTP localhost), by design.
- **CSRF:**
  - signed double-submit: `HMAC(CSRF_SECRET, nonce)` compared in constant time;
  - required on every unsafe method under `/api/v1`, including sign-in and registration;
  - rotated on sign-in, registration and sign-out.
  - The matrix test confirms that **every** state-changing browser endpoint refuses a missing
    token while signed in.
  - A token minted for another nonce, or sent without its cookie, is refused.
- **CORS:**
  - only `CLIENT_ORIGINS` (exact match) with credentials;
  - hostile origins — including the suffix trick `http://localhost:5173.evil.example` and
    `null` — get `403` on preflight, and their origin is never reflected.
- **n8n:**
  - mounted **before** the CSRF guard, with its own authentication (bearer token plus
    HMAC-SHA256 over `timestamp.rawBody`, ±5-minute window);
  - a vendor browser session is not accepted there (`401`).
- **Deployment requirement:** SameSite=Lax means frontend and API must be **same-site** in
  production (for example `app.example.com` and `api.example.com`, or one origin behind a
  reverse proxy). This is documented in [AUTH.md](AUTH.md). Cookie security was not weakened.

**Result: no defect.** Configuration risks CFG-10A-01 and CFG-10A-02 are below.

## Authorization review

Server-side checks only. Frontend guards were ignored.

- Every `/vendor/*` endpoint refuses customers (`403`). Every `/customer/*` endpoint refuses
  vendors (`403`). Every protected endpoint refuses anonymous callers (`401`).
- Cross-customer tests used two customers. Bob attacked Alice's:
  - reservation (read, cancel, extension quote, extend);
  - charges;
  - waitlist entry (read, cancel);
  - support issue (read, and attaching her reservation to his issue);
  - AI conversation (read, post a message, delete);
  - notifications (mark read, read-all);
  - profile (a smuggled `_id`).

  Every attempt answered `404` or `422`. No list endpoint leaked her records, and the database
  was unchanged.

- **Manipulated bodies:**
  - `customer`, `status`, `pricing`, `allocatedUnits` and `holdExpiresAt` in a reservation body
    are refused (`422`);
  - the stored total equals the server quote.
- **Private evidence:** see File security below.

**Result: no authorization defect found.**

## Input validation and injection

| Attack                                                                    | Result                                                                                                                                                          |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{ "email": { "$gt": "" } }` on sign-in                                   | `422`                                                                                                                                                           |
| `?status[$ne]=…`, `?search[$regex]=.*`                                    | Not an operator: Express 5's simple parser gives a literal key, which is ignored. Results equal the unfiltered list. **False positive as an injection vector.** |
| Repeated parameters (`?status=a&status=b`)                                | `422`                                                                                                                                                           |
| `__proto__` / `constructor` keys in JSON                                  | `422` (strict schemas); `Object.prototype` untouched                                                                                                            |
| Regex metacharacters / ReDoS pattern in search                            | Escaped, treated literally, answered in < 5 s                                                                                                                   |
| Malformed JSON                                                            | `400` without parser internals                                                                                                                                  |
| Body > 100 kB                                                             | `413`                                                                                                                                                           |
| Invalid ObjectId, enum, page/limit, impossible date                       | `422`                                                                                                                                                           |
| Quantities 0, 1.5, "1", 1e308; periods reversed, empty, past or > 90 days | `422`                                                                                                                                                           |
| Ledger amounts −1, 0, 1.5, "100", 1e12, > MAX_SAFE_INTEGER                | `422`                                                                                                                                                           |
| Impossible calendar dates (`2026-02-31`)                                  | **Accepted before the fix**: SEC-10A-01 and SEC-10A-02                                                                                                          |

Mongoose `sanitizeFilter` and `strictQuery` stay enabled. Server-built operators are wrapped
with `mongoose.trusted` (`op()`).

## File security

- **Public equipment images:**
  - multipart with one file, at most 5 MB, no other fields;
  - type taken from magic bytes (JPEG/PNG/WebP only — SVG, HTML and polyglots with a spoofed
    `Content-Type` give `415`);
  - server-generated UUID keys checked against a strict regex, with a path-containment check;
  - written with `wx` (never overwritten);
  - served read-only (no index, no dotfiles) with `nosniff` (Helmet).
  - These files are **not decoded or re-encoded**, so no decompression risk at upload. EXIF
    metadata is kept: see DID-10A-01.
- **Private evidence:**
  - stored in a separate directory that is **never** served statically (`/uploads/evidence/…`
    and traversal variants give `404`);
  - retrieved only through `GET /vendor/evidence/:key` (vendor role, key regex, key must be
    recorded on a reservation) with `Cache-Control: private, no-store`, `nosniff` and
    `CORP same-site`;
  - customers get `403`, anonymous callers `401`, and unknown or traversal keys `404` or `422`;
  - uploads are allowed only for a unit of that reservation, at a matching stage, within a
    20-photo limit; a refused upload deletes its file.
- **AI analysis:**
  - reads only evidence keys recorded on that allocation;
  - decodes with `sharp` (`limitInputPixels` 40 MP, `failOn: 'error'`) into in-memory,
    metadata-free JPEG copies;
  - the originals are never modified.
- Logs never contain evidence contents: request logs record method, path and status only.

## AI security

The nine capabilities run on the deterministic mock. No live quota was used.

Existing tests already cover:

- prompt injection in customer messages, equipment descriptions and vendor content;
- unknown or smuggled tools and arguments;
- customer-only tools refusing other roles;
- entity-bound facts;
- vendor AI never changing inspection, unit, maintenance or financial records.

This phase added a structural test. The customer model's tool catalogue is exactly twelve
read-only tools (plus the final `respond`). **No tool can create, cancel, confirm, charge, pay
or extend.** Ownership is enforced by the services the tools call (`customer + reference`),
not by the model. Other confirmed properties:

- Conversations are owned per operation (`_id + customer`); Bob gets `404` on Alice's.
- Vendor usage views aggregate counts only, with no conversation content.
- Usage limits are atomic MongoDB counters (`$inc` + upsert), shared by all API instances.
- Request logs expire after 90 days (TTL index). Conversations stay until the customer deletes
  them.
- Provider-side retention is **not** controlled or verified here.
- The mock provider refuses to load in production (environment validation and
  `createAiProvider`).

**Result: no defect.** Live quality and factual accuracy are handed over to Phase 10C.

## Internal service (n8n) security

- **Requests:**
  - bearer token compared in constant time, plus HMAC over the exact raw body and timestamp;
  - ±5-minute window; replays inside the window are idempotent (results are bound to the
    single-use claim token, and duplicate reports are accepted once);
  - the router does not exist without `N8N_SERVICE_TOKEN`.
- **What n8n can do:**
  - claim **its own** jobs, report results for jobs it holds, and trigger reminder, waitlist
    and recovery runs;
  - it cannot choose recipients or content, or change reservations or money.
- Content and recipients are prepared by RentFlow after eligibility and consent re-checks.
- `401` for no auth, bearer only, or a vendor session (matrix test).

**Result: no defect.** End-to-end n8n workflow verification is Phase 10B.

## Error handling and logging

- One central handler.
- Production `500` responses show a generic message: no stack, connection string or path.
  Development responses include the stack, by design.
- Library errors are normalised:
  - parse → `400`;
  - size → `413`;
  - CastError → `400`;
  - ValidationError → `422`;
  - E11000 / VersionError → `409`.
- `X-Request-Id` is on every response.
- Morgan logs method, path, status and timing — never bodies, cookies or tokens.
- `unhandledRejection` and `uncaughtException` trigger a graceful shutdown with a timeout.
- Provider errors are mapped to `AI_PROVIDER_ERROR` without raw payloads (existing tests).

## Configuration and secrets

- **Environment validation (Zod):**
  - secrets of at least 32 characters, and the two must differ;
  - production refuses placeholder secrets and `AI_PROVIDER=mock`;
  - provider-specific keys are required when that provider is chosen.
- **Git:**
  - `.env` and `.env.*` are ignored except `.env.example`; only the three `.env.example` files
    are tracked;
  - a full history scan for Google API keys, Resend keys, private keys and credentialed MongoDB
    URIs found only the synthetic test strings `mongodb+srv://user:pass@cluster.example.net/…`.
    **No real secret was found.**
- **Scripts:**
  - the vendor bootstrap refuses `NODE_ENV=production` and non-local databases;
  - the new integrity audit does the same, and was verified to refuse both;
  - no test helper is reachable through the API.

## Dependency audit

`npm audit` (registry reachable, 29 Nov 2026) reported **one** package: `sharp@0.34.5`, with
three HIGH advisories:

- GHSA-f88m-g3jw-g9cj (libvips);
- GHSA-rgj7-g3m4-5g8c (libheif);
- GHSA-wq5f-xc86-pv6w (librsvg).

All are fixed in 0.35.6. Everything else, including the development dependencies, was clean.
See DEP-10A-01.

## Findings

| ID          | Severity      | Class                        | Subsystem                  | Status                                                                 |
| ----------- | ------------- | ---------------------------- | -------------------------- | ---------------------------------------------------------------------- |
| DEP-10A-01  | Medium        | Dependency vulnerability     | Image processing (`sharp`) | **Open — release blocker**; production start refused until fixed (10D) |
| CFG-10A-01  | Medium        | Configuration risk           | Rate limiting / proxy      | Resolved app-side (10D, `TRUST_PROXY`); host value pending             |
| CFG-10A-02  | Medium        | Configuration risk           | Environment defaults       | Resolved (10D): explicit production config enforced                    |
| SEC-10A-01  | Low           | Confirmed validation defect  | Analytics periods (+ AI)   | Fixed                                                                  |
| SEC-10A-02  | Low           | Confirmed validation defect  | Inventory units            | Fixed                                                                  |
| BIZ-10A-01  | Low           | Confirmed reliability defect | Transactions / settings    | Fixed (details in business audit)                                      |
| CFG-10A-03  | Low           | Configuration risk           | Rate limiting              | Documented limitation                                                  |
| DID-10A-01  | Low           | Defense in depth             | Public images              | Resolved (10D): metadata stripped on upload                            |
| CFG-10A-04  | Informational | Information exposure         | Health endpoint            | Resolved (10D): minimal public responses                               |
| PERF-10A-01 | Informational | Efficiency                   | Authentication             | Fixed (see BACKEND-PERFORMANCE)                                        |
| PERF-10A-02 | Informational | Efficiency                   | Reservation list           | Fixed (see BACKEND-PERFORMANCE)                                        |

**No Critical or High finding was confirmed.** No authentication bypass, unauthorized access,
double booking, custody failure or financial corruption was reproduced.

### DEP-10A-01: `sharp` 0.34.5 has known HIGH advisories (Medium)

- **Reproduction:** `npm audit` lists the three advisories above, affecting `<0.35.0`,
  `<0.35.4` and `<0.35.5`.
- **Actual exposure:**
  - `sharp` decodes **only** private inspection evidence, and only when an **authenticated
    vendor** requests AI inspection analysis;
  - the bytes have already passed the JPEG/PNG/WebP magic-byte check, so the HEIF and SVG
    loaders the libheif and librsvg advisories concern are not reachable through RentFlow's
    own checks;
  - public equipment images are never decoded.

  An unauthenticated attacker cannot reach the decoder. That is why this is **Medium**, not
  High.

- **Attempted resolution:**
  - `sharp@0.35.6` is API-compatible with RentFlow's single call (`failOn` and
    `limitInputPixels` unchanged; only the unused `failOnError` was removed; Node ≥ 20.9);
  - it installed with `0 vulnerabilities`, but Windows **Application Control on this
    development machine blocked loading the new native binary** (`ERR_DLOPEN_FAILED: An
Application Control policy has blocked this file`).
  - The policy was **not** bypassed. The upgrade was reverted (lockfile restored), and the
    sharp-dependent suites pass again on 0.34.5.
- **Recommendation:**
  - upgrade to `sharp@^0.35.6` once the machine owner allows the binary, or in the deployment
    environment (Phase 10D), and re-run `vendorAi.test.js` and `images.test.js`;
  - until then, AI inspection analysis is reachable only by staff.

### CFG-10A-01: rate limits and `trust proxy` (Medium)

- Express `trust proxy` is not set, which is correct for direct exposure.
- Behind a reverse proxy or load balancer, though, every client appears as the proxy's IP. The
  global limit (300 requests / 15 min), the failed-sign-in limit and the registration limit
  would then be shared by **all** users: one client could exhaust them for everyone.
- **Recommendation (10D):** set `trust proxy` to the exact proxy hop count or address for the
  chosen hosting. Do not use `true`, which trusts spoofable `X-Forwarded-For` values.

### CFG-10A-02: `NODE_ENV` defaults to `development` (Medium)

If production were started without `NODE_ENV=production`:

- cookies would lack `Secure` and `__Host-`;
- `500` responses would include stack traces;
- the mock AI provider would be allowed;
- placeholder-secret checks would be skipped.

**Recommendation (10D):** make `NODE_ENV=production` part of the deployment checklist and health
verification. `GET /health` already reports `environment`.

### SEC-10A-01: impossible calendar dates widened analytics periods (Low)

- **Reproduction:**
  `GET /vendor/analytics/overview?preset=custom&from=2026-02-01&to=2026-02-31` returned `200`.
- **Impact:**
  - `Date.parse` rolls 31 Feb over to 3 March, so totals covered 1 Feb–3 Mar under a "to"
    label of `2026-02-31`;
  - the daily series stopped at 28 Feb, so totals and chart disagreed;
  - the same path serves AI insights and questions, where the model supplies the dates.
- **Fix:** `resolvePeriod` now requires real calendar dates (`isCalendarDate` round-trip). This
  covers the HTTP query, the insights body and AI tool arguments in one place.
- **Verification:**
  - `2026-02-31`, `2026-04-31` and `2025-02-29` give `422`;
  - the leap day `2024-02-29` is accepted;
  - Karachi month and year boundaries are tested.

### SEC-10A-02: impossible unit acquisition dates were stored as a different day (Low)

- **Reproduction:** `PATCH /vendor/units/:id { "acquiredOn": "2025-02-30" }` returned `200`,
  storing 2 March.
- **Fix:** the schema refuses dates that do not round-trip, with the same rule as reservation
  date filters.
- **Verification:** regression test gives `422`.

### CFG-10A-03: process-local rate limiting (Low)

- The `express-rate-limit` stores are in process memory: counts reset on restart and are not
  shared between API instances.
- AI usage limits are **not** affected (they are MongoDB counters).
- Redis was not introduced (not authorised). Documented for 10D.

### DID-10A-01: public image metadata (Low)

Uploaded equipment photos are stored byte-for-byte, so EXIF metadata (camera, possibly GPS) is
published. **Recommendation:** re-encode public images with `sharp` (strip metadata, bound
pixels), after DEP-10A-01 is resolved.

### CFG-10A-04: health endpoint detail (Informational)

`GET /health` publicly returns the environment name, database name and uptime. This is harmless
for a single-business app. Consider trimming it, or restricting it to the readiness signal, at
deployment.

### False positives and suspicions not reproduced

- Bracket query operators (`?a[$ne]=…`): not parsed into objects.
- Prototype pollution through JSON keys: refused by strict schemas.
- JWT algorithm confusion and subject swapping: refused.
- CORS origin suffix confusion: refused.
- Evidence traversal and static exposure: refused.
- Cross-customer access through any customer-owned resource: refused.
- Customer price, status or unit override: refused.
- Duplicate financial postings under concurrency: not reproduced (see business audit).

## Fixes and regression evidence

| Finding     | Files changed                                                   | Regression test                                                   |
| ----------- | --------------------------------------------------------------- | ----------------------------------------------------------------- |
| SEC-10A-01  | `backend/src/modules/analytics/period.js`                       | `securityAdversarial.test.js` › impossible calendar dates         |
| SEC-10A-02  | `backend/src/modules/inventory/inventory.schemas.js`            | same describe block                                               |
| BIZ-10A-01  | `backend/src/modules/operations/settings.model.js`              | `securityAdversarial.test.js` › first use of operational settings |
| PERF-10A-01 | `backend/src/middleware/auth.js`                                | full suite (auth paths) + measured DB commands                    |
| PERF-10A-02 | `backend/src/modules/reservations/reservation.model.js` (index) | `explain` in `scripts/api-perf.js`                                |

Each regression test failed before its fix and passes after it. Final suite results are in
[BACKEND-ACCEPTANCE.md](BACKEND-ACCEPTANCE.md).

## Remaining limitations

- Local, single-machine testing only. No TLS, proxy, CDN or hosting configuration was tested.
- Live providers and n8n workflows are untested here (Phase 10B); live AI behaviour is untested
  (Phase 10C).
- There is no per-account sign-in lockout, password reset, MFA, email verification or "sign
  out everywhere" (approved scope; documented in AUTH.md).
- Vendor staff are fully trusted. There is no staff permission model (approved single-role
  scope).
- Dependency findings depend on the advisory database at the time of the scan.

## Phase 10D follow-up (30 Nov 2026)

| ID         | Phase 10D outcome                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DEP-10A-01 | Rechecked: `npm audit` still lists the same three HIGH advisories for `sharp` ≤ 0.35.5; **0.35.6** (released 28 Nov 2026) is the current fix. Installing it in the project succeeded, but Windows Application Control **again blocked** the native `sharp-win32-x64-0.35.6.node` when loaded from the project drive (the identical file loaded from a temporary folder on another drive; that difference was **not** used — doing so would circumvent the policy). Reverted. No compatible Linux environment (WSL, Docker) is available or authorised. **Remains an open release blocker.** Mitigation added: `config/dependencySafety.js` makes a production process **refuse to start** with an unpatched `sharp` (exception: `PRODUCTION_LOCAL_VERIFICATION`, which forces a loopback listener and localhost origins), and the AI image path refuses in production as defence in depth. Verification procedure: DEPLOYMENT-GUIDE §1. |
| CFG-10A-01 | `TRUST_PROXY` (default `false`; hop count 1–5; or exact addresses/subnets/`loopback`; `true` refused) sets Express `trust proxy`. Tests: spoofed `X-Forwarded-For` ignored without trust; only the proxy-appended hop is used; untrusted subnets ignored; rate limits isolated per client behind a trusted proxy; `X-Forwarded-Proto` → `req.secure`. Hosting-specific value pending the host choice. Process-local counters remain (CFG-10A-03).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| CFG-10A-02 | `server.js` refuses to start without an explicit `NODE_ENV` (`npm run dev` passes `--default-env=development`). Production additionally requires `CLIENT_ORIGINS`, `APP_BASE_URL`, `TRUST_PROXY`, `DELIVERY_OWNER`, `EMAIL_PROVIDER`, `WHATSAPP_PROVIDER`, `AI_PROVIDER` explicitly, and refuses http/local/example origins, mismatched `APP_BASE_URL`, weak/example/reused secrets, mock AI, an example Resend sender, a non-https Gemini base URL and a standalone MongoDB. Secure `__Host-` cookies, redacted errors and CSRF verified in production mode (supertest and Chromium).                                                                                                                                                                                                                                                                                                                                                  |
| DID-10A-01 | Public equipment photos are decoded and re-encoded in the same format (EXIF incl. GPS/serials, XMP, ICC, comments removed; orientation applied; ≤ 40 MP input; ≤ 2560 px output; ≤ 5 MB). Private evidence is stored byte-for-byte (asserted). Regression tests: `publicImages.test.js`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| CFG-10A-04 | `/health` returns status, service, API version, timestamp and DB connection state only; `/health/ready` adds transaction and shutdown checks; both `no-store`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Also corrected: the API's ledger summary no longer exposes `revenue` (it was an alias of
`charges`); the vendor panel says "Total charges". No calculation changed.
