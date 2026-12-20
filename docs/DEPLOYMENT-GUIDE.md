# Deployment guide (Phase 10D)

> **Not executed publicly.** This procedure has been prepared and its application-side
> steps verified locally (production mode, loopback only). It has **not** been run on a
> server, Docker was not available, and no public deployment is authorised. Steps marked
> **[unexecuted]** have never run. Read [DEPLOYMENT-ARCHITECTURE](DEPLOYMENT-ARCHITECTURE.md)
> first.

> **Batch F update (2026-12-11).** The approved hosting is Cloudflare Pages (SPA) +
> Azure VM `rentflow-server` (Caddy → Express :5000, alongside the existing n8n, WAHA and
> PostgreSQL infra) + MongoDB Atlas. Use the templates in `deploy/azure/` and the SPA build
> `npm run build:pages -w frontend`. The checklist is in `docs/BATCH-F-REPORT.md` §17. The
> same-origin Docker procedure below remains valid for a single-host deployment.

> **Vendor portal host (2026-12-13).** The same Pages project serves two custom domains:
> `rentflow.software` (storefront and customer account) and `admin.rentflow.software`
> (vendor portal, at the root: `/`, `/equipment`, `/login`, …). Inside the app the vendor
> routes keep their `/vendor/...` paths; `frontend/src/lib/portalHosts.js` rewrites them for
> the admin host's address bar, and links to the other portal become a full page load on
> its host. The Pages build sets `VITE_SITE_ORIGIN` and `VITE_ADMIN_ORIGIN`
> (`frontend/.env.pages`) and writes `_redirects` (`/vendor/*` → the admin host, 302) and
> a `noindex` header for the admin host. The API needs both origins in
> `CLIENT_ORIGINS=https://rentflow.software,https://admin.rentflow.software`; sessions are
> shared because the cookies belong to `api.rentflow.software`. Without both `VITE_*`
> origins (local development, tests, the Express-served build) the vendor portal stays at
> `/vendor`. To undo: remove the two `VITE_*` lines and redeploy; the admin domain then
> serves the storefront until it is removed from the Pages project.

> **Release source (2026-12-20).** `main` is the only branch and the source of every
> production release. Cloudflare Pages builds `main` as its production branch (automatic
> deployments on, preview branches off). Azure releases are built from a commit on `main`:
> upload that commit's source to `/srv/rentflow/deploy/<name>-<full-sha>/` and tag the image
> `rentflow:api-<full-sha>` with `deploy/azure/Dockerfile`, which builds the API only (no
> frontend). No script on the VM pulls a branch, so nothing there needs a branch name.

## 0. Release blockers to clear first

1. ~~**DEP-10A-01 — sharp.**~~ **Resolved in Batch F.** `sharp` is `^0.35.6` and loads on
   the development machine. The guard is unchanged and passes by itself. §1 is kept for
   reference.
2. **Hosting decision**: made (see the note above). Backup destination: `BATCH-F-REPORT.md` §14.

## 1. Resolve the sharp blocker (on the Linux host) [unexecuted]

The patched native binary could not be loaded on the Windows development machine
(Application Control blocks the unsigned `.node` file when it lives in the project; the
policy was **not** bypassed). On the Linux target:

```bash
git checkout -b fix/sharp-0.35.6
npm install sharp@^0.35.6 -w backend      # updates backend/package.json + lockfile
node -e "import('sharp').then(m => console.log(m.default.versions))"   # must print 0.35.6
npm audit                                  # expect: 0 vulnerabilities
npm run test -w backend -- tests/images.test.js tests/publicImages.test.js \
  tests/vendorAi.test.js tests/productionReadiness.test.js
npm run test:backend && npm run test:frontend && npm run build
```

All must pass; then commit the lockfile change through the normal review. Do not mark
DEP-10A-01 resolved from the lockfile alone. After the upgrade the production guard passes
by itself (it reads the installed version).

## 2. Prerequisites

- A Linux VM (Ubuntu 24.04 LTS or similar, x64 or arm64) with a public IP, SSH by key.
- A domain name with an `A`/`AAAA` record for the VM.
- **Docker variant:** Docker Engine + Compose plugin. **Bare variant:** Node.js 22 LTS
  (≥ 22.22), MongoDB 8 Community, nginx or Caddy.
