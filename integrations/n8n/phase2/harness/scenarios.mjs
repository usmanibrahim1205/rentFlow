/**
 * Phase 2 runtime scenarios. Each one acts through real interfaces (RentFlow API calls, the
 * RentFlow → n8n webhook push, n8n schedule/test triggers, provider webhooks to n8n) and then
 * inspects RentFlow's database, the simulator log and n8n's execution log.
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import mongoose from 'mongoose';
import {
  BusinessEvent,
  CapturedMessage,
  NotificationJob,
} from '../../../../backend/src/modules/automation/automation.models.js';
import {
  getDeliveryControl,
  setEventRouting,
  transferDeliveryOwner,
  updateDeliveryControl,
} from '../../../../backend/src/modules/automation/control.js';
import {
  AutomationControl,
  AutomationHealth,
  DeliveryReceipt,
  DeliverySuppression,
  IntegrationNonce,
  WorkflowError,
} from '../../../../backend/src/modules/automation/n8n.models.js';
import { Reservation } from '../../../../backend/src/modules/reservations/reservation.model.js';
import { User } from '../../../../backend/src/modules/users/user.model.js';
import { BriefingDelivery } from '../../../../backend/src/modules/businessAi/intelligence/models.js';
import { karachiToday } from '../../../../backend/src/modules/businessAi/periods.js';
import { endChallenges } from '../../../../backend/src/modules/accountSecurity/challenges.js';
import { openPayload } from '../../../../backend/src/modules/accountSecurity/secrets.js';
import { op } from '../../../../backend/src/utils/query.js';
import { createUser } from '../../../../backend/src/modules/users/users.service.js';
import { WF } from '../ids.mjs';
import { N8N_PORT, sleep, until } from './environment.mjs';
import {
  WhatsappContact,
  WhatsappInbound,
} from '../../../../backend/src/modules/whatsapp/whatsapp.models.js';

const HOUR = 3600_000;
const MINUTE = 60_000;
const must = async (pending, status) => {
  const res = await pending;
  if (res.status !== status)
    throw new Error(`HTTP ${res.status}: ${JSON.stringify(res.body).slice(0, 300)}`);
  return res;
};
const oid = (v) => new mongoose.Types.ObjectId(String(v));
// Same digest as the simulator's (sha256, first 16 hex characters).
const createHashHex = (v) => createHash('sha256').update(String(v)).digest('hex').slice(0, 16);
const pktMinute = (offset = 0) => {
  const d = new Date(Date.now() + offset * MINUTE);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Karachi',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (t) => parts.find((p) => p.type === t).value;
  return `${get('hour')}:${get('minute')}`;
};
const counts = (sim) => ({ email: sim.accepted.email, whatsapp: sim.accepted.whatsapp });
const simReset = (sim) => fetch(`${sim.url}/__reset`, { method: 'POST' });
const simScript = (sim, channel, behaviours, retryAfterSeconds) =>
  fetch(`${sim.url}/__script`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ channel, behaviours, retryAfterSeconds }),
  });
const simSession = (sim, status) =>
  fetch(`${sim.url}/__session`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ status }),
  });
const jobsFor = (eventId) => NotificationJob.find({ event: oid(eventId) }).lean();
const jobView = (j) => ({
  channel: j.channel,
  status: j.status,
  owner: j.owner,
  origin: j.origin,
  provider: j.provider ?? null,
  templateVersion: j.templateVersion ?? null,
  attempts: j.attemptCount,
  providerCalls: (j.attempts ?? []).filter((a) => a.providerCalledAt).length,
  providerMessageId: j.providerMessageId ? 'present' : null,
  lastError: j.lastError?.code ?? null,
  suppressedReason: j.suppressedReason ?? null,
  providerStatus: j.providerStatus?.state ?? null,
});
// Batch F: every WhatsApp send also takes the shared transport gate (replies + notifications), so
// a scenario that resets the proactive slot must reset that gate too, or the previous scenario's
// conservative reservation (send window + gap) defers its first job with PACING.
const TRANSPORT_FREE = {
  'pacing.whatsapp.transportNextAllowedAt': null,
  'pacing.whatsapp.transportHolder': null,
};
const fastWhatsapp = () =>
  AutomationControl.updateOne(
    { _id: 'delivery' },
    {
      $set: {
        'pacing.whatsapp.minIntervalSeconds': 1,
        'pacing.whatsapp.nextAllowedAt': null,
        ...TRANSPORT_FREE,
      },
    },
  );

// ---- Batch F: Flo on WhatsApp helpers --------------------------------------------------------
const simHash = (value) =>
  createHash('sha256')
    .update(String(value ?? ''))
    .digest('hex')
    .slice(0, 16);
let floCounter = 0;
const floRun = String(Date.now()).slice(-5);
const floPhone = (i) => `+92311${floRun}${String(i).padStart(3, '0')}`;
const chatIdOf = (phone) => `${phone.slice(1)}@c.us`;
/** A WAHA `message` webhook body (raw bytes, exactly what WAHA signs). */
const floEvent = ({ phone, text }) =>
  Buffer.from(
    JSON.stringify({
      id: `evt_${randomBytes(8).toString('hex')}`,
      timestamp: Date.now(),
      event: 'message',
      session: 'default',
      me: { id: '923339999999@c.us' },
      payload: {
        id: `false_${chatIdOf(phone)}_${(++floCounter).toString(16).toUpperCase()}${randomBytes(6).toString('hex').toUpperCase()}`,
        timestamp: Math.floor(Date.now() / 1000),
        from: chatIdOf(phone),
        fromMe: false,
        to: '923339999999@c.us',
        body: text,
        hasMedia: false,
      },
    }),
  );
