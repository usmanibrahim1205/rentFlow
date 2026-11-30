# Deployment architecture (Phase 10D)

> **Status: prepared, not deployed.** Public deployment is **not authorised**. No cloud
> account was accessed, no resource was created and nothing was purchased. This document
> recommends a topology. The application side is implemented and verified locally (see
> [RELEASE-READINESS](RELEASE-READINESS.md)); the hosting itself is unexecuted.

## 1. What has to run

RentFlow is one Node.js process plus MongoDB. Nothing in the existing architecture is
replaced.

| Component                      | Role                                                                                     | Must stay running?       | State                                  |
| ------------------------------ | ---------------------------------------------------------------------------------------- | ------------------------ | -------------------------------------- |
| **RentFlow API** (`server.js`) | Express REST API, **serves the React build at the same origin** (`FRONTEND_DIST_DIR`)    | yes                      | stateless apart from the upload folder |
| In-process **workers**         | hold expiry, overdue/booking-risk sweep, outbox, reminders, waitlist, job-lease recovery | **yes** (see §6)         | all state in MongoDB                   |
| **MongoDB replica set**        | system of record; multi-document **transactions are mandatory**                          | yes                      | persistent volume                      |
| **Upload folder**              | `equipment/` (public photos) and `evidence/` (private inspection photos)                 | —                        | persistent volume, must be backed up   |
| **HTTPS reverse proxy**        | TLS termination, HTTP→HTTPS, request size bound                                          | yes                      | certificates                           |
| n8n (optional)                 | orchestrates delivery only when `DELIVERY_OWNER=n8n`                                     | only if it owns delivery | own volume + **encryption key**        |
| Resend / WAHA / Gemini         | external providers, each **off by default**                                              | no                       | —                                      |

## 2. Recommended architecture — one Linux VM, Docker Compose

```
            Internet (443/80 only)
                   │
          ┌────────▼────────┐  fixed address 172.28.0.10 (TRUST_PROXY)
          │  Caddy (HTTPS)  │  automatic certificates, replaces X-Forwarded-For
          └────────┬────────┘
     edge network  │
          ┌────────▼──────────────────────────────┐
          │ RentFlow container                    │  NODE_ENV=production
          │  Express API + React build + workers  │  /data/uploads (volume)
          └───────┬──────────────────────┬────────┘
   internal net   │ (no internet route)  │ signed service API (optional)
          ┌───────▼────────┐     ┌───────▼────────┐
          │ MongoDB 8      │     │ n8n 2.49.6     │  127.0.0.1:5678 only (SSH tunnel)
          │ single-node RS │     │ (profile n8n)  │
          └────────────────┘     └────────────────┘
```

Files: [`deploy/compose.production.yml`](../deploy/compose.production.yml),
[`deploy/Dockerfile`](../deploy/Dockerfile), [`deploy/Caddyfile`](../deploy/Caddyfile),
[`deploy/mongo/init-replica-set.js`](../deploy/mongo/init-replica-set.js),
[`deploy/env/*.example`](../deploy/env). A non-Docker variant (systemd + nginx) is in
[`deploy/systemd`](../deploy/systemd) and [`deploy/nginx`](../deploy/nginx).

**Why this one:**

- **Same origin.** The browser talks only to `https://<domain>`. Session and CSRF cookies are
  `__Host-` prefixed, `Secure`, `HttpOnly`, `SameSite=Lax`: no cross-site cookie
  compromise is needed. CORS is not involved for the app itself.
- **The workers never sleep.** A VM process runs continuously, so hold expiry, overdue
  detection, reminders and the outbox keep their timing (§6).
- **Persistence is ordinary disk.** MongoDB data and uploads are Docker volumes on the boot
  or a block volume; nothing needs object storage.
- **Transactions are guaranteed.** The production server **refuses to start** without a
  replica set (verified: P3 in RELEASE-READINESS).
- **Small and auditable.** Four containers; only the proxy is reachable from the internet.

**Candidate host: Oracle Cloud Infrastructure (OCI) Always Free — unverified capacity.**
The project owner has an OCI account; it was **not accessed**. From Oracle's current
documentation (read on 30 Nov 2026; figures can change and are not guaranteed):

