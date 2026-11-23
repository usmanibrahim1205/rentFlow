# RentFlow

RentFlow is a rental business management and automation platform, starting with camera,
photography and event equipment. It is a single-business platform (not a marketplace) built
on the MERN stack.

> **Status: Phase 1 — project foundation.** The repository contains the application shell,
> backend infrastructure and tooling only. No business features (equipment, reservations,
> rentals, payments, automation, AI) are implemented yet.

## Tech stack

| Layer    | Technology                                                                               |
| -------- | ---------------------------------------------------------------------------------------- |
| Frontend | React 19, Vite 8, React Router 8, Tailwind CSS 4                                         |
| Backend  | Node.js, Express 5, Mongoose 9, Zod 4 (env + request validation)                         |
| Database | MongoDB (system of record)                                                               |
| Security | Helmet, CORS allow-list, express-rate-limit, body size limits, Mongoose `sanitizeFilter` |
| Testing  | Vitest, Supertest, mongodb-memory-server, Testing Library, Playwright                    |
| Tooling  | ESLint 10 (flat config), Prettier, npm workspaces, concurrently                          |

## Repository layout

```
.
├── backend/                  Express REST API (npm workspace)
│   ├── src/
│   │   ├── api/v1/           Versioned router — feature modules mount here
│   │   ├── config/           Environment validation, MongoDB connection
│   │   ├── middleware/       Request id, validation, 404, central error handler
│   │   ├── modules/health/   Health / readiness endpoints
│   │   ├── utils/            ApiError
│   │   ├── app.js            Express app factory (no port, no DB — testable)
│   │   └── server.js         Entry point: env, DB connect, listen, graceful shutdown
│   ├── tests/                Vitest + Supertest tests
│   └── .env.example
├── frontend/                 React + Vite SPA (npm workspace)
│   ├── src/
│   │   ├── app/              Route table and router
│   │   ├── components/       Layout, feedback (loading/error), status
│   │   ├── lib/api/          Fetch-based API client
│   │   ├── pages/            Not-found and route error pages
│   │   ├── portals/customer/ Customer portal (placeholder)
│   │   ├── portals/vendor/   Vendor / staff portal (placeholder)
│   │   └── styles/           Tailwind entry and design tokens
│   ├── tests/                Vitest + Testing Library tests
│   └── .env.example
├── e2e/                      Playwright end-to-end tests
├── eslint.config.js
├── playwright.config.js
└── package.json              Workspace root and shared scripts
```

## Prerequisites

- **Node.js 22.22 or newer** (developed on Node 26) and npm 10+
- **MongoDB 7+** running locally, or a MongoDB Atlas connection string

  On Windows, install MongoDB Community Server and let it run as a service, or start it
  manually: `mongod --dbpath C:\data\db`.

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

   Edit `backend/.env` and set `MONGODB_URI` if your MongoDB is not at
   `mongodb://127.0.0.1:27017/rentflow`. The frontend file is optional; it defaults to
   `http://localhost:5000/api/v1`.

3. Start the backend and frontend together:

   ```powershell
   npm run dev
   ```

   - Frontend: http://localhost:5173
   - API health: http://localhost:5000/api/v1/health

   The footer of the web app shows whether the frontend can reach the API and whether the API
   is connected to MongoDB.

The backend validates its environment on startup and exits with a readable message if a
variable is missing or invalid. It also exits if it cannot reach MongoDB within 5 seconds.

## Environment variables

### Backend (`backend/.env`)

| Variable              | Required | Default                 | Description                                        |
| --------------------- | -------- | ----------------------- | -------------------------------------------------- |
| `MONGODB_URI`         | yes      | —                       | `mongodb://` or `mongodb+srv://` connection string |
| `NODE_ENV`            | no       | `development`           | `development`, `test` or `production`              |
| `PORT`                | no       | `5000`                  | API port                                           |
| `CLIENT_ORIGINS`      | no       | `http://localhost:5173` | Comma-separated origins allowed by CORS            |
| `SHUTDOWN_TIMEOUT_MS` | no       | `10000`                 | Grace period for in-flight requests on shutdown    |

### Frontend (`frontend/.env`)

| Variable            | Default                        | Description              |
| ------------------- | ------------------------------ | ------------------------ |
| `VITE_API_BASE_URL` | `http://localhost:5000/api/v1` | Base URL of the REST API |

`VITE_` variables are embedded in the browser bundle — never put secrets in them.

## Scripts

Run from the repository root.

| Command                 | Description                                        |
| ----------------------- | -------------------------------------------------- |
| `npm run dev`           | Backend (with `--watch`) and frontend dev servers  |
| `npm run dev:backend`   | Backend only                                       |
| `npm run dev:frontend`  | Frontend only                                      |
| `npm run build`         | Production build of the frontend (`frontend/dist`) |
| `npm start`             | Start the backend without file watching            |
| `npm run lint`          | ESLint across the whole repository                 |
| `npm run lint:fix`      | ESLint with automatic fixes                        |
| `npm run format`        | Format all files with Prettier                     |
| `npm run format:check`  | Check formatting without writing                   |
| `npm test`              | Backend and frontend unit/integration tests        |
| `npm run test:backend`  | Backend tests only                                 |
| `npm run test:frontend` | Frontend tests only                                |
| `npm run test:e2e`      | Playwright end-to-end tests                        |

## Testing

- **Backend** (`backend/tests`): Supertest drives the Express app created by `createApp()`.
  `database.test.js` starts a throwaway MongoDB server with `mongodb-memory-server`, so
  connectivity is tested against a real `mongod` without touching your development database.
  The first run downloads a MongoDB binary (~75 MB) into `node_modules/.cache`.
- **Frontend** (`frontend/tests`): Vitest with jsdom and Testing Library; `fetch` is stubbed.
- **End-to-end** (`e2e/`): Playwright starts the Vite dev server automatically. Install a
  browser once before the first run:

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

### Endpoints (Phase 1)

| Method | Path                   | Description                                            |
| ------ | ---------------------- | ------------------------------------------------------ |
| GET    | `/api/v1/health`       | Liveness: service info and MongoDB connection state    |
| GET    | `/api/v1/health/ready` | Readiness: `200` when MongoDB is connected, else `503` |

## Architecture rules

- The Express backend owns all booking, inventory, availability, authorization and financial
  business logic. The frontend only presents data and calls the API.
- MongoDB is the system of record.
- External services (n8n, Resend, WAHA, AI APIs) are out of scope until later phases.
