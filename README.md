# RentFlow

RentFlow is a rental business management and automation platform, starting with camera,
photography and event equipment. It is a single-business platform (not a marketplace) built
on the MERN stack.

> **Status: Phase 10D — deployment and demonstration readiness prepared and verified locally;
> not deployed.** Explicit production configuration, reverse-proxy trust, minimal health
> endpoints, metadata-free public photos, same-origin serving of the React build, production
> vendor provisioning, backup/restore, startup/recovery verification, deployment packaging
> (unexecuted: no Docker here) and a reproducible synthetic demo. **Release blocker:** the
> `sharp` security upgrade (DEP-10A-01) could not be loaded on this machine; production refuses
> to start until it is done on Linux. See [RELEASE-READINESS](docs/RELEASE-READINESS.md),
> [DEPLOYMENT-ARCHITECTURE](docs/DEPLOYMENT-ARCHITECTURE.md), [DEPLOYMENT-GUIDE](docs/DEPLOYMENT-GUIDE.md),
> [OPERATIONS-RUNBOOK](docs/OPERATIONS-RUNBOOK.md) and [DEMO-SETUP](docs/DEMO-SETUP.md).
>
> **Phase 10B — automation and provider integration verified locally** (real n8n
> 2.49.6 + provider simulator; no live provider used) and the approved overdue-extension
> correction. See [AUTOMATION-INTEGRATION](docs/AUTOMATION-INTEGRATION.md),
> [AUTOMATION-TEST-EVIDENCE](docs/AUTOMATION-TEST-EVIDENCE.md) and
> [PROVIDER-READINESS](docs/PROVIDER-READINESS.md).
>
> **Phase 10A — backend security and business integrity audit**: no Critical or High
> finding confirmed; three Low defects fixed; one Medium dependency advisory (`sharp`) open. See
> [BACKEND-ACCEPTANCE](docs/BACKEND-ACCEPTANCE.md), [SECURITY-AUDIT](docs/SECURITY-AUDIT.md),
> [BUSINESS-INTEGRITY-AUDIT](docs/BUSINESS-INTEGRITY-AUDIT.md), [API-SECURITY-MATRIX](docs/API-SECURITY-MATRIX.md)
> and [BACKEND-PERFORMANCE](docs/BACKEND-PERFORMANCE.md).
>
> **Phase 9F — frontend complete**: restructured inventory and package screens, legacy
> styling removed, an automated accessibility audit (axe-core), a six-width responsive route
> matrix, keyboard journeys and lab performance measurements of the production build. See
> [FRONTEND-ACCEPTANCE](docs/FRONTEND-ACCEPTANCE.md), [FRONTEND-ACCESSIBILITY](docs/FRONTEND-ACCESSIBILITY.md)
> and [FRONTEND-PERFORMANCE](docs/FRONTEND-PERFORMANCE.md). Phase 10 (backend audit, live
> providers, AI evaluation, deployment planning) follows.
>
> **Phase 9E — advanced vendor interfaces**: AI inspection assistance with a
> before/after evidence comparison and draft-only review, maintenance records and equipment
> health, analytics (period controls, financial definitions, accessible charts) with AI
> insights and questions, automation monitoring with honest delivery states, support,
> notifications, settings (including AI providers and usage) and profile.
>
> **Phase 9D — vendor operational redesign**: vendor sign-in, a carbon-sidebar vendor
> workspace, dashboard work queue, reservations, calendar, lifecycle workflows, finance and
> inventory screens.
>
> **Phase 9C — customer account and AI experience** (on top of 9B, 9A and Phase 8):
> customer sign-in, account, rentals with progress, extensions and charges, notifications,
> waitlist, support and the AI assistant workspace are redesigned; vendor screens follow in 9D–9E.
>
> **Phase 9B — customer storefront redesign**: new
> customer shell, homepage, catalogue, equipment and package pages, rental cart and submission
> result, built on the 9A design system; vendor screens follow in 9D–9E.
>
> **Phase 9A — frontend audit and design foundation.** Design
> tokens, self-hosted Inter / Space Grotesk, Lucide icons and shared accessible primitives are in
> place, with a development-only preview at `/dev/design`; screen redesigns follow in 9B–9F. See
> [docs/DESIGN-SYSTEM.md](docs/DESIGN-SYSTEM.md) and [docs/FRONTEND-AUDIT.md](docs/FRONTEND-AUDIT.md).
>
> **Phase 8 — vendor AI and business intelligence.** Vendors get deterministic
> analytics (ledger-accurate money, rental activity, utilization, demand — Pakistan-time periods
> with previous-period comparison), evidence-based maintenance review classifications, and
> explicitly requested AI assistance: before/after inspection photo analysis with human review,
> maintenance interpretation, business insights and analytics questions. AI only interprets
> verified data and never changes inspections, maintenance, charges, prices or inventory. The
> customer assistant (Phase 7) now enforces combined budgets, entity-bound facts and mandatory
> tool results. See [docs/AI-VENDOR.md](docs/AI-VENDOR.md) and [docs/ANALYTICS.md](docs/ANALYTICS.md).
> Online payments, promotional messaging and predictive maintenance are not implemented.