| Item                                   | Documented                                                                                                                                                  | Status for RentFlow                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Ampere A1 (`VM.Standard.A1.Flex`, Arm) | 1,500 OCPU-hours and 9,000 GB-hours per month, i.e. 2 OCPUs and 12 GB; older Oracle pages and forum posts say 4 OCPUs / 24 GB. **Treat 2 / 12 as current.** | Enough (§7). **Availability in the home region is not verified** ("out of capacity" is commonly reported; not checked). |
| Block storage                          | 200 GB total (boot + block volumes), five volume backups, home region only                                                                                  | Enough for years of photos at this scale                                                                                |
| Idle reclamation                       | An Always Free instance can be **reclaimed** when, over 7 days, its 95th-percentile CPU, network and (A1) memory use all stay below 20 %                    | **Real risk for a quiet demo.** Needs monitoring or a paid (Pay-As-You-Go) account; see §9                              |
| Arm64 images                           | `node:22-bookworm-slim`, `mongo:8.0`, `caddy`, n8n publish arm64 images (not verified per tag)                                                              | sharp publishes `linux-arm64` binaries (listed in its optional dependencies)                                            |

## 3. Alternative architecture — Render web service + MongoDB Atlas

```
 Browser ──HTTPS──► Render web service (one instance, same origin: SPA + API + workers)
                          │ persistent disk: /data/uploads
                          └──TLS──► MongoDB Atlas (replica set; transactions)
```

- **Render:** one **paid, always-on** web service with a **persistent disk** for uploads.
  The free instance type is **not suitable**: Render documents that free web services spin
  down after 15 minutes without traffic and may be restarted at any time, that background
  workers and persistent disks need paid compute, and that a service with a persistent disk
  cannot run several instances. A sleeping process means sleeping workers (§6), and without
  a disk every restart deletes the photos and the inspection evidence.
- **Atlas:** clusters are replica sets (3 nodes), so transactions work. The free M0 tier is
  documented with a **0.5 GB** storage limit, 100 operations/second and a weekly data-transfer
  cap. It suits a demonstration, not production. Whether M0 includes backups was **not
  verified**: assume no, and keep RentFlow's own backups (§5 of the operations runbook).
- Trust proxy: Render's proxy chain was **not verified**. Measure `req.ip` behaviour on the
  real service before choosing `TRUST_PROXY` (a hop count); never `true`.
- **Prices:** not verified for 2026. The Render pricing page was not read in full and Atlas
  paid tiers were not checked: **obtain current quotes before deciding.**

Use this when a managed platform matters more than cost and control: no OS patching, but
a monthly bill and less control over the proxy and the disk.

## 4. Options evaluated

| Option                                  | Verdict                                                                                                                                                                                                                                                     |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Consolidated Linux VM** (recommended) | Simplest working whole: proxy, app, workers, DB and uploads on one host. Single point of failure; you patch the OS.                                                                                                                                         |
| Separate frontend and backend hosting   | **Not recommended.** A static host on another site breaks the `SameSite=Lax` + `__Host-` cookie design; it works only on subdomains of one registrable domain with extra CORS and cookie settings. Same-origin serving is implemented and verified instead. |
| Managed MongoDB (Atlas)                 | Good fallback: replica set, managed upgrades. Free tier size-limited; data leaves your VM (provider terms apply).                                                                                                                                           |
| Self-hosted MongoDB replica set         | Single-node replica set on the VM: transactions, no HA. Three members on three hosts are needed for HA (cost ×3, not justified now).                                                                                                                        |
| Persistent image storage                | Local volume via the existing storage adapter. Object storage is possible later (the adapter is swappable) but not needed and not introduced.                                                                                                               |
| Persistent background workers           | In-process, idempotent across processes (verified with two API processes: P11). They need a host that does not sleep.                                                                                                                                       |
| n8n hosting                             | Optional. Same VM, internal network, loopback-only editor, pinned 2.49.6, persistent volume + fixed `N8N_ENCRYPTION_KEY`.                                                                                                                                   |
| HTTPS reverse proxy                     | Caddy (automatic ACME) or nginx + certbot. Both replace `X-Forwarded-For` with the real peer.                                                                                                                                                               |
| External provider connectivity          | Outbound HTTPS only (Resend, Gemini). WAHA stays off. No inbound webhooks are required.                                                                                                                                                                     |

## 5. Network and security boundaries

- **Inbound:** 443 (and 80 for redirects/ACME) to the proxy only. No other published port;
  SSH by key, from known addresses.
- **Proxy trust (CFG-10A-01):** `TRUST_PROXY` is the proxy's exact address (`172.28.0.10` in
  compose) or `loopback` for a same-host proxy. Verified locally: forged `X-Forwarded-For`
  is ignored without trust; with trust only the proxy-appended hop counts; rate limits are
  per client behind the proxy.