/** Posts to F1 as WAHA does: header token + HMAC-SHA512 of the raw body. */
const postFlo = async (ctx, raw, { token, hmac } = {}) => {
  const res = await fetch(`http://127.0.0.1:${N8N_PORT}/webhook/waha-messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'X-RentFlow-Webhook-Token': token ?? ctx.secrets.wahaInboundWebhook,
      'x-webhook-hmac':
        hmac ?? createHmac('sha512', ctx.secrets.wahaHmac).update(raw).digest('hex'),
      'x-webhook-hmac-algorithm': 'sha512',
    },
    body: raw,
  });
  await res.text().catch(() => null);
  return res.status;
};
const resetWhatsappGates = () =>
  AutomationControl.updateOne(
    { _id: 'delivery' },
    {
      $set: {
        'pacing.whatsapp.nextAllowedAt': null,
        'pacing.whatsapp.slotHolder': null,
        'pacing.whatsapp.transportNextAllowedAt': null,
        'pacing.whatsapp.transportHolder': null,
      },
    },
  );
// ---- shared fixtures ----------------------------------------------------------------------------
async function fixtures(ctx) {
  const { client, env } = ctx;
  await createUser(
    {
      email: 'staff@phase2.example.test',
      fullName: 'Shop Staff',
      password: 'phase2 staff password',
    },
    'vendor',
  );
  const vendor = client();
  await must(
    vendor.post('/auth/login', {
      email: 'staff@phase2.example.test',
      password: 'phase2 staff password',
      portal: 'vendor',
    }),
    200,
  );
  const customers = {};
  // W13 is unpublished while fixture accounts register (their verification e-mails are
  // cancelled below and must not race to the simulator).
  // (Only when published: the live-provider scripts publish a subset of the workflows.)
  const w13Active = Boolean((await ctx.restCall('GET', `/workflows/${WF.W13}`)).active);
  if (w13Active) await ctx.restCall('POST', `/workflows/${WF.W13}/deactivate`);
  const register = async (key, fullName, { phone, whatsapp = true } = {}) => {
    const api = client();
    const email = `${key}@phase2.example.test`;
    await must(
      api.post('/auth/register', { fullName, email, password: 'phase2 customer password' }),
      201,
    );
    if (phone) {
      await must(
        api.put('/users/me/preferences', {
          phone,
          notificationPreferences: { whatsappOptIn: whatsapp },
        }),
        200,
      );
    }
    customers[key] = { api, email, id: String((await User.findOne({ email }).lean())._id) };
  };
  await register('bilal', 'Bilal Ahmed', { phone: '+923001234567' });
  await register('sana', 'Sana Iqbal', { phone: '+923009876543' });
  await register('noconsent', 'Omar Khan', { phone: '+923005555555', whatsapp: false });
  await register('stranger', 'Not Allowlisted'); // never added to the allowlists
  await register('bounce', 'Hina Bounce', { phone: '+923004444444' });
  await register('mailonly', 'Zara Mail'); // email only: keeps WhatsApp out of e-mail tests
  await register('complain', 'Rabia Complaint');
  // Milestone A: registration queues an e-mail verification. Fixture accounts are confirmed
  // directly so the business scenarios keep measuring business messages only; the
  // `security-delivery` scenario exercises verification through n8n (W13).
  const fixtureIds = Object.values(customers).map((c) => oid(c.id));
  await endChallenges(
    { user: op({ $in: fixtureIds }), purpose: 'email_verification' },
    'cancelled',
    'HARNESS_FIXTURE',
  );
  await User.updateMany(
    { _id: op({ $in: fixtureIds }) },
    { $set: { emailVerifiedAt: new Date() } },
  );
  await User.updateMany(
    { _id: op({ $in: fixtureIds }), phone: op({ $ne: null }) },
    { $set: { phoneVerifiedAt: new Date() } },
  );
  if (w13Active) {
    const w13 = await ctx.restCall('GET', `/workflows/${WF.W13}`);
    await ctx.restCall('POST', `/workflows/${WF.W13}/activate`, { versionId: w13.versionId });
  }
  const allow = ['bilal', 'sana', 'noconsent', 'bounce', 'mailonly', 'complain'].map(
    (k) => customers[k].id,
  );
  await transferDeliveryOwner('n8n', { env, by: 'phase2-harness' });
  await setEventRouting('n8n', { env, by: 'phase2-harness' });
  await updateDeliveryControl(
    {
      channels: { email: { allowlist: allow }, whatsapp: { allowlist: allow } },
      quietHours: { enabled: false },
      recipientLimits: { email: { perDay: 100 }, whatsapp: { perDay: 50 } },
      pacing: { whatsapp: { maxPerHour: 200, maxPerDay: 1000 } },
    },
    { env, by: 'phase2-harness' },
  );
  await fastWhatsapp();
  const category = (await must(vendor.post('/vendor/categories', { name: 'Lighting' }), 201)).body
    .category;
  let n = 0;
  const equipment = async () => {
    n += 1;
    const eq = (
      await must(
        vendor.post('/vendor/equipment', {
          name: `LED panel ${n}`,
          category: category.id,
          pricing: { dailyRate: 3000, hourlyRate: 500, securityDeposit: 5000 },
        }),
        201,
      )
    ).body.equipment;
    await must(vendor.post(`/vendor/equipment/${eq.id}/units`, { assetCode: `LED-P2-${n}` }), 201);
    return eq;
  };
  const book = async (
    customerKey,
    { startAt = Date.now() + 72 * HOUR + n * 7 * HOUR, hours = 6 } = {},
  ) => {
    const eq = await equipment();
    const body = {
      startAt: new Date(startAt).toISOString(),
      endAt: new Date(startAt + hours * HOUR).toISOString(),
      items: [{ equipment: eq.slug, quantity: 1 }],
      packages: [],
    };
    const api = customers[customerKey].api;
    const quote = await must(api.post('/catalog/quotes', body), 200);
    const res = await must(
      api.post(
        '/customer/reservations',
        { ...body, quoteVersion: quote.body.quote.quoteVersion },
        { 'Idempotency-Key': `p2-${randomBytes(8).toString('hex')}` },
      ),
      201,
    );
    return Reservation.findOne({ reference: res.body.reservation.reference }).lean();
  };
  const latestEvent = async (reservationId, type) => {
    const ev = await until(
      () => BusinessEvent.findOne({ reservation: oid(reservationId), type }).lean(),
      { label: `${type} event` },
    );
    return ev;
  };
  return { vendor, customers, book, latestEvent, equipment };
}

const dispatched = (eventId) =>
  until(
    async () => {
      const ev = await BusinessEvent.findById(eventId).lean();
      return ev?.handoff?.state === 'dispatched' ? ev : null;
    },
    { ms: 60_000, label: `event ${eventId} dispatched` },
  );

const wahaSends = (ctx) => ctx.sim.requests.filter((x) => x.provider === 'waha').length;
const jobOf = async (eventId, channel, states) => {
  try {
    return await until(
      async () =>
        (await jobsFor(eventId)).find(
          (j) => j.channel === channel && (!states || states.includes(j.status)),
        ),
      {
        ms: 90_000,
        label: `${channel} job ${states ?? ''}`,
      },
    );
  } catch (error) {
    // Say WHY the job never got there (status, deferral reason, last error), so a timeout is
    // diagnosable instead of a bare "timed out".
    const jobs = (await jobsFor(eventId)).map((j) => ({
      channel: j.channel,
      status: j.status,
      deferral: j.deferral?.reason ?? null,
      until: j.deferral?.until ?? null,
      nextAttemptAt: j.nextAttemptAt ?? null,
      lastError: j.lastError?.code ?? null,
    }));
    error.message += ` — jobs of event ${eventId}: ${JSON.stringify(jobs)}`;
    throw error;
  }
};
/**
 * Batch F closure: triggers the W2 event sweep (e-mail backlog) until no job of these events is
 * still waiting on the channel. At most `max` runs; returns how many were needed.
 */
async function sweepUntilSettled(ctx, eventIds, channel, max = 6) {
  for (let run = 1; run <= max; run += 1) {
    await ctx.trigger('event-sweep');
    const waiting = await NotificationJob.countDocuments({
      event: op({ $in: eventIds.map((id) => oid(id)) }),
      channel,
      status: op({ $in: ['pending', 'retry', 'deferred', 'processing'] }),
    });
    if (waiting === 0) return run;
    await sleep(1000);
  }
  return max;
}
/** Sends every due WhatsApp message (W4 test runs) so a scenario starts from an empty queue. */
async function drainWhatsapp(ctx) {
  await until(
    async () => {
      const open = {
        channel: 'whatsapp',
        owner: 'n8n',
        status: op({ $in: ['pending', 'retry', 'deferred', 'processing'] }),
      };
      if ((await NotificationJob.countDocuments(open)) === 0) return true;
      await NotificationJob.updateMany(
        { ...open, status: op({ $in: ['pending', 'retry', 'deferred'] }) },
        { $set: { nextAttemptAt: new Date() } },
      );
      await ctx.trigger('whatsapp-dispatcher');
      return null;
    },
    { ms: 120_000, every: 1500, label: 'WhatsApp queue drained' },
  );
}

/** 30 s WhatsApp interval with a fresh pacing slot (Phase 2B scenarios). */
async function pacing30(ctx) {
  await updateDeliveryControl(
    { pacing: { whatsapp: { minIntervalSeconds: 30 } } },
    { env: ctx.env, by: 'phase2-harness' },
  );
  await AutomationControl.updateOne(
    { _id: 'delivery' },
    {
      $set: {
        'pacing.whatsapp.nextAllowedAt': null,
        'pacing.whatsapp.slotHolder': null,
        ...TRANSPORT_FREE,
      },
    },
  );
}

const secondsBetween = (list) =>
  list.slice(1).map((x, i) => Math.round((new Date(x) - new Date(list[i])) / 1) / 1000);

/**
 * WhatsApp send timeline for these events: claim (RentFlow), checkpoint (RentFlow), send
 * attempt (n8n's timestamp immediately before the WAHA request, reported with the result) and
 * the provider-side arrival (simulator receipt time). Application-side and provider-side times
 * are reported separately.
 */
async function sendTimeline(ctx, eventIds, sendsBefore) {
  const sends = ctx.sim.requests.filter((x) => x.provider === 'waha').slice(sendsBefore);
  const jobs = await NotificationJob.find({
    event: op({ $in: eventIds.map((id) => oid(id)) }),
    channel: 'whatsapp',
  }).lean();
  const timeline = jobs
    .flatMap((j) =>
      (j.attempts ?? [])
        .filter((x) => x.sendAttemptAt)
        .map((x) => ({
          event: String(j.event),
          claimedAt: x.startedAt,
          checkpointAt: x.providerCalledAt,
          sendAttemptAt: x.sendAttemptAt,
        })),
    )
    .sort((x, y) => new Date(x.sendAttemptAt) - new Date(y.sendAttemptAt));
  const arrivals = sends.map((x) => x.at).sort();
  timeline.forEach((x, i) => {
    x.providerArrivalAt = arrivals[i] ?? null;
  });
  return {
    sends,
    timeline,
    gaps: {
      sendAttempt: secondsBetween(timeline.map((x) => x.sendAttemptAt)),
      providerArrival: secondsBetween(arrivals),
      checkpoint: secondsBetween(timeline.map((x) => x.checkpointAt)),
      claim: secondsBetween(timeline.map((x) => x.claimedAt)),
    },
    latencyMs: timeline.map((x) =>
      x.providerArrivalAt ? new Date(x.providerArrivalAt) - new Date(x.sendAttemptAt) : null,
    ),
    jobs: jobs.map((j) => ({
      event: String(j.event),
      status: j.status,
      attempts: j.attemptCount,
      providerCalls: (j.attempts ?? []).filter((x) => x.providerCalledAt).length,
      lastError: j.lastError?.code ?? null,
    })),
  };
}

/** A compact HS256 JWT (for pushes with deliberate defects RentFlow would never sign). */
function hs256(claims, secret) {
  const part = (x) => Buffer.from(JSON.stringify(x)).toString('base64url');
  const unsigned = `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}`;
  return `${unsigned}.${createHmac('sha256', secret).update(unsigned).digest('base64url')}`;
}

// ---- scenarios ----------------------------------------------------------------------------------
export const scenarios = [
  {
    name: 'setup-config-sync',
    title: 'W0 config sync: data tables created/filled from the repository; repeat-safe',
    verifies: ['Routing and template data tables', 'Repeat-safe initialisation'],
    async run(ctx) {
      const first = await ctx.trigger('config-sync');
      ctx.check(
        'W0 run 1 succeeded',
        first.status === 200 && first.body?.[0]?.synced === true,
        first,
      );
      const second = await ctx.trigger('config-sync');
      ctx.check(
        'W0 run 2 (repeat) succeeded',
        second.status === 200 && second.body?.[0]?.synced === true,
        second,
      );
      ctx.shared.fx = await fixtures(ctx);
      const control = await getDeliveryControl(ctx.env);
      ctx.check(
        'isolated DB: owner n8n, routing n8n',
        control.deliveryOwner === 'n8n' && control.eventRouting === 'n8n',
      );
      return { first: first.body, second: second.body };
    },
  },
  {
    name: 'daily-briefing',
    title: 'W3 schedules one Karachi-day briefing; W4 sends through the WhatsApp simulator',
    verifies: ['W0 template sync', 'Repeat-safe scheduling', 'Provider acceptance history'],
    async run(ctx) {
      const { vendor } = ctx.shared.fx;
      const path = '/vendor/business-ai/briefing/delivery';
      const { settings, recipients } = (await must(vendor.get(path), 200)).body;
      const staff = recipients.find((recipient) => recipient.name === 'Shop Staff');
      const phone = floPhone(901);
      const today = karachiToday();
      const query = { template: 'vendor_daily_briefing' };
      const trigger = () => ctx.trigger('reminder-scheduler');
      await trigger();
      ctx.check('disabled briefing creates no job', (await NotificationJob.countDocuments(query)) === 0);

      const settingsBody = {
        version: settings.version,
        enabled: true,
        recipientId: staff.id,
        time: '00:00',
      };
      const unverified = await vendor.put(path, settingsBody);
      ctx.check('recipient is rejected before WhatsApp verification', unverified.status === 422);
      await User.updateOne(
        { _id: staff.id },
        { $set: { phone, phoneVerifiedAt: new Date(), 'notificationPreferences.whatsappOptIn': true } },
      );
      const { channels } = await getDeliveryControl(ctx.env);
      const allowlist = channels.whatsapp.allowlist.map(String);
      const setAllowlist = (ids) =>
        updateDeliveryControl(
          { channels: { whatsapp: { allowlist: ids } } },
          { env: ctx.env, by: 'phase2-harness' },
        );
      const enabled = (await must(vendor.put(path, settingsBody), 200)).body.settings;
      try {
        await setAllowlist([...allowlist, staff.id]);
        await Promise.all([trigger(), trigger()]);
        const job = await until(() => NotificationJob.findOne(query).lean(), {
          label: 'queued daily briefing',
        });
        const row = await BriefingDelivery.findOne({ day: today }).lean();
        ctx.check('one Karachi-day audit row references the n8n job',
          String(row?.job) === String(job._id) && job.owner === 'n8n' &&
          job.origin === 'dispatch' && job.vars.day === today);
        await ctx.trigger('whatsapp-dispatcher');
        const accepted = await until(async () => {
          const current = await NotificationJob.findById(job._id).lean();
          return current?.providerStatus?.state === 'accepted' ? current : null;
        }, { label: 'simulated WAHA acceptance' });
        ctx.check('W4 used the checkpoint and the one WhatsApp sender',
          accepted.provider === 'waha' && jobView(accepted).providerCalls === 1, jobView(accepted));
        const { history } = (await must(vendor.get(path), 200)).body;
        ctx.check('history reports acceptance before a delivery receipt',
          history[0]?.status === 'accepted' && !history[0]?.deliveredAt, history[0]);
        await trigger();
        ctx.check('repeat W3 does not enqueue another message',
          (await NotificationJob.countDocuments(query)) === 1);
      } finally {
        await must(vendor.put(path, { version: enabled.version, enabled: false, recipientId: null }), 200);
        await setAllowlist(allowlist);
      }
    },
  },
  {
    name: 'signing',
    title: 'Secure v2 signing through native n8n nodes; replay, scope and credential checks',
    verifies: [
      'Secure v2 request signing',
      'Replayed requests rejected',
      'Invalid or insufficiently scoped credentials',
    ],
    async run(ctx) {
      const res = await ctx.trigger('auth-probe');
      const r = Array.isArray(res.body) ? res.body[0] : res.body;
      ctx.check('valid signed request accepted (200)', r?.valid?.status === 200, r?.valid);
      ctx.check(
        'identical replay refused (401 REQUEST_REPLAYED)',
        r?.replay?.status === 401 && r.replay.code === 'REQUEST_REPLAYED',
        r?.replay,
      );
      ctx.check(
        'receipts credential on ops endpoint refused (403 SCOPE_FORBIDDEN)',
        r?.receiptsScope?.status === 403 && r.receiptsScope.code === 'SCOPE_FORBIDDEN',
        r?.receiptsScope,
      );
      ctx.check('unknown token refused (401)', r?.unknownToken?.status === 401, r?.unknownToken);
      ctx.check(
        'signature bound to path (401 SIGNATURE_INVALID)',
        r?.wrongPath?.status === 401 && r.wrongPath.code === 'SIGNATURE_INVALID',
        r?.wrongPath,
      );
      return r;
    },
  },
  {
    name: 'webhook-intake',
    title: 'Event → RentFlow webhook push → W1 → S2 route → dispatch → S3/S4 email; W4/S5 WhatsApp',
    verifies: [
      'Event-driven webhook intake',
      'Routing and template selection',
      'Repeat-safe dispatch',
    ],
    async run(ctx) {
      const { fx } = ctx.shared;
      await simReset(ctx.sim);
      const res = await fx.book('bilal');
      const ev = await fx.latestEvent(res._id, 'reservation.created');
      ctx.shared.intakeEvent = ev._id;
      await dispatched(ev._id);
      const email = await until(
        async () =>
          (await jobsFor(ev._id)).find((j) => j.channel === 'email' && j.status === 'delivered'),
        { ms: 60_000, label: 'email delivered' },
      );
      ctx.check(
        'email delivered via Brevo simulator with message id',
        email.provider === 'brevo' && Boolean(email.providerMessageId),
        jobView(email),
      );
      ctx.check(
        'template version recorded',
        email.templateVersion === '1' && email.templateId === 'reservation_received',
        { templateVersion: email.templateVersion, templateId: email.templateId },
      );
      const brevoReq = ctx.sim.requests.find((r) => r.provider === 'brevo' && r.accepted);
      ctx.check(
        'Brevo request carried api-key and idempotency key in body headers',
        brevoReq?.apiKeyPresent && /^[0-9a-f-]{36}$/.test(brevoReq?.idempotencyKey ?? ''),
        brevoReq,
      );
      const trig = await ctx.trigger('whatsapp-dispatcher');
      ctx.check('W4 test run returned', trig.status === 200, trig.status);
      const wa = await until(
        async () =>
          (await jobsFor(ev._id)).find((j) => j.channel === 'whatsapp' && j.status === 'delivered'),
        { ms: 60_000, label: 'whatsapp delivered' },
      );
      ctx.check(
        'WhatsApp delivered via WAHA simulator',
        wa.provider === 'waha' && Boolean(wa.providerMessageId),
        jobView(wa),
      );
      ctx.check(
        'exactly one provider acceptance per channel',
        ctx.sim.accepted.email === 1 && ctx.sim.accepted.whatsapp === 1,
        counts(ctx.sim),
      );
      const event = await BusinessEvent.findById(ev._id).lean();
      ctx.check(
        'event dispatched by n8n routing with the n8n-chosen template',
        event.handoff.state === 'dispatched' &&
          event.handoff.result.template === 'reservation_received',
        event.handoff.result,
      );
      return {
        jobs: (await jobsFor(ev._id)).map(jobView),
        event: {
          state: event.handoff.state,
          notify: event.handoff.notify?.notifiedAt ? 'pushed' : 'not pushed',
        },
      };
    },
  },
  {
    name: 'missed-webhook-fallback',
    title:
      'Lost webhook push → the scheduled W2 sweep (schedule trigger, every 2 min) dispatches the event',
    verifies: ['Scheduled fallback after a missed webhook'],
    async run(ctx) {
      const { fx } = ctx.shared;
      ctx.cycle.push = false; // RentFlow's push "fails" (as if n8n were unreachable)
      try {
        const execBefore = ctx.executions().length;
        const r = await fx.book('mailonly');
        const ev = await fx.latestEvent(r._id, 'reservation.created');
        const ready = await until(
          async () => {
            const e = await BusinessEvent.findById(ev._id).lean();
            return e?.handoff?.state === 'ready' && e.handoff.notify?.attempts >= 1 ? e : null;
          },
          { label: 'event ready, push failed' },
        );
        ctx.check(
          'push failed; the event waits in state ready (not discarded)',
          ready.handoff.notify.notifiedAt === null,
          ready.handoff.notify,
        );
        const started = Date.now();
        const done = await until(
          async () => {
            const e = await BusinessEvent.findById(ev._id).lean();
            return e.handoff.state === 'dispatched' ? e : null;
          },
          { ms: 200_000, every: 2000, label: 'scheduled sweep dispatch' },
        );
        const email = await jobOf(ev._id, 'email', ['delivered']);
        const sweeps = ctx
          .executions()
          .slice(execBefore)
          .filter((x) => x.workflowId === WF.W2 && x.mode === 'trigger');
        ctx.check(
          'dispatched by a schedule-mode W2 execution',
          sweeps.length > 0,
          sweeps.map((x) => ({ id: x.id, mode: x.mode, status: x.status })),
        );
        ctx.check(
          'the e-mail was delivered exactly once',
          email.status === 'delivered' &&
            (await jobsFor(ev._id)).filter((j) => j.channel === 'email').length === 1,
          jobView(email),
        );
        return {
          waitedSeconds: Math.round((Date.now() - started) / 1000),
          notify: ready.handoff.notify,
          claimedBy: done.handoff.claimedBy,
          w2ScheduleExecutions: sweeps.length,
        };
      } finally {
        ctx.cycle.push = true;
      }
    },
  },
  {
    name: 'concurrent-intake',
    title:
      'Same event pushed three times while two sweeps run concurrently → one dispatch, one message',
    verifies: ['Concurrent webhook and sweep processing', 'Repeat-safe dispatch'],
    async run(ctx) {
      const { fx } = ctx.shared;
      ctx.cycle.push = false;
      let ev;
      try {
        const r = await fx.book('mailonly');
        ev = await fx.latestEvent(r._id, 'reservation.created');
        await until(
          async () =>
            (await BusinessEvent.findById(ev._id).lean())?.handoff?.state === 'ready' ? true : null,
          { label: 'ready' },
        );
      } finally {
        ctx.cycle.push = true;
      }
      const before = ctx.sim.accepted.email;
      const body = { eventId: String(ev._id), type: ev.type };
      // Each push is signed afresh, as RentFlow's re-push loop does (new jti every time).
      const push = () => ctx.postPush(body, ctx.signPush(body));
      const answers = await Promise.all([
        push(),
        push(),
        push(),
        ctx.trigger('event-sweep').then((x) => x.status),
        ctx.trigger('event-sweep').then((x) => x.status),
      ]);
      await dispatched(ev._id);
      await jobOf(ev._id, 'email', ['delivered']);
      await sleep(10_000); // let every competing execution finish
      const jobs = await jobsFor(ev._id);
      const event = await BusinessEvent.findById(ev._id).lean();
      ctx.check(
        'all pushes accepted by W1 (202)',
        answers.slice(0, 3).every((s) => s === 202),
        answers,
      );
      ctx.check(
        'exactly one e-mail job (unique job key)',
        jobs.filter((j) => j.channel === 'email').length === 1,
        jobs.map(jobView),
      );
      ctx.check('exactly one provider acceptance', ctx.sim.accepted.email - before === 1, {
        delta: ctx.sim.accepted.email - before,
      });
      ctx.check('event dispatched once', event.handoff.state === 'dispatched', {
        claimCount: event.handoff.claimCount,
      });
      return {
        webhookAndSweepStatuses: answers,
        claimCount: event.handoff.claimCount,
        jobs: jobs.map(jobView),
      };
    },
  },
  {
    name: 'signed-push-security',
    title:
      'Signed event pushes (Phase 2B): valid push accepted once; unsigned, wrong-key, expired, tampered, alg-none, overlong, body-tampered and replayed pushes rejected; a rejected push is recovered by the sweep',
    verifies: [
      'Signed event pushes',
      'Expired signatures rejected',
      'Replayed signatures rejected',
      'Tampered payloads rejected',
      'Missed-webhook recovery',
    ],
    async run(ctx) {
      const { fx } = ctx.shared;
      const out = {};
      ctx.cycle.push = false; // only the pushes below reach n8n for these events
      try {
        const r = await fx.book('mailonly');
        const ev = await fx.latestEvent(r._id, 'reservation.created');
        await until(
          async () =>
            (await BusinessEvent.findById(ev._id).lean())?.handoff?.state === 'ready' ? true : null,
          { label: 'ready' },
        );
        const body = { eventId: String(ev._id), type: ev.type };
        const valid = ctx.signPush(body);
        const claims = JSON.parse(Buffer.from(valid.split('.')[1], 'base64url').toString());
        const [h, , sig] = valid.split('.');
        const otherPayload = Buffer.from(
          JSON.stringify({ ...claims, evt: 'b'.repeat(24), sub: 'b'.repeat(24) }),
        ).toString('base64url');
        const noneToken = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.`;
        const iat = Math.floor(Date.now() / 1000);
        const attempts = {
          unsigned: await ctx.postPush(body, null),
          wrongKey: await ctx.postPush(
            body,
            ctx.signPush(body, { secret: randomBytes(32).toString('base64url') }),
          ),
          expired: await ctx.postPush(
            body,
            ctx.signPush(body, { now: new Date(Date.now() - 2 * MINUTE) }),
          ),
          tamperedClaims: await ctx.postPush(body, `${h}.${otherPayload}.${sig}`),
          algNone: await ctx.postPush(body, noneToken),
          overlongLifetime: await ctx.postPush(
            body,
            hs256(
              { ...claims, jti: randomBytes(16).toString('hex'), iat, exp: iat + 90 }, // > 60 s: refused
              ctx.secrets.eventWebhook,
            ),
          ),
          tamperedBody: await ctx.postPush({ ...body, eventId: 'c'.repeat(24) }, valid),
          extraBodyField: await ctx.postPush({ ...body, note: 'x' }, valid),
        };
        out.rejected = attempts;
        ctx.check(
          'rejected natively by the Webhook node (no execution): unsigned 401; wrong key, expired, tampered claims, alg none 403',
          attempts.unsigned === 401 &&
            [attempts.wrongKey, attempts.expired, attempts.tamperedClaims, attempts.algNone].every(
              (s) => s === 403,
            ),
          attempts,
        );
        ctx.check(
          'rejected by W1 claim checks (401): lifetime > 60 s, body ≠ signed claims, extra body field',
          [attempts.overlongLifetime, attempts.tamperedBody, attempts.extraBodyField].every(
            (s) => s === 401,
          ),
          attempts,
        );
        await sleep(1500);
        const untouched = await BusinessEvent.findById(ev._id).lean();
        ctx.check(
          'no rejected push claimed the event (still ready, never claimed)',
          untouched.handoff.state === 'ready' && (untouched.handoff.claimCount ?? 0) === 0,
          { state: untouched.handoff.state, claimCount: untouched.handoff.claimCount ?? 0 },
        );

        // Valid push → claimed and dispatched; the identical request again → 409 replay.
        const errorsBefore = await WorkflowError.countDocuments();
        const ok = await ctx.postPush(body, valid);
        const replay = await ctx.postPush(body, valid); // at once: well inside the token's 60 s
        await dispatched(ev._id);
        await jobOf(ev._id, 'email', ['delivered']);
        await sleep(2000);
        const afterReplay = await BusinessEvent.findById(ev._id).lean();
        const jobs = await jobsFor(ev._id);
        ctx.check(
          'valid signed push accepted (202) → dispatched, one e-mail',
          ok === 202 && jobs.filter((j) => j.channel === 'email').length === 1,
          { status: ok, jobs: jobs.map(jobView) },
        );
        ctx.check(
          'identical push replayed → 409, no second claim',
          replay === 409 && afterReplay.handoff.claimCount === 1,
          { status: replay, claimCount: afterReplay.handoff.claimCount },
        );
        const reports = await WorkflowError.find().sort({ _id: 1 }).skip(errorsBefore).lean();
        ctx.check(
          'the replay is reported (W12 → RentFlow), without the token',
          reports.some((x) => /replayed/.test(x.message)) &&
            reports.every((x) => !x.message.includes(sig)),
          reports.map((x) => ({ workflow: x.workflow, message: x.message })),
        );
        out.valid = {
          status: ok,
          replayStatus: replay,
          claimCount: afterReplay.handoff.claimCount,
        };

        // A push that is rejected (here: expired) is not lost: the sweep dispatches the event.
        const r2 = await fx.book('mailonly');
        const ev2 = await fx.latestEvent(r2._id, 'reservation.created');
        await until(
          async () =>
            (await BusinessEvent.findById(ev2._id).lean())?.handoff?.state === 'ready'
              ? true
              : null,
          { label: 'ready (2)' },
        );
        const body2 = { eventId: String(ev2._id), type: ev2.type };
        const stale = await ctx.postPush(
          body2,
          ctx.signPush(body2, { now: new Date(Date.now() - 2 * MINUTE) }),
        );
        await ctx.trigger('event-sweep');
        await dispatched(ev2._id);
        const email2 = await jobOf(ev2._id, 'email', ['delivered']);
        ctx.check(
          'rejected (expired) push → event kept → W2 sweep dispatched it; one e-mail',
          stale === 403 &&
            email2.status === 'delivered' &&
            (await jobsFor(ev2._id)).filter((j) => j.channel === 'email').length === 1,
          { pushStatus: stale, email: jobView(email2) },
        );
        out.recovery = { pushStatus: stale, email: jobView(email2) };
        return out;
      } finally {
        ctx.cycle.push = true;
      }
    },
  },
  {
    name: 'policy-gates',
    title:
      'Consent, allowlist, channel switch-off and pause are decided by RentFlow and obeyed by n8n',
    verifies: ['Consent and suppression enforcement', 'Channel disable and pause behaviour'],
    async run(ctx) {
      const { fx } = ctx.shared;
      const out = {};
      const by = { env: ctx.env, by: 'phase2-harness' };
      await drainWhatsapp(ctx);
      const waBefore = ctx.sim.accepted.whatsapp;
      // 1. no WhatsApp consent
      const nc = await fx.book('noconsent');
      const ncEv = await fx.latestEvent(nc._id, 'reservation.created');
      await dispatched(ncEv._id);
      await jobOf(ncEv._id, 'email', ['delivered']);
      await ctx.trigger('whatsapp-dispatcher');
      await sleep(3000);
      const ncJobs = await jobsFor(ncEv._id);
      ctx.check(
        'no WhatsApp consent → no WhatsApp message',
        !ncJobs.some((j) => j.channel === 'whatsapp' && j.status === 'delivered') &&
          ctx.sim.accepted.whatsapp === waBefore,
        ncJobs.map(jobView),
      );
      out.noConsent = {
        jobs: ncJobs.map(jobView),
        skipped: (await BusinessEvent.findById(ncEv._id).lean()).handoff.result?.skipped ?? null,
      };
      // 2. not on the (test) allowlist
      const emailBefore = ctx.sim.accepted.email;
      const st = await fx.book('stranger');
      const stEv = await fx.latestEvent(st._id, 'reservation.created');
      await dispatched(stEv._id);
      await sleep(4000);
      const stJobs = await jobsFor(stEv._id);
      ctx.check(
        'recipient outside the allowlist → nothing sent',
        stJobs.every((j) => j.status !== 'delivered') && ctx.sim.accepted.email === emailBefore,
        stJobs.map(jobView),
      );
      out.notAllowlisted = {
        jobs: stJobs.map(jobView),
        skipped: (await BusinessEvent.findById(stEv._id).lean()).handoff.result?.skipped ?? null,
      };
      // 3. WhatsApp switched off
      await updateDeliveryControl({ channels: { whatsapp: { enabled: false } } }, by);
      try {
        const off = await fx.book('sana');
        const offEv = await fx.latestEvent(off._id, 'reservation.created');
        await dispatched(offEv._id);
        await jobOf(offEv._id, 'email', ['delivered']);
        await ctx.trigger('whatsapp-dispatcher');
        await sleep(3000);
        const offJobs = await jobsFor(offEv._id);
        const wa = offJobs.find((j) => j.channel === 'whatsapp');
        ctx.check(
          'WhatsApp switched off → suppressed or not planned, never sent',
          (!wa || wa.status === 'suppressed') && ctx.sim.accepted.whatsapp === waBefore,
          offJobs.map(jobView),
        );
        out.channelDisabled = offJobs.map(jobView);
      } finally {
        await updateDeliveryControl({ channels: { whatsapp: { enabled: true } } }, by);
      }
      // 4. e-mail paused → waits (not dropped), resumes when unpaused
      await updateDeliveryControl(
        { channels: { email: { paused: true, pausedReason: 'Phase 2 pause test' } } },
        by,
      );
      let pausedEv;
      try {
        const p = await fx.book('mailonly');
        pausedEv = await fx.latestEvent(p._id, 'reservation.created');
        await dispatched(pausedEv._id);
        await ctx.trigger('event-sweep');
        await sleep(3000);
        const waiting = (await jobsFor(pausedEv._id)).find((j) => j.channel === 'email');
        ctx.check(
          'paused e-mail waits (no provider call)',
          Boolean(waiting) &&
            ['pending', 'retry', 'deferred'].includes(waiting.status) &&
            jobView(waiting).providerCalls === 0,
          waiting && jobView(waiting),
        );
      } finally {
        await updateDeliveryControl(
          { channels: { email: { paused: false, pausedReason: null } } },
          by,
        );
      }
      await NotificationJob.updateMany(
        { event: pausedEv._id, status: op({ $in: ['pending', 'retry', 'deferred'] }) },
        { $set: { nextAttemptAt: new Date() } },
      );
      await ctx.trigger('event-sweep');
      const resumed = await jobOf(pausedEv._id, 'email', ['delivered']);
      ctx.check(
        'after unpausing, the same job is delivered',
        resumed.status === 'delivered',
        jobView(resumed),
      );
      out.pausedThenResumed = jobView(resumed);
      return out;
    },
  },
  {
    name: 'provider-health',
    title: 'WAHA session status (W9 webhook, W7 probe, S5 pre-send check) and Brevo account probe',
    verifies: ['Provider-health transitions'],
    async run(ctx) {
      const { fx } = ctx.shared;
      const out = {};
      await drainWhatsapp(ctx);
      const waha = () => AutomationHealth.findOne({ kind: 'provider', name: 'waha' }).lean();
      const due = (eventId) =>
        NotificationJob.updateMany(
          {
            event: eventId,
            channel: 'whatsapp',
            status: op({ $in: ['pending', 'deferred', 'retry'] }),
          },
          { $set: { nextAttemptAt: new Date() } },
        );
      // 1. W9: session.status webhook → RentFlow provider health
      await simSession(ctx.sim, 'SCAN_QR_CODE');
      const status = await ctx.postWebhook(
        'waha-events',
        'X-RentFlow-Webhook-Token',
        ctx.secrets.wahaWebhook,
        {
          event: 'session.status',
          session: 'default',
          payload: { status: 'SCAN_QR_CODE' },
          timestamp: Date.now(),
        },
      );
      const down = await until(
        async () => ((await waha())?.state === 'unavailable' ? waha() : null),
        { label: 'waha unavailable' },
      );
      ctx.check(
        'W9 session.status webhook recorded WAHA unavailable',
        down.state === 'unavailable',
        { status, state: down.state, detail: down.detail },
      );
      const sendsBefore = wahaSends(ctx);
      const r = await fx.book('bilal');
      const ev = await fx.latestEvent(r._id, 'reservation.created');
      await dispatched(ev._id);
      await ctx.trigger('whatsapp-dispatcher');
      await sleep(3000);
      const held = (await jobsFor(ev._id)).find((j) => j.channel === 'whatsapp');
      ctx.check(
        'while unavailable: WhatsApp waits, no send attempted',
        Boolean(held) && held.status !== 'delivered' && wahaSends(ctx) === sendsBefore,
        held && jobView(held),
      );
      // 2. W7 probe sees the session back → healthy → message goes out
      await simSession(ctx.sim, 'WORKING');
      await ctx.trigger('provider-health');
      const up = await until(async () => ((await waha())?.state === 'healthy' ? waha() : null), {
        label: 'waha healthy',
      });
      ctx.check('W7 probe recorded WAHA healthy again', up.state === 'healthy', {
        state: up.state,
        detail: up.detail,
      });
      await due(ev._id);
      await ctx.trigger('whatsapp-dispatcher');
      const sent = await jobOf(ev._id, 'whatsapp', ['delivered']);
      ctx.check(
        'after recovery the waiting message is delivered once',
        sent.status === 'delivered' && wahaSends(ctx) === sendsBefore + 1,
        jobView(sent),
      );
      out.wahaTransitions = { webhookStatus: status, down: down.detail, up: up.detail };
      // 3. S5's own pre-send session check (RentFlow still believes WAHA is healthy)
      await simSession(ctx.sim, 'STOPPED');
      const r2 = await fx.book('sana');
      const ev2 = await fx.latestEvent(r2._id, 'reservation.created');
      await dispatched(ev2._id);
      const before2 = wahaSends(ctx);
      await ctx.trigger('whatsapp-dispatcher');
      const decided = await until(
        async () =>
          (await jobsFor(ev2._id)).find(
            (j) => j.channel === 'whatsapp' && !['pending', 'processing'].includes(j.status),
          ),
        { ms: 20_000, label: 'S5 decision' },
      ).catch(() => null);
      const j2 = decided ?? (await jobsFor(ev2._id)).find((j) => j.channel === 'whatsapp');
      ctx.check(
        'S5 session check (STOPPED) → not sent, waits',
        Boolean(j2) && j2.status !== 'delivered' && wahaSends(ctx) === before2,
        j2 && jobView(j2),
      );
      await simSession(ctx.sim, 'WORKING');
      await ctx.trigger('provider-health');
      await until(async () => ((await waha())?.state === 'healthy' ? true : null), {
        label: 'waha healthy (2)',
      });
      await due(ev2._id);
      await ctx.trigger('whatsapp-dispatcher');
      const sent2 = await jobOf(ev2._id, 'whatsapp', ['delivered']);
      ctx.check(
        'deferred message delivered after the session recovered',
        sent2.status === 'delivered',
        jobView(sent2),
      );
      out.preSendCheck = { waited: jobView(j2), delivered: jobView(sent2) };
      // 4. Brevo account probe (W7)
      const brevoAccount = (s) =>
        fetch(`${ctx.sim.url}/__brevo-account`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ status: s }),
        });
      const brevo = () => AutomationHealth.findOne({ kind: 'provider', name: 'brevo' }).lean();
      await brevoAccount('auth401');
      await ctx.trigger('provider-health');
      const bad = await until(
        async () => ((await brevo())?.state === 'unavailable' ? brevo() : null),
        { label: 'brevo unavailable' },
      );
      await brevoAccount('ok');
      await ctx.trigger('provider-health');
      const good = await until(
        async () => ((await brevo())?.state === 'healthy' ? brevo() : null),
        { label: 'brevo healthy' },
      );
      ctx.check(
        'W7 Brevo probe: auth failure → unavailable → healthy',
        bad.state === 'unavailable' && good.state === 'healthy',
        { bad: bad.detail, good: good.detail },
      );
      out.brevo = { bad: bad.detail, good: good.detail };
      return out;
    },
  },
  {
    name: 'quiet-hours',
    title: 'WhatsApp quiet hours read from RentFlow (PKT): inside, end boundary, start boundary',
    verifies: ['Quiet-hour boundaries'],
    async run(ctx) {
      const { fx } = ctx.shared;
      await drainWhatsapp(ctx);
      const set = (quietHours) =>
        updateDeliveryControl({ quietHours }, { env: ctx.env, by: 'phase2-harness' });
      const out = {};
      try {
        // inside the window
        await set({ enabled: true, start: pktMinute(-2), end: pktMinute(4) });
        const r = await fx.book('bilal');
        const ev = await fx.latestEvent(r._id, 'reservation.created');
        await dispatched(ev._id);
        const email = await jobOf(ev._id, 'email', ['delivered']);
        const before = wahaSends(ctx);
        await ctx.trigger('whatsapp-dispatcher');
        await sleep(3000);
        const quiet = (await jobsFor(ev._id)).find((j) => j.channel === 'whatsapp');
        ctx.check(
          'inside quiet hours: WhatsApp waits; e-mail is not affected',
          quiet.status !== 'delivered' && wahaSends(ctx) === before && email.status === 'delivered',
          jobView(quiet),
        );
        out.inside = {
          window: (await getDeliveryControl(ctx.env)).quietHours,
          job: jobView(quiet),
        };
        // end boundary: the end minute itself is outside (end exclusive)
        const end = pktMinute(0);
        await set({ enabled: true, start: pktMinute(-10), end });
        await NotificationJob.updateMany(
          { event: ev._id, channel: 'whatsapp' },
          { $set: { nextAttemptAt: new Date() } },
        );
        await ctx.trigger('whatsapp-dispatcher');
        const sent = await jobOf(ev._id, 'whatsapp', ['delivered']);
        ctx.check(
          `at the end minute (${end} PKT) sending resumes`,
          sent.status === 'delivered',
          jobView(sent),
        );
        out.endBoundary = { end, job: jobView(sent) };
        // start boundary: the start minute itself is inside (start inclusive)
        const start = pktMinute(0);
        await set({ enabled: true, start, end: pktMinute(10) });
        const r2 = await fx.book('sana');
        const ev2 = await fx.latestEvent(r2._id, 'reservation.created');
        await dispatched(ev2._id);
        const before2 = wahaSends(ctx);
        await ctx.trigger('whatsapp-dispatcher');
        await sleep(3000);
        const atStart = (await jobsFor(ev2._id)).find((j) => j.channel === 'whatsapp');
        ctx.check(
          `at the start minute (${start} PKT) WhatsApp waits`,
          atStart.status !== 'delivered' && wahaSends(ctx) === before2,
          jobView(atStart),
        );
        out.startBoundary = { start, job: jobView(atStart) };
      } finally {
        await set({ enabled: false });
      }
      await drainWhatsapp(ctx);
      return out;
    },
  },
  {
    name: 'whatsapp-pacing',
    title:
      'Six concurrent W4 runs, 30 s interval: one send at a time; provider requests ≥ 30 s apart (Phase 2B: slot at the checkpoint)',
    verifies: [
      'WhatsApp pacing under concurrency',
      'Pacing measured at the actual outbound send attempt',
      'No delivery attempt used by pacing',
    ],
    async run(ctx) {
      const { fx } = ctx.shared;
      await drainWhatsapp(ctx);
      await pacing30(ctx);
      try {
        const evs = [];
        for (const who of ['bilal', 'sana', 'bounce']) {
          const r = await fx.book(who);
          evs.push((await fx.latestEvent(r._id, 'reservation.created'))._id);
        }
        for (const id of evs) await dispatched(id);
        const sendsBefore = wahaSends(ctx);
        const triggers = await Promise.all(
          Array.from({ length: 6 }, () => ctx.trigger('whatsapp-dispatcher').then((x) => x.status)),
        );
        await sleep(8000);
        const first = ctx.sim.requests.filter((x) => x.provider === 'waha').slice(sendsBefore);
        ctx.check('6 concurrent dispatcher runs → exactly 1 WhatsApp send', first.length === 1, {
          triggers,
          sends: first.length,
        });
        // Keep dispatchers firing (every 3 s, often overlapping) until all three are sent.
        await until(
          async () => {
            ctx.trigger('whatsapp-dispatcher').catch(() => {});
            ctx.trigger('whatsapp-dispatcher').catch(() => {});
            return wahaSends(ctx) - sendsBefore >= 3 ? true : null;
          },
          { ms: 180_000, every: 3000, label: 'three paced sends' },
        );
        await sleep(3000);
        const t = await sendTimeline(ctx, evs, sendsBefore);
        ctx.check(
          'application side: consecutive send attempts (n8n, immediately before the WAHA request) ≥ 30 s apart',
          t.gaps.sendAttempt.length === 2 && t.gaps.sendAttempt.every((g) => g >= 30),
          t.gaps,
        );
        ctx.check(
          'provider side: consecutive request arrivals at the simulator ≥ 30 s apart (loopback, observed)',
          t.gaps.providerArrival.length === 2 && t.gaps.providerArrival.every((g) => g >= 30),
          t.gaps,
        );
        ctx.check(
          'pacing used no delivery attempt: every delivered job has exactly one attempt',
          t.jobs.length === 3 && t.jobs.every((j) => j.status === 'delivered' && j.attempts === 1),
          t.jobs,
        );
        ctx.check(
          'exactly 3 WAHA requests for 3 messages (no duplicate under concurrency)',
          t.sends.length === 3,
          { requests: t.sends.length },
        );
        return {
          concurrentTriggers: triggers,
          timeline: t.timeline,
          gapsSeconds: t.gaps,
          sendAttemptToArrivalMs: t.latencyMs,
        };
      } finally {
        await fastWhatsapp();
        await drainWhatsapp(ctx);
      }
    },
  },
  {
    name: 'whatsapp-pacing-delays',
    title:
      'Artificial delays: 6 s between claim and send; 7 s (late → not sent) and 3 s between checkpoint and send',
    verifies: [
      'Variable workflow execution delays',
      'Pacing measured at the actual outbound send attempt',
      'Send-window guard (late request never sent)',
      'No delivery attempt used when deferred for pacing',
    ],
    async run(ctx) {
      const { fx } = ctx.shared;
      const out = {};
      const sessionDelay = (ms) =>
        fetch(`${ctx.sim.url}/__session-delay`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ms }),
        });
      const setDelay = (ms) => ctx.trigger('setting-set', { test_send_delay_ms: ms });
      await drainWhatsapp(ctx);
      await pacing30(ctx);
      try {
        // ---- (1) 6 s between claim and send: the WAHA session check answers 6 s late (S5's
        // session check times out at 8 s, after which it would defer instead of delay) -------
        const evA = (await fx.latestEvent((await fx.book('bilal'))._id, 'reservation.created'))._id;
        const evB = (await fx.latestEvent((await fx.book('sana'))._id, 'reservation.created'))._id;
        await dispatched(evA);
        await dispatched(evB);
        const before = wahaSends(ctx);
        await sessionDelay(6000);
        const checks = ctx.sim.state.sessionChecks;
        ctx.trigger('whatsapp-dispatcher').catch(() => {});
        await until(() => (ctx.sim.state.sessionChecks > checks ? true : null), {
          every: 100,
          label: 'first WhatsApp slowed at the session check',
        });
        // While A is held, dispatchers keep trying (they must not get B out early).
        const pump = setInterval(() => ctx.trigger('whatsapp-dispatcher').catch(() => {}), 2000);
        try {
          await sleep(1000);
          await sessionDelay(0); // only the first message is slowed
          await until(() => (wahaSends(ctx) - before >= 2 ? true : null), {
            ms: 150_000,
            every: 1000,
            label: 'A and B sent',
          });
        } finally {
          clearInterval(pump);
        }
        await sleep(3000);
        const t1 = await sendTimeline(ctx, [evA, evB], before);
        const [a] = t1.timeline;
        const claimToSendA = a ? (new Date(a.sendAttemptAt) - new Date(a.claimedAt)) / 1000 : null;
        ctx.check(
          'claim→send delay really happened (≥ 6 s for the first message)',
          claimToSendA >= 6,
          { claimToSendA },
        );
        ctx.check(
          'despite the delay, the next send attempt is ≥ 30 s after the delayed one (app and provider)',
          t1.gaps.sendAttempt[0] >= 30 && t1.gaps.providerArrival[0] >= 30,
          t1.gaps,
        );
        out.claimToSendDelay = {
          timeline: t1.timeline,
          gapsSeconds: t1.gaps,
          claimToSendASeconds: claimToSendA,
          // What the Phase 2 rule (slot at claim) would have allowed for B:
          phase2RuleEarliestB: a
            ? new Date(new Date(a.claimedAt).getTime() + 30_000).toISOString()
            : null,
          phase2RuleGapSeconds: a ? 30 - claimToSendA : null,
        };

        // ---- (2) 7 s between checkpoint and send: outside the 5 s window → NOT sent ----------
        await setDelay(7000);
        const evC = (await fx.latestEvent((await fx.book('bilal'))._id, 'reservation.created'))._id;
        await dispatched(evC);
        const beforeC = wahaSends(ctx);
        await AutomationControl.updateOne(
          { _id: 'delivery' },
          { $set: { 'pacing.whatsapp.nextAllowedAt': null, ...TRANSPORT_FREE } },
        );
        await ctx.trigger('whatsapp-dispatcher');
        const late = await until(
          async () => {
            const j = (await jobsFor(evC)).find((x) => x.channel === 'whatsapp');
            return j?.lastError?.code === 'SEND_WINDOW_MISSED' && j.status !== 'processing'
              ? j
              : null;
          },
          { ms: 60_000, label: 'late send reported' },
        );
        const ctlAfterLate = (await AutomationControl.findById('delivery').lean()).pacing.whatsapp;
        ctx.check(
          'late request (7 s > 5 s window): no WAHA request, job deferred, attempt budget kept',
          wahaSends(ctx) === beforeC &&
            late.status === 'deferred' &&
            late.maxAttempts - late.attemptCount === 6 &&
            late.attempts.every((x) => !x.providerCalledAt),
          { ...jobView(late), maxAttempts: late.maxAttempts },
        );
        ctx.check(
          'late request: the pacing slot is handed back (no holder, not reserved ahead)',
          ctlAfterLate.slotHolder === null &&
            new Date(ctlAfterLate.nextAllowedAt).getTime() <=
              Math.max(new Date(ctlAfterLate.lastSendAttemptAt).getTime() + 30_000, Date.now()),
          ctlAfterLate,
        );

        // ---- (3) 3 s between checkpoint and send: inside the window; next slot from the send --
        await setDelay(3000);
        await NotificationJob.updateOne({ _id: late._id }, { $set: { nextAttemptAt: new Date() } });
        await until(
          async () => {
            await ctx.trigger('whatsapp-dispatcher');
            return wahaSends(ctx) > beforeC ? true : null;
          },
          { ms: 90_000, every: 2000, label: 'C sent after a 3 s delay' },
        );
        await sleep(1500);
        const sentC = (await jobsFor(evC)).find((x) => x.channel === 'whatsapp');
        const attC = sentC.attempts.find((x) => x.sendAttemptAt);
        const ctlC = (await AutomationControl.findById('delivery').lean()).pacing.whatsapp;
        const cpToSend = (new Date(attC.sendAttemptAt) - new Date(attC.providerCalledAt)) / 1000;
        ctx.check(
          'checkpoint→send delay really happened (≥ 3 s) and the next slot opens 30 s after the SEND, not the checkpoint',
          cpToSend >= 3 &&
            new Date(ctlC.nextAllowedAt).getTime() ===
              new Date(attC.sendAttemptAt).getTime() + 30_000,
          { cpToSend, nextAllowedAt: ctlC.nextAllowedAt, sendAttemptAt: attC.sendAttemptAt },
        );
        await setDelay(0);
        const evD = (await fx.latestEvent((await fx.book('sana'))._id, 'reservation.created'))._id;
        await dispatched(evD);
        await until(
          async () => {
            ctx.trigger('whatsapp-dispatcher').catch(() => {});
            return wahaSends(ctx) > beforeC + 1 ? true : null;
          },
          { ms: 120_000, every: 2000, label: 'D sent' },
        );
        await sleep(1500);
        const t3 = await sendTimeline(ctx, [evC, evD], beforeC);
        ctx.check(
          'after a delayed send, the next request is ≥ 30 s later (app and provider)',
          t3.gaps.sendAttempt[0] >= 30 && t3.gaps.providerArrival[0] >= 30,
          t3.gaps,
        );
        out.checkpointToSendDelay = {
          lateJob: { ...jobView(late), maxAttempts: late.maxAttempts },
          delayedSendSeconds: cpToSend,
          timeline: t3.timeline,
          gapsSeconds: t3.gaps,
          // A checkpoint-only rule would have let D start 30 s after C's checkpoint:
          checkpointOnlyRuleGapSeconds: 30 - cpToSend,
        };
        const jobs = [...t1.jobs, ...t3.jobs];
        const late2 = jobs.find((j) => j.event === String(evC));
        ctx.check(
          'attempts: A, B, D one each (pacing used none); C two (the late one never called WAHA)',
          jobs.length === 4 &&
            jobs.every((j) => j.status === 'delivered' && j.providerCalls === 1) &&
            jobs.filter((j) => j !== late2).every((j) => j.attempts === 1) &&
            late2?.attempts === 2,
          jobs,
        );
        return out;
      } finally {
        await setDelay(0).catch(() => {});
        await sessionDelay(0).catch(() => {});
        await fastWhatsapp();
        await drainWhatsapp(ctx);
      }
    },
  },
  {
    name: 'brevo-retries',
    title:
      'Brevo simulator: transient errors, 429, timeouts, duplicate key, retry window, auth and invalid recipient',
    verifies: ['Brevo retries within and outside the safe window'],
    async run(ctx) {
      const { fx } = ctx.shared;
      const out = {};
      const caseRun = async (label, behaviours, { retryAfter } = {}) => {
        await simScript(ctx.sim, 'email', behaviours, retryAfter);
        const acceptedBefore = ctx.sim.accepted.email;
        const reqBefore = ctx.sim.requests.length;
        const r = await fx.book('mailonly');
        const ev = await fx.latestEvent(r._id, 'reservation.created');
        await dispatched(ev._id);
        const job = await jobOf(ev._id, 'email', [
          'delivered',
          'failed',
          'uncertain',
          'retry',
          'deferred',
          'suppressed',
        ]);
        await sleep(1000);
        const reqs = ctx.sim.requests.slice(reqBefore).filter((x) => x.provider === 'brevo');
        const res = {
          job: jobView(job),
          requests: reqs.map((x) => x.behaviour),
          sameKey: new Set(reqs.map((x) => x.idempotencyKey)).size === 1,
          accepted: ctx.sim.accepted.email - acceptedBefore,
        };
        out[label] = res;
        await simScript(ctx.sim, 'email', ['accept']);
        return { ...res, raw: job, key: reqs[0]?.idempotencyKey };
      };
      let c = await caseRun('transient503', ['http503', 'http503', 'accept']);
      ctx.check(
        '503, 503 → retried with the same key → delivered once',
        c.job.status === 'delivered' && c.requests.length === 3 && c.sameKey && c.accepted === 1,
        c.requests,
      );
      c = await caseRun('rateLimited', ['rate429', 'accept'], { retryAfter: 2 });
      ctx.check(
        '429 Retry-After 2 → waited, retried same key → delivered',
        c.job.status === 'delivered' && c.requests.length === 2 && c.sameKey,
        c.requests,
      );
      c = await caseRun('timeoutAfterAcceptance', ['timeoutAfter', 'accept']);
      ctx.check(
        'timeout after acceptance → same key → Brevo duplicate → delivered, ONE acceptance',
        c.job.status === 'delivered' && c.accepted === 1 && c.requests.includes('duplicate'),
        { requests: c.requests, accepted: c.accepted, job: c.job },
      );
      c = await caseRun('timeoutBeforeAcceptance', ['timeoutBefore', 'accept']);
      ctx.check(
        'timeout before acceptance → same key → delivered once',
        c.job.status === 'delivered' && c.accepted === 1 && c.sameKey,
        c.requests,
      );
      c = await caseRun('invalidRecipient', ['invalidRecipient']);
      ctx.check(
        'invalid recipient (400) → failed, not retried',
        c.job.status === 'failed' && c.requests.length === 1,
        c.job,
      );
      // persistent 5xx: no definite answer → retry later (inside the window), same key
      c = await caseRun('persistent5xx', ['http500']);
      ctx.check(
        'persistent 5xx (3 tries) → job waits for a later retry (inside window)',
        c.job.status === 'retry' && c.requests.length === 3,
        c,
      );
      const reqBefore = ctx.sim.requests.length;
      await NotificationJob.updateOne({ _id: c.raw._id }, { $set: { nextAttemptAt: new Date() } });
      await ctx.trigger('event-sweep');
      const later = await until(
        async () => {
          const j = await NotificationJob.findById(c.raw._id).lean();
          return j.status === 'delivered' ? j : null;
        },
        { label: 'later retry delivered' },
      );
      const laterReqs = ctx.sim.requests.slice(reqBefore).filter((x) => x.provider === 'brevo');
      ctx.check(
        'a later execution retried with the SAME idempotency key → delivered (attempt 2)',
        later.attemptCount === 2 &&
          laterReqs.length >= 1 &&
          laterReqs.every((x) => x.idempotencyKey === c.key),
        { attempts: later.attemptCount, requests: laterReqs.map((x) => x.behaviour) },
      );
      out.laterRetry = jobView(later);
      // outside the window: 25 min after the first provider call (window 30 min, margin 10 → closed)
      c = await caseRun('outsideWindow', ['http500']);
      await NotificationJob.updateOne(
        { _id: c.raw._id },
        {
          $set: {
            nextAttemptAt: new Date(),
            idempotencyWindowStartedAt: new Date(Date.now() - 25 * MINUTE),
          },
        },
      );
      const before = ctx.sim.requests.length;
      await ctx.trigger('event-sweep');
      const parked = await until(
        async () => {
          const j = await NotificationJob.findById(c.raw._id).lean();
          return j.status === 'uncertain' ? j : null;
        },
        { label: 'parked uncertain' },
      );
      ctx.check(
        'outside the safe window → uncertain for review, Brevo NOT called again',
        parked.status === 'uncertain' &&
          ctx.sim.requests.slice(before).filter((x) => x.provider === 'brevo').length === 0,
        jobView(parked),
      );
      out.outsideWindowParked = jobView(parked);
      // auth failure → deferred (provider-side problem), then the probe restores health
      c = await caseRun('authFailure', ['auth401']);
      ctx.check(
        '401 from Brevo → deferred (not failed), one request',
        c.job.status === 'deferred' && c.requests.length === 1,
        c.job,
      );
      await ctx.trigger('provider-health');
      return out;
    },
  },
  {
    name: 'waha-failures',
    title:
      'WAHA simulator: 400, 429, 422 session error, timeout after acceptance (never auto-retried)',
    verifies: ['WAHA uncertain outcomes without automatic retry'],
    async run(ctx) {
      const { fx } = ctx.shared;
      const out = {};
      await drainWhatsapp(ctx);
      const caseRun = async (label, behaviours, who = 'bilal') => {
        // Each case checks how one WAHA outcome is classified, not pacing (covered by the pacing
        // scenarios): start with free gates so the 2 s shared transport gap left by the previous
        // case cannot defer this one before WAHA's scripted behaviour is reached.
        await resetWhatsappGates();
        await simScript(ctx.sim, 'whatsapp', behaviours, 1);
        const before = ctx.sim.requests.length;
        const acceptedBefore = ctx.sim.accepted.whatsapp;
        const r = await fx.book(who);
        const ev = await fx.latestEvent(r._id, 'reservation.created');
        await dispatched(ev._id);
        await ctx.trigger('whatsapp-dispatcher');
        const job = await jobOf(ev._id, 'whatsapp', [
          'delivered',
          'failed',
          'uncertain',
          'retry',
          'deferred',
        ]);
        const reqs = ctx.sim.requests.slice(before).filter((x) => x.provider === 'waha');
        const res = {
          job: jobView(job),
          requests: reqs.map((x) => x.behaviour),
          accepted: ctx.sim.accepted.whatsapp - acceptedBefore,
        };
        out[label] = res;
        await simScript(ctx.sim, 'whatsapp', ['accept']);
        return { ...res, raw: job, before };
      };
      let c = await caseRun('invalidChat400', ['http400']);
      ctx.check(
        '400 → failed permanently, one request',
        c.job.status === 'failed' && c.requests.length === 1,
        c,
      );
      c = await caseRun('rateLimited429', ['rate429']);
      ctx.check(
        '429 → retry later (definitely not sent)',
        c.job.status === 'retry' && c.accepted === 0,
        c,
      );
      await NotificationJob.updateOne({ _id: c.raw._id }, { $set: { nextAttemptAt: new Date() } });
      await sleep(1500);
      await ctx.trigger('whatsapp-dispatcher');
      const retried = await jobOf(c.raw.event, 'whatsapp', ['delivered']);
      ctx.check(
        'after 429 the next execution delivers it once',
        retried.status === 'delivered' &&
          ctx.sim.requests.slice(c.before).filter((x) => x.provider === 'waha' && x.accepted)
            .length === 1,
        jobView(retried),
      );
      c = await caseRun('sessionError422', ['notConnected'], 'sana');
      ctx.check(
        '422 session error → deferred (definitely not sent)',
        c.job.status === 'deferred' && c.accepted === 0,
        c,
      );
      await ctx.trigger('provider-health'); // S5 reported the provider down; the probe restores it
      await until(
        async () =>
          (await AutomationHealth.findOne({ kind: 'provider', name: 'waha' }).lean())?.state ===
          'healthy'
            ? true
            : null,
        { label: 'waha healthy' },
      );
      await NotificationJob.updateOne({ _id: c.raw._id }, { $set: { nextAttemptAt: new Date() } });
      await sleep(1500);
      await ctx.trigger('whatsapp-dispatcher');
      const resumed = await jobOf(c.raw.event, 'whatsapp', ['delivered']);
      ctx.check(
        'deferred message delivered later',
        resumed.status === 'delivered',
        jobView(resumed),
      );
      c = await caseRun('timeoutAfterAcceptance', ['timeoutAfter']);
      ctx.check(
        'timeout after WAHA accepted → uncertain',
        c.job.status === 'uncertain' && c.accepted === 1,
        c,
      );
      for (let i = 0; i < 3; i += 1) {
        await ctx.trigger('whatsapp-dispatcher');
        await sleep(1500);
      }
      const after = await NotificationJob.findById(c.raw._id).lean();
      const extra = ctx.sim.requests.slice(c.before).filter((x) => x.provider === 'waha').length;
      ctx.check(
        'uncertain WAHA message is never retried automatically',
        after.status === 'uncertain' && extra === 1,
        { status: after.status, wahaRequests: extra },
      );
      return out;
    },
  },
  {
    name: 'receipts',
    title:
      'Provider receipts via W8/W9: duplicates, out-of-order, wrong token, hard bounce and complaint suppression',
    verifies: ['Duplicate and out-of-order receipts', 'Hard-bounce and complaint suppression'],
    async run(ctx) {
      const { fx } = ctx.shared;
      const brevo = (body, token = ctx.secrets.brevoWebhook) =>
        ctx.postWebhook('brevo-events', 'X-RentFlow-Webhook-Token', token, body);
      const waha = (body) =>
        ctx.postWebhook('waha-events', 'X-RentFlow-Webhook-Token', ctx.secrets.wahaWebhook, body);
      const jobs = await jobsFor(ctx.shared.intakeEvent);
      const email = jobs.find((j) => j.channel === 'email');
      const wa = jobs.find((j) => j.channel === 'whatsapp');
      const t = Math.floor(Date.now() / 1000);
      const receiptsOf = (id) => DeliveryReceipt.find({ providerMessageId: id }).lean();
      // Brevo: delivered twice (identical), then an older "request" (out of order), "opened", wrong token
      const statuses = [];
      statuses.push(
        await brevo({
          event: 'delivered',
          id: 501,
          'message-id': email.providerMessageId,
          email: 'x@example.test',
          ts_event: t,
        }),
      );
      statuses.push(
        await brevo({
          event: 'delivered',
          id: 501,
          'message-id': email.providerMessageId,
          email: 'x@example.test',
          ts_event: t,
        }),
      );
      statuses.push(
        await brevo({
          event: 'request',
          id: 500,
          'message-id': email.providerMessageId,
          email: 'x@example.test',
          ts_event: t - 60,
        }),
      );
      statuses.push(
        await brevo({
          event: 'opened',
          id: 502,
          'message-id': email.providerMessageId,
          ts_event: t + 5,
        }),
      );
      const wrong = await brevo(
        { event: 'hard_bounce', id: 503, 'message-id': email.providerMessageId, ts_event: t + 9 },
        'not-the-token',
      );
      await until(
        async () => ((await receiptsOf(email.providerMessageId)).length >= 2 ? true : null),
        { label: 'brevo receipts' },
      );
      await sleep(3000);
      const er = await receiptsOf(email.providerMessageId);
      const ej = await NotificationJob.findById(email._id).lean();
      ctx.check(
        'identical receipt stored once',
        er.filter((r) => r.status === 'delivered').length === 1,
        er.map((r) => r.status),
      );
      ctx.check(
        'older "accepted" after "delivered" does not move the status back',
        ej.providerStatus.state === 'delivered',
        ej.providerStatus,
      );
      ctx.check(
        '"opened" is not a delivery receipt (ignored)',
        !er.some((r) => r.providerEvent === 'opened'),
        er.map((r) => r.providerEvent),
      );
      ctx.check(
        'wrong webhook token refused by n8n (403), nothing recorded',
        wrong === 403 && !er.some((r) => r.status === 'hard_bounce'),
        { wrong },
      );
      // WAHA: read before server ack (out of order), duplicate read
      const ack = (code, ackName, ts, id) =>
        waha({
          event: 'message.ack',
          session: 'default',
          id,
          timestamp: ts,
          payload: { id: wa.providerMessageId, ack: code, ackName },
        });
      const readAt = Date.now();
      await ack(3, 'READ', readAt, 'evt-read-1');
      await ack(3, 'READ', readAt, 'evt-read-1');
      await ack(1, 'SERVER', readAt - 60_000, 'evt-server-1');
      await until(
        async () => ((await receiptsOf(wa.providerMessageId)).length >= 2 ? true : null),
        { label: 'waha receipts' },
      );
      await sleep(2000);
      const wr = await receiptsOf(wa.providerMessageId);
      const wj = await NotificationJob.findById(wa._id).lean();
      ctx.check(
        'WhatsApp: duplicate read stored once; read stays read after a late server ack',
        wr.filter((r) => r.status === 'read').length === 1 &&
          wj.providerStatus.state === 'read' &&
          Boolean(wj.confirmedDeliveredAt),
        { receipts: wr.map((r) => r.status), state: wj.providerStatus.state },
      );
      // hard bounce → suppression → next e-mail to that address is not sent
      const r = await fx.book('bounce');
      const ev = await fx.latestEvent(r._id, 'reservation.created');
      await dispatched(ev._id);
      const be = await jobOf(ev._id, 'email', ['delivered']);
      await brevo({
        event: 'hard_bounce',
        id: 601,
        'message-id': be.providerMessageId,
        ts_event: t + 20,
      });
      const sup = await until(
        () =>
          DeliverySuppression.findOne({
            channel: 'email',
            user: oid(fx.customers.bounce.id),
          }).lean(),
        { label: 'bounce suppression' },
      );
      ctx.check('hard bounce → address suppressed', sup.reason === 'hard_bounce', {
        reason: sup.reason,
      });
      const before = ctx.sim.requests.length;
      const r2 = await fx.book('bounce');
      const ev2 = await fx.latestEvent(r2._id, 'reservation.created');
      await dispatched(ev2._id);
      await sleep(3000);
      const blockedJob = (await jobsFor(ev2._id)).find((j) => j.channel === 'email');
      const skipped = (await BusinessEvent.findById(ev2._id).lean()).handoff.result?.skipped ?? [];
      const blocked = blockedJob ? jobView(blockedJob) : { skippedAtDispatch: skipped };
      ctx.check(
        'next e-mail to the bounced address is not sent (skipped at dispatch or suppressed), Brevo not called',
        (blockedJob
          ? blockedJob.status === 'suppressed'
          : JSON.stringify(skipped).includes('SUPPRESSED')) &&
          !ctx.sim.requests.slice(before).some((x) => x.provider === 'brevo'),
        blocked,
      );
      // complaint
      const r3 = await fx.book('complain');
      const ev3 = await fx.latestEvent(r3._id, 'reservation.created');
      await dispatched(ev3._id);
      const ce = await jobOf(ev3._id, 'email', ['delivered']);
      await brevo({ event: 'spam', id: 701, 'message-id': ce.providerMessageId, ts_event: t + 30 });
      const sup2 = await until(
        () =>
          DeliverySuppression.findOne({
            channel: 'email',
            user: oid(fx.customers.complain.id),
          }).lean(),
        { label: 'complaint suppression' },
      );
      ctx.check('complaint (spam) → address suppressed', sup2.reason === 'spam', {
        reason: sup2.reason,
      });
      return {
        webhookStatuses: statuses,
        wrongTokenStatus: wrong,
        brevoReceipts: er.map((x) => x.status),
        wahaReceipts: wr.map((x) => x.status),
        wahaState: wj.providerStatus.state,
        bounceJob: blocked,
      };
    },
  },
  {
    name: 'workflow-errors',
    title:
      'Malformed push → W12 error report; missing routing rule / template → reported, event kept, later dispatched',
    verifies: ['Workflow error reporting', 'Missing rules and templates handled safely'],
    async run(ctx) {
      const { fx } = ctx.shared;
      const out = {};
      const errorsBefore = await WorkflowError.countDocuments();
      // Correctly signed push whose body does not carry the signed event id (malformed).
      const signedFor = { eventId: 'a'.repeat(24), type: 'reservation.created' };
      const st = await ctx.postPush({ type: 'reservation.created' }, ctx.signPush(signedFor));
      const reported = await until(
        async () =>
          (await WorkflowError.countDocuments()) > errorsBefore
            ? WorkflowError.findOne().sort({ _id: -1 }).lean()
            : null,
        { label: 'W12 report' },
      );
      ctx.check(
        'malformed push (signed, body mismatch): W1 answers 401 and W12 reports it to RentFlow',
        st === 401 && Boolean(reported) && /body-mismatch/.test(reported?.message ?? ''),
        { status: st, workflow: reported?.workflow, message: reported?.message },
      );
      out.malformedPush = {
        workflow: reported?.workflow,
        node: reported?.node,
        message: reported?.message,
      };
      const misroute = async (label, change, expectCode) => {
        const toggled = await ctx.trigger('rule-toggle', {
          eventType: 'reservation.created',
          ...change,
        });
        const since = new Date();
        const r = await fx.book('mailonly');
        const ev = await fx.latestEvent(r._id, 'reservation.created');
        const err = await until(
          () =>
            WorkflowError.findOne({
              message: new RegExp(expectCode),
              receivedAt: op({ $gte: since }),
            }).lean(),
          { label: `${expectCode} report` },
        );
        const held = await BusinessEvent.findById(ev._id).lean();
        ctx.check(
          `${label}: reported (${expectCode}); event neither dispatched nor discarded`,
          Boolean(err) && held.handoff.state === 'claimed' && (await jobsFor(ev._id)).length === 0,
          { state: held.handoff.state, toggled: toggled.status },
        );
        await ctx.trigger('rule-toggle', {
          eventType: 'reservation.created',
          enabled: true,
          template: 'reservation_received',
        });
        await BusinessEvent.updateOne(
          { _id: ev._id },
          { $set: { 'handoff.claimedUntil': new Date(Date.now() - 1000) } },
        ); // claim expiry, accelerated
        await ctx.trigger('event-sweep');
        await dispatched(ev._id);
        const email = await jobOf(ev._id, 'email', ['delivered']);
        ctx.check(
          `${label}: after the fix the same event is dispatched and delivered`,
          email.status === 'delivered',
          jobView(email),
        );
        out[label] = { report: err.message, finally: jobView(email) };
      };
      await misroute(
        'ruleMissing',
        { enabled: false, template: 'reservation_received' },
        'ROUTING_RULE_MISSING',
      );
      await misroute(
        'templateMissing',
        { enabled: true, template: 'no_such_template' },
        'TEMPLATE_MISSING',
      );
      return out;
    },
  },
  {
    name: 'lifecycle',
    title:
      'Pickup reminder via W3 (repeat-safe); cancellation and extension make waiting reminders stale',
    verifies: ['Existing reminder, cancellation and extension behaviour'],
    async run(ctx) {
      const { fx } = ctx.shared;
      const out = {};
      const vendor = fx.vendor;
      const idem = () => ({ 'Idempotency-Key': `p2-${randomBytes(8).toString('hex')}` });
      const confirmBooking = async (startAt) => {
        const r = await fx.book('mailonly', { startAt, hours: 6 });
        await must(vendor.post(`/vendor/reservations/${r._id}/confirm`, {}), 200);
        // test time travel: the confirmation happened before the reminder moment
        await Reservation.updateOne(
          { _id: r._id, 'statusHistory.to': 'confirmed' },
          { $set: { 'statusHistory.$.at': new Date(Date.now() - 2 * HOUR) } },
        );
        return r;
      };
      const pauseEmail = (paused) =>
        updateDeliveryControl(
          {
            channels: { email: { paused, pausedReason: paused ? 'Phase 2 relevance test' : null } },
          },
          { env: ctx.env, by: 'phase2-harness' },
        );
      const due = (ids) =>
        NotificationJob.updateMany(
          { event: op({ $in: ids }), status: op({ $in: ['pending', 'retry', 'deferred'] }) },
          { $set: { nextAttemptAt: new Date() } },
        );
      // 1. pickup reminder
      const a = await confirmBooking(Date.now() + 23 * HOUR + 50 * MINUTE);
      const w3 = await ctx.trigger('reminder-scheduler');
      const rem = await fx.latestEvent(a._id, 'reminder.pickup');
      await dispatched(rem._id);
      const remJob = await jobOf(rem._id, 'email', ['delivered']);
      await ctx.trigger('reminder-scheduler');
      await sleep(2000);
      const count = await BusinessEvent.countDocuments({
        reservation: a._id,
        type: 'reminder.pickup',
      });
      ctx.check(
        'W3 → pickup reminder delivered (template pickup_reminder)',
        remJob.template === 'pickup_reminder' && remJob.status === 'delivered',
        { w3: w3.status, job: jobView(remJob) },
      );
      ctx.check('second W3 run does not duplicate the reminder', count === 1, { count });
      out.pickupReminder = jobView(remJob);
      // 2. cancellation makes a waiting reminder stale
      const b = await confirmBooking(Date.now() + 23 * HOUR + 40 * MINUTE);
      await pauseEmail(true);
      let stale;
      try {
        await ctx.trigger('reminder-scheduler');
        const remB = await fx.latestEvent(b._id, 'reminder.pickup');
        await dispatched(remB._id);
        await must(
          fx.customers.mailonly.api.post(`/customer/reservations/${b.reference}/cancel`, {
            reason: 'Plans changed',
          }),
          200,
        );
        const cancelEv = await fx.latestEvent(b._id, 'reservation.cancelled');
        await dispatched(cancelEv._id);
        stale = [remB._id, cancelEv._id];
      } finally {
        await pauseEmail(false);
      }
      await due(stale);
      await ctx.trigger('event-sweep');
      const staleJob = await jobOf(stale[0], 'email', ['suppressed', 'delivered']);
      const cancelJob = await jobOf(stale[1], 'email', ['delivered']);
      ctx.check(
        'cancelled before sending → pickup reminder suppressed as not relevant',
        staleJob.status === 'suppressed' && /cancelled/i.test(staleJob.suppressedReason ?? ''),
        jobView(staleJob),
      );
      ctx.check(
        'cancellation e-mail delivered (reservation_cancelled)',
        cancelJob.template === 'reservation_cancelled',
        jobView(cancelJob),
      );
      out.cancellation = { reminder: jobView(staleJob), cancellation: jobView(cancelJob) };
      // 3. extension makes a waiting return reminder stale
      const c = await fx.book('mailonly', { startAt: Date.now() + 200 * HOUR, hours: 6 });
      await must(vendor.post(`/vendor/reservations/${c._id}/confirm`, {}), 200);
      const now = Date.now();
      await Reservation.updateOne(
        { _id: c._id },
        {
          $set: {
            startAt: new Date(now - HOUR),
            endAt: new Date(now + 23 * HOUR),
            originalEndAt: new Date(now + 23 * HOUR),
          },
        },
      );
      let prep = await must(
        vendor.post(`/vendor/reservations/${c._id}/preparation/start`, {}),
        200,
      );
      for (const al of prep.body.reservation.allocations) {
        await must(
          vendor.post(`/vendor/reservations/${c._id}/units/${al.unit.id}/prepare`, {
            accessoriesVerified: [],
          }),
          200,
        );
      }
      prep = await must(vendor.post(`/vendor/reservations/${c._id}/preparation/ready`, {}), 200);
      await must(
        vendor.post(
          `/vendor/reservations/${c._id}/checkout`,
          {
            units: prep.body.reservation.allocations.map((al) => ({
              unit: al.unit.id,
              conditionGrade: 'good',
              accessories: [],
            })),
            customerAcknowledged: true,
          },
          idem(),
        ),
        200,
      );
      await Reservation.updateOne(
        { _id: c._id },
        { $set: { 'checkout.at': new Date(now - 3 * HOUR) } },
      ); // checkout told the time earlier
      await pauseEmail(true);
      let ext;
      try {
        await ctx.trigger('reminder-scheduler');
        const remC = await fx.latestEvent(c._id, 'reminder.return');
        await dispatched(remC._id);
        const endAt = new Date(now + 47 * HOUR).toISOString();
        const quote = await must(
          vendor.post(`/vendor/reservations/${c._id}/extension-quote`, { endAt }),
          200,
        );
        await must(
          vendor.post(
            `/vendor/reservations/${c._id}/extend`,
            { endAt, quoteVersion: quote.body.quote.quoteVersion },
            idem(),
          ),
          200,
        );
        const extEv = await fx.latestEvent(c._id, 'rental.extended');
        await dispatched(extEv._id);
        ext = [remC._id, extEv._id];
      } finally {
        await pauseEmail(false);
      }
      await due(ext);
      // Diagnostic (Batch F closure): how many due e-mail jobs are queued AHEAD of these two
      // (W2 claims 5 per run, oldest nextAttemptAt first).
      const dueEmail = await NotificationJob.find(
        {
          channel: 'email',
          owner: 'n8n',
          origin: 'dispatch',
          status: op({ $in: ['pending', 'retry', 'deferred'] }),
          nextAttemptAt: op({ $lte: new Date() }),
        },
        { event: 1, status: 1, template: 1, 'deferral.reason': 1, nextAttemptAt: 1 },
      )
        .sort({ nextAttemptAt: 1, _id: 1 })
        .lean();
      out.extensionQueue = {
        dueEmail: dueEmail.length,
        aheadOfExtension: dueEmail.findIndex((j) => ext.some((e) => String(e) === String(j.event))),
        sample: dueEmail.slice(0, 8).map((j) => ({
          template: j.template,
          status: j.status,
          reason: j.deferral?.reason ?? null,
        })),
      };
      // Deterministic: run the W2 sweep (as its schedule would) until both jobs have left the
      // queue, instead of depending on where W2's 2-minute schedule falls inside the wait. Each
      // run claims oldest-first, so a backlog ahead of these jobs is worked off first. Bounded.
      out.extensionSweeps = await sweepUntilSettled(ctx, ext, 'email');
      const staleReturn = await jobOf(ext[0], 'email', ['suppressed', 'delivered']);
      const extJob = await jobOf(ext[1], 'email', ['delivered']);
      ctx.check(
        'extended before sending → old return reminder suppressed as not relevant',
        staleReturn.status === 'suppressed' &&
          /extension|return time changed/i.test(staleReturn.suppressedReason ?? ''),
        jobView(staleReturn),
      );
      ctx.check(
        'extension confirmation delivered (extension_confirmation)',
        extJob.template === 'extension_confirmation',
        jobView(extJob),
      );
      out.extension = { returnReminder: jobView(staleReturn), extension: jobView(extJob) };
      return out;
    },
  },
  {
    name: 'crash-recovery',
    title:
      'n8n killed mid-send (before checkpoint, after Brevo acceptance, after/before WAHA acceptance), restarted',
    verifies: [
      'n8n shutdown and restart',
      'Crash before checkpoint',
      'Crash after checkpoint',
      'Crash after provider acceptance before reporting',
      'Recovery without loss or duplication',
    ],
    async run(ctx) {
      const { fx } = ctx.shared;
      const out = {};
      await drainWhatsapp(ctx);
      await simReset(ctx.sim);
      const control = (route, body) =>
        fetch(`${ctx.sim.url}${route}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      const expire = (ids) =>
        NotificationJob.updateMany(
          { _id: op({ $in: ids }), status: 'processing' },
          { $set: { leaseUntil: new Date(Date.now() - 1000) } },
        );
      const settle = (id, state) =>
        until(
          async () => {
            const j = await NotificationJob.findById(id).lean();
            return (state ? j.status === state : j.status !== 'processing') ? j : null;
          },
          { label: `job ${id} ${state ?? 'recovered'}` },
        );
      const wahaCount = () => ctx.sim.requests.filter((x) => x.provider === 'waha').length;
      // ---- round 1: WhatsApp held before its checkpoint; e-mail accepted by Brevo, answer lost
      await control('/__hold-session', { hold: true });
      const rB = await fx.book('bilal');
      const evB = await fx.latestEvent(rB._id, 'reservation.created');
      await dispatched(evB._id);
      await jobOf(evB._id, 'email', ['delivered']);
      const checks = ctx.sim.state.sessionChecks;
      ctx.trigger('whatsapp-dispatcher').catch(() => {});
      await until(() => (ctx.sim.state.sessionChecks > checks ? true : null), {
        every: 100,
        label: 'WAHA session check held',
      });
      await simScript(ctx.sim, 'email', ['timeoutAfter', 'accept']);
      const rA = await fx.book('mailonly');
      const evA = await fx.latestEvent(rA._id, 'reservation.created');
      await until(
        () =>
          ctx.sim.requests.some(
            (x) => x.provider === 'brevo' && x.behaviour === 'timeoutAfter' && x.accepted,
          )
            ? true
            : null,
        { ms: 30_000, every: 100, label: 'Brevo accepted (answer held)' },
      );
      const killedAt = Date.now();
      await ctx.killN8n();
      const jobA = (await jobsFor(evA._id)).find((j) => j.channel === 'email');
      const jobB = (await jobsFor(evB._id)).find((j) => j.channel === 'whatsapp');
      out.atKill = { emailAfterAcceptance: jobView(jobA), whatsappBeforeCheckpoint: jobView(jobB) };
      ctx.check(
        'at the kill: e-mail checkpointed (provider called), WhatsApp claimed without checkpoint',
        jobA.status === 'processing' &&
          jobView(jobA).providerCalls === 1 &&
          jobB.status === 'processing' &&
          jobView(jobB).providerCalls === 0,
        out.atKill,
      );
      await expire([jobA._id, jobB._id]); // lease expiry, accelerated; RentFlow's own cycle recovers
      const recA = await settle(jobA._id);
      const recB = await settle(jobB._id);
      ctx.check(
        'recovery: Brevo job inside its window → retry (same key)',
        recA.status === 'retry',
        jobView(recA),
      );
      ctx.check(
        'recovery: WhatsApp job never sent → retry',
        recB.status === 'retry',
        jobView(recB),
      );
      out.recovered = { email: jobView(recA), whatsapp: jobView(recB) };
      await control('/__hold-session', { hold: false });
      const restartStart = Date.now();
      await ctx.startN8n();
      out.restartSeconds = Math.round((Date.now() - restartStart) / 1000);
      await NotificationJob.updateMany(
        { _id: op({ $in: [jobA._id, jobB._id] }) },
        { $set: { nextAttemptAt: new Date() } },
      );
      await ctx.trigger('event-sweep');
      await ctx.trigger('whatsapp-dispatcher');
      const doneA = await settle(jobA._id, 'delivered');
      const doneB = await settle(jobB._id, 'delivered');
      const keyA = ctx.sim.requests.find(
        (x) => x.behaviour === 'timeoutAfter' && x.provider === 'brevo',
      )?.idempotencyKey;
      const aReqs = ctx.sim.requests.filter(
        (x) => x.provider === 'brevo' && x.idempotencyKey === keyA,
      );
      ctx.check(
        'after restart: e-mail completed via the same key (Brevo duplicate), still ONE acceptance',
        doneA.status === 'delivered' &&
          aReqs.filter((x) => x.accepted).length === 1 &&
          aReqs.length >= 2,
        aReqs.map((x) => x.behaviour),
      );
      ctx.check(
        'after restart: WhatsApp delivered exactly once',
        doneB.status === 'delivered' && ctx.sim.accepted.whatsapp === 1,
        { accepted: ctx.sim.accepted.whatsapp },
      );
      out.round1 = {
        email: jobView(doneA),
        emailRequests: aReqs.map((x) => x.behaviour),
        whatsapp: jobView(doneB),
      };
      // ---- rounds 2 and 3: WAHA accepted (answer lost); WAHA received-but-not-processed.
      // Phase 2B: pacing allows only ONE WhatsApp request in flight, so the two cases are now
      // separate crash rounds (Phase 2 had both in flight at once).
      const waJob = async (evId) => (await jobsFor(evId)).find((j) => j.channel === 'whatsapp');
      const crashWhatsapp = async (behaviour, who) => {
        await simScript(ctx.sim, 'whatsapp', [behaviour]);
        const rr = await fx.book(who);
        const ee = await fx.latestEvent(rr._id, 'reservation.created');
        await dispatched(ee._id);
        const before = wahaCount();
        await until(
          async () => {
            ctx.trigger('whatsapp-dispatcher').catch(() => {});
            return wahaCount() > before ? true : null;
          },
          { ms: 60_000, every: 2000, label: `WAHA send held (${behaviour})` },
        );
        await sleep(500);
        const killed = Date.now();
        await ctx.killN8n();
        const job = await waJob(ee._id);
        const ctl = (await AutomationControl.findById('delivery').lean()).pacing.whatsapp;
        return { ev: ee, job, killed, ctl, wahaBefore: before };
      };
      const r2 = await crashWhatsapp('timeoutAfter', 'bilal');
      const killed2 = r2.killed;
      const cp2 = new Date(r2.job.attempts.at(-1).providerCalledAt).getTime();
      ctx.check(
        'round 2 at the kill: WhatsApp checkpointed (provider called), still processing',
        r2.job.status === 'processing' && jobView(r2.job).providerCalls === 1,
        jobView(r2.job),
      );
      ctx.check(
        'round 2 at the kill: pacing slot held conservatively (checkpoint + 10 s window + interval)',
        r2.ctl.slotHolder === `${r2.job._id}:${r2.job.attemptCount}` &&
          new Date(r2.ctl.nextAllowedAt).getTime() ===
            cp2 + 10_000 + r2.ctl.minIntervalSeconds * 1000,
        { ...r2.ctl, checkpointAt: new Date(cp2).toISOString() },
      );
      await expire([r2.job._id]);
      const rec2 = await settle(r2.job._id);
      await ctx.startN8n();
      const r3 = await crashWhatsapp('holdNoAccept', 'sana');
      const killed3 = r3.killed;
      const cp3 = new Date(r3.job.attempts.at(-1).providerCalledAt).getTime();
      ctx.check(
        'round 3: the next WhatsApp checkpoint waited for the crashed message’s reservation',
        cp3 >= new Date(r2.ctl.nextAllowedAt).getTime(),
        {
          reservationAfterCrash: r2.ctl.nextAllowedAt,
          round3CheckpointAt: new Date(cp3).toISOString(),
        },
      );
      const held = [r2.job, r3.job];
      await expire([r3.job._id]);
      const rec3 = await settle(r3.job._id);
      const rec = [rec2, rec3];
      ctx.check(
        'recovery: both WAHA jobs → uncertain (no idempotency), none retried',
        rec.every((j) => j.status === 'uncertain'),
        rec.map(jobView),
      );
      await simScript(ctx.sim, 'whatsapp', ['accept']);
      await ctx.startN8n();
      const wAfter = wahaCount();
      for (let i = 0; i < 3; i += 1) {
        await ctx.trigger('whatsapp-dispatcher');
        await sleep(1500);
      }
      const final = await NotificationJob.find({ _id: op({ $in: held.map((j) => j._id) }) }).lean();
      ctx.check(
        'after restart: uncertain WAHA jobs are not resent',
        final.every((j) => j.status === 'uncertain') && wahaCount() === wAfter,
        final.map(jobView),
      );
      out.round2 = {
        wahaRequests: ctx.sim.requests
          .filter((x) => x.provider === 'waha')
          .slice(r2.wahaBefore)
          .map((x) => `${x.behaviour}${x.accepted ? ' (accepted)' : ''}`),
        jobs: final.map(jobView),
        pacingReservationAfterCrash: r2.ctl.nextAllowedAt,
        round3CheckpointAt: new Date(cp3).toISOString(),
      };
      const interrupted = ctx
        .executions()
        .filter(
          (x) =>
            x.startedAt &&
            new Date(
              `${x.startedAt}`.replace(' ', 'T') +
                (/(Z|[+-]\d\d:?\d\d)$/.test(`${x.startedAt}`) ? '' : 'Z'),
            ).getTime() >=
              killedAt - 60_000 &&
            !['success', 'waiting'].includes(x.status),
        );
      out.interruptedExecutions = interrupted.map((x) => ({
        id: x.id,
        workflow: Object.entries(WF).find(([, v]) => v === x.workflowId)?.[0],
        status: x.status,
      }));
      out.killTimes = {
        round1: new Date(killedAt).toISOString(),
        round2: new Date(killed2).toISOString(),
        round3: new Date(killed3).toISOString(),
      };
      return out;
    },
  },
  {
    name: 'ownership-switch',
    title:
      'Ownership back to Express: n8n refused, Express (capture) delivers, history kept; then back to n8n',
    verifies: [
      'Single delivery ownership',
      'Safe ownership transfer',
      'History preserved',
      'Local capture works',
    ],
    async run(ctx) {
      const { fx } = ctx.shared;
      const by = { env: ctx.env, by: 'phase2-harness' };
      const capturedBefore = await CapturedMessage.countDocuments();
      ctx.check(
        'while n8n owned delivery, the Express sender delivered nothing',
        capturedBefore === 0 && ctx.cycle.delivered === 0,
        { captured: capturedBefore, cycleDelivered: ctx.cycle.delivered },
      );
      const history = await NotificationJob.countDocuments({ owner: 'n8n', status: 'delivered' });
      const simBefore = { ...ctx.sim.accepted };
      await setEventRouting('rentflow', by);
      await transferDeliveryOwner('express', by);
      let out;
      try {
        const sweep = await ctx.trigger('event-sweep');
        const wa = await ctx.trigger('whatsapp-dispatcher');
        const r = await fx.book('mailonly');
        const ev = await fx.latestEvent(r._id, 'reservation.created');
        const captured = await until(
          async () => {
            const n = await CapturedMessage.countDocuments();
            return n > capturedBefore ? n : null;
          },
          { label: 'Express capture' },
        );
        await sleep(3000);
        const jobs = await jobsFor(ev._id);
        ctx.check(
          'Express owner: new message delivered by the Express (capture) sender',
          jobs.length > 0 && jobs.every((j) => j.owner === 'express'),
          jobs.map(jobView),
        );
        ctx.check(
          'n8n made no provider calls after losing ownership',
          ctx.sim.accepted.email === simBefore.email &&
            ctx.sim.accepted.whatsapp === simBefore.whatsapp,
          { before: simBefore, after: { ...ctx.sim.accepted } },
        );
        ctx.check(
          'n8n delivery history preserved',
          (await NotificationJob.countDocuments({ owner: 'n8n', status: 'delivered' })) === history,
          { history },
        );
        out = {
          n8nTestRunsWhileExpress: { sweep: sweep.status, whatsapp: wa.status },
          capturedMessages: captured,
          n8nDeliveredHistory: history,
          expressJobs: jobs.map(jobView),
        };
      } finally {
        await transferDeliveryOwner('n8n', by);
        await setEventRouting('n8n', by);
      }
      const r2 = await fx.book('mailonly');
      const ev2 = await fx.latestEvent(r2._id, 'reservation.created');
      await dispatched(ev2._id);
      const back = await jobOf(ev2._id, 'email', ['delivered']);
      ctx.check(
        'back to n8n: delivered through n8n again',
        back.owner === 'n8n' && back.provider === 'brevo',
        jobView(back),
      );
      return out;
    },
  },
  {
    name: 'security-delivery',
    title:
      'Account-security messages (Milestone A): W13 claims only security jobs, delivers the one-time link through the no-execution-data copies, and the link works once',
    verifies: [
      'Security jobs are delivered by W13 only',
      'One-time link arrives intact; nothing secret stays on the job',
      'Signed data-less wake-up; forged wake-up refused',
    ],
    async run(ctx) {
      const api = ctx.client();
      const email = 'verify-me@phase2.example.test';
      // 1) Sweep path, with W13 unpublished while the job is queued so the harness can read the
      //    sealed link (RentFlow wipes it once the message is finalised).
      await ctx.restCall('POST', `/workflows/${WF.W13}/deactivate`);
      await must(
        api.post('/auth/register', {
          fullName: 'Verify Me',
          email,
          password: 'phase2 verify password',
        }),
        201,
      );
      const user = await User.findOne({ email }).lean();
      const queued = await until(
        () =>
          NotificationJob.findOne({ recipient: user._id, origin: 'security' })
            .select('+secret')
            .lean(),
        { label: 'security job' },
      );
      const payload = openPayload(ctx.env, queued.secret);
      const token = decodeURIComponent(String(payload?.path ?? '').split('#token=')[1] ?? '');
      ctx.shared.securitySecrets = [...(ctx.shared.securitySecrets ?? []), token];
      ctx.check('verification job queued for n8n as a security job', queued.owner === 'n8n', {
        owner: queued.owner,
        template: queued.template,
      });
      const before = ctx.sim.requests.length;
      const wf = await ctx.restCall('GET', `/workflows/${WF.W13}`);
      await ctx.restCall('POST', `/workflows/${WF.W13}/activate`, { versionId: wf.versionId });
      await ctx.trigger('security-delivery');
      const done = await until(
        async () => {
          const j = await NotificationJob.findById(queued._id).select('+secret').lean();
          return ['delivered', 'failed', 'uncertain', 'suppressed'].includes(j.status) ? j : null;
        },
        { ms: 90_000, label: 'security job finalised' },
      );
      const sent = ctx.sim.requests.slice(before).filter((r) => r.provider === 'brevo');
      const expectedLink = `http://127.0.0.1:5173/verify-email#token=${token}`;
      const linkHash = createHashHex(expectedLink);
      ctx.check(
        'delivered exactly once through Brevo (simulated)',
        done.status === 'delivered' && sent.length === 1,
        {
          status: done.status,
          brevoRequests: sent.length,
        },
      );
      ctx.check(
        'the one-time link arrived intact (digest match; the simulator keeps no text)',
        sent.length === 1 && sent[0].linkHashes.includes(linkHash),
        { links: sent[0]?.linkHashes?.length ?? 0 },
      );
      ctx.check('sealed link wiped from the job once delivered', !done.secret, {
        secretPresent: Boolean(done.secret),
      });
      const used = await api.post('/auth/email/verify', { token });
      const again = await api.post('/auth/email/verify', { token });
      const after = await User.findById(user._id).lean();
      ctx.check(
        'the delivered link confirms the address once, then is refused',
        used.status === 200 && Boolean(after.emailVerifiedAt) && again.status >= 400,
        { first: used.status, second: again.status, secondCode: again.body?.error?.code },
      );

      // 2) Wake-up path: a password reset is delivered without waiting for the schedule.
      const reqBefore = ctx.sim.requests.length;
      const wakeStarted = Date.now();
      await must(api.post('/auth/password/forgot', { email }), 202);
      const reset = await until(
        () =>
          NotificationJob.findOne({
            recipient: user._id,
            origin: 'security',
            'security.purpose': 'password_reset',
            status: 'delivered',
          }).lean(),
        { ms: 45_000, label: 'reset delivered' },
      );
      const webhookRuns = ctx
        .executions()
        .filter((e) => e.workflowId === WF.W13 && e.mode === 'webhook').length;
      ctx.check(
        'reset link delivered after the signed wake-up',
        Boolean(reset) && webhookRuns > 0,
        {
          seconds: Math.round((Date.now() - wakeStarted) / 1000),
          w13WebhookRuns: webhookRuns,
          brevoRequests: ctx.sim.requests.slice(reqBefore).filter((r) => r.provider === 'brevo')
            .length,
        },
      );
      // 3) A forged wake-up is refused by n8n's JWT check (and could only trigger a claim anyway).
      const forged = await ctx.postWebhook(
        'rentflow-security',
        'authorization',
        `Bearer ${ctx.signPush({ eventId: 'security-wake', type: 'security.wake' }, { secret: ctx.secrets.wrong })}`,
        { wake: true },
      );
      ctx.check('wake-up signed with an unknown key is refused', forged !== 202 && forged < 500, {
        status: forged,
      });
      // 4) Sent by n8n through Brevo, not by RentFlow's own (capture) sender.
      const captured = await CapturedMessage.countDocuments({ job: done._id });
      ctx.check(
        'sent by n8n (owner n8n, provider brevo); the Express sender captured nothing',
        done.owner === 'n8n' && done.provider === 'brevo' && captured === 0,
        { owner: done.owner, provider: done.provider, captured },
      );
      return { job: { status: done.status, template: done.template }, webhookRuns };
    },
  },
  // ==== Batch F: Flo on WhatsApp through the real n8n runtime (F1 → RentFlow → S5X → WAHA sim) ====
  {
    name: 'flo-conversations',
    title:
      'Flo replies: event-driven, concurrent, during quiet hours, outside proactive quotas; latency measured end to end',
    verifies: [
      'Conversational replies are not blocked by quiet hours or notification limits',
      'Event-driven near-real-time delivery (no one-minute schedule)',
      'Concurrent independent conversations',
      'Shared transport gate between WhatsApp sends',
      'Webhook duplication: one inbound, one reply',
      'Proactive notifications still wait for quiet hours',
    ],
    async run(ctx) {
      const { fx } = ctx.shared;
      await drainWhatsapp(ctx);
      await simReset(ctx.sim);
      await updateDeliveryControl(
        {
          quietHours: { enabled: true, start: '00:00', end: '23:59' },
          pacing: { whatsapp: { minIntervalSeconds: 30, maxPerHour: 1, maxPerDay: 1 } },
          recipientLimits: { whatsapp: { perDay: 1 } },
        },
        { env: ctx.env, by: 'phase2-harness' },
      );
      await resetWhatsappGates();
      try {
        // 1. Five independent customers write at the same moment.
        const senders = Array.from({ length: 5 }, (_, i) => floPhone(i));
        const before = wahaSends(ctx);
        const started = {};
        const statuses = await Promise.all(
          senders.map((phone) => {
            started[phone] = Date.now();
            return postFlo(ctx, floEvent({ phone, text: `Do you rent tripods? (${phone})` }));
          }),
        );
        ctx.check(
          'F1 accepted all five webhooks',
          statuses.every((st) => st === 200),
          statuses,
        );
        const arrivals = await until(
          async () => {
            const got = ctx.sim.requests.filter((x) => x.provider === 'waha').slice(before);
            return got.length >= 5 ? got : null;
          },
          { ms: 90_000, label: 'five Flo replies at the WAHA simulator' },
        );
        await sleep(3000);
        const latencies = senders.map((phone) => {
          const hit = arrivals.find((x) => x.recipientHash === simHash(chatIdOf(phone)));
          return hit ? new Date(hit.at).getTime() - started[phone] : null;
        });
        const sorted = latencies.filter((x) => x !== null).sort((a, b) => a - b);
        const gaps = secondsBetween(arrivals.slice(0, 5).map((x) => x.at));
        ctx.check(
          'five replies sent during quiet hours, with proactive 1/hour, 1/day and 1/recipient limits set',
          sorted.length === 5,
          { latencies },
        );
        ctx.check(
          'no duplicate send: exactly one WAHA request per conversation',
          ctx.sim.requests.filter((x) => x.provider === 'waha').slice(before).length === 5,
        );
        ctx.check(
          'shared transport gate: consecutive provider arrivals ≥ 1.9 s apart (2 s gap)',
          gaps.every((g) => g >= 1.9),
          { gapsSeconds: gaps },
        );
        ctx.check(
          'near-real-time: every reply well under the old 30 s proactive interval × queue (max < 30 s)',
          sorted[sorted.length - 1] < 30_000,
          { latencyMs: sorted },
        );

        // 2. The same customer keeps talking: several replies in one day despite perDay = 1.
        const talker = senders[0];
        const t2 = [];
        for (const text of ['And microphones?', 'What about lights?']) {
          const b = wahaSends(ctx);
          const t = Date.now();
          await postFlo(ctx, floEvent({ phone: talker, text }));
          await until(async () => (wahaSends(ctx) > b ? true : null), {
            ms: 60_000,
            label: 'follow-up reply',
          });
          t2.push(Date.now() - t);
        }
        ctx.check(
          'a follow-up conversation is answered each time (no per-recipient cap)',
          t2.length === 2,
          {
            followUpLatencyMs: t2,
          },
        );

        // 3. WAHA delivers the same webhook twice (retry): one inbound, one reply.
        const dupPhone = floPhone(9);
        const raw = floEvent({ phone: dupPhone, text: 'Duplicate delivery test' });
        const b3 = wahaSends(ctx);
        await Promise.all([postFlo(ctx, raw), postFlo(ctx, raw), postFlo(ctx, raw)]);
        await until(async () => (wahaSends(ctx) > b3 ? true : null), {
          ms: 60_000,
          label: 'reply to duplicated webhook',
        });
        await sleep(6000);
        const providerId = JSON.parse(raw.toString()).payload.id;
        ctx.check(
          'duplicated webhook → one inbound message and exactly one reply',
          (await WhatsappInbound.countDocuments({ providerMessageId: providerId })) === 1 &&
            wahaSends(ctx) - b3 === 1,
          { sends: wahaSends(ctx) - b3 },
        );

        // 4. Proactive notifications are still held by quiet hours meanwhile.
        const res = await fx.book('bilal');
        const ev = await fx.latestEvent(res._id, 'reservation.created');
        await dispatched(ev._id);
        const b4 = wahaSends(ctx);
        await ctx.trigger('whatsapp-dispatcher');
        await sleep(5000);
        const proactive = (await jobsFor(ev._id)).find((j) => j.channel === 'whatsapp');
        ctx.check(
          'the proactive WhatsApp notification is NOT sent during quiet hours',
          wahaSends(ctx) === b4 && proactive && proactive.status !== 'delivered',
          { status: proactive?.status, reason: proactive?.deferral?.reason ?? null },
        );
        const replies = await NotificationJob.find({ origin: 'conversation' }).lean();
        ctx.check(
          'every Flo reply delivered with one attempt (pacing/gate used no attempt)',
          replies.length >= 8 &&
            replies.every((j) => j.status === 'delivered' && j.attemptCount === 1),
          replies.map((j) => ({ status: j.status, attempts: j.attemptCount })),
        );
        return {
          concurrentSenders: 5,
          latencyMs: {
            each: latencies,
            min: sorted[0],
            median: sorted[2],
            max: sorted[4],
          },
          providerArrivalGapsSeconds: gaps,
          followUpLatencyMs: t2,
        };
      } finally {
        // Restore the harness fixture limits (fixtures()), not the production defaults: later
        // scenarios and the drain below rely on them.
        await updateDeliveryControl(
          {
            quietHours: { enabled: false },
            pacing: { whatsapp: { maxPerHour: 200, maxPerDay: 1000 } },
            recipientLimits: { whatsapp: { perDay: 50 } },
          },
          { env: ctx.env, by: 'phase2-harness' },
        );
        await fastWhatsapp();
        await drainWhatsapp(ctx);
      }
    },
  },
  {
    name: 'flo-failures',
    title:
      'Flo replies under failure: WAHA session down, uncertain send, interrupted processing, forged webhooks, execution-data privacy',
    verifies: [
      'Unavailable provider: reply waits, recovered by F3, sent once',
      'Uncertain WAHA result is never resent',
      'Interrupted processing recovered by F2',
      'WAHA HMAC and webhook token enforced through the real F1',
      'No message text in n8n execution data',
    ],
    async run(ctx) {
      await simReset(ctx.sim);
      await resetWhatsappGates();
      const observed = {};
      // 1. WAHA session down: the reply is deferred (certainly not sent), then F3 recovers it.
      await simSession(ctx.sim, 'STOPPED');
      const p1 = floPhone(20);
      const b1 = wahaSends(ctx);
      await postFlo(ctx, floEvent({ phone: p1, text: 'Session down test' }));
      const deferred = await until(
        async () =>
          (await NotificationJob.findOne({ origin: 'conversation', status: 'deferred' }).lean()) ??
          null,
        { ms: 60_000, label: 'deferred reply while WAHA is down' },
      );
      ctx.check('WAHA down → reply deferred, nothing sent', wahaSends(ctx) === b1, {
        reason: deferred.lastError?.code ?? deferred.deferral?.reason,
      });
      await simSession(ctx.sim, 'WORKING');
      await NotificationJob.updateOne(
        { _id: deferred._id },
        { $set: { nextAttemptAt: new Date() } },
      );
      await ctx.trigger('flo-whatsapp-replies');
      await until(
        async () =>
          (await NotificationJob.findById(deferred._id).lean()).status === 'delivered' || null,
        { ms: 60_000, label: 'recovered reply' },
      );
      ctx.check('F3 recovery sends it exactly once', wahaSends(ctx) - b1 === 1);

      // 2. Uncertain send (timeout after WAHA accepted): never resent.
      await simScript(ctx.sim, 'whatsapp', ['timeoutAfter', 'accept']);
      const p2 = floPhone(21);
      const b2 = wahaSends(ctx);
      await postFlo(ctx, floEvent({ phone: p2, text: 'Timeout test' }));
      const uncertain = await until(
        async () =>
          (await NotificationJob.findOne({ origin: 'conversation', status: 'uncertain' }).lean()) ??
          null,
        { ms: 90_000, label: 'uncertain reply' },
      );
      await NotificationJob.updateMany(
        { origin: 'conversation', status: 'uncertain' },
        { $set: { nextAttemptAt: new Date() } },
      );
      await ctx.trigger('flo-whatsapp-replies');
      await sleep(5000);
      ctx.check('uncertain reply is not resent by F3', wahaSends(ctx) - b2 === 1, {
        status: uncertain.status,
      });
      await simScript(ctx.sim, 'whatsapp', ['accept']);

      // 3. Interrupted processing: the chat is busy (another run holds its lock) → F2 recovers.
      const p3 = floPhone(22);
      await postFlo(ctx, floEvent({ phone: p3, text: 'Warm-up' }));
      await sleep(4000);
      const { phoneHash } = await import('../../../../backend/src/modules/whatsapp/secrets.js');
      const contact = await WhatsappContact.findOne({ phoneHash: phoneHash(ctx.env, p3) }).lean();
      await WhatsappContact.updateOne(
        { _id: contact._id },
        { $set: { busyUntil: new Date(Date.now() + 60_000), busyToken: 'harness' } },
      );
      const b3 = wahaSends(ctx);
      await postFlo(ctx, floEvent({ phone: p3, text: 'Interrupted test' }));
      await sleep(5000);
      ctx.check('while the chat is locked nothing is processed or sent', wahaSends(ctx) === b3);
      await WhatsappContact.updateOne(
        { _id: contact._id },
        { $set: { busyUntil: null, busyToken: null } },
      );
      await ctx.trigger('flo-whatsapp-sweep');
      await until(
        async () =>
          (await NotificationJob.countDocuments({
            origin: 'conversation',
            'conversation.contact': contact._id,
            status: op({ $in: ['pending', 'delivered'] }),
          })) >= 2 || null,
        { ms: 60_000, label: 'sweep processed the stuck message' },
      );
      await ctx.trigger('flo-whatsapp-replies');
      await until(async () => (wahaSends(ctx) > b3 ? true : null), {
        ms: 60_000,
        label: 'reply after sweep',
      });
      ctx.check('F2 sweep + F3 recovery answer the interrupted message', wahaSends(ctx) - b3 === 1);

      // 4. Forged webhooks through the real F1.
      const forgedText = `forged-${randomBytes(6).toString('hex')}`;
      const inboundBefore = await WhatsappInbound.countDocuments();
      const p4 = floPhone(23);
      const badHmac = await postFlo(ctx, floEvent({ phone: p4, text: forgedText }), {
        hmac: 'f'.repeat(128),
      });
      const badToken = await postFlo(ctx, floEvent({ phone: p4, text: forgedText }), {
        token: 'wrong-token',
      });
      await sleep(4000);
      ctx.check(
        'wrong webhook token refused by n8n; wrong HMAC refused by RentFlow; nothing stored',
        badToken === 403 &&
          badHmac === 200 &&
          (await WhatsappInbound.countDocuments()) === inboundBefore,
        { badToken, badHmac },
      );
      observed.forged = { badToken, badHmac };

      // 5. Execution-data privacy: no message text in n8n's database for F1/F3 runs.
      const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
      try {
        const rows = (t) =>
          db.prepare('SELECT COUNT(*) AS n FROM execution_data WHERE data LIKE ?').get(`%${t}%`).n;
        const texts = [
          'Session down test',
          'Timeout test',
          'Interrupted test',
          'Do you rent tripods?',
        ];
        const found = await until(
          async () => {
            const counts = texts.map(rows);
            return counts.every((n) => n === 0) ? counts : null;
          },
          { ms: 180_000, every: 10_000, label: 'no message text in execution data' },
        ).catch(() => texts.map(rows));
        ctx.check(
          'no customer message text kept in n8n execution data (F1/F3/S5X keep none)',
          found.every((n) => n === 0),
          { counts: found },
        );
      } finally {
        db.close();
      }
      return observed;
    },
  },
  {
    name: 'security-final',
    title:
      'Environment access blocked in n8n; no secret in the n8n database, log or workflow exports',
    verifies: [
      'Environment access blocked',
      'No secrets in exports, data tables or execution data',
    ],
    async run(ctx) {
      const probe = await ctx.trigger('env-probe');
      const p = Array.isArray(probe.body) ? probe.body[0] : probe.body;
      ctx.check('$env access in a Code node is denied', p?.viaEnv?.blocked === true, p?.viaEnv);
      const leaked =
        p?.viaProcess?.value &&
        process.env.PATH &&
        p.viaProcess.value === String(process.env.PATH).slice(0, 4);
      ctx.check('process.env does not expose the host environment', !leaked, p?.viaProcess);
      const values = Object.entries(ctx.secrets)
        .filter(([k]) => k !== 'encryption')
        .map(([k, v]) => [k, Buffer.from(v)]);
      const repoWorkflows = path.resolve(import.meta.dirname, '..', 'workflows');
      const files = [ctx.dbPath, `${ctx.dbPath}-wal`, ctx.n8nLog]
        .concat(
          readdirSync(path.join(ctx.userFolder, 'workflows')).map((f) =>
            path.join(ctx.userFolder, 'workflows', f),
          ),
        )
        .concat(readdirSync(repoWorkflows).map((f) => path.join(repoWorkflows, f)))
        .filter((f) => existsSync(f));
      const scan = () => {
        const found = [];
        for (const f of files) {
          if (!existsSync(f)) continue;
          const buf = readFileSync(f);
          for (const [k, v] of values)
            if (buf.indexOf(v) !== -1) found.push({ file: path.basename(f), secret: k });
        }
        return found;
      };
      // Outbound credentials (RentFlow signing/bearer, Brevo, WAHA) and — Phase 2B — the event
      // push signing secret (never transmitted any more) must never appear anywhere.
      const OUTBOUND = ['core', 'receipts', 'brevoKey', 'wahaKey', 'wrong'];
      const NEVER_SENT = ['eventWebhook'];
      const INBOUND = ['brevoWebhook', 'wahaWebhook'];
      const hits = scan();
      ctx.check(
        'no outbound credential (RentFlow core/receipts, Brevo, WAHA) in n8n DB / WAL / log / exports',
        !hits.some((h) => OUTBOUND.includes(h.secret)),
        { scanned: files.length, hits },
      );
      ctx.check(
        'event push signing secret: in no n8n DB page, WAL, log, export, execution row or data table',
        !hits.some((h) => NEVER_SENT.includes(h.secret)),
        { scanned: files.length, hits: hits.filter((h) => NEVER_SENT.includes(h.secret)) },
      );
      // Push JWTs that may sit in n8n's storage are single-use and expire after 60 s.
      const pushTokens = (() => {
        const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
        try {
          const rows = db
            .prepare(
              'SELECT d.data AS data, e.workflowId AS wf FROM execution_data d JOIN execution_entity e ON e.id = d.executionId',
            )
            .all();
          const found = new Map();
          const wfName = Object.fromEntries(Object.entries(WF).map(([k, v]) => [v, k]));
          for (const r of rows)
            for (const m of String(r.data).matchAll(
              /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{20,}/g,
            ))
              found.set(m[0], wfName[r.wf] ?? r.wf);
          return [...found];
        } finally {
          db.close();
        }
      })();
      const nowSec = Math.floor(Date.now() / 1000);
      const tokenStates = await Promise.all(
        pushTokens.map(async ([t, workflow]) => {
          const c = JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString());
          const consumed = Boolean(await IntegrationNonce.exists({ _id: `event-push:${c.jti}` }));
          return {
            token: t,
            workflow,
            // Milestone A: W13 wake-ups carry no data and authorise nothing but "look for work
            // now"; RentFlow never consumes them. They are checked separately below.
            wake: c.etype === 'security.wake' && c.evt === 'security-wake',
            expired: c.exp <= nowSec,
            consumed,
            lifetime: c.exp - c.iat,
          };
        }),
      );
      const pushes = tokenStates.filter((x) => !x.wake);
      const wakes = tokenStates.filter((x) => x.wake);
      const byWorkflow = {};
      for (const x of tokenStates) byWorkflow[x.workflow] = (byWorkflow[x.workflow] ?? 0) + 1;
      const view = ({ token: _t, ...rest }) => rest;
      ctx.check(
        'every event push token (JWT) found in n8n execution data is already consumed by RentFlow (replay refused) or expired',
        pushes.every((x) => x.expired || x.consumed) && tokenStates.every((x) => x.lifetime <= 60),
        {
          tokensFound: pushes.length,
          wakeUpTokensFound: wakes.length,
          byWorkflow,
          notExpired: pushes.filter((x) => !x.expired).map(view),
          unexpiredButConsumed: pushes.filter((x) => !x.expired && x.consumed).length,
          lifetimes: [...new Set(tokenStates.map((x) => x.lifetime))],
        },
      );
      const wakeRows = () => {
        const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
        try {
          return wakes.reduce(
            (n, w) =>
              n +
              db
                .prepare('SELECT COUNT(*) AS n FROM execution_data WHERE data LIKE ?')
                .get(`%${w.token}%`).n,
            0,
          );
        } finally {
          db.close();
        }
      };
      // Provider webhook header tokens (Brevo, WAHA — unchanged in Phase 2B): n8n's Webhook node puts request headers into the trigger
      // output. Entry workflows save nothing, but n8n writes the execution first and then
      // (soft-, then hard-) deletes it. Measured, not hidden: see the Phase 2 document.
      const logicalRows = () => {
        const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
        try {
          return INBOUND.map((k) => ({
            secret: k,
            rows: db
              .prepare('SELECT COUNT(*) AS n FROM execution_data WHERE data LIKE ?')
              .get(`%${ctx.secrets[k]}%`).n,
          }));
        } finally {
          db.close();
        }
      };
      const secretRows = () => {
        const db = new DatabaseSync(ctx.dbPath, { readOnly: true });
        try {
          return (ctx.shared.securitySecrets ?? [])
            .filter(Boolean)
            .reduce(
              (n, t) =>
                n +
                db
                  .prepare('SELECT COUNT(*) AS n FROM execution_data WHERE data LIKE ?')
                  .get(`%${t}%`).n,
              0,
            );
        } finally {
          db.close();
        }
      };
      const beforePrune = logicalRows();
      const secretRowsBefore = secretRows();
      await sleep(150_000); // hard-delete interval 1 min (buffer 0) in this environment
      const afterPrune = logicalRows();
      const secretRowsAfter = secretRows();
      const wakeRowsAfter = wakeRows();
      ctx.check(
        'W13 wake-up tokens (no data, 60 s): no execution row keeps them once unsaved runs are hard-deleted',
        wakeRowsAfter === 0,
        { wakeUpTokens: wakes.length, rowsAfter: wakeRowsAfter },
      );
      ctx.check(
        'one-time links/codes (Milestone A): no execution row holds them once unsaved runs are hard-deleted',
        secretRowsAfter === 0,
        {
          secrets: (ctx.shared.securitySecrets ?? []).length,
          rowsBefore: secretRowsBefore,
          rowsAfter: secretRowsAfter,
        },
      );
      ctx.check(
        'provider webhook tokens (Brevo/WAHA): no execution row keeps them once n8n hard-deletes unsaved runs',
        afterPrune.every((r) => r.rows === 0),
        { beforePrune, afterPrune },
      );
      const bytesAfter = scan().filter((h) => INBOUND.includes(h.secret));
      return {
        envProbe: p,
        scannedFiles: files.map((f) => path.basename(f)),
        hits,
        webhookTokenRows: { beforePrune, afterPrune },
        webhookTokenBytesAfterPrune: bytesAfter,
      };
    },
  },
];
