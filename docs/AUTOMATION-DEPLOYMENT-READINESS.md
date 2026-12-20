# Rental automation (Phases 1–9) — deployment readiness

Scope: the payment-intent migration, backup and rollback, configuration and hosted
integration steps for releasing the automated rental lifecycle. Nothing here has been run
against production.

## 1. Payment-intent migration

**What changes.** Previously each booking could have exactly one `PaymentIntent` (unique
index `reservation_1`). Balance and extension payments need more than one per booking. At
startup, `ensurePaymentIntentIndexes()` (`backend/src/server.js`, before `model.init()`)
does three things:

1. Sets `purpose: 'advance'` on every intent that has no `purpose` (legacy advances).
2. Builds `reservation_advance_unique`: unique on `{reservation, purpose}` for
   `purpose: 'advance'`, so a booking still has at most one advance.
3. Only then drops `reservation_1`.

**Safety properties** (`backend/tests/paymentIntentMigration.test.js`, run against
legacy-shaped confirmed, expired, needs-review and awaiting-payment records):

- Idempotent and restart-safe. Each step can be re-run. The new index is built before the
  old one is dropped, so a crash at any point never leaves advances without a uniqueness
  guarantee. The old index allowed one intent per booking, so the new build cannot fail
  on duplicates.
- No other field changes: amounts, amount locks, receipts, history and revisions are
  preserved byte for byte.
- The global protections stay in place: unique `amountLock` and unique
  `receipts.sha256` / `senderTxnKey` / `providerTxnId`.
- Ledger entries and incoming payments are not touched.

**Rolling deploys are not supported.** Stop every old API instance before starting the
new one. An old instance still running would rebuild its unique `reservation_1` index or
create intents without `purpose`.

## 2. Backup before release (required)

```bash
npm run db:backup -w backend -- --out <folder>     # consistent snapshot (replica set)
```

Also copy `uploads/evidence`. If n8n is used, also copy the `n8n_data` volume and keep
`N8N_ENCRYPTION_KEY` safe (OPERATIONS-RUNBOOK §8). Check the manifest counts before you
continue.

## 3. Rollback

**Compatibility of the previous backend with migrated data:**

| Situation after release                                                          | Previous backend                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No balance or extension payment opened yet (no booking has two intents)          | Starts normally. It recreates `reservation_1`, ignores `purpose`/`settlement`, and looks intents up by id only. The extra partial index is harmless.                                                           |
| Any booking has more than one intent                                             | **Fails at startup.** Building `reservation_1` fails with duplicate keys.                                                                                                                                       |
| Lifecycle data written (lost units, `refund_due`, system extensions, `autoAnalysis`) | Reads fine (unknown fields are ignored), but saving such a reservation or unit fails its enum validation (`lost`, `refund_due`, actor `system`).                                                              |

Check read-only before rolling back:

```js
// mongosh — bookings with more than one payment intent
db.paymentintents.aggregate([
  { $group: { _id: '$reservation', n: { $sum: 1 } } },
  { $match: { n: { $gt: 1 } } },
  { $count: 'bookings' },
]);
```

**Procedure:**

- **Count 0 and no lifecycle data in use:** stop the new API, deploy the previous build
  and start it.
- **Otherwise, roll forward if you can:** pause automation in *Needs attention → Lifecycle
  controls → Pause all*, then fix the problem.
- **Only if you must go back:** stop the API, restore the pre-release backup into a
  **new empty** database (`npm run db:restore … --confirm-database <new-db>`), point the
  previous build at it, and start it. Payments and ledger entries recorded after the backup
  are not in the restored copy. Re-enter them from the NayaPay emails (still in Gmail) and
  the post-release database, which you must keep.

## 4. Configuration

- **No new environment variables, secrets or credentials.** Existing variables now also
  apply to new features:
  - `NAYAPAY_PAYEE_*`: balance and extension payments.
  - `RESERVATION_SWEEP_SECONDS`: the autopilot sweep, at least 60 s.
  - `AI_VENDOR_IMAGE_PER_*` and `AI_MAX_IMAGES`: automatic inspection analysis.
  - `AI_RECEIPT_*`: receipts for balance payments.
- **Lifecycle policy** (database singleton, editable in *Needs attention → Lifecycle
  controls*):
  - Off by default: no-show cancellation, the rental-paid and deposit handover
    requirements, and the emergency pause.
  - On by default: automatic preparation and ready status, equivalent-unit substitution,
    automatic extensions after verified payment, applying the deposit to approved charges,
    refund tasks, automatic completion (with an outstanding balance kept visible), and AI
    analysis (40 per day, suggestions only).
  - Missing accessories are charged automatically only at prices the shop entered on the
    equipment. Damage is always valued by staff.
  - Review the defaults with the shop before release.

## 5. Hosted integrations

- **Gmail → n8n → RentFlow (W2):** unchanged. Balance and extension payments are matched
  in RentFlow with the same authenticated-email and receipt checks.
- **Gemini:** no change in model or credentials. Automatic inspection analysis is queued
  in MongoDB (`allocations.autoAnalysis`). The autopilot sweep runs it after the return is
  recorded, claimed by one server, retried at most 3 times, never twice for the same
  evidence, within the daily cap and per-user limits.
- **n8n delivery** (only when events are routed to n8n):
  - `routing-rules.json` and `message-templates.json` now include the nine new customer
    notifications (WhatsApp) and the updated pickup and balance reminder wording.
  - The exports are rebuilt; only `w0-config-sync.json` changed.
  - Parity with RentFlow's own wording is tested (`paymentNotificationParity.test.js`).
  - **Required:** re-import W0 and run it once, so that `rf_routing_rules` and
    `rf_templates` are updated.
  - **Pending e-mail for these nine events and `review_request`:** each needs a
    Brevo template, an `email/catalogue.json` entry and an illustration
    (`email/sync.mjs`, Brevo Media). This needs Brevo account access. Until then n8n sends
    them on WhatsApp (and in-app). With `DELIVERY_OWNER=express` (the default) RentFlow
    already sends them by e-mail and WhatsApp.
- **Brevo / WAHA:** no credential or endpoint changes.