- Firewall: allow 22 (restricted), 80, 443 only.

## 3. Configuration

Templates (placeholders only; the filled copies are git-ignored):

| File                                         | Purpose                                  |
| -------------------------------------------- | ---------------------------------------- |
| `deploy/env/rentflow.production.env.example` | the API (all production-required values) |
| `deploy/env/mongo.env.example`               | self-hosted MongoDB root + app user      |
| `deploy/env/n8n.env.example`                 | n8n (only with `DELIVERY_OWNER=n8n`)     |
| `deploy/env/compose.env.example`             | domain and image tag for Compose         |

Production **requires** these to be set explicitly, or the server exits with a list:
`NODE_ENV=production`, `CLIENT_ORIGINS`, `APP_BASE_URL`, `TRUST_PROXY`, `DELIVERY_OWNER`,
`EMAIL_PROVIDER`, `WHATSAPP_PROVIDER`, `AI_PROVIDER` — plus `MONGODB_URI`, `JWT_SECRET`,
`CSRF_SECRET`. It also refuses: non-`https` or local/example origins, an `APP_BASE_URL`
outside `CLIENT_ORIGINS`, weak/example/reused secrets, `AI_PROVIDER=mock`, `TRUST_PROXY=true`,
a Resend sender on an example domain, and a standalone (non-replica-set) MongoDB.

Generate each secret separately:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

Optional `AI_CONFIG_ENCRYPTION_KEY` encrypts a Gemini key saved in the vendor portal
(**Settings → AI configuration**); when empty, `JWT_SECRET` is used. In production it must be
at least 32 characters, not an example value, and different from the other secrets. Rotating
it (or `JWT_SECRET` while it is empty) makes the saved key unreadable: re-enter it in the
portal; until then the `.env` AI settings apply. A key saved in the portal turns AI on even
with `AI_PROVIDER=disabled` — only save one after the data-handling review in §11.

