# RentFlow

RentFlow is a web platform for renting event, photography and production equipment. Customers
browse equipment and packages, reserve them for chosen dates, pay an advance online and follow
their rentals. The vendor portal manages inventory, reservations, handover, returns, inspections,
maintenance and finance. The Flo AI assistant, automatic payment verification and scheduled email
and WhatsApp notifications reduce manual work for both sides.

RentFlow serves a single rental business; it is not a marketplace.

## Live deployment

| Application          | URL                                           | Purpose                                   |
| -------------------- | --------------------------------------------- | ----------------------------------------- |
| Customer application | <https://rentflow.software>                   | Customer-facing rental platform           |
| Vendor portal        | <https://admin.rentflow.software>             | Rental and inventory management for staff |
| Backend API          | `https://api.rentflow.software/api/v1`        | Application backend                       |
| API health check     | <https://api.rentflow.software/api/v1/health> | Service and database status               |

The vendor portal requires a staff account.

| Component                              | Hosting platform                | Description                                                                 |
| -------------------------------------- | ------------------------------- | --------------------------------------------------------------------------- |
| Customer application and vendor portal | Cloudflare Pages                | One static build served on two domains and published from the `main` branch |
| Backend API                            | Microsoft Azure virtual machine | Docker container behind a Caddy reverse proxy and Cloudflare                |
| Database                               | MongoDB Atlas                   | Managed replica set with transactions                                       |
| Workflow automation                    | Same Azure virtual machine      | n8n container with a PostgreSQL database                                    |
| WhatsApp gateway                       | Same Azure virtual machine      | WAHA container, reachable only inside the server                            |
| Support desk                           | Same Azure virtual machine      | Chatwoot containers with separate PostgreSQL and Redis services             |
| Uploaded files                         | Same Azure virtual machine      | Persistent storage; inspection evidence and payment receipts are not public |

## Contents