## Tech stack

| Layer    | Technology                                                                               |
| -------- | ---------------------------------------------------------------------------------------- |
| Frontend | React 19, TanStack Start (SPA mode) on Vite 8, TanStack Router, TanStack Query, Tailwind CSS 4 |
| Backend  | Node.js, Express 5, Mongoose 9, Zod 4 (env + request validation)                         |
| Database | MongoDB (system of record)                                                               |
| Auth     | Argon2id (`argon2`), signed JWT (`jsonwebtoken`) in an HTTP-only cookie, server sessions |
| Security | Helmet, CORS allow-list, CSRF tokens, rate limiting, body limits, `sanitizeFilter`       |
| Testing  | Vitest, Supertest, mongodb-memory-server, Testing Library, Playwright                    |
| Tooling  | ESLint 10 (flat config), Prettier, npm workspaces, concurrently                          |

## Repository layout

```
.
├── backend/                     Express REST API (npm workspace)
│   ├── scripts/create-vendor.js Development-only vendor account bootstrap
│   ├── scripts/dev-mongo.js     Persistent local MongoDB replica set (npm run db:dev)
│   ├── src/
│   │   ├── api/v1/              Versioned router — feature modules mount here
│   │   ├── config/              Environment validation, MongoDB connection, transactions
│   │   ├── middleware/          Request id, validation, auth, CSRF, uploads, 404, errors
│   │   ├── modules/auth/        Login/logout/session, cookies, password hashing
│   │   ├── modules/users/       User model, schemas, profile endpoints
│   │   ├── modules/inventory/   Category/Equipment/Unit models, services, vendor + catalogue routes
│   │   ├── modules/reservations/ Reservation model, pricing, availability, allocation, expiry
│   │   ├── modules/operations/  Rental lifecycle: checkout, returns, inspections, ledger, maintenance
│   │   ├── modules/packages/    Rental packages (model, service, routes)
│   │   ├── modules/portals/     Role-guarded /customer and /vendor API areas
│   │   ├── modules/health/      Health / readiness endpoints
│   │   ├── storage/             Image storage adapter (local disk; swappable)
│   │   ├── utils/               ApiError, query helpers
│   │   ├── app.js               Express app factory (no port, no DB — testable)
│   │   └── server.js            Entry point: env, DB connect, listen, graceful shutdown
│   ├── tests/                   Vitest + Supertest tests (in-memory MongoDB)
│   └── .env.example
├── frontend/                    React SPA on TanStack Start (npm workspace)
│   ├── src/
│   │   ├── routes/              TanStack Router file routes (__root = HTML shell + providers)
│   │   ├── router.jsx           Router factory (getRouter for Start, createAppRouter for tests)
│   │   ├── routeTree.gen.ts     Generated route tree (do not edit)
│   │   ├── components/          Layout, form controls, UI primitives, feedback, status
│   │   ├── features/auth/       Auth context/provider, route guard, sign-in/registration
│   │   ├── features/account/    Profile page
│   │   ├── features/inventory/  Vendor inventory: list, forms, detail, units, images, categories
│   │   ├── features/catalog/    Public catalogue: listing and equipment detail
│   │   ├── features/rental/     Cart, quotation, packages, customer reservations
│   │   ├── features/vendor-reservations/ Vendor reservations, calendar, package management
│   │   ├── lib/                 API client (CSRF, uploads), formatting, forms, routing helpers,
│   │   │                        TanStack Query client and useResource (built on useQuery)
│   │   ├── pages/               Not-found, access-denied and route error pages
│   │   ├── portals/customer/    Customer home page
│   │   ├── portals/vendor/      Vendor portal layout and stock summary
│   │   └── styles/              Tailwind entry and design tokens
│   ├── tests/                   Vitest + Testing Library tests
│   └── .env.example
├── e2e/                         Playwright tests and the isolated e2e backend
├── docs/FRONTEND-TANSTACK.md     Frontend on TanStack Start, Router and Query (how it fits together)
├── docs/AUTH.md                 Authentication and security design
├── docs/INVENTORY.md            Inventory model, rules, images and catalogue API
├── docs/RESERVATIONS.md         Availability, pricing, concurrency strategy, reservation API
├── docs/LIFECYCLE.md            Checkout → return → inspection → settlement, late fees, ledger
├── docs/AUTOMATION.md           Events, outbox, notifications, reminders, waitlist, n8n/Resend/WAHA
├── docs/AI-CUSTOMER.md          Customer AI assistant: providers, tools, grounding, privacy, limits
├── docs/AI-VENDOR.md            Vendor AI: inspection assist, maintenance review, insights, questions
├── docs/ANALYTICS.md            Analytics metric definitions, money rules, utilization method
├── docs/ai-evaluation/          Scenario set for a later live-model evaluation
├── docs/DESIGN-SYSTEM.md        Tokens, typography, components, accessibility, motion (Phase 9)
├── docs/FRONTEND-AUDIT.md       Route/component audit, redesign plan and per-phase status (9A–9F)
├── docs/FRONTEND-ACCEPTANCE.md  Final frontend handover: routes, results, limitations, Phase 10
├── docs/FRONTEND-ACCESSIBILITY.md  WCAG 2.2 A/AA audit scope, findings, fixes, limitations
├── docs/FRONTEND-PERFORMANCE.md  Lab performance methodology, measurements, bundle analysis
├── docs/SECURITY-AUDIT.md       Phase 10A security audit: threat model, findings, fixes
├── docs/BUSINESS-INTEGRITY-AUDIT.md  Booking, custody, ledger invariants and concurrency matrix
├── docs/API-SECURITY-MATRIX.md  Every endpoint with its auth, ownership, CSRF and validation
├── docs/BACKEND-PERFORMANCE.md  Local API timings, query plans, request waterfall
├── docs/BACKEND-ACCEPTANCE.md   Phase 10A acceptance report and Phase 10B–10D handover
├── docs/AUTOMATION-INTEGRATION.md  Phase 10B: automation architecture, n8n, retries, recovery
├── docs/AUTOMATION-TEST-EVIDENCE.md  Phase 10B: per-scenario delivery evidence
├── docs/PROVIDER-READINESS.md  Resend / WAHA contracts, live-test procedure, blockers
├── docs/DEPLOYMENT-ARCHITECTURE.md  Phase 10D: recommended and alternative hosting
├── docs/DEPLOYMENT-GUIDE.md    Phase 10D: configuration, database, proxy, workers, providers
├── docs/OPERATIONS-RUNBOOK.md  Phase 10D: operations, backup/restore, rotation, incidents
├── docs/DEMO-SETUP.md          Phase 10D: synthetic demo dataset, accounts, offline mode
├── docs/RELEASE-READINESS.md   Phase 10D: release acceptance, blockers, decisions
├── deploy/                     Dockerfile, Compose, Caddy/nginx, systemd, env templates (unexecuted)
├── integrations/n8n/            Pinned local n8n (+ optional WAHA) setup and importable workflows
├── eslint.config.js
├── playwright.config.js
└── package.json                 Workspace root and shared scripts
```

