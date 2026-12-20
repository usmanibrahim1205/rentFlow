# Operations runbook (Phase 10D)

Each procedure is marked:

- **[verified]** — executed locally in Phase 10D (isolated processes, synthetic data);
- **[prepared]** — written for the target host, never executed there;
- **[documented]** — follows existing behaviour, no separate exercise.

Commands assume the Docker variant (`dc` = `docker compose -f deploy/compose.production.yml
--env-file deploy/env/compose.env`); the bare-VM equivalents use `systemctl` and
`npm run … -w backend` with `/etc/rentflow/rentflow.env` loaded.

## 1. Startup

- `dc up -d` / `systemctl start rentflow` **[prepared]**.
- The process validates its configuration, connects to MongoDB (5 s), creates indexes,
  checks transactions, starts the workers and listens. Every failure exits with one clear
  line (verified scenarios P1a–P3, `npm run verify:production`) **[verified]**.
- Healthy when `GET /api/v1/health/ready` is 200 **[verified]**.

## 2. Shutdown

- `SIGTERM` (`dc stop rentflow`, `systemctl stop rentflow`) or the IPC `shutdown` message.
- Readiness turns 503 at once; workers stop; in-flight requests finish; MongoDB closes; exit 0
  within `SHUTDOWN_TIMEOUT_MS` (forced exit 1 after it) **[verified: P9]**.

## 3. Restart

- `dc restart rentflow` / `systemctl restart rentflow`.
- Sessions survive (stored in MongoDB), uploads survive (volume), elapsed holds are expired
  and abandoned delivery claims recovered by the workers **[verified: P10]**.
- Two processes at once (rolling restart) are safe: each job is delivered once **[verified: P11]**.

## 4. Logs

- One access line per request (`combined` format in production) and an `X-Request-Id` on
  every response; 5xx errors are logged with the request id, **never** returned with a stack.
- Startup line: `mode=… trustProxy=… frontend=… workers=… delivery=… email=… whatsapp=… ai=…`.
- `dc logs -f rentflow` / `journalctl -u rentflow -f`. Keep logs ≤ 30 days; they contain IPs.
- Never paste logs that include `MONGODB_URI` or secrets (RentFlow does not print them).

## 5. Health checks

`/api/v1/health` (liveness) and `/api/v1/health/ready` (readiness: DB + transactions + not
stopping). Public responses contain no hostnames, database names, versions or uptime
**[verified]**. Monitor readiness every minute from outside; alert after 3 failures.

## 6. Database failure

| Situation                   | Behaviour                                                                                                                              | Action                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Unavailable at startup      | exit 1 after 5 s **[verified: P2]**                                                                                                    | fix MongoDB; the process manager restarts the API |
| Lost while running          | liveness 200, readiness 503, requests needing the DB fail with JSON errors; automatic reconnect; readiness recovers **[verified: P8]** | investigate MongoDB; no API restart needed        |
| Standalone (no replica set) | production refuses to start **[verified: P3]**                                                                                         | initiate the replica set                          |
| Disk full / corruption      | MongoDB stops                                                                                                                          | free space; if data is damaged, restore (§9)      |

## 7. Worker failure

Workers log `Automation cycle failed: …` and retry on the next tick; overlapping ticks are
skipped. If a process dies mid-delivery, the claim lease expires and the next cycle (any
process) recovers the job **[verified: P10]**. Signs of a stalled worker: jobs stuck in
`pending` past their time on **Vendor → Automation**. Restart the API.

### Failed and uncertain notifications

- `failed`: the provider refused permanently or retries ran out — Vendor → Automation shows
  the reason; fix the cause, then **Resend** (recorded with who/when).
- `uncertain`: the provider may have sent it (e.g. connection lost after the request).
  Check the provider dashboard before resending; resending requires an explicit
  "possible duplicate" acknowledgement **[documented, Phase 10B]**.
- `suppressed` with reason `restored_from_backup…`: held by a restore (§9).

### Notification priority and per-recipient limits (2026-12-20)

`backend/src/modules/automation/priority.js` sorts every message into a tier:

| Tier         | Templates                                                                                                                                        | Per-recipient rolling 24 h limit                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| security     | verification links and codes                                                                                                                     | none here: the challenge service's own cooldowns and caps      |
| conversation | Flo WhatsApp replies                                                                                                                             | none here: the conversational circuit breakers                 |
| essential    | booking (received, confirmed, rejected, cancelled, expired), pickup ready, checkout, extensions, return, completion, payments, refunds, receipts | abuse cap only: `essentialPerDay` (email 60, WhatsApp 30)      |
| routine      | reminders, review requests, availability alerts, unread-message nudges, anything else                                                            | `perDay` (email 25, WhatsApp 10); counts routine messages only |

Channel provider caps, pacing, consent, audience, the live-send gates, event-level job keys and
retry limits apply to every tier. Quiet hours still hold every proactive WhatsApp message.

Held messages (deferred at least once) are re-validated before they go out: superseded status
updates (`reservation_received` once confirmed, `reservation_confirmed` once checked out,
`checkout_confirmation` once ended, payment nudges once nothing is owed) are suppressed;
routine messages held over 24 h expire; a WhatsApp copy held over 24 h expires when the same
event's e-mail copy exists. Receipts, verified payments, settlements and documents are never
suppressed because the rental moved on. A recovered backlog drips out one held message per
recipient and channel per claim.

```bash
npm run automation:control -w backend -- limits email --routine 25 --essential 60
npm run automation:control -w backend -- limits whatsapp --routine 10 --essential 30
# One-off WhatsApp delivery test during quiet hours, for ONE customer account (≤ 60 min, ≤ 10 messages):
npm run automation:control -w backend -- quiet-exception <customer email> --minutes 15 --max 3 --reason "delivery test"
npm run automation:control -w backend -- quiet-exception clear
```

