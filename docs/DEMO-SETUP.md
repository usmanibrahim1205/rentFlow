# Demonstration setup (Phase 10D)

How to run a reliable local demonstration of RentFlow on **synthetic data**. The final
academic presentation belongs to Phase 10E and is not prepared here.

## 1. The synthetic dataset

`backend/scripts/seed-demo.js` builds a fictional camera, photography and event-equipment
rental shop in Lahore. All people (`@rentflow.test`), asset codes and amounts are invented.
Consequential records go through the real API in-process, with the same pricing,
allocation, lifecycle, ledger and automation rules as the app. The seed ends with the
read-only integrity audit and fails on any inconsistency.

| Area                 | Contents (verified seed run, 30 Nov 2026)                                                                                                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Catalogue            | 12 items in 7 categories (cinema cameras, lenses, lighting, audio, drones, media and power, camera support), 36 units, specifications, included accessories, hourly/daily rates, deposits                                                                                |
| Packages             | Interview kit; Event lighting kit                                                                                                                                                                                                                                        |
| Accounts             | 1 vendor (Hamza Qureshi), 5 customers (Ayesha, Bilal, Sana, Omar, Zara)                                                                                                                                                                                                  |
| History (analytics)  | 8 completed, settled rentals spread over the past 8 weeks (one with a damage charge settled from the deposit)                                                                                                                                                            |
| Current reservations | 2 awaiting confirmation (one a package), 2 confirmed upcoming, 1 rejected, 1 cancelled, 1 **active and extended**, 1 **partially returned**, 1 **overdue** with a balance owed, 1 returned awaiting inspection, 1 **failed inspection → maintenance**, 1 completed today |
| Maintenance          | the failed-inspection record (open) and a repaired microphone (completed, restored)                                                                                                                                                                                      |
| Waitlist             | Zara waits for the drone, which Omar has booked                                                                                                                                                                                                                          |
| Support              | one in-progress request (deposit question) and one resolved                                                                                                                                                                                                              |
| Automation           | 152 business events → 112 jobs, 139 in-app notifications, 98 **captured** messages (nothing sent)                                                                                                                                                                        |
| Totals               | 20 reservations, 54 ledger entries, 19 inspections; integrity audit 0 / 0 / 0                                                                                                                                                                                            |

**Relative dates:** everything is relative to the moment of seeding, so the demo never goes
stale — reseed (with `--reset`) before a presentation. Two documented time shifts make the
data lived-in: a few bookings are moved to "now" before checkout, and the catalogue,
accounts and each historical rental (with its ledger, inspections and events) are moved back
as a whole.

**Pictures** are generated drawings stamped **"ILLUSTRATION"**, and every demo listing says
"illustration, not a photo of the actual unit". No commercial product photo is scraped,
hotlinked or purchased. Real, licensed photos with documented provenance can replace them
through the normal vendor upload (metadata is stripped automatically).

## 2. Safe seed procedure

The seed refuses to run unless **all** of these hold:

- `NODE_ENV` is not `production`, and MongoDB is on `localhost` / `127.0.0.1`;
- the **database name contains `demo`** (e.g. `rentflow_demo`) and the database is **empty**,
  or — only with `--reset` — carries the seed's own marker document;
- `UPLOAD_DIR` is a folder whose path contains `demo`;
- email is `capture`/`disabled`, WhatsApp `capture`/`disabled`, `DELIVERY_OWNER=express`.

It never touches `backend/.env` or the development database.

## 3. Demo accounts

| Account                     | Role     | What it shows                                                                                                                  |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `demo.vendor@rentflow.test` | vendor   | dashboard queues, reservations, preparation/checkout/return/inspection, finance, maintenance, automation, analytics, vendor AI |
| `ayesha@rentflow.test`      | customer | a pending wedding booking, a cancelled one, a returned lens awaiting inspection, a support question                            |
| `bilal@rentflow.test`       | customer | an **active, extended** rental, a confirmed upcoming booking, completed history                                                |
| `sana@rentflow.test`        | customer | an **overdue** rental with a balance, a rejected drone request, a package request                                              |
| `omar@rentflow.test`        | customer | the booked drone, a failed-inspection rental, history                                                                          |
| `zara@rentflow.test`        | customer | a **partial return**, the drone **waitlist** entry, history                                                                    |

**Password:** no password is committed. Set `DEMO_PASSWORD` (≥ 12 characters) in
`backend/.env.demo`, or leave it empty: the seed generates one, prints it once and saves it
to `backend/.demo-credentials.local` (git-ignored). Demo credentials are for a local or
private demonstration only — **never publish demo vendor credentials** and never reuse them
anywhere real. Demo data lives only in the demo database, separate from any real data.