- **Production configuration (CFG-10A-02):** explicit `NODE_ENV`, explicit provider and proxy
  choices, `https://` origins, strong distinct secrets, mock AI refused, standalone MongoDB
  refused, stack traces never returned.
- **Dependency guard (DEP-10A-01):** a production process refuses to start while `sharp` is
  below 0.35.6. This is a **release blocker** until the upgrade is verified on Linux.
- **Health endpoints** are public but minimal (status, database connection state, timestamp).
  Readiness also fails while shutting down or without transactions.
- **n8n editor** is never public: loopback port, reached through an SSH tunnel.
- **Private evidence** is never served statically (only `/uploads/equipment` is).

## 6. Workers and why the host must not sleep

| Worker                        | Interval                         | If the process sleeps or stops                                                                                                                |
| ----------------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Hold expiry                   | `RESERVATION_SWEEP_SECONDS` (60) | **No booking impact:** availability already ignores elapsed holds and confirmation refuses them; only the `expired` status record is delayed. |
| Overdue / booking-risk sweep  | 60 s                             | Overdue detection and vendor alerts are delayed                                                                                               |
| Outbox, events, notifications | `AUTOMATION_WORKER_SECONDS` (5)  | Messages delayed; reminders older than 180 min are suppressed rather than sent late                                                           |
| Reminders / waitlist          | 60 s / 5 min                     | Delayed                                                                                                                                       |
| Lease recovery                | every cycle                      | Abandoned claims recovered on the next start (verified: P10)                                                                                  |

All workers are idempotent (atomic claims, unique keys), so **two processes are safe** (P11)
and a restart recovers (P10). They are not safe to **suspend** for long periods.

## 7. Resource requirements (estimates, not measured under production load)

| Component    | CPU             | Memory                                  | Disk                                                     |
| ------------ | --------------- | --------------------------------------- | -------------------------------------------------------- |
| RentFlow API | < 0.5 vCPU idle | ~150–250 MB resident (Node + sharp)     | code ~300 MB                                             |
| MongoDB      | < 0.5 vCPU      | 1–2 GB (WiredTiger cache, configurable) | < 1 GB for years of records at this scale                |
| Uploads      | —               | —                                       | ~0.3–1 MB per catalogue photo; evidence grows per rental |
| n8n          | low             | ~300–500 MB                             | execution history (pruned after 14 days)                 |
| Caddy        | negligible      | ~30 MB                                  | certificates                                             |

A 1 OCPU / 6 GB A1 shape would be enough; 2 / 12 leaves headroom. These are estimates from
the local measurements in BACKEND-PERFORMANCE and typical process sizes, not load tests.

## 8. Cost considerations

| Item                              | Verified?                                                                                            |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- |
| OCI Always Free A1 + 200 GB block | Documented allowance read; **capacity and reclamation exposure not verified**; $0 if it holds        |
| Domain name                       | Required for HTTPS on a real hostname; price not checked                                             |
| Render paid instance + disk       | **Unverified** — get a current quote                                                                 |
| MongoDB Atlas M0                  | Free tier documented (0.5 GB); paid tiers not checked                                                |
| Resend                            | Free/paid plans not checked; sending to others needs a verified domain                               |
| Gemini                            | Free tier only, authorised for synthetic evaluation; **paid billing not enabled and not authorised** |

## 9. Remaining hosting decisions (owner)

1. **Host:** OCI Always Free VM (recommended) or Render + Atlas (fallback).
2. **Reclamation risk on OCI:** accept and monitor, or upgrade the account to Pay-As-You-Go
   (keeps Always Free resources, removes idle reclamation according to Oracle's FAQ —
   **not verified**).
3. **Domain** and DNS.
4. **Database:** self-hosted single-node replica set (recommended with the VM) or Atlas.
5. **Off-site backups:** where the encrypted backup copies go (OCI volume backups, another
   machine). Required before real data.
6. **Delivery owner:** Express (default) or n8n.
7. **Email:** Resend with a verified domain (after the one authorised live test).
8. **AI:** disabled at launch, or Gemini — only after a data-handling review (see the
   deployment guide); a paid tier alone is not authorisation to send customer data.
9. **The sharp upgrade** must be verified on the chosen Linux host first (blocker).

Sources (read 30 Nov 2026): Oracle "Always Free Resources" and Free Tier FAQ
(docs.oracle.com, oracle.com/cloud/free); Render "free tier" blog, first-deploy and
platform articles (render.com); MongoDB "Atlas Free Cluster Limits" (mongodb.com/docs);
n8n "Execution data" and "Back up and restore" (docs.n8n.io); Resend "403 error using
resend.dev domain" (resend.com/docs).