## Prerequisites

- **Node.js 22.22 or newer** (developed on Node 26) and npm 10+
- **MongoDB 7+ as a replica set** — reservations use multi-document transactions, which
  need a replica set. Any of these works:
  - `npm run db:dev -w backend` (recommended locally): starts a persistent single-node
    replica set on `127.0.0.1:27017` using the `mongod` binary bundled for tests — no
    separate install. Data is kept in `backend/.mongodb-data`.
  - Your own MongoDB: `mongod --replSet rs0 --dbpath C:\data\rs0`, then once:
    `mongosh --eval "rs.initiate()"`.
  - MongoDB Atlas (clusters are replica sets).

  On a standalone (non-replica-set) MongoDB the app still starts, but reservations and
  booking-sensitive inventory changes are refused with `503 TRANSACTIONS_UNAVAILABLE`.
  See [docs/RESERVATIONS.md](docs/RESERVATIONS.md#database-requirement-a-replica-set).

## Getting started

1. Install dependencies (installs both workspaces):

   ```powershell
   npm install
   ```

2. Create the environment files from the templates:

   ```powershell
   Copy-Item backend/.env.example backend/.env
   ```

   ```powershell
   Copy-Item frontend/.env.example frontend/.env
   ```

3. Put two different random secrets into `backend/.env` (`JWT_SECRET` and `CSRF_SECRET`).
   Generate each one with:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```

   The default `MONGODB_URI` (`mongodb://127.0.0.1:27017/rentflow?replicaSet=rs0`) matches
   `npm run db:dev`; change it for your own replica set or Atlas. The frontend file is
   optional; it defaults to `http://localhost:5000/api/v1`.

4. Start the database (in its own terminal), then the backend and frontend together:

   ```powershell
   npm run db:dev -w backend
   ```

   ```powershell
   npm run dev
   ```

   - Frontend: http://localhost:5173
   - API health: http://localhost:5000/api/v1/health

5. Create a vendor (staff) account, if you need one. Public sign-up only ever creates
   customers; vendors are created with this development-only script, which prompts for the
   password without echoing it:

   ```powershell
   npm run vendor:create -w backend -- --email owner@example.com --name "Shop Owner"
   ```

   For a production deployment use `npm run vendor:provision -w backend` instead (operator
   only, audited; see [docs/DEPLOYMENT-GUIDE.md](docs/DEPLOYMENT-GUIDE.md#10-vendor-provisioning)).

   Staff then sign in at http://localhost:5173/vendor/login and manage inventory,
   packages and reservations in the **Vendor portal**. Customers browse the catalogue at
   http://localhost:5173/equipment and build a rental without signing in; submitting a
   reservation requires a customer account.

   Uploaded product photos are stored in `backend/uploads/equipment/` (git-ignored).

6. Notifications work out of the box in **capture mode**: nothing is sent; captured
   messages appear under **Vendor portal → Automation → Captured messages**, and in-app
   notifications under the bell. The automation worker runs inside the API process. To
   deliver real email or WhatsApp, or to let n8n orchestrate delivery, follow
   [docs/AUTOMATION.md](docs/AUTOMATION.md) (Resend, WAHA and n8n need your own accounts and
   explicit setup; none is connected by default).

7. The **AI assistant** (`/assistant`, "Ask RentFlow") is off by default
   (`AI_PROVIDER=disabled`) and the rest of RentFlow works without it. For local
   development, `AI_PROVIDER=mock` runs a deterministic test assistant (clearly labelled as
   not real AI). For real answers set `AI_PROVIDER=gemini`, `GEMINI_API_KEY` and
   `GEMINI_MODEL` in `backend/.env` — see [docs/AI-CUSTOMER.md](docs/AI-CUSTOMER.md).

The backend validates its environment on startup and exits with a readable message if a
variable is missing or invalid. It also exits if it cannot reach MongoDB within 5 seconds.

## Environment variables

### Backend (`backend/.env`)

| Variable                        | Required | Default                        | Description                                                                               |
| ------------------------------- | -------- | ------------------------------ | ----------------------------------------------------------------------------------------- |
| `MONGODB_URI`                   | yes      | —                              | `mongodb://` or `mongodb+srv://` connection string                                        |
| `JWT_SECRET`                    | yes      | —                              | ≥ 32 chars; signs session JWTs                                                            |
| `CSRF_SECRET`                   | yes      | —                              | ≥ 32 chars, different from `JWT_SECRET`                                                   |
| `NODE_ENV`                      | **yes**  | — (`npm run dev`: development) | `development`, `test` or `production`; `npm start` refuses to run without it              |
| `HOST`                          | no       | all interfaces                 | Listen address (`127.0.0.1` behind a same-host proxy)                                     |
| `TRUST_PROXY`                   | prod     | `false`                        | Reverse-proxy trust: `false`, hop count 1–5, or proxy addresses/`loopback` (never `true`) |
| `FRONTEND_DIST_DIR`             | no       | —                              | Serve the built SPA at the same origin (e.g. `../frontend/dist`)                          |
| `PRODUCTION_LOCAL_VERIFICATION` | no       | `false`                        | Local production-mode checks only: loopback listener, localhost origins                   |
| `PORT`                          | no       | `5000`                         | API port                                                                                  |
| `CLIENT_ORIGINS`                | no       | `http://localhost:5173`        | Comma-separated origins allowed by CORS                                                   |
| `SESSION_TTL_DAYS`              | no       | `7`                            | Session lifetime (1–30 days)                                                              |
| `LOGIN_RATE_LIMIT_MAX`          | no       | `10`                           | Failed sign-ins allowed per IP per 15 minutes                                             |
| `REGISTER_RATE_LIMIT_MAX`       | no       | `5`                            | Registrations allowed per IP per hour                                                     |
| `SHUTDOWN_TIMEOUT_MS`           | no       | `10000`                        | Grace period for in-flight requests on shutdown                                           |
| `API_RATE_LIMIT_MAX`            | no       | `300`                          | API requests allowed per IP per 15 minutes                                                |
| `UPLOAD_DIR`                    | no       | `uploads`                      | Product image directory (relative to `backend/`)                                          |
| `RESERVATION_HOLD_MINUTES`      | no       | `30`                           | How long a pending reservation holds its units                                            |
| `RESERVATION_SWEEP_SECONDS`     | no       | `60`                           | How often elapsed holds are marked expired                                                |
| `APP_BASE_URL`                  | no       | `http://localhost:5173`        | Web app URL used in email/WhatsApp links                                                  |
| `AUTOMATION_WORKER_ENABLED`     | no       | `true`                         | Background events/notifications/reminders worker                                          |
| `AUTOMATION_WORKER_SECONDS`     | no       | `5`                            | Worker interval                                                                           |
| `DELIVERY_OWNER`                | no       | `express`                      | `express` or `n8n` delivers email/WhatsApp jobs                                           |
| `EMAIL_PROVIDER`                | no       | `capture`                      | `capture` (send nothing), `resend` or `disabled`                                          |
| `EMAIL_FROM`                    | no       | example sender                 | Sender for Resend (verified domain required)                                              |
| `RESEND_API_KEY`                | resend   | —                              | Resend API key (never commit)                                                             |
| `WHATSAPP_PROVIDER`             | no       | `disabled`                     | `disabled`, `capture` or `waha` (unofficial)                                              |
| `WAHA_BASE_URL`                 | waha     | —                              | WAHA URL, e.g. `http://127.0.0.1:3000`                                                    |
| `WAHA_SESSION`                  | no       | `default`                      | WAHA session name                                                                         |
| `WAHA_API_KEY`                  | no       | —                              | WAHA `X-Api-Key`                                                                          |
| `N8N_SERVICE_TOKEN`             | n8n      | —                              | ≥ 32 chars; enables the signed n8n integration API                                        |
| `AI_PROVIDER`                   | no       | `disabled`                     | `disabled`, `gemini` or `mock` (tests/dev only)                                           |
| `GEMINI_API_KEY`                | gemini   | —                              | Gemini API key — backend only, never commit                                               |
| `GEMINI_MODEL`                  | gemini   | —                              | Stable model id (no default; see AI-CUSTOMER.md)                                          |
| `AI_*` limits                   | no       | see `.env.example`             | Timeouts, retries, tool calls, message size, rates                                        |
| `GEMINI_INSPECTION_MODEL`       | no       | = `GEMINI_MODEL`               | Optional model for image (inspection) analysis                                            |
| `AI_VENDOR_*` limits            | no       | see `.env.example`             | Per-vendor image / text AI allowances                                                     |

In production the server refuses to start unless `NODE_ENV`, `CLIENT_ORIGINS`, `APP_BASE_URL`,
`TRUST_PROXY`, `DELIVERY_OWNER`, `EMAIL_PROVIDER`, `WHATSAPP_PROVIDER` and `AI_PROVIDER` are set
explicitly, origins are `https://`, the secrets are strong and distinct, MongoDB is a replica set
and `sharp` is patched (DEP-10A-01). See [docs/DEPLOYMENT-GUIDE.md](docs/DEPLOYMENT-GUIDE.md).

### Frontend (`frontend/.env`)

| Variable            | Default                                                                        | Description                                     |
| ------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------- |
| `VITE_API_BASE_URL` | dev: `http://localhost:5000/api/v1`; production build: `/api/v1` (same origin) | Base URL of the REST API (absolute or relative) |

`VITE_` variables are embedded in the browser bundle — never put secrets in them.

## Scripts

Run from the repository root.

| Command                               | Description                                                                              |
| ------------------------------------- | ---------------------------------------------------------------------------------------- |
| `npm run dev`                         | Backend (with `--watch`) and frontend dev servers                                        |
| `npm run dev:backend`                 | Backend only                                                                             |
| `npm run dev:frontend`                | Frontend only                                                                            |
| `npm run build`                       | Production build of the frontend (`frontend/dist`)                                       |
| `npm start`                           | Start the backend without file watching                                                  |
| `npm run db:dev -w backend`           | Persistent local MongoDB replica set                                                     |
| `npm run vendor:create -w backend`    | Create a vendor account (development only)                                               |
| `npm run vendor:provision -w backend` | Production vendor provisioning (operator, audited; see DEPLOYMENT-GUIDE)                 |
| `npm run db:backup -w backend`        | Backup of MongoDB + uploads (`-- --out <folder>`)                                        |
| `npm run db:restore -w backend`       | Restore into an EMPTY database (`-- --from <folder> --confirm-database <name>`)          |
| `npm run db:demo -w backend`          | Separate demo replica set (port 27018)                                                   |
| `npm run demo:seed -w backend`        | Synthetic demo dataset into a `*demo*` database (`backend/.env.demo`; see DEMO-SETUP)    |
| `npm run demo:start -w backend`       | API + workers on the demo database                                                       |
| `npm run verify:production`           | Local production-mode startup/failure/recovery checks (isolated, synthetic)              |
| `npm run test:production-build`       | The production build served same-origin, in Chromium (run `npm run build` first)         |
| `npm run integrity:audit -w backend`  | Read-only data integrity audit (local databases only; `-- --json`)                       |
| `npm run lint`                        | ESLint across the whole repository                                                       |
| `npm run lint:fix`                    | ESLint with automatic fixes                                                              |
| `npm run format`                      | Format all files with Prettier                                                           |
| `npm run format:check`                | Check formatting without writing                                                         |
| `npm test`                            | Backend and frontend unit/integration tests                                              |
| `npm run test:backend`                | Backend tests only                                                                       |
| `npm run test:frontend`               | Frontend tests only                                                                      |
| `npm run test:e2e`                    | Playwright end-to-end tests (isolated stack)                                             |
| `npm run design:screens`              | Design-review screenshots to `design-review/` (local, git-ignored; `SCREENS_LABEL=…`)    |
| `npm run perf:measure`                | Lab performance of the production build to `design-review/performance/` (`PERF_LABEL=…`) |

## Testing

- **Backend** (`backend/tests`): Supertest drives the Express app created by `createApp()`.
  A global setup starts one throwaway MongoDB replica set (`MongoMemoryReplSet`) and each test
  file uses its own database on it, so tests never touch a development or production
  database. The first run downloads a MongoDB binary (~75 MB) into `node_modules/.cache`.
- **Frontend** (`frontend/tests`): Vitest with jsdom and Testing Library; `fetch` is stubbed
  with a small route table (`tests/mockApi.js`).
- **End-to-end** (`e2e/`): Playwright starts an isolated stack — the real API on port 5100
  backed by an in-memory MongoDB (with a seeded test vendor), and Vite on port 5174 — so it
  never collides with `npm run dev`. A test-only control server on 127.0.0.1:5101 (part of
  the harness, not the app) expires holds and moves rental periods so pickup and overdue
  scenarios run without waiting. Install the browser once:

  ```powershell
  npx playwright install chromium
  ```

## API conventions

- All endpoints live under a version prefix: `/api/v1/...`.
- Errors share one JSON shape:

  ```json
  {
    "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed", "details": [] },
    "requestId": "2f1c..."
  }
  ```

- Every response carries an `X-Request-Id` header for log correlation.
- Request validation uses Zod schemas through `validate({ params, query, body })`
  (`backend/src/middleware/validate.js`); parsed values are available on `req.validated`.
- Every `POST`/`PUT`/`PATCH`/`DELETE` must send the `X-CSRF-Token` header (see below). The
  frontend API client does this automatically.

### Endpoints

| Method | Path                                      | Auth      | Description                                                                                |
| ------ | ----------------------------------------- | --------- | ------------------------------------------------------------------------------------------ |
| GET    | `/api/v1/health`                          | —         | Liveness: status and MongoDB connection state (no infrastructure detail)                   |
| GET    | `/api/v1/health/ready`                    | —         | Readiness: `200` only with MongoDB connected, transactions available and not shutting down |
| GET    | `/api/v1/auth/csrf`                       | —         | `{ csrfToken }` for the `X-CSRF-Token` header                                              |
| POST   | `/api/v1/auth/register`                   | —         | `{ fullName, email, password }` → `201 { user }`, signed in                                |
| POST   | `/api/v1/auth/login`                      | —         | `{ email, password, portal? }` → `200 { user }`, signed in                                 |
| POST   | `/api/v1/auth/logout`                     | —         | Revokes the current session → `204`                                                        |
| GET    | `/api/v1/auth/me`                         | signed in | Session restoration → `{ user, session: { expiresAt } }`                                   |
| GET    | `/api/v1/users/me`                        | signed in | Own profile → `{ user }`                                                                   |
| PATCH  | `/api/v1/users/me`                        | signed in | `{ fullName }` → `{ user }`                                                                |
| GET    | `/api/v1/customer/access`                 | customer  | Access check for the customer API area                                                     |
| GET    | `/api/v1/vendor/access`                   | vendor    | Access check for the vendor API area                                                       |
| GET    | `/api/v1/catalog/...`                     | —         | Public catalogue: categories, equipment list and detail                                    |
| POST   | `/api/v1/catalog/quotes`                  | —         | Quotation + aggregate availability for a selection                                         |
| \*     | `/api/v1/customer/reservations`           | customer  | Own reservations: create, list, view, cancel                                               |
| \*     | `/api/v1/vendor/reservations`             | vendor    | Reservations, summary, confirm/reject/cancel; calendar                                     |
| \*     | `/api/v1/vendor/packages`                 | vendor    | Rental package management                                                                  |
| *      | `/api/v1/vendor/dashboard`, …             | vendor    | Lifecycle, ledger, maintenance, settings (see LIFECYCLE.md)                                |
| *      | `/api/v1/customer/…/charges`              | customer  | Own charges and extensions                                                                 |
| \*     | `/api/v1/vendor/...`                      | vendor    | Inventory: categories, equipment, images, units, summary                                   |
| *      | `/api/v1/customer/ai/...`                 | customer  | AI assistant: status, conversations, messages                                              |
| *      | `/api/v1/customer/support/...`            | customer  | Own support requests: create, list, view                                                   |
| *      | `/api/v1/vendor/support/...`              | vendor    | Support queue: view, respond, change status                                                |
| GET    | `/api/v1/vendor/ai/...`                   | vendor    | AI configuration and aggregate usage (no conversations)                                    |
| GET    | `/api/v1/vendor/analytics/...`            | vendor    | Overview, financial, rentals, utilization, demand                                          |
| POST   | `/api/v1/vendor/analytics/...`            | vendor    | AI insights and analytics questions                                                        |
| *      | `/api/v1/vendor/maintenance/intelligence` | vendor    | Indicators, review classes, thresholds, AI analysis                                        |
| *      | `/api/v1/vendor/.../ai-analyses`          | vendor    | AI inspection analysis and finding review                                                  |

The inventory and catalogue endpoints are listed in full in
[docs/INVENTORY.md](docs/INVENTORY.md#api), and the reservation, quotation and package
endpoints in [docs/RESERVATIONS.md](docs/RESERVATIONS.md#api), and the rental lifecycle,
ledger, maintenance and settings endpoints in [docs/LIFECYCLE.md](docs/LIFECYCLE.md#api).

`portal` is `customer` (default) or `vendor` and only selects which kind of account may sign
in through that form. Error codes used: `VALIDATION_ERROR` (422), `INVALID_CREDENTIALS` (401),
`UNAUTHENTICATED` (401), `FORBIDDEN` (403), `CSRF_INVALID` (403), `EMAIL_IN_USE` (409),
`RATE_LIMITED` (429).

See [docs/AUTH.md](docs/AUTH.md) for the session, cookie, CSRF and authorization design.

## Architecture rules

- The Express backend owns all booking, inventory, availability, authorization and financial
  business logic. The frontend only presents data and calls the API.
- Route guards in the frontend are a convenience; the API enforces every access rule.
- MongoDB is the system of record.
- External services are reached only through backend adapters (Resend, WAHA, Gemini) with
  credentials kept in `backend/.env`; the browser never talks to them directly.
