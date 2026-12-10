/**
 * Automation Phase 4 — CONTROLLED LIVE Brevo verification (isolated; run by the operator).
 *
 *   $env:RF_LIVE_SENDER_EMAIL  = '<your verified Brevo sender>'
 *   $env:RF_LIVE_TEST_RECIPIENT = '<an inbox you control>'
 *   node integrations/n8n/phase2/harness/live-brevo.mjs <n8n-runtime-dir> <report.json>
 *
 * What it does — nothing else is ever sent:
 *  1. Starts the isolated Phase 2 environment (throw-away MongoDB, RentFlow API, a fresh n8n in a
 *     temporary folder) with e-mail in LIVE mode: S4 may call only https://api.brevo.com, and
 *     RentFlow allows a live send only to RF_LIVE_TEST_RECIPIENT. WhatsApp stays simulated and its
 *     workflows are not published. No schedule-driven sender (W3–W7, W9) is published.
 *  2. Prints the local n8n editor address and a throw-away owner login, then WAITS until you have
 *     pasted your Brevo API key into the credential "Brevo API (simulated in Phase 2)" there. The
 *     key goes from you straight into n8n's encrypted store; this script never reads it.
 *  3. Books ONE reservation for a test customer whose address is RF_LIVE_TEST_RECIPIENT → RentFlow
 *     event → signed push → W1 → S2 → S4 → real Brevo. Exactly one real e-mail.
 *  4. Checks: acceptance recorded (message id, environment live, provider status `accepted`, not
 *     delivered); an allowlisted customer NOT on the live list is refused before Brevo; re-pushing
 *     and sweeping the event creates no second send; a SIMULATED Brevo webhook for the real message
 *     id is applied (no real Brevo webhook can reach 127.0.0.1); no Brevo key in n8n's database,
 *     execution data, logs or this report (pattern `xkeysib-`).
 *  5. Deletes the n8n folder (and with it the encrypted key) and the database.
 *
 * The report contains no address, no key and only a shortened message id.
 */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import {
  CapturedMessage,
  NotificationJob,
} from '../../../../backend/src/modules/automation/automation.models.js';
import { updateDeliveryControl } from '../../../../backend/src/modules/automation/control.js';
import { DeliveryReceipt } from '../../../../backend/src/modules/automation/n8n.models.js';
import { User } from '../../../../backend/src/modules/users/user.model.js';
import { CRED } from '../ids.mjs';
import { N8N_PORT, startEnvironment, sleep, until } from './environment.mjs';
import { scenarios } from './scenarios.mjs';

const [, , runtimeDir, outFile] = process.argv;
const sender = String(process.env.RF_LIVE_SENDER_EMAIL || '').trim();
const recipient = String(process.env.RF_LIVE_TEST_RECIPIENT || '')
  .trim()
  .toLowerCase();
if (!runtimeDir || !outFile || !sender || !recipient) {
  console.error(
    'Usage: set RF_LIVE_SENDER_EMAIL and RF_LIVE_TEST_RECIPIENT, then\n' +
      '  node live-brevo.mjs <n8n-runtime-dir> <report.json>',
  );
  process.exit(2);
}
const short = (v) => createHash('sha256').update(String(v)).digest('hex').slice(0, 12);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const KEY_PATTERN = /xkeysib-[A-Za-z0-9-]{20,}/;

const report = {
  phase: 4,
  kind: 'controlled live Brevo verification (isolated environment)',
  startedAt: new Date().toISOString(),
  recipientHash: short(recipient),
  senderHash: short(sender.toLowerCase()),
  checks: [],
};
const check = (label, pass, detail) => {
  report.checks.push({ label, pass: Boolean(pass), ...(detail !== undefined && { detail }) });
  log(`${pass ? '✔' : '✘'} ${label}`);
};
const jobView = (j) => ({
  status: j.status,
  provider: j.provider,
  environment: j.environment,
  attempts: j.attemptCount,
  providerCalls: (j.attempts ?? []).filter((a) => a.providerCalledAt).length,
  policy: j.idempotencyProvider,
  providerMessageId: j.providerMessageId ? `${String(j.providerMessageId).slice(0, 6)}…` : null,
  providerStatus: j.providerStatus?.state ?? null,
  confirmedDeliveredAt: j.confirmedDeliveredAt ?? null,
  lastError: j.lastError?.code ?? null,
  suppressedReason: j.suppressedReason ?? null,
});

