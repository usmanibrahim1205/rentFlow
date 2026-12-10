/**
 * Milestone B — CONTROLLED LIVE WAHA verification (isolated; run by the operator, never unattended).
 *
 *   $env:RF_LIVE_WHATSAPP_TEST_RECIPIENT = '+92…'          # a WhatsApp number YOU control (E.164)
 *   $env:RF_LIVE_WAHA_SESSION            = '<your WAHA session name>'
 *   $env:RF_LIVE_WAHA_URL                = 'http://localhost:3000'   # optional; this is the default
 *   $env:RF_LIVE_WHATSAPP_CONFIRM        = 'send-one-message'
 *   node integrations/n8n/phase2/harness/live-waha.mjs <n8n-runtime-dir> <report.json>
 *
 * What it does — nothing else is ever sent, and the WAHA session is never changed:
 *  1. Refuses to start during quiet hours (21:00–09:00 PKT). Starts the isolated Phase 2
 *     environment (throw-away MongoDB, RentFlow API, a fresh n8n in a temporary folder) with
 *     WhatsApp in LIVE mode: S5 may reach only your private WAHA (RF_LIVE_WAHA_URL), and RentFlow
 *     allows a live send only to RF_LIVE_WHATSAPP_TEST_RECIPIENT. E-mail stays simulated.
 *  2. Prints the local n8n editor address and a throw-away owner login, then WAITS until you have
 *     typed your WAHA API key into the credential "WAHA API key …" there. The key goes from you
 *     straight into n8n's encrypted store; this script never reads it.
 *  3. Books ONE reservation for a test customer whose phone is the test number → RentFlow event →
 *     signed push → W1 → S2 → W4 → S5 → GET /api/sessions/{session} → checkpoint (quiet hours,
 *     pacing, live gate) → ONE POST /api/sendText. Exactly one real WhatsApp message.
 *  4. Checks: acceptance recorded (message id, environment live, exactly one provider call); a
 *     second allowlisted customer NOT on the live list is refused before WAHA is asked to send;
 *     re-pushing and sweeping creates no second send; a SIMULATED message.ack for the real message
 *     id is applied (your WAHA session's webhooks are NOT changed, so no real ack can reach this
 *     isolated n8n); no WAHA key header value in n8n's execution data.
 *  5. Deletes the n8n folder (and with it the encrypted key) and the database.
 *
 * It never calls WAHA's session start/stop/restart/logout or webhook-configuration endpoints. The
 * report contains no phone number, no key and only a shortened message id.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import mongoose from 'mongoose';
import {
  CapturedMessage,
  NotificationJob,
} from '../../../../backend/src/modules/automation/automation.models.js';
import { updateDeliveryControl } from '../../../../backend/src/modules/automation/control.js';
import {
  AutomationControl,
  DeliveryReceipt,
} from '../../../../backend/src/modules/automation/n8n.models.js';
import { User } from '../../../../backend/src/modules/users/user.model.js';
import { op } from '../../../../backend/src/utils/query.js';
import { CRED } from '../ids.mjs';
import { wahaGuard } from '../waha.mjs';
import { N8N_PORT, startEnvironment, sleep, until } from './environment.mjs';
import { scenarios } from './scenarios.mjs';

const [, , runtimeDir, outFile] = process.argv;
const recipient = String(process.env.RF_LIVE_WHATSAPP_TEST_RECIPIENT || '').trim();
const session = String(process.env.RF_LIVE_WAHA_SESSION || '').trim();
const baseUrl = String(process.env.RF_LIVE_WAHA_URL || 'http://localhost:3000').replace(/\/+$/, '');
const confirmed = process.env.RF_LIVE_WHATSAPP_CONFIRM === 'send-one-message';
const guard = wahaGuard({
  whatsapp_provider_mode: 'live',
  waha_base_url: baseUrl,
  waha_session: session,
});
if (!runtimeDir || !outFile || !/^\+[1-9]\d{7,14}$/.test(recipient) || !guard.ok || !confirmed) {
  console.error(
    'Usage: set RF_LIVE_WHATSAPP_TEST_RECIPIENT (E.164, a number you control),\n' +
      '  RF_LIVE_WAHA_SESSION, optionally RF_LIVE_WAHA_URL (private WAHA; default\n' +
      '  http://localhost:3000) and RF_LIVE_WHATSAPP_CONFIRM=send-one-message, then\n' +
      '  node live-waha.mjs <n8n-runtime-dir> <report.json>' +
      (guard.ok ? '' : `\n  (${guard.reason})`),
  );
  process.exit(2);
}
const pktHour = Number(
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date())
    .find((p) => p.type === 'hour').value,
);
if (pktHour >= 21 || pktHour < 9) {
  console.error('Quiet hours (21:00–09:00 PKT): RentFlow would defer the message. Run it later.');
  process.exit(2);
}
const short = (v) => createHash('sha256').update(String(v)).digest('hex').slice(0, 12);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const report = {
  milestone: 'B',
  kind: 'controlled live WAHA verification (isolated environment)',
  startedAt: new Date().toISOString(),
  recipientHash: short(recipient),
  sessionHash: short(session),
  wahaHost: guard.providerHost,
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
  providerMessageId: j.providerMessageId ? `${String(j.providerMessageId).slice(0, 8)}…` : null,
  providerStatus: j.providerStatus?.state ?? null,
  confirmedDeliveredAt: j.confirmedDeliveredAt ?? null,
  lastError: j.lastError?.code ?? null,
  suppressedReason: j.suppressedReason ?? null,
});

let ctx;
try {
  const ownerPassword = `Live${createHash('sha256').update(String(Math.random())).digest('hex').slice(0, 14)}9`;
  log('starting the isolated environment (live WhatsApp, simulated e-mail)…');
  ctx = await startEnvironment({
    runtimeDir,
    log,
    ownerPassword,
    liveWhatsapp: { recipient, baseUrl, session },
    publishOnly: ['S1', 'S6', 'S3', 'S4', 'S5', 'S2', 'W12', 'W0', 'W1', 'W2', 'W4', 'W9'],
  });

  // ---- 1. the operator enters the WAHA key in n8n --------------------------------------------
  const credPath = `/credentials/${CRED.wahaApi.id}`;
  const before = (await ctx.restCall('GET', credPath)).updatedAt;
  console.log(`
================================================================================
 ENTER THE WAHA API KEY IN THIS ISOLATED n8n (the key never passes through this script)

   1. Open http://127.0.0.1:${N8N_PORT}  (local only)
   2. Sign in:  harness-owner@rentflow.invalid  /  ${ownerPassword}
      (a throw-away account; this n8n instance is deleted when the script ends)
   3. Overview → Credentials → "${CRED.wahaApi.name}"
   4. Name: X-Api-Key (keep).  Value: your WAHA API key.
      Allowed HTTP Request Domains: keep "${guard.providerHost}".
   5. Save.

 Waiting up to 15 minutes for the credential to be saved…
================================================================================
`);
  await until(async () => (await ctx.restCall('GET', credPath)).updatedAt !== before, {
    ms: 15 * 60_000,
    every: 3000,
    label: 'WAHA credential saved in n8n',
  });
  check('WAHA key entered by the operator in n8n (encrypted store)', true);

  // ---- 2. fixtures (isolated DB), then production pacing and quiet hours ----------------------
  const setup = scenarios.find((s) => s.name === 'setup-config-sync');
  const shared = {};
  await setup.run({ ...ctx, check: () => {}, log, sleep, until, shared });
  const { fx } = shared;
  const live = ctx.client();
  const res = await live.post('/auth/register', {
    fullName: 'Live WhatsApp Test',
    email: 'live-whatsapp@phase2.example.test',
    password: 'milestone b live test password',
  });
  if (res.status !== 201) throw new Error(`register live customer: HTTP ${res.status}`);
  const user = await User.findOne({ email: 'live-whatsapp@phase2.example.test' }).lean();
  // Isolated database only: the test number is confirmed and opted in directly.
  await User.updateOne(
    { _id: user._id },
    {
      $set: {
        phone: recipient,
        phoneVerifiedAt: new Date(),
        emailVerifiedAt: new Date(),
        'notificationPreferences.whatsappOptIn': true,
      },
    },
  );
  fx.customers.live = { api: live, email: user.email, id: String(user._id) };
  const control = await AutomationControl.findById('delivery').lean();
  await updateDeliveryControl(
    {
      channels: {
        whatsapp: {
          allowlist: [
            ...(control?.channels?.whatsapp?.allowlist ?? []).map(String),
            String(user._id),
          ],
        },
      },
      // The harness fixtures relax these for speed; the live run uses the production values.
      quietHours: { enabled: true, start: '21:00', end: '09:00' },
      pacing: { whatsapp: { minIntervalSeconds: 30, maxPerHour: 40, maxPerDay: 200 } },
    },
    { env: ctx.env, by: 'milestone-b-live' },
  );
  check(
    'live list = exactly one number; production pacing and quiet hours in force',
    ctx.env.N8N_LIVE_WHATSAPP_TEST_RECIPIENTS === recipient,
  );

  // ---- 3. one real WhatsApp message ----------------------------------------------------------
  const reservation = await fx.book('live');
  const event = await fx.latestEvent(reservation._id, 'reservation.created');
  const job = await until(
    async () => {
      const j = await NotificationJob.findOne({ event: event._id, channel: 'whatsapp' }).lean();
      return j && !['pending', 'processing', 'retry'].includes(j.status) ? j : null;
    },
    { ms: 240_000, every: 2000, label: 'live WhatsApp job finished' },
  );
  report.liveJob = jobView(job);
  check(
    'WAHA accepted the request (message id recorded; not proof of delivery)',
    job.status === 'delivered' && Boolean(job.providerMessageId),
    jobView(job),
  );
  check('recorded as LIVE', job.attempts.at(-1).environment === 'live');
  check(
    'exactly one provider call (WAHA is never retried)',
    (job.attempts ?? []).filter((a) => a.providerCalledAt).length === 1,
  );
  check(
    'simulator received no WhatsApp request (the real WAHA was used)',
    ctx.sim.requests.filter((r) => r.provider === 'waha').length === 0,
  );

  // ---- 4. unauthorised number: refused before any send ---------------------------------------
  const strangerRes = await fx.book('sana'); // allowlisted + opted in, but not on the live list
  const strangerEvent = await fx.latestEvent(strangerRes._id, 'reservation.created');
  const stranger = await until(
    async () => {
      const j = await NotificationJob.findOne({
        event: strangerEvent._id,
        channel: 'whatsapp',
      }).lean();
      return j && ['suppressed', 'deferred', 'failed', 'delivered', 'uncertain'].includes(j.status)
        ? j
        : null;
    },
    { ms: 240_000, every: 2000, label: 'unauthorised number job finished' },
  );
  report.unauthorisedJob = jobView(stranger);
  check(
    'allowlisted but unauthorised number refused, sendText never called',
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
  await ctx.trigger('whatsapp-dispatcher').catch(() => null);
  await sleep(10_000);
  const again = await NotificationJob.find({ event: event._id, channel: 'whatsapp' }).lean();
  check(
    're-push + sweeps: still one job and one provider call',
    again.length === 1 && (again[0].attempts ?? []).filter((a) => a.providerCalledAt).length === 1,
    { pushStatus: push, jobs: again.map(jobView) },
  );

  // ---- 6. SIMULATED ack for the real message id ----------------------------------------------
  const mid = job.providerMessageId;
  const ack = (n, name, id) =>
    ctx.postWebhook('waha-events', 'X-RentFlow-Webhook-Token', ctx.secrets.wahaWebhook, {
      id,
      event: 'message.ack',
      session,
      timestamp: Date.now(),
      payload: { id: mid, fromMe: true, ack: n, ackName: name },
    });
  await ack(1, 'SERVER', 'evt_live_sim_1');
  await ack(2, 'DEVICE', 'evt_live_sim_2');
  await ack(2, 'DEVICE', 'evt_live_sim_2'); // duplicate
  const after = await until(
    async () => {
      const j = await NotificationJob.findById(job._id).lean();
      return j.providerStatus?.state === 'delivered' ? j : null;
    },
    { ms: 30_000, label: 'simulated delivered ack applied' },
  );
  const receipts = await DeliveryReceipt.find({ providerMessageId: mid }).lean();
  check(
    'SIMULATED ack (WAHA format) → sent → delivered; duplicate ignored',
    Boolean(after.confirmedDeliveredAt) &&
      receipts.filter((r) => r.status === 'delivered').length === 1,
    { receipts: receipts.map((r) => r.status) },
  );

  // ---- 7. nothing else was sent; no key header value in n8n's execution data -----------------
  const liveSends = await NotificationJob.countDocuments({
    channel: 'whatsapp',
    'attempts.environment': 'live',
    'attempts.providerCalledAt': op({ $ne: null }),
  });
  check('exactly one live WhatsApp provider call in this run', liveSends === 1, liveSends);
  check('Express sender delivered nothing', (await CapturedMessage.countDocuments({})) === 0);
  const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
  let keyRows = 0;
  try {
    keyRows = db
      .prepare("SELECT COUNT(*) AS n FROM execution_data WHERE lower(data) LIKE '%x-api-key%:%'")
      .get().n;
  } finally {
    db.close();
  }
  check('no X-Api-Key header value in n8n execution data', keyRows === 0, { rows: keyRows });
  await mongoose.connection.db.command({ ping: 1 });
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
  const digits = recipient.replace(/\D/g, '');
  if (digits && text.includes(digits)) {
    console.error('Refusing to write a report containing the phone number.');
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
      '\nNow check WhatsApp on the test phone for the message "Request RF-… received"' +
      '\nfrom the paired account, and tell Claude what you see (sent / delivered / nothing).',
  );
  process.exit(report.fatal ? 1 : 0);
}