## 8. Backup

**What:** MongoDB (all collections, with indexes), `uploads/equipment`, `uploads/evidence`,
and — if n8n is used — the `n8n_data` volume **and** `N8N_ENCRYPTION_KEY` (kept in the
password manager, not in the backup folder). The workflows themselves are in git.

**How (RentFlow's own tool):**

```bash
dc exec rentflow node backend/scripts/backup.js --out /data/backups     # [prepared]
npm run db:backup -w backend -- --out <folder>                          # [verified]
```

It writes `rentflow-backup-<db>-<time>/` with a manifest of counts and SHA-256 checksums.
On a replica set every collection is read in **one snapshot** (consistent point in time).
Verified on the demo dataset: 26 collections, 670 documents, 12 photos, snapshot `true`.

**Alternatives:** `mongodump --archive --gzip` where the MongoDB Database Tools are installed
(not available on the development machine; not exercised); Atlas backups where the tier
provides them (not verified for M0). OCI block-volume backups of the whole disk are a
useful second layer (**[prepared]**; five are included in Always Free per Oracle's docs).

**Rules:** daily, plus before every release; keep 7 daily + 4 weekly; copy off the VM;
**encrypt** (the backup contains customer data, password hashes and private evidence);
restrict access; test a restore monthly.

## 9. Restoration

```bash
npm run db:restore -w backend -- --from <backup-folder> --confirm-database <target-db>
```

Safeguards **[verified]**: checksums verified before writing; `--confirm-database` must match
the target; the target database and upload folders must be **empty** (it can never overwrite
the live or a development database); counts are checked after insertion; indexes recreated.

**Pending jobs:** by default every job that could still send a message is held
(`suppressed`, reason `restored_from_backup`). For a real production recovery where those
messages should still go out, add `--resume-delivery`. Always start a restored **copy** with
`EMAIL_PROVIDER=capture` and `WHATSAPP_PROVIDER=disabled`, because reminders and pending
events can create new jobs.

After restoring: run `npm run integrity:audit -w backend` (read-only) against the restored
database — verified 0 inconsistencies on the restored demo copy and in `backupRestore.test.js`
(reservations, allocations, ledger, inspections, maintenance, image references, held jobs).

**Limitations:** a logical backup is as old as its last run (no point-in-time recovery);
photos uploaded during a backup may be missing from it; restoring requires an empty target,
so switch `MONGODB_URI` to the restored database rather than restoring "in place".

## 10. Secret rotation

| Secret               | Effect of rotating                                                    | Procedure **[prepared]**                                                |
| -------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `JWT_SECRET`         | every session becomes invalid (everyone signs in again)               | generate → update env → restart. Do it immediately if leaked.           |
| `CSRF_SECRET`        | open pages fetch a new token automatically                            | generate → update env → restart                                         |
| `N8N_SERVICE_TOKEN`  | n8n calls fail until both sides match                                 | update API env and n8n `RENTFLOW_SERVICE_TOKEN` together → restart both |
| MongoDB app password | API cannot connect until updated                                      | `db.changeUserPassword()` → update `MONGODB_URI` → restart              |
| `RESEND_API_KEY`     | email fails until updated                                             | create a new key in Resend → update env → restart → revoke the old key  |
| `GEMINI_API_KEY`     | AI requests fail until updated                                        | new key → update env → restart → delete the old key                     |
| `WAHA_API_KEY`       | (WAHA disabled)                                                       | —                                                                       |
| `N8N_ENCRYPTION_KEY` | **do not rotate casually** — stored n8n credentials become unreadable | re-enter credentials in n8n after a deliberate change                   |

Generate with `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`.
Never reuse a value across environments; never put one in git, chat, tickets or logs.
External credentials were **not** rotated in Phase 10D.

## 11. Storage management

- Public photos: ≤ 2560 px, metadata-free, ≤ 5 MB each; evidence: as recorded, ≤ 5 MB.
- Watch the upload volume and MongoDB disk (`df -h`); alert at 80 %.
- Removing a photo in the UI deletes its file. Evidence is retained with the rental record
  (no automatic deletion is implemented; a retention policy is an owner decision).

## 12. Dependency updates

- Monthly: `npm audit`; read advisories for production dependencies first.
- Upgrade on a branch, run format, lint, build and all three suites, then deploy by tag.
- Do not use `npm audit fix --force`. Native modules (`sharp`, `argon2`) must be verified on
  the target OS/architecture.
- n8n stays pinned (2.49.6) unless an advisory or incompatibility requires a change; then
  re-run `integrations/n8n/local-verify/phase10b-n8n.mjs` against the new version.

## 13. Incident response

1. **Contain:** if credentials may be exposed, rotate them (§10) and revoke provider keys.
   If the app misbehaves, stop it (`dc stop rentflow`) — the data stays safe.
2. **Preserve:** copy logs and take a backup before changing data.
3. **Assess:** `integrity:audit` (read-only) and the request ids from the logs.
4. **Recover:** restore into a new database if needed (§9); redeploy the last good tag.
5. **Notify:** if customer data was exposed, follow the applicable legal requirements
   (owner decision; not defined in this project).
6. **Review:** record cause and fix.

## 14. Provider outage

- **AI:** requests fail with a clear message after bounded retries; every rental workflow
  is unaffected (existing tests). Set `AI_PROVIDER=disabled` if the outage persists.
- **Email (Resend):** jobs retry with backoff; then `failed`/`uncertain` for review (§7).
  Switch to `EMAIL_PROVIDER=capture` to stop attempts; captured messages are visible to staff.
- **n8n down:** jobs owned by n8n wait; set `DELIVERY_OWNER=express` and restart to let the
  built-in worker adopt them.