let ctx;
try {
  const ownerPassword = `Live${createHash('sha256').update(String(Math.random())).digest('hex').slice(0, 14)}9`;
  log('starting the isolated environment (live e-mail, simulated WhatsApp)…');
  ctx = await startEnvironment({
    runtimeDir,
    log,
    ownerPassword,
    live: { senderEmail: sender, senderName: 'RentFlow', recipient },
    publishOnly: ['S1', 'S6', 'S3', 'S4', 'S2', 'W12', 'W0', 'W1', 'W2', 'W8'],
  });

  // ---- 1. the operator enters the Brevo key in n8n ------------------------------------------
  const credPath = `/credentials/${CRED.brevoApi.id}`;
  const before = (await ctx.restCall('GET', credPath)).updatedAt;
  console.log(`
================================================================================
 ENTER THE BREVO API KEY IN THIS ISOLATED n8n (the key never passes through this script)

   1. Open http://127.0.0.1:${N8N_PORT}  (local only)
   2. Sign in:  harness-owner@rentflow.invalid  /  ${ownerPassword}
      (a throw-away account; this n8n instance is deleted when the script ends)
   3. Overview → Credentials → "${CRED.brevoApi.name}"
   4. API Key: paste your Brevo key.  Allowed HTTP Request Domains: keep "api.brevo.com".
   5. Save. (n8n's "connection test" calls GET /v3/account; a send-only key may fail it — that is fine.)

 Waiting up to 15 minutes for the credential to be saved…
================================================================================
`);
  await until(async () => (await ctx.restCall('GET', credPath)).updatedAt !== before, {
    ms: 15 * 60_000,
    every: 3000,
    label: 'Brevo credential saved in n8n',
  });
  check('Brevo key entered by the operator in n8n (encrypted store)', true);

  // ---- 2. data tables and fixtures (isolated DB; *.example.test users) -----------------------
  const setup = scenarios.find((s) => s.name === 'setup-config-sync');
  const shared = {};
  await setup.run({ ...ctx, check: () => {}, log, sleep, until, shared });
  const { fx } = shared;

  const registerLive = async () => {
    const client = ctx.client();
    const res = await client.post('/auth/register', {
      fullName: 'Live Test',
      email: recipient,
      password: 'phase4 live test password',
    });
    if (res.status !== 201) throw new Error(`register live customer: HTTP ${res.status}`);
    const user = await User.findOne({ email: recipient }).lean();
    fx.customers.live = { api: client, email: recipient, id: String(user._id) };
  };
  await registerLive();
  const control = await mongoose.connection
    .collection('automationcontrols')
    .findOne({ _id: 'delivery' });
  const allow = [...(control?.channels?.email?.allowlist ?? []).map(String), fx.customers.live.id];
  await updateDeliveryControl(
    { channels: { email: { allowlist: allow } } },
    { env: ctx.env, by: 'phase4-live' },
  );
  check(
    'live customer allowlisted; live list = exactly one address',
    ctx.env.N8N_LIVE_EMAIL_TEST_RECIPIENTS === recipient,
  );

  // ---- 3. one real e-mail ------------------------------------------------------------------
  const sentBefore = await NotificationJob.countDocuments({ 'attempts.environment': 'live' });
  const reservation = await fx.book('live');
  const event = await fx.latestEvent(reservation._id, 'reservation.created');
  const job = await until(
    async () => {
      const j = await NotificationJob.findOne({ event: event._id, channel: 'email' }).lean();
      return j && !['pending', 'processing', 'retry'].includes(j.status) ? j : null;
    },
    { ms: 180_000, every: 1500, label: 'live e-mail job finished' },
  );
  report.liveJob = jobView(job);
  check(
    'Brevo accepted the request (message id recorded)',
    job.status === 'delivered' && Boolean(job.providerMessageId),
    jobView(job),
  );
  check(
    'recorded as LIVE via api.brevo.com',
    job.environment === 'live' && job.attempts.at(-1).environment === 'live',
  );
  check(
    'provider status is "accepted", not delivered (message id ≠ delivery proof)',
    job.providerStatus?.state === 'accepted' && !job.confirmedDeliveredAt,
  );
  check(
    'live policy: brevo_live (no automatic resend of ambiguous outcomes)',
    job.idempotencyProvider === 'brevo_live',
  );
  check(
    'exactly one provider call',
    (job.attempts ?? []).filter((a) => a.providerCalledAt).length === 1,
  );
  check(
    'template reservation_received v1',
    job.templateId === 'reservation_received' && job.templateVersion === '1',
  );
  check(
    'simulator received no e-mail (the real API was used)',
    ctx.sim.requests.filter((r) => r.provider === 'brevo').length === 0,
  );

  // ---- 4. unauthorised recipient: refused before Brevo --------------------------------------
  const strangerRes = await fx.book('mailonly'); // allowlisted, but not on the live list
  const strangerEvent = await fx.latestEvent(strangerRes._id, 'reservation.created');
  const stranger = await until(
    async () => {
      const j = await NotificationJob.findOne({
        event: strangerEvent._id,
        channel: 'email',
      }).lean();
      return j && ['suppressed', 'deferred', 'failed', 'delivered'].includes(j.status) ? j : null;
    },
    { ms: 120_000, every: 1500, label: 'unauthorised recipient job finished' },
  );
  report.unauthorisedJob = jobView(stranger);
  check(
    'allowlisted but unauthorised live recipient refused, Brevo never called',
    stranger.status === 'suppressed' &&
      stranger.suppressedReason === 'LIVE_RECIPIENT_NOT_AUTHORIZED' &&
      (stranger.attempts ?? []).every((a) => !a.providerCalledAt),
    jobView(stranger),
  );

  // ---- 5. duplicate dispatch prevention ------------------------------------------------------
  const push = await ctx.postPush(
    { eventId: String(event._id), type: 'reservation.created' },
    ctx.signPush({ eventId: String(event._id), type: 'reservation.created' }),
  );
  await ctx.trigger('event-sweep').catch(() => null);
  await sleep(8000);
  const again = await NotificationJob.find({ event: event._id, channel: 'email' }).lean();
  check(
    're-push + sweep: still one job and one provider call',
    again.length === 1 && (again[0].attempts ?? []).filter((a) => a.providerCalledAt).length === 1,
    { pushStatus: push, jobs: again.map(jobView) },
  );

  // ---- 6. SIMULATED webhook for the real message id -----------------------------------------
  const t = Math.floor(Date.now() / 1000);
  const hook = (body) =>
    ctx.postWebhook('brevo-events', 'X-RentFlow-Webhook-Token', ctx.secrets.brevoWebhook, body);
  const mid = job.providerMessageId;
  const delivered = {
    event: 'delivered',
    'message-id': `<${mid}>`,
    ts_event: t,
    ts_epoch: t * 1000,
  };
  const s1 = await hook(delivered);
  const s2 = await hook(delivered); // duplicate
  const s3 = await hook({ event: 'request', 'message-id': mid, ts_event: t - 30 }); // out of order
  const wrong = await ctx.postWebhook(
    'brevo-events',
    'X-RentFlow-Webhook-Token',
    'wrong-token',
    delivered,
  );
  const after = await until(
    async () => {
      const j = await NotificationJob.findById(job._id).lean();
      return j.providerStatus?.state === 'delivered' ? j : null;
    },
    { ms: 30_000, label: 'simulated delivered receipt applied' },
  );
  const receipts = await DeliveryReceipt.find({ providerMessageId: mid }).lean();
  check(
    'SIMULATED webhook (Brevo format, bracketed id) → delivered; duplicate and older event ignored',
    after.providerStatus.state === 'delivered' &&
      Boolean(after.confirmedDeliveredAt) &&
      receipts.filter((r) => r.status === 'delivered').length === 1,
    { statuses: [s1, s2, s3], receipts: receipts.map((r) => r.status) },
  );
  check('webhook with a wrong token refused by n8n', wrong === 403 || wrong === 401, wrong);

  // ---- 7. nothing else was sent; no key anywhere ---------------------------------------------
  const liveSends = await NotificationJob.countDocuments({ 'attempts.environment': 'live' });
  check(
    'exactly one live e-mail in this run',
    liveSends - sentBefore === 1,
    liveSends - sentBefore,
  );
  check('Express sender delivered nothing', (await CapturedMessage.countDocuments({})) === 0);
  const scanned = [];
  const hits = [];
  const scan = (file) => {
    if (!existsSync(file)) return;
    scanned.push(path.basename(file));
    if (KEY_PATTERN.test(readFileSync(file).toString('latin1'))) hits.push(path.basename(file));
  };
  const n8nDir = path.dirname(ctx.dbPath);
  for (const f of readdirSync(n8nDir)) if (/database\.sqlite/.test(f)) scan(path.join(n8nDir, f));
  scan(ctx.n8nLog);
  for (const name of await mongoose.connection.db.listCollections().toArray()) {
    const docs = await mongoose.connection.db.collection(name.name).find({}).toArray();
    if (KEY_PATTERN.test(JSON.stringify(docs))) hits.push(`mongo:${name.name}`);
  }
  check(
    'no Brevo API key in n8n DB/WAL, execution data, n8n log or RentFlow DB',
    hits.length === 0,
    { scanned, hits },
  );
} catch (error) {
  report.fatal = String(error?.stack ?? error).slice(0, 2000);
  log('FATAL', report.fatal);
} finally {
  report.finishedAt = new Date().toISOString();
  report.summary = {
    checks: report.checks.length,
    passed: report.checks.filter((c) => c.pass).length,
  };
  const text = JSON.stringify(report, null, 2);
  if (KEY_PATTERN.test(text) || text.toLowerCase().includes(recipient)) {
    console.error('Refusing to write a report containing a key or the address.');
  } else {
    writeFileSync(outFile, text);
    log(`report: ${outFile}`);
  }
  if (ctx) {
    await ctx.stop().catch(() => {});
    ctx.cleanupN8nFolder();
    log('isolated n8n folder (with the encrypted key) and database deleted');
  }
  console.log(
    `\n${report.summary.passed}/${report.summary.checks} checks passed.` +
      '\nNow check the inbox of the test recipient (and its spam folder) for the message' +
      '\n"Request … received" from your verified sender, and tell Claude what you see.',
  );
  process.exit(report.fatal ? 1 : 0);
}