## 4. Local startup

```powershell
Copy-Item backend/.env.demo.example backend/.env.demo
```

Edit `backend/.env.demo` (two random secrets). Start the **separate** demo replica set
(port 27018, data in `backend/.mongodb-demo`, git-ignored) in its own terminal — never the
development one (`db:dev`, port 27017):

```powershell
npm run db:demo -w backend
```

Then build the frontend, seed, and start the demo:

```powershell
npm run build
```

```powershell
npm run demo:seed -w backend
```

```powershell
npm run demo:start -w backend
```

The app is at http://localhost:5000 (the API serves the production build at the same
origin). `npm run dev:frontend` with http://localhost:5173 also works.

## 5. Provider configuration for the demo

| Integration  | Demo setting                     | Shown in the UI as                                                     |
| ------------ | -------------------------------- | ---------------------------------------------------------------------- |
| Email        | `EMAIL_PROVIDER=capture`         | Vendor → Automation → **Captured messages** (nothing is sent)          |
| WhatsApp     | `WHATSAPP_PROVIDER=capture`      | captured, same place                                                   |
| AI (default) | `AI_PROVIDER=mock`               | "**Test assistant — deterministic mock, not real AI**" on every answer |
| AI (live)    | `AI_PROVIDER=gemini` (free tier) | real model answers; **synthetic data only**; quota may run out         |

## 6. Live versus mock AI

- **Mock** (offline): deterministic, uses the real tools, validation and authorisation, and
  is labelled on every answer. It proves application behaviour, **not model quality**.
- **Live Gemini** (free tier, already-authorised key, synthetic data only): Phase 10C/10D
  results are in [AI-EVALUATION](AI-EVALUATION.md). Free-tier quota ran out in both phases;
  do not depend on it during a presentation. Never enable paid billing for the demo.

## 7. n8n demonstration

The walkthrough uses Express delivery with capture. The four n8n workflows are verified with
the real n8n 2.49.6 engine against the API and a provider simulator:

```powershell
node integrations/n8n/local-verify/phase10b-n8n.mjs <n8n-runtime-folder> <report.json>
```

(`<n8n-runtime-folder>`: a folder outside the repository where `npm install n8n@2.49.6
--ignore-scripts` was run.) For a live n8n demo use the Docker setup in
`integrations/n8n/docker-compose.yml` on a machine with Docker; the editor stays on 127.0.0.1.

## 8. Notification capture

Every lifecycle step creates events; the worker turns them into in-app notifications (bell
icon) and **captured** email/WhatsApp messages with the exact rendered text, recipient masked.
Delivery state is honest: `captured`, never "sent".

## 9. Offline fallback (no internet, no quota)

The demo needs **no** external service: real backend, real MongoDB transactions, real
reservation/rental workflows, mock AI (labelled), captured notifications. Nothing in the
business logic is faked and authentication and financial rules are unchanged. Verified by
`npx playwright test -c playwright.demo.config.js`, which seeds a throwaway `rentflow_demo`,
starts the server in this mode and performs the walkthrough below in Chromium (9/9).

Demonstration walkthrough (verified, 30 Nov 2026):

1. Customer browses equipment → 2. checks availability → 3. submits a reservation request →
2. vendor confirms → 5. prepares → 6. checks out with payment and deposit → 7. customer sees
   the active rental → 8. return → 9. failed inspection → 10. maintenance opened from it →
3. damage charge, deposit deduction and refund, completion → 12. automation jobs delivered
   to **capture** (n8n: see §7) → 13. a cancellation frees the drone and the waitlisted customer
   is notified → 14. customer AI (mock, labelled) → 15. vendor analytics with eight weeks of
   history and AI insights (mock, labelled).

## 10. Reset

```powershell
npm run demo:seed -w backend -- --reset --confirm-database rentflow_demo
```

Erases the demo database (only if its name contains `demo` and it carries the seed marker)
and the demo upload folder, then reseeds. Without the exact `--confirm-database` it refuses
(verified).

## 11. Known limitations

- Pictures are illustrations, not product photos.
- Mock AI demonstrates behaviour, not quality; live AI depends on free-tier quota.
- No real email or WhatsApp is sent; n8n is not part of the automated walkthrough.
- The demo runs in development mode (`NODE_ENV=development`), not behind HTTPS.
- Utilisation in analytics is low because the synthetic shop has 36 units and few rentals.
- Real-device (phone) testing was not performed; only desktop Chromium was available.