- [Technology stack](#technology-stack)
- [Repository structure](#repository-structure)
- [Prerequisites](#prerequisites)
- [Getting started](#getting-started)
- [Database setup](#database-setup)
- [External integrations](#external-integrations)
- [Environment variables](#environment-variables)
- [Production build](#production-build)
- [Scripts](#scripts)
- [Testing](#testing)
- [API overview](#api-overview)
- [Architecture rules](#architecture-rules)

## Technology stack

| Area                    | Technologies                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Frontend                | React 19, TanStack Start (SPA mode), TanStack Router, TanStack Query 5, Vite 8, Tailwind CSS 4, Recharts 3               |
| Backend                 | Node.js 22, Express 5, Zod 4, Multer, sharp                                                                              |
| Database                | MongoDB 8 (replica set), MongoDB Atlas, Mongoose 9                                                                       |
| Authentication          | Argon2id, JSON Web Tokens in an HTTP-only cookie, revocable server sessions, Google OAuth 2.0                            |
| API protection          | Helmet, CORS allow-list, CSRF tokens, rate limiting, role-based access control                                           |
| Artificial intelligence | Google Gemini API with function calling and image input                                                                  |
| Payment verification    | NayaPay, Gmail API, RentFlow payment matcher                                                                             |
| Workflow automation     | n8n 2.49, PostgreSQL 16, RentFlow automation worker                                                                      |
| Email and WhatsApp      | Brevo, Cloudflare Email Routing and Workers, WAHA                                                                        |
| Customer support        | Chatwoot 4 (Community Edition)                                                                                           |
| Documents               | PDFKit                                                                                                                   |
| Hosting                 | Cloudflare Pages, Microsoft Azure, Docker, Caddy 2                                                                       |
| Testing and tooling     | Vitest 5, Supertest, mongodb-memory-server, Testing Library, Playwright, axe-core, ESLint 10, Prettier 3, npm workspaces |

## Repository structure

```text
.
├── backend/                  Express REST API (npm workspace)
│   ├── scripts/              Database, catalogue, vendor, demo, backup and automation commands
│   ├── src/
│   │   ├── api/v1/           Versioned router; feature modules are mounted here
│   │   ├── config/           Environment validation, database connection, transactions
│   │   ├── middleware/       Authentication, CSRF, validation, uploads, errors
│   │   ├── modules/          Features: inventory, reservations, operations, payments, AI and others
│   │   ├── storage/          Local file storage and public image processing
│   │   ├── app.js            Express app factory
│   │   └── server.js         Entry point
│   └── tests/                Vitest and Supertest tests
├── frontend/                 React application with the customer site and vendor portal (npm workspace)
│   ├── src/
│   │   ├── routes/           TanStack Router file routes
│   │   ├── features/         Feature screens and logic
│   │   ├── portals/          Customer and vendor portal pages
│   │   ├── components/       Layouts and shared interface components
│   │   ├── lib/              API client, formatting and data helpers
│   │   └── styles/           Tailwind entry and design tokens
│   └── tests/                Vitest and Testing Library tests
├── integrations/n8n/         Docker Compose file for n8n and WAHA; workflows in phase2/workflows
├── deploy/                   Dockerfiles, Compose files, proxy configuration and environment templates
├── e2e/                      Playwright end-to-end tests
├── docs/                     Technical documentation for individual features and operations
└── package.json              Workspace definition and root scripts
```

## Prerequisites

| Software                  | Supported version                                                     | Status    |
| ------------------------- | --------------------------------------------------------------------- | --------- |
| Node.js                   | 22.22 or newer (22 LTS recommended)                                   | Mandatory |
| npm                       | 10 or newer (included with Node.js)                                   | Mandatory |
| Git                       | Any current version                                                   | Mandatory |
| MongoDB replica set       | Supplied by a project script, or MongoDB 7 or newer, or MongoDB Atlas | Mandatory |
| Web browser               | Current Chrome, Edge, Firefox or Safari                               | Mandatory |
| Docker with Compose v2    | Current Docker Desktop or Docker Engine                               | Optional  |
| MongoDB Shell (`mongosh`) | Current version                                                       | Optional  |

Docker is needed only for n8n, WAHA, Chatwoot and container images. `mongosh` is needed only to
initialise a self-managed replica set.

## Getting started

Run every command from the repository root unless a step names another directory. The commands work
in PowerShell and in macOS or Linux terminals.

### 1. Clone and install

```bash
git clone https://github.com/usmanibrahim1205/rentFlow.git
cd rentFlow
npm install
```

One installation covers both workspaces.

### 2. Configure the environment

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Generate two different secrets by running this command twice, and set them as `JWT_SECRET` and
`CSRF_SECRET` in `backend/.env`:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
```

The other example values are enough for basic local execution. The backend validates its
configuration at start-up and lists any missing or invalid value. All variables are described in
[Environment variables](#environment-variables).

### 3. Start the database

```bash
npm run db:dev -w backend
```

Keep this running in its own terminal. For other options, see [Database setup](#database-setup).

### 4. Import the sample catalogue

A new database is empty. In another terminal, import the included catalogue:

```bash
node --env-file=backend/.env backend/scripts/import-catalogue.js --apply
```

The import adds 12 categories, 100 equipment listings with photographs and inventory units, and 15
rental packages. It takes a few minutes, can be repeated safely, and only previews the changes when
`--apply` is left out.

### 5. Create a vendor account

Customers register on the website. Vendor accounts cannot be registered publicly and are created
from the command line. The script asks for a password of at least 8 characters:

```bash
npm run vendor:create -w backend -- --email owner@example.com --name "Shop Owner"
```

For a database that is not on the local machine, such as Atlas, add `--allow-remote-db`. In
production, staff accounts are created on the server with `npm run vendor:provision -w backend`.

### 6. Start the application

```bash
npm run dev
```

This starts the backend and frontend together. Use `npm run dev:backend` and `npm run dev:frontend`
to run them in separate terminals.

| Check                 | Address                                     | Expected result                  |
| --------------------- | ------------------------------------------- | -------------------------------- |
| Customer application  | <http://localhost:5173>                     | The RentFlow home page appears   |
| Equipment catalogue   | <http://localhost:5173/equipment>           | The imported equipment is listed |
| Vendor portal         | <http://localhost:5173/vendor/login>        | The vendor can sign in           |
| Backend health        | <http://localhost:5000/api/v1/health>       | `"status":"ok"`                  |
| Database connectivity | <http://localhost:5000/api/v1/health/ready> | `"status":"ready"`               |

Background jobs run inside the API process. Without external providers, notifications are stored
instead of sent and appear under **Automation → Captured messages** in the vendor portal.

## Database setup

RentFlow uses MongoDB transactions for reservations, handovers and payments, so the server must be a
**replica set**. On a standalone server, development mode starts with a warning and refuses these
operations with `503 TRANSACTIONS_UNAVAILABLE`; production mode does not start. Use a new development
database and never the production database.

**Local replica set supplied by the project (recommended).** `npm run db:dev -w backend` downloads a
MongoDB binary on first use, starts a single-node replica set on port 27017 and stores its data in
`backend/.mongodb-data`. The default `MONGODB_URI` already matches it. If port 27017 is in use, set
`DEV_MONGO_PORT` in that terminal and change the port in `MONGODB_URI`.

**Existing MongoDB installation.** Start MongoDB as a replica set, then initialise it once from a
second terminal:

```bash
mongod --replSet rs0 --dbpath <data-directory>
mongosh --eval "rs.initiate()"
```

**MongoDB Atlas.** Create a cluster, a database user with read and write access, and a network access
rule for the development machine. Atlas clusters are already replica sets.

```dotenv
MONGODB_URI=mongodb+srv://<user>:<password>@<cluster-host>/rentflow_dev
```

The backend creates all collections and indexes when it starts. There is no separate migration
command.

### Demonstration dataset

A separate demonstration environment provides sample customers, rentals, payments and analytics
without external services. Stop the development backend first because both use port 5000. Create
`backend/.env.demo`, replace its two secrets, and start the demonstration database in its own
terminal:

```bash
cp backend/.env.demo.example backend/.env.demo
npm run db:demo -w backend
```

In another terminal, build the frontend, load the data and start the application at
<http://localhost:5000>:

```bash
npm run build
npm run demo:seed -w backend
npm run demo:start -w backend
```

The seed command prints one generated password for all demonstration accounts. See
[docs/DEMO-SETUP.md](docs/DEMO-SETUP.md) for the accounts.

## External integrations

No external integration is required to start RentFlow locally. All of them are used by the live
deployment.

| Integration       | Provides                                                                             | Behaviour when not configured                                              |
| ----------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Gemini AI         | Flo assistant, business insights, inspection photo analysis, payment receipt reading | AI features are unavailable; the rental workflow is unaffected             |
| n8n               | Scheduled and event-driven delivery of notifications                                 | The backend worker handles events and stores messages without sending them |
| Brevo             | Real email delivery through n8n                                                      | Emails are listed in the vendor portal as captured messages                |
| WAHA              | WhatsApp notifications and Flo on WhatsApp                                           | WhatsApp is switched off                                                   |
| Google OAuth      | "Continue with Google" for customers                                                 | The button is hidden; email and password sign-in works                     |
| Gmail and NayaPay | Automatic verification of advance payments                                           | The vendor confirms each reservation manually                              |
| Chatwoot          | Shared support inbox and handover from Flo to staff                                  | The built-in messages and support pages are used                           |

- **Gemini AI:** set `AI_PROVIDER=gemini`, `GEMINI_API_KEY` and `GEMINI_MODEL` in `backend/.env`, or
  save the key under **Settings → AI configuration** in the vendor portal. `AI_PROVIDER=mock` runs a
  clearly labelled test assistant offline.
- **Google OAuth:** create a web application client with the origin `http://localhost:5173` and the
  redirect URI `http://localhost:5000/api/v1/auth/google/callback`, then set `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET`.
- **NayaPay:** set `BOOKING_CONFIRMATION_MODE=prepaid` and the NayaPay variables. The backend
  confirms a booking only when the authenticated NayaPay email and the customer's receipt match.
- **Chatwoot:** runs as a separate server stack from `deploy/chatwoot`.

### Run n8n and WAHA

These services are optional locally and require a running Docker engine.

In `backend/.env`, set `N8N_SERVICE_TOKEN` and `N8N_RECEIPTS_TOKEN` to two different random values of
at least 32 characters, then restart the backend. Create the n8n environment file:

```bash
cp integrations/n8n/.env.example integrations/n8n/.env
```

Set `N8N_ENCRYPTION_KEY` and `WAHA_API_KEY` in that file to random values. Docker Compose requires
`WAHA_API_KEY` even when only n8n is started. Then create
`integrations/n8n/docker-compose.override.yml`, which connects the host name accepted by the
workflows to the backend on the host machine:

```yaml
services:
  n8n:
    extra_hosts:
      - 'rentflow-api:host-gateway'
```

Start n8n and import the workflows. The last command also starts WAHA:

```bash
cd integrations/n8n
docker compose up -d
docker compose cp phase2/workflows n8n:/tmp/workflows
docker compose exec n8n n8n import:workflow --separate --input=/tmp/workflows
docker compose --profile whatsapp up -d
```

n8n opens at <http://localhost:5678> and WAHA at <http://localhost:3000>. Create the credentials in
n8n, run workflow **W0 (config-sync)** once, set `rentflow_origin` to `http://rentflow-api:5000` in
the `rf_settings` table, and publish the workflows. Finally, transfer delivery from the backend to
n8n from the repository root:

```bash
npm run automation:control -w backend -- owner n8n
npm run automation:control -w backend -- routing n8n
npm run automation:control -w backend -- show
```

The workflow set is documented in
[integrations/n8n/phase2/README.md](integrations/n8n/phase2/README.md).

## Environment variables

Each variable has one of these classifications:

| Classification                   | Meaning                                                                     |
| -------------------------------- | --------------------------------------------------------------------------- |
| Required                         | The application does not start without it.                                  |
| Required in production           | Has a local default, but must be set explicitly when `NODE_ENV=production`. |
| Required for a named integration | Needed only when that integration or deployment type is used.               |
| Optional                         | Has a default value or can be left empty.                                   |

**Security requirements**

- `.env` and `.env.local` files that contain sensitive information must not be committed to GitHub.
  The `.gitignore` file excludes them.
- Sanitised example files, such as `backend/.env.example`, may be committed because they contain only
  placeholders and safe defaults.
- API keys, passwords, tokens and connection strings are never placed in `VITE_` variables, because
  the browser can read those values.
- Every secret must be a separate random value. Development and production must not share secrets.
- The Brevo, WAHA and Gmail credentials used by workflows are kept in the encrypted n8n credential
  store.

### Backend and Application Configuration

File: `backend/.env`. Read by the Express API at start-up.

| Variable                                                   | Purpose                                                                                                                            | Requirement            |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `NODE_ENV`                                                 | Run mode: `development`, `test` or `production`. `npm run dev` supplies `development`; `npm start` stops if it is missing.         | Required               |
| `PORT`                                                     | Port of the API. Default: `5000`.                                                                                                  | Optional               |
| `HOST`                                                     | Network interface to listen on. Empty means all interfaces; use `127.0.0.1` behind a proxy on the same machine.                    | Optional               |
| `CLIENT_ORIGINS`                                           | Comma-separated browser origins allowed by CORS. Default: `http://localhost:5173`.                                                 | Required in production |
| `APP_BASE_URL`                                             | Public address of the web application, used in message links. Default: `http://localhost:5173`.                                    | Required in production |
| `TRUST_PROXY`                                              | Reverse proxies whose forwarded client address is trusted: `false`, a hop count from 1 to 5, or proxy addresses. Default: `false`. | Required in production |
| `FRONTEND_DIST_DIR`                                        | Folder of the built frontend when the API should also serve it, for example `../frontend/dist`.                                    | Optional               |
| `SHUTDOWN_TIMEOUT_MS`                                      | Time allowed for open requests to finish during shutdown. Default: `10000`.                                                        | Optional               |
| `PRODUCTION_LOCAL_VERIFICATION`                            | Allows production mode to be tested on localhost only. Default: `false`.                                                           | Optional               |
| `BUSINESS_NAME`                                            | Shop name printed on invoices and receipts. Default: `RentFlow`.                                                                   | Optional               |
| `BUSINESS_ADDRESS`<br>`BUSINESS_PHONE`<br>`BUSINESS_EMAIL` | Shop contact details printed on invoices and receipts. Empty lines are left out.                                                   | Optional               |
| `RESERVATION_HOLD_MINUTES`                                 | How long an unconfirmed reservation holds its equipment. Default: `30`.                                                            | Optional               |
| `RESERVATION_SWEEP_SECONDS`                                | Interval of the job that expires holds and marks overdue rentals. Default: `60`.                                                   | Optional               |
| `MESSAGE_RATE_LIMIT_PER_MINUTE`                            | Customer and shop messages allowed per account per minute. Default: `20`.                                                          | Optional               |
| `MESSAGE_NEW_CONVERSATIONS_PER_HOUR`                       | New conversations allowed per account per hour. Default: `10`.                                                                     | Optional               |
| `MESSAGING_HEARTBEAT_SECONDS`                              | Heartbeat of the live message stream. Default: `25`.                                                                               | Optional               |
| `MESSAGING_MAX_STREAMS`                                    | Maximum open live message streams for the process. Default: `500`.                                                                 | Optional               |

### Database Configuration

Files: `backend/.env`; `deploy/env/mongo.env` only for a self-hosted production database. `DEV_MONGO_PORT` is set in the terminal.

| Variable                                                           | Purpose                                                                                         | Requirement                      |
| ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- | -------------------------------- |
| `MONGODB_URI`                                                      | MongoDB connection string (`mongodb://` or `mongodb+srv://`). The server must be a replica set. | Required                         |
| `DEV_MONGO_PORT`                                                   | Port of the local database started by `npm run db:dev -w backend`. Default: `27017`.            | Optional                         |
| `MONGO_INITDB_ROOT_USERNAME`<br>`MONGO_INITDB_ROOT_PASSWORD`       | Administrator account created by the MongoDB container.                                         | Required for self-hosted MongoDB |
| `RENTFLOW_DB_NAME`<br>`RENTFLOW_DB_USER`<br>`RENTFLOW_DB_PASSWORD` | Application database and its restricted user, created when the container is first initialised.  | Required for self-hosted MongoDB |

### Authentication and Security

File: `backend/.env`. `VENDOR_PASSWORD` is set in the terminal.

| Variable                          | Purpose                                                                                                            | Requirement |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------- |
| `JWT_SECRET`                      | Signs session tokens. At least 32 random characters.                                                               | Required    |
| `CSRF_SECRET`                     | Protects state-changing requests. At least 32 random characters and different from `JWT_SECRET`.                   | Required    |
| `SESSION_TTL_DAYS`                | Lifetime of a sign-in, from 1 to 30 days. Default: `7`.                                                            | Optional    |
| `ACCOUNT_SECURITY_KEY`            | Separate key for hashing verification secrets and sealing security messages. Derived from `JWT_SECRET` when empty. | Optional    |
| `EMAIL_VERIFICATION_TTL_HOURS`    | Lifetime of an email verification link. Default: `24`.                                                             | Optional    |
| `PASSWORD_RESET_TTL_MINUTES`      | Lifetime of a password reset link. Default: `30`.                                                                  | Optional    |
| `PHONE_CODE_TTL_MINUTES`          | Lifetime of a phone verification code. Default: `10`.                                                              | Optional    |
| `LOGIN_RATE_LIMIT_MAX`            | Failed sign-ins allowed per IP address in 15 minutes. Default: `10`.                                               | Optional    |
| `REGISTER_RATE_LIMIT_MAX`         | Registrations allowed per IP address per hour. Default: `5`.                                                       | Optional    |
| `ACCOUNT_RECOVERY_RATE_LIMIT_MAX` | Recovery and verification requests per IP address in 15 minutes. Default: `10`.                                    | Optional    |
| `API_RATE_LIMIT_MAX`              | API requests allowed per IP address in 15 minutes. Default: `300`.                                                 | Optional    |
| `VENDOR_PASSWORD`                 | Password for `npm run vendor:create -w backend` when it runs without a prompt.                                     | Optional    |

### Frontend Configuration

Files: `frontend/.env` for development; `frontend/.env.pages` for the Cloudflare Pages build. These values are compiled into the browser bundle and must never contain secrets.

| Variable            | Purpose                                                                                                               | Requirement                        |
| ------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `VITE_API_BASE_URL` | Base URL of the REST API. Default: `http://localhost:5000/api/v1` in development and `/api/v1` in a production build. | Optional                           |
| `VITE_SITE_ORIGIN`  | Origin of the customer application when the two portals use separate hosts.                                           | Required for separate portal hosts |
| `VITE_ADMIN_ORIGIN` | Origin of the vendor portal when the two portals use separate hosts.                                                  | Required for separate portal hosts |

### Gemini AI

File: `backend/.env`. The key and model can be saved in the vendor portal instead; a saved key takes priority over the file.

| Variable                                                                | Purpose                                                                                            | Requirement            |
| ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ---------------------- |
| `AI_PROVIDER`                                                           | `disabled`, `gemini`, or `mock` (a test assistant for development only). Default: `disabled`.      | Required in production |
| `GEMINI_API_KEY`                                                        | Gemini API key used by the backend.                                                                | Required for Gemini    |
| `GEMINI_MODEL`                                                          | Identifier of the Gemini model to use, such as `gemini-3.5-flash-lite`.                            | Required for Gemini    |
| `GEMINI_INSPECTION_MODEL`                                               | Separate model for inspection photographs. Uses `GEMINI_MODEL` when empty.                         | Optional               |
| `GEMINI_API_BASE_URL`                                                   | Address of the Gemini API. Defaults to the Google endpoint.                                        | Optional               |
| `AI_CONFIG_ENCRYPTION_KEY`                                              | Encrypts the Gemini key saved in the vendor portal. Derived from `JWT_SECRET` when empty.          | Optional               |
| `AI_REQUEST_TIMEOUT_MS`<br>`AI_REQUEST_DEADLINE_MS`                     | Time limits for one provider call and for a complete request. Defaults: `25000` and `60000`.       | Optional               |
| `AI_PROVIDER_MAX_RETRIES`<br>`AI_MAX_PROVIDER_CALLS`                    | Retries per call and total provider calls per request. Defaults: `2` and `8`.                      | Optional               |
| `AI_MAX_TOOL_CALLS`<br>`AI_MAX_OUTPUT_TOKENS`                           | Tool calls and output tokens allowed per message. Defaults: `6` and `1536`.                        | Optional               |
| `AI_MAX_MESSAGE_CHARS`<br>`AI_CONTEXT_MESSAGES`                         | Maximum message length and earlier messages sent as context. Defaults: `2000` and `6`.             | Optional               |
| `AI_USER_REQUESTS_PER_MINUTE`<br>`AI_USER_REQUESTS_PER_DAY`             | Assistant requests per customer. Defaults: `6` and `60`.                                           | Optional               |
| `AI_VENDOR_TEXT_PER_MINUTE`<br>`AI_VENDOR_TEXT_PER_DAY`                 | Text analysis requests per vendor account. Defaults: `6` and `60`.                                 | Optional               |
| `AI_VENDOR_IMAGE_PER_MINUTE`<br>`AI_VENDOR_IMAGE_PER_DAY`               | Image analysis requests per vendor account. Defaults: `3` and `20`.                                | Optional               |
| `AI_RECEIPT_PER_MINUTE`<br>`AI_RECEIPT_PER_DAY`                         | Payment receipt readings per customer. Defaults: `3` and `15`.                                     | Optional               |
| `AI_MAX_IMAGES`<br>`AI_MAX_IMAGE_BYTES`<br>`AI_MAX_IMAGE_PAYLOAD_BYTES` | Limits on the number and size of images sent for analysis. Defaults: `4`, `1572864` and `4194304`. | Optional               |

### Email and Brevo

File: `backend/.env`. The Brevo API key is not an environment variable: it is stored as an encrypted credential in n8n.

| Variable                         | Purpose                                                                                                                                                     | Requirement                               |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| `EMAIL_PROVIDER`                 | Delivery by the API itself: `capture` (stored, not sent), `resend` or `disabled`. Default: `capture`. Not used for sending when n8n and Brevo own delivery. | Required in production                    |
| `N8N_LIVE_EMAIL_ENABLED`         | Allows n8n to send real email through Brevo. Default: `false`.                                                                                              | Required for live Brevo email             |
| `N8N_LIVE_EMAIL_TEST_RECIPIENTS` | Addresses that may receive live email in `test` recipient mode.                                                                                             | Required for live Brevo email (test mode) |
| `EMAIL_FROM`                     | Sender used when the API sends email through Resend.                                                                                                        | Required for Resend                       |
| `RESEND_API_KEY`                 | Resend API key, for direct email delivery without n8n.                                                                                                      | Required for Resend                       |

### WhatsApp and WAHA

File: `backend/.env`. `WAHA_API_KEY` is also set in `integrations/n8n/.env` for the WAHA container.

| Variable                                                                                                           | Purpose                                                                                                                        | Requirement                            |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| `WHATSAPP_PROVIDER`                                                                                                | Delivery by the API itself: `disabled`, `capture` or `waha`. Default: `disabled`. Not used for sending when n8n owns delivery. | Required in production                 |
| `WAHA_API_KEY`                                                                                                     | Key that protects the WAHA HTTP API. Docker Compose does not start without it.                                                 | Required for n8n and WAHA containers   |
| `WAHA_BASE_URL`                                                                                                    | WAHA address when the API sends directly.                                                                                      | Required for direct WAHA delivery      |
| `WAHA_SESSION`                                                                                                     | WAHA session name when the API sends directly. Default: `default`.                                                             | Optional                               |
| `N8N_LIVE_WHATSAPP_ENABLED`                                                                                        | Allows n8n to send real WhatsApp messages. Default: `false`.                                                                   | Required for live WhatsApp             |
| `N8N_LIVE_WHATSAPP_TEST_RECIPIENTS`                                                                                | Numbers in E.164 format that may receive live messages in `test` recipient mode.                                               | Required for live WhatsApp (test mode) |
| `WHATSAPP_TRANSPORT_MIN_GAP_MS`                                                                                    | Minimum gap between any two WhatsApp sends. Default: `2000`.                                                                   | Optional                               |
| `FLO_WHATSAPP_ENABLED`                                                                                             | Lets the Flo assistant answer incoming WhatsApp messages. Default: `false`.                                                    | Required for Flo on WhatsApp           |
| `FLO_WHATSAPP_SESSIONS`                                                                                            | WAHA session names whose messages Flo answers.                                                                                 | Required for Flo on WhatsApp           |
| `WAHA_WEBHOOK_HMAC_KEY`                                                                                            | Verifies the signature of incoming WAHA webhooks. At least 32 characters.                                                      | Required for Flo on WhatsApp           |
| `FLO_WHATSAPP_REQUIRE_HMAC`                                                                                        | Requires that signature. Must stay `true` in production. Default: `true`.                                                      | Optional                               |
| `FLO_WHATSAPP_MAX_MESSAGE_CHARS`<br>`FLO_WHATSAPP_MAX_MESSAGE_AGE_MINUTES`                                         | Longest and oldest incoming message that is answered. Defaults: `1000` and `360`.                                              | Optional                               |
| `FLO_WHATSAPP_PUBLIC_PER_10_MIN`<br>`FLO_WHATSAPP_PUBLIC_PER_DAY`                                                  | Answers for a sender without a linked account. Defaults: `6` and `20`.                                                         | Optional                               |
| `FLO_WHATSAPP_LINKED_PER_10_MIN`<br>`FLO_WHATSAPP_LINKED_PER_DAY`                                                  | Answers for a sender with a linked account. Defaults: `12` and `60`.                                                           | Optional                               |
| `FLO_WHATSAPP_GLOBAL_PER_HOUR`<br>`FLO_WHATSAPP_GLOBAL_PER_DAY`                                                    | Answers for the whole shop. Defaults: `60` and `300`.                                                                          | Optional                               |
| `FLO_WHATSAPP_REPLY_MAX_PER_HOUR`<br>`FLO_WHATSAPP_REPLY_MAX_PER_DAY`<br>`FLO_WHATSAPP_REPLY_MAX_PER_CONTACT_HOUR` | Safety limits on delivered replies. Defaults: `300`, `2000` and `60`.                                                          | Optional                               |
| `FLO_WHATSAPP_REPLY_MAX_AGE_MINUTES`<br>`FLO_WHATSAPP_REPLY_SLOT_WAIT_MS`                                          | How long a reply may wait before it is cancelled or returned to the queue. Defaults: `60` and `10000`.                         | Optional                               |
| `FLO_WHATSAPP_QUEUE_LIMIT`                                                                                         | Incoming messages that may wait for processing. Default: `500`.                                                                | Optional                               |
| `FLO_WHATSAPP_LINK_DAYS`                                                                                           | Days that a WhatsApp number stays linked to an account. Default: `180`.                                                        | Optional                               |
| `FLO_WHATSAPP_PROPOSAL_TTL_MINUTES`                                                                                | How long a request prepared on WhatsApp stays open. Default: `60`.                                                             | Optional                               |

### n8n and Notification Automation

File: `backend/.env`, unless the purpose names `integrations/n8n/.env` (n8n container).

| Variable                                                                                                          | Purpose                                                                                                                           | Requirement                        |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| `AUTOMATION_WORKER_ENABLED`                                                                                       | Runs the background worker for events, reminders and notifications. Default: `true`.                                              | Optional                           |
| `AUTOMATION_WORKER_SECONDS`                                                                                       | Worker interval. Default: `5`.                                                                                                    | Optional                           |
| `DELIVERY_OWNER`                                                                                                  | Initial owner of email and WhatsApp delivery: `express` or `n8n`. Default: `express`.                                             | Required in production             |
| `N8N_SERVICE_TOKEN`                                                                                               | Main credential for n8n requests to the API. At least 32 characters.                                                              | Required for n8n                   |
| `N8N_RECEIPTS_TOKEN`                                                                                              | Separate credential limited to delivery receipts.                                                                                 | Required for n8n delivery receipts |
| `N8N_CONVERSATION_TOKEN`                                                                                          | Separate credential limited to WhatsApp message intake.                                                                           | Required for Flo on WhatsApp       |
| `N8N_ALLOWED_IPS`                                                                                                 | Addresses or subnets allowed to call the integration endpoints. Empty allows any address.                                         | Optional                           |
| `N8N_EVENT_WEBHOOK_URL`                                                                                           | n8n address that is notified when an event is ready. When empty, n8n polls the API.                                               | Optional                           |
| `N8N_SECURITY_WEBHOOK_URL`                                                                                        | n8n address that is notified when a verification or reset message is waiting.                                                     | Optional                           |
| `N8N_EVENT_WEBHOOK_TOKEN`                                                                                         | Signs both n8n notifications. Needed when either address above is set.                                                            | Required for n8n event webhooks    |
| `N8N_EVENT_WEBHOOK_TIMEOUT_MS`                                                                                    | Timeout of a webhook call. Default: `3000`.                                                                                       | Optional                           |
| `N8N_LIVE_RECIPIENT_MODE`                                                                                         | `test` limits live messages to the listed test recipients; `public` removes that limit. Default: `test`.                          | Optional                           |
| `N8N_CLAIM_MAX_BATCH`                                                                                             | Messages that n8n may claim at once, from 1 to 50. Default: `20`.                                                                 | Optional                           |
| `N8N_RATE_LIMIT_PER_MINUTE`<br>`N8N_AUTH_FAILURE_LIMIT`                                                           | Request limits per credential and for refused calls per IP. Defaults: `600` and `30`.                                             | Optional                           |
| `N8N_ENCRYPTION_KEY`                                                                                              | Encrypts the credentials stored in n8n. Set in `integrations/n8n/.env` and never changed afterwards.                              | Required for n8n                   |
| `N8N_BLOCK_ENV_ACCESS_IN_NODE`<br>`NODE_FUNCTION_ALLOW_BUILTIN`                                                   | Block workflow access to environment variables and allow request signing. Already set to `true` and `crypto` in the Compose file. | Required for n8n                   |
| `GENERIC_TIMEZONE`<br>`TZ`                                                                                        | Time zone of schedules. Already set to `Asia/Karachi` in the Compose file.                                                        | Optional                           |
| `DB_TYPE`<br>`DB_POSTGRESDB_HOST`<br>`DB_POSTGRESDB_DATABASE`<br>`DB_POSTGRESDB_USER`<br>`DB_POSTGRESDB_PASSWORD` | Connect a hosted n8n instance to PostgreSQL (`DB_TYPE=postgresdb`). The local setup uses n8n’s built-in SQLite database.          | Optional                           |

### Google OAuth and Gmail

File: `backend/.env`. The Gmail OAuth client is stored as an encrypted credential in n8n and has no environment variable.

| Variable                     | Purpose                                                                                                                | Requirement                       |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `GOOGLE_CLIENT_ID`           | OAuth client ID for Google sign-in. Set together with the secret.                                                      | Required for Google sign-in       |
| `GOOGLE_CLIENT_SECRET`       | OAuth client secret for Google sign-in.                                                                                | Required for Google sign-in       |
| `GOOGLE_REDIRECT_URI`        | Callback address registered with Google. Set it when the frontend and API use separate hosts; otherwise it is derived. | Optional                          |
| `GOOGLE_AUTH_RATE_LIMIT_MAX` | Google sign-in attempts per IP address in 15 minutes. Default: `30`.                                                   | Optional                          |
| `NAYAPAY_GMAIL_ADDRESS`      | Mailbox that receives NayaPay notifications, checked against each forwarded email.                                     | Required for NayaPay verification |

### NayaPay Payment Verification

File: `backend/.env`.

| Variable                          | Purpose                                                                                                    | Requirement                       |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- | --------------------------------- |
| `BOOKING_CONFIRMATION_MODE`       | `manual` (vendor approval) or `prepaid` (confirmation from a verified advance payment). Default: `manual`. | Required for NayaPay verification |
| `NAYAPAY_PAYEE_TITLE`             | Account title shown to customers at checkout.                                                              | Required for prepaid mode         |
| `NAYAPAY_PAYEE_ACCOUNT`           | Account number shown to customers at checkout.                                                             | Required for prepaid mode         |
| `NAYAPAY_PAYEE_IBAN`              | Pakistani IBAN shown to customers at checkout.                                                             | Optional                          |
| `N8N_PAYMENTS_TOKEN`              | Credential that only allows n8n to submit NayaPay notification emails.                                     | Required for NayaPay verification |
| `NAYAPAY_EMAIL_DOMAINS`           | Sender domains accepted for NayaPay notifications, for example `nayapay.com`.                              | Required for NayaPay verification |
| `PAYMENT_AUTO_CONFIRM_PAUSED`     | Pauses automatic confirmation and sends payments to review. Default: `false`.                              | Optional                          |
| `PAYMENT_ADVANCE_PERCENT`         | Share of the security deposit paid in advance, from 50 to 100. Default: `50`.                              | Optional                          |
| `PAYMENT_HOLD_MINUTES`            | How long equipment is held while the customer pays. Default: `40`.                                         | Optional                          |
| `PAYMENT_GRACE_MINUTES`           | Extra time while a submitted receipt is being verified. Default: `15`.                                     | Optional                          |
| `PAYMENT_AMOUNT_COOLDOWN_MINUTES` | Delay before a unique payable amount can be reused. Default: `1440`.                                       | Optional                          |

### Chatwoot (RentFlow API)

File: `backend/.env`.

| Variable                                                                                                 | Purpose                                                                              | Requirement           |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------- |
| `CHATWOOT_ENABLED`                                                                                       | Turns the Chatwoot support desk integration on. Default: `false`.                    | Required for Chatwoot |
| `CHATWOOT_API_URL`                                                                                       | Chatwoot address used by the API.                                                    | Required for Chatwoot |
| `CHATWOOT_API_TOKEN`                                                                                     | Access token of the integration user.                                                | Required for Chatwoot |
| `CHATWOOT_BOT_TOKEN`                                                                                     | Access token of the Flo agent bot.                                                   | Required for Chatwoot |
| `CHATWOOT_ACCOUNT_ID`                                                                                    | Chatwoot account number. Default: `1`.                                               | Optional              |
| `CHATWOOT_BRIDGE_USER_ID`                                                                                | Integration user whose own messages are ignored in webhooks.                         | Required for Chatwoot |
| `CHATWOOT_INBOX_WHATSAPP`<br>`CHATWOOT_INBOX_WEB`<br>`CHATWOOT_INBOX_SUPPORT`                            | Inbox numbers for WhatsApp, website assistant and customer support conversations.    | Required for Chatwoot |
| `CHATWOOT_WEBHOOK_SECRET_WHATSAPP`<br>`CHATWOOT_WEBHOOK_SECRET_WEB`<br>`CHATWOOT_WEBHOOK_SECRET_SUPPORT` | Secrets that verify the webhooks of each inbox.                                      | Required for Chatwoot |
| `CHATWOOT_PUBLIC_URL`                                                                                    | Address that support agents open in the browser. Uses `CHATWOOT_API_URL` when empty. | Optional              |
| `CHATWOOT_HANDOFF_ASSIGNEE_ID`                                                                           | Chatwoot user who receives conversations handed over by Flo.                         | Optional              |
| `CHATWOOT_VENDOR_MESSAGES`                                                                               | Replaces the vendor portal inbox with a link to Chatwoot. Default: `false`.          | Optional              |
| `CHATWOOT_TIMEOUT_MS`                                                                                    | Timeout of a Chatwoot request. Default: `8000`.                                      | Optional              |
| `FLO_HANDOFF_PAUSE_MINUTES`                                                                              | How long Flo stays silent after a handover to staff. Default: `60`.                  | Optional              |
| `FLO_HANDOFF_HUMAN_WINDOW_MINUTES`                                                                       | How long Flo stays silent after the latest staff reply. Default: `720`.              | Optional              |
| `SUPPORT_ALERT_WHATSAPP_NUMBERS`                                                                         | Staff numbers in E.164 format that are alerted about a handover.                     | Optional              |
| `SUPPORT_ALERT_WHATSAPP`                                                                                 | Single alert number, used when the list above is empty.                              | Optional              |

### Chatwoot (Support Desk Server)

File: `deploy/chatwoot/.env`, generated with random secrets by `init-env.sh`. The last three rows are not stored in this file.

| Variable                                                                                                                                                                                                   | Purpose                                                                                             | Requirement                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `FRONTEND_URL`                                                                                                                                                                                             | Public address of the support desk.                                                                 | Required for Chatwoot                 |
| `SECRET_KEY_BASE`                                                                                                                                                                                          | Session and token secret.                                                                           | Required for Chatwoot                 |
| `ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY`<br>`ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY`<br>`ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT`                                                                   | Encrypt sensitive values in the Chatwoot database.                                                  | Required for Chatwoot                 |
| `POSTGRES_HOST`<br>`POSTGRES_PORT`<br>`POSTGRES_DATABASE`<br>`POSTGRES_USERNAME`<br>`POSTGRES_PASSWORD`                                                                                                    | Connection to the PostgreSQL container.                                                             | Required for Chatwoot                 |
| `REDIS_URL`<br>`REDIS_PASSWORD`                                                                                                                                                                            | Connection to the Redis container.                                                                  | Required for Chatwoot                 |
| `SMTP_ADDRESS`<br>`SMTP_PORT`<br>`SMTP_DOMAIN`<br>`SMTP_USERNAME`<br>`SMTP_PASSWORD`<br>`SMTP_AUTHENTICATION`<br>`SMTP_ENABLE_STARTTLS_AUTO`<br>`SMTP_OPENSSL_VERIFY_MODE`<br>`MAILER_SENDER_EMAIL`        | Outgoing support email through Brevo SMTP. The script `set-smtp.sh` sets these values.              | Required for support email replies    |
| `MAILER_INBOUND_EMAIL_DOMAIN`<br>`RAILS_INBOUND_EMAIL_SERVICE`<br>`RAILS_INBOUND_EMAIL_PASSWORD`                                                                                                           | Incoming support email relayed to Chatwoot.                                                         | Required for incoming support email   |
| `ENABLE_ACCOUNT_SIGNUP`<br>`FORCE_SSL`<br>`DEFAULT_LOCALE`<br>`RAILS_MAX_THREADS`<br>`RAILS_LOG_TO_STDOUT`<br>`LOG_LEVEL`<br>`ACTIVE_STORAGE_SERVICE`<br>`ENABLE_PUSH_RELAY_SERVER`<br>`DISABLE_TELEMETRY` | General Chatwoot behaviour. The generated values are suitable defaults.                             | Optional                              |
| `ADMIN_EMAIL`<br>`API_PUBLIC_BASE`                                                                                                                                                                         | Passed to `setup-workspace.rb`: the first administrator and the public address of the RentFlow API. | Required for Chatwoot workspace setup |
| `ADMIN_NAME`                                                                                                                                                                                               | Passed to `setup-workspace.rb`: display name of the administrator.                                  | Optional                              |
| `RELAY_URL`<br>`RELAY_PASSWORD`<br>`FORWARD_TO`                                                                                                                                                            | Settings of the Cloudflare Email Worker that relays support email and forwards a copy.              | Required for incoming support email   |

### Storage and Uploads

File: `backend/.env`.

| Variable     | Purpose                                                                                                                           | Requirement |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| `UPLOAD_DIR` | Folder for product photographs, inspection evidence and payment receipts. Relative paths start at `backend/`. Default: `uploads`. | Optional    |

### Demonstration Environment

File: `backend/.env.demo`, used only by the demonstration commands. It also contains the standard variables described above, such as `MONGODB_URI`, `UPLOAD_DIR` and the two secrets.

| Variable        | Purpose                                                                                              | Requirement |
| --------------- | ---------------------------------------------------------------------------------------------------- | ----------- |
| `DEMO_PASSWORD` | Password for all demonstration accounts, at least 12 characters. Generated automatically when empty. | Optional    |

### Container Deployment

Files: `deploy/azure/compose.env` (API container) or `deploy/env/compose.env` (single-server deployment).

| Variable             | Purpose                                                        | Requirement                           |
| -------------------- | -------------------------------------------------------------- | ------------------------------------- |
| `RENTFLOW_IMAGE_TAG` | Tag of the RentFlow image to run.                              | Required for container deployment     |
| `RENTFLOW_DOMAIN`    | Public domain served by Caddy in the single-server deployment. | Required for single-server deployment |

## Production build

| Command                           | Output                                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run build`                   | Optimised customer and vendor application in `frontend/dist`. It calls the API at `/api/v1` on the same address unless `VITE_API_BASE_URL` is set. |
| `npm run build:pages -w frontend` | Cloudflare Pages version in `frontend/dist`, using the public addresses in `frontend/.env.pages` and adding the redirect and header rules.         |

Build the container image that holds the backend and its production dependencies:

```bash
docker build -f deploy/azure/Dockerfile -t rentflow:api-<commit> .
```

The backend is plain JavaScript and has no compile step. It runs with `npm start` or from the
container image. When `FRONTEND_DIST_DIR=../frontend/dist` is set, the API also serves the built
frontend, so the whole application runs on one address. In production mode the backend refuses to
start with missing settings, weak secrets, addresses without HTTPS or a database that is not a
replica set.

## Scripts

| Command                                 | Description                                                                          |
| --------------------------------------- | ------------------------------------------------------------------------------------ |
| `npm run dev`                           | Backend and frontend development servers together                                    |
| `npm run dev:backend`                   | Backend only, with automatic reloading                                               |
| `npm run dev:frontend`                  | Frontend only                                                                        |
| `npm start`                             | Backend without automatic reloading                                                  |
| `npm run build`                         | Production build of the frontend                                                     |
| `npm run build:pages -w frontend`       | Production build for Cloudflare Pages                                                |
| `npm run db:dev -w backend`             | Local MongoDB replica set                                                            |
| `npm run vendor:create -w backend`      | Create a vendor account (development)                                                |
| `npm run vendor:provision -w backend`   | Create a vendor account on a production server                                       |
| `npm run automation:control -w backend` | Choose whether the backend or n8n delivers notifications; `-- show` prints the state |
| `npm run db:backup -w backend`          | Back up MongoDB and uploads (`-- --out <folder>`)                                    |
| `npm run db:restore -w backend`         | Restore into an empty database (`-- --from <folder> --confirm-database <name>`)      |
| `npm run integrity:audit -w backend`    | Read-only data integrity audit of a local database                                   |
| `npm run db:demo -w backend`            | Demonstration database on port 27018                                                 |
| `npm run demo:seed -w backend`          | Load the demonstration dataset                                                       |
| `npm run demo:start -w backend`         | Start the API on the demonstration database                                          |
| `npm run lint`                          | ESLint across the repository (`lint:fix` applies fixes)                              |
| `npm run format:check`                  | Check formatting with Prettier (`format` applies it)                                 |
| `npm test`                              | Backend and frontend tests                                                           |
| `npm run test:backend`                  | Backend tests only                                                                   |
| `npm run test:frontend`                 | Frontend tests only                                                                  |
| `npm run test:e2e`                      | Playwright end-to-end tests                                                          |
| `npm run test:production-build`         | Browser tests against the production build (run `npm run build` first)               |
| `npm run verify:production`             | Local checks of production-mode start-up, failure and recovery                       |

## Testing

- **Backend** (`backend/tests`): Supertest drives the Express app against a temporary MongoDB replica
  set, so the tests never touch a development or production database.
- **Frontend** (`frontend/tests`): Vitest with jsdom and Testing Library; API requests are stubbed.
- **End-to-end** (`e2e/`): Playwright starts an isolated stack, with the real API on port 5100, a
  test-only control server on port 5101 and Vite on port 5174, backed by an in-memory MongoDB. Install
  the browser once:

  ```bash
  npx playwright install chromium
  ```

## API overview

- All endpoints live under the version prefix `/api/v1`.
- Every `POST`, `PUT`, `PATCH` and `DELETE` request from the browser must send the `X-CSRF-Token`
  header. The frontend API client does this automatically.
- Requests are validated with Zod, and every response carries an `X-Request-Id` header.
- Errors share one JSON shape:

  ```json
  {
    "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed", "details": [] },
    "requestId": "2f1c..."
  }
  ```

| Path                                                        | Access              | Purpose                                                                   |
| ----------------------------------------------------------- | ------------------- | ------------------------------------------------------------------------- |
| `/health`, `/health/ready`                                  | Public              | Service status and database readiness                                     |
| `/auth/...`                                                 | Public or signed in | Registration, sign-in, Google sign-in, email verification, password reset |
| `/users/me`                                                 | Signed in           | Own profile, notification preferences and phone verification              |
| `/notifications`                                            | Signed in           | In-app notifications                                                      |
| `/catalog/...`                                              | Public              | Categories, equipment, packages, availability, quotations and reviews     |
| `/customer/reservations/...`                                | Customer            | Own reservations, payments, receipts, documents and handover              |
| `/customer/waitlist`, `/customer/wishlist`                  | Customer            | Waitlist and saved listings                                               |
| `/customer/ai/...`                                          | Customer            | Flo assistant conversations and confirmed actions                         |
| `/customer/conversations`, `/customer/support/...`          | Customer            | Messages and support requests                                             |
| `/vendor/equipment`, `/vendor/units`, `/vendor/packages`    | Vendor              | Inventory and rental packages                                             |
| `/vendor/reservations/...`, `/vendor/calendar`              | Vendor              | Reservations, preparation, handover, returns, inspections and charges     |
| `/vendor/payments`, `/vendor/refunds`                       | Vendor              | Payment reconciliation and refunds                                        |
| `/vendor/analytics/...`, `/vendor/maintenance/intelligence` | Vendor              | Analytics, insights and maintenance review                                |
| `/vendor/business-ai/...`                                   | Vendor              | Flo for Business, daily briefing and inventory insights                   |
| `/vendor/automation/...`                                    | Vendor              | Notification status, captured messages and settings                       |

See [docs/INVENTORY.md](docs/INVENTORY.md#api), [docs/RESERVATIONS.md](docs/RESERVATIONS.md#api) and
[docs/LIFECYCLE.md](docs/LIFECYCLE.md#api) for endpoint details, and [docs/AUTH.md](docs/AUTH.md) for
the session, cookie, CSRF and authorization design.

## Architecture rules

- The Express backend owns all booking, inventory, availability, authorization and financial logic.
  The frontend only presents data and calls the API.
- Route guards in the frontend are a convenience; the API enforces every access rule.
- MongoDB is the system of record.
- AI reads and interprets data. The backend's own rules decide prices, availability, payment
  confirmation and financial records.
- n8n sends notifications through Brevo and WAHA, but it reads and reports through authenticated,
  signed API requests and never writes to the database.
- Provider credentials stay on the server and never reach the browser.