Secret handling and rotation: [OPERATIONS-RUNBOOK §10](OPERATIONS-RUNBOOK.md#10-secret-rotation).

## 4. Installation and production build

**Docker [unexecuted]:**

```bash
git clone <repo> /opt/rentflow && cd /opt/rentflow && git checkout <release-tag>
cp deploy/env/rentflow.production.env.example deploy/env/rentflow.production.env   # edit
cp deploy/env/mongo.env.example deploy/env/mongo.env                               # edit
cp deploy/env/compose.env.example deploy/env/compose.env                           # edit
openssl rand -base64 756 > deploy/mongo/keyfile && chmod 400 deploy/mongo/keyfile
sudo chown 999:999 deploy/mongo/keyfile                    # the mongo image's user
docker compose -f deploy/compose.production.yml --env-file deploy/env/compose.env build
docker compose -f deploy/compose.production.yml --env-file deploy/env/compose.env up -d
```

**Bare VM [unexecuted]:** `npm ci`, `npm run build` (the frontend defaults to the same-origin
`/api/v1` in production builds), copy `deploy/systemd/rentflow.service`, put the environment
in `/etc/rentflow/rentflow.env` with `HOST=127.0.0.1`, `TRUST_PROXY=loopback`,
`FRONTEND_DIST_DIR=/opt/rentflow/frontend/dist`, `UPLOAD_DIR=/var/lib/rentflow/uploads`,
then `systemctl enable --now rentflow`.

**Verified locally:** the production frontend build serves at the same origin with the
Helmet CSP intact, Secure `__Host-` cookies and client-route refresh
(`npm run test:production-build`, 4/4); the server's production startup, failure and
recovery behaviour (`npm run verify:production`, 14/14).

## 5. Database

**Requirement:** a **replica set** (transactions). Production refuses a standalone server.

- **Self-hosted (Compose):** `deploy/mongo/init-replica-set.js` initiates a **single-node**
  replica set and creates an app user with `readWrite` on `rentflow` only; authentication
  is on (`--auth` + key file). This gives transactions, **not high availability**: one
  server, one copy of the data. HA needs three members on separate hosts.
  `MONGODB_URI=mongodb://<app-user>:<url-encoded-password>@mongo:27017/rentflow?replicaSet=rs0&authSource=rentflow`
- **Self-hosted (bare):** `mongod --replSet rs0 --bind_ip 127.0.0.1 --auth --keyFile …`,
  then `rs.initiate()` once, then create the same app user.
- **Atlas:** create a cluster and a database user with `readWrite` on the app database,
  allow only the server's IP, and use the `mongodb+srv://…` string. Atlas is always a
  replica set.

**Startup behaviour (verified):** connect within 5 s or exit 1 (P2); create collections
and indexes (`Model.init()`); check transactions; refuse to serve without them (P3).
**Connection loss (verified, P8):** liveness stays 200, readiness turns 503, the driver
reconnects by itself, and readiness recovers without a restart. **Transaction failure:**
transactional operations retry transient errors and otherwise return a JSON error; no
partial booking/custody/ledger write is left behind (covered by the existing concurrency
and integrity suites).

**Isolation:** one database per environment (`rentflow`, `rentflow_staging`,
`rentflow_demo`); never share a database between demo and real data.

## 6. Persistent storage

Mount one persistent volume at `UPLOAD_DIR`:

- `equipment/` — public catalogue photos, served at `/uploads/equipment`, re-encoded
  without metadata on upload;
- `evidence/` — **private** inspection evidence, never served statically (only through
  authorised vendor endpoints).

Permissions: owned by the service user (`node` in the image, `rentflow` on a bare VM),
mode 0750, not world-readable. Restart keeps every file (verified, P10). Backups:
[OPERATIONS-RUNBOOK §8](OPERATIONS-RUNBOOK.md#8-backup).

## 7. Reverse proxy and HTTPS

- **Caddy (Compose):** `deploy/Caddyfile` obtains certificates automatically, redirects HTTP,
  and reaches RentFlow on the internal network. Its container has the fixed address
  `172.28.0.10`, which is exactly what `TRUST_PROXY` trusts.
- **nginx (bare):** `deploy/nginx/rentflow.conf` **replaces** `X-Forwarded-For` with the
  peer address and sets `X-Forwarded-Proto: https`; the app listens on `127.0.0.1` and uses
  `TRUST_PROXY=loopback`.
- Never `TRUST_PROXY=true`, never trust a whole public range.
- Rate limits are **per process and reset on restart** (CFG-10A-03): fine for one instance;
  shared storage (e.g. Redis) would be needed for several instances — not introduced.
- **Pending:** the exact proxy behaviour must be checked on the chosen host after deployment
  (look at a request's `req.ip` in the access log). Caddy's and nginx's header handling is
  taken from their documentation, **not verified here**.

## 8. Worker startup

The workers run **inside** the API process — nothing extra to start. Startup logs one line:
`mode=production trustProxy=… frontend=served workers=on delivery=… email=… whatsapp=… ai=…`.
`AUTOMATION_WORKER_ENABLED=false` is for debugging only (the log shows `workers=OFF`).
Graceful stop: `SIGTERM` (systemd/Docker) or an IPC `shutdown` message (Windows process
managers). Readiness turns 503 immediately, workers stop, in-flight requests finish, MongoDB
closes (verified, P9).

## 9. n8n (optional) [unexecuted in Docker]

> **Automation Phase 1 (8 Dec 2026):** n8n now runs with `N8N_BLOCK_ENV_ACCESS_IN_NODE=true`,
> so the Phase 10B workflows below (which read `$env`) do not run. Keep `DELIVERY_OWNER=express`
> until the env-free Phase 2 workflows are verified. Provider keys go only in n8n's encrypted
> credential store. For ownership switching (`npm run automation:control`), the new endpoints,
> `N8N_ALLOWED_IPS`, `N8N_RECEIPTS_TOKEN` and the HTTPS/network rules, see
> [AUTOMATION-N8N-PHASE1](AUTOMATION-N8N-PHASE1.md).

Only when n8n should own email/WhatsApp delivery:

1. `N8N_SERVICE_TOKEN` (≥ 32 random chars, different from the other secrets) in the API
   environment and the same value as `RENTFLOW_SERVICE_TOKEN` in `deploy/env/n8n.env`.
2. A fixed `N8N_ENCRYPTION_KEY`, backed up with the `n8n_data` volume — losing it makes
   stored credentials unreadable.
3. `docker compose … --profile n8n up -d n8n`, then open the editor through
   `ssh -L 5678:127.0.0.1:5678 <vm>` and import the four workflows from `/workflows`
   (`01`–`04`). Activate them; then set `DELIVERY_OWNER=n8n` and restart the API (waiting
   jobs are adopted by the new owner).
4. Execution history is pruned after 336 h (14 days).

Verified: the four workflows with the real n8n 2.49.6 engine against the API and a provider
simulator (Phase 10B harness), not inside Docker. See [AUTOMATION-INTEGRATION](AUTOMATION-INTEGRATION.md).

## 10. Vendor provisioning

There is no public vendor sign-up and no default password. On the server, as an operator:

```bash
npm run vendor:provision -w backend -- --email owner@shop.pk --name "Shop Owner" \
  --confirm-database rentflow
# Docker: docker compose … exec rentflow node backend/scripts/provision-vendor.js …
```

The password is typed twice at a hidden prompt (or piped with `--password-stdin` from a
secret store), needs ≥ 12 characters and is hashed with Argon2id. Existing accounts are
never changed. Every attempt is appended to `backend/logs/vendor-provisioning.log`
(operator, host, database, outcome; never the password). Verified by
`vendorProvisioning.test.js` (production configuration, real child process).
`vendor:create` remains a development-only script and refuses production.

## 11. Providers

| Provider | Default    | To enable                                                                                                                                                                                                            |
| -------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Email    | `capture`  | Resend: verified domain, `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` on that domain. First the one authorised test: [PROVIDER-READINESS](PROVIDER-READINESS.md#phase-10d-one-authorised-real-email-test) |
| WhatsApp | `disabled` | **Keep disabled.** WAHA is unofficial, needs Docker and a linked phone, may breach WhatsApp's terms and is unverified live.                                                                                          |
| AI       | `disabled` | `gemini` + `GEMINI_API_KEY` + `GEMINI_MODEL` — only after the data-handling review below.                                                                                                                            |

**AI and real customer data.** Paid billing is **not** enabled and not authorised. A paid
tier alone is not authorisation to send customer data: first review the provider's data-use
terms, privacy obligations, consent where applicable and the contract. Until then use
`disabled` in production; the demo uses `mock` (labelled) or the free tier with synthetic
data only. Every rental workflow works with AI disabled (verified by the existing suites).

## 12. Health checks

| Endpoint                   | Meaning                                                                      | Use for                         |
| -------------------------- | ---------------------------------------------------------------------------- | ------------------------------- |
| `GET /api/v1/health`       | process alive; DB connection state; no infrastructure detail                 | uptime monitor (liveness)       |
| `GET /api/v1/health/ready` | 200 only if DB connected **and** transactions available **and** not stopping | load balancer, container health |

Both send `Cache-Control: no-store`. The Docker image's `HEALTHCHECK` uses readiness.

## 13. Troubleshooting

| Symptom (log line)                                         | Cause / fix                                                                      |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `NODE_ENV is not set`                                      | set `NODE_ENV=production` in the service environment                             |
| `Production requires these variables to be set explicitly` | add the listed variables (no development defaults in production)                 |
| `Release blocker DEP-10A-01`                               | upgrade sharp (§1)                                                               |
| `Could not connect to MongoDB`                             | URI, credentials, network, IP allow-list (Atlas)                                 |
| `transactions are unavailable`                             | MongoDB is standalone: initiate a replica set                                    |
| `FRONTEND_DIST_DIR has no index.html`                      | run the frontend build / wrong path                                              |
| All users rate-limited together                            | `TRUST_PROXY` does not match the proxy (every request looks like the proxy's IP) |
| Sign-in works then is "lost"                               | not served over HTTPS (`Secure` cookies) or frontend on another site             |
| `CORS_REJECTED`                                            | `CLIENT_ORIGINS` must be exactly the public origin                               |

## 14. Rollback

1. Keep the previous image tag / git tag. `RENTFLOW_IMAGE_TAG=<previous>` and
   `docker compose … up -d` (bare: `git checkout <previous-tag> && npm ci && npm run build &&
systemctl restart rentflow`).
2. Schema changes in RentFlow are additive (Mongoose, no migrations), so an older release
   runs on newer data; if a release ever adds a migration it must document its own rollback.
3. If data was damaged, restore the last backup into a **new empty** database and switch
   `MONGODB_URI` ([OPERATIONS-RUNBOOK §9](OPERATIONS-RUNBOOK.md#9-restoration)).
