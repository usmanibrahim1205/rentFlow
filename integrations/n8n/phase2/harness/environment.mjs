/**
 * Automation Phase 2 — ISOLATED test environment (development only).
 *
 * Starts, all on 127.0.0.1 and all temporary:
 *   - an in-memory MongoDB replica set (a separate, throw-away database — never a real one);
 *   - the real RentFlow API with n8n as delivery owner AND event router (only in this database);
 *   - RentFlow's own automation cycle (event processing, webhook push, lease recovery) without
 *     its reminder/waitlist timers — those are triggered by n8n W3/W5 here;
 *   - the Phase 2 provider simulator (Brevo + WAHA; no outbound client exists in it);
 *   - a real n8n 2.49.6 runtime in an isolated user folder (SQLite; Postgres is the hosted
 *     target), with encrypted credentials, N8N_BLOCK_ENV_ACCESS_IN_NODE=true and Asia/Karachi.
 *
 * Every secret is random per run, lives only in this process and in n8n's encrypted store, and
 * is deleted with the temporary folders. Nothing here touches the normal application database.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../../../../backend/src/app.js';
import { connectDatabase, disconnectDatabase } from '../../../../backend/src/config/database.js';
import { loadEnv } from '../../../../backend/src/config/env.js';
import { createProviders } from '../../../../backend/src/modules/automation/providers.js';
import { createEventNotifier } from '../../../../backend/src/modules/automation/handoff.js';
import { signEventPush } from '../../../../backend/src/modules/automation/integrationAuth.js';
import { runAutomationCycle } from '../../../../backend/src/modules/automation/runner.js';
import { CRED, WF } from '../ids.mjs';
import { startPhase2Simulator } from '../simulator/providerSimulator.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PHASE2 = path.resolve(HERE, '..');
export const API_PORT = 5241;
export const N8N_PORT = 5691;
const rnd = (n = 32) => randomBytes(n).toString('base64url');

/**
 * `live` (Phase 4, optional): `{ senderEmail, senderName, recipient }`. E-mail then goes to the REAL
 * Brevo API (https://api.brevo.com) and RentFlow allows a live send only to `recipient`. The Brevo
 * API key is NOT handled here: the credential is created with a placeholder and the operator enters
 * the real key in this instance's n8n editor (encrypted by n8n; the instance is deleted afterwards).
 * WhatsApp stays on the simulator. `publishOnly` limits which workflows are published.
 */
export async function startEnvironment({
  runtimeDir,
  log = console.log,
  ownerPassword = null,
  live = null,
  liveWhatsapp = null,
  publishOnly = null,
}) {
  const N8N_BIN = path.join(runtimeDir, 'node_modules', 'n8n', 'bin', 'n8n');
  const secrets = {
    core: rnd(),
    receipts: rnd(),
    eventWebhook: rnd(),
    brevoWebhook: rnd(),
    wahaWebhook: rnd(),
    // Batch E (Flo on WhatsApp): its own webhook token, conversation credential and the
    // WAHA webhook HMAC key (WAHA signs the raw body; RentFlow verifies it).
    wahaInboundWebhook: rnd(),
    conversation: rnd(),
    wahaHmac: rnd(),
    testTrigger: rnd(),
    wrong: rnd(),
    brevoKey: `sim-brevo-${rnd(12)}`,
    wahaKey: `sim-waha-${rnd(12)}`,
    encryption: randomBytes(24).toString('hex'),
  };

  // ---- RentFlow (isolated database) --------------------------------------------------------
  const replSet = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: 'wiredTiger' },
  });
  const uri = new URL(replSet.getUri());
  uri.pathname = '/rentflow_phase2_n8n';
  const uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-n8n-p2-up-'));
  const sim = await startPhase2Simulator({ brevoKey: secrets.brevoKey, wahaKey: secrets.wahaKey });
  const env = loadEnv({
    NODE_ENV: 'development',
    PORT: String(API_PORT),
    MONGODB_URI: uri.toString(),
    CLIENT_ORIGINS: 'http://127.0.0.1:5173',
    JWT_SECRET: randomBytes(32).toString('hex'),
    CSRF_SECRET: randomBytes(32).toString('hex'),
    API_RATE_LIMIT_MAX: '100000',
    REGISTER_RATE_LIMIT_MAX: '100', // the harness registers several test customers from 127.0.0.1
    UPLOAD_DIR: uploadDir,
    EMAIL_PROVIDER: 'capture', // the Express sender: must never deliver while n8n owns delivery
    WHATSAPP_PROVIDER: 'capture',
    AUTOMATION_WORKER_ENABLED: 'false', // the harness runs RentFlow's cycle itself (below)
    DELIVERY_OWNER: 'n8n',
    N8N_SERVICE_TOKEN: secrets.core,
    N8N_RECEIPTS_TOKEN: secrets.receipts,
    N8N_CONVERSATION_TOKEN: secrets.conversation,
    FLO_WHATSAPP_ENABLED: 'true',
    FLO_WHATSAPP_SESSIONS: 'default',
    // Batch F: Flo scenarios use the deterministic mock AI (no Gemini call from the harness).
    AI_PROVIDER: 'mock',
    AI_USER_REQUESTS_PER_MINUTE: '120',
    AI_USER_REQUESTS_PER_DAY: '10000',
    FLO_WHATSAPP_PUBLIC_PER_10_MIN: '100',
    FLO_WHATSAPP_PUBLIC_PER_DAY: '1000',
    FLO_WHATSAPP_GLOBAL_PER_HOUR: '10000',
    FLO_WHATSAPP_GLOBAL_PER_DAY: '10000',
    WAHA_WEBHOOK_HMAC_KEY: secrets.wahaHmac,
    N8N_EVENT_WEBHOOK_URL: `http://127.0.0.1:${N8N_PORT}/webhook/rentflow-event`,
    N8N_EVENT_WEBHOOK_TOKEN: secrets.eventWebhook,
    // Milestone A: data-less signed wake-up for W13 (account-security delivery).
    N8N_SECURITY_WEBHOOK_URL: `http://127.0.0.1:${N8N_PORT}/webhook/rentflow-security`,
    N8N_ALLOWED_IPS: '127.0.0.1, ::1',
    N8N_AUTH_FAILURE_LIMIT: '1000',
    N8N_RATE_LIMIT_PER_MINUTE: '5000',
    APP_BASE_URL: 'http://127.0.0.1:5173',
    ...(live && {
      N8N_LIVE_EMAIL_ENABLED: 'true',
      N8N_LIVE_EMAIL_TEST_RECIPIENTS: live.recipient,
    }),
    // Milestone B (optional): ONE authorised test number for the operator's own WAHA.
    ...(liveWhatsapp && {
      N8N_LIVE_WHATSAPP_ENABLED: 'true',
      N8N_LIVE_WHATSAPP_TEST_RECIPIENTS: liveWhatsapp.recipient,
    }),
  });
  await connectDatabase(env.MONGODB_URI);
  const providers = createProviders(env);
  const app = createApp(env, { providers });
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  const server = app.listen(API_PORT, '127.0.0.1');
  const realNotifier = createEventNotifier(env);
  // `cycle.push = false` simulates a lost webhook push (n8n down / network) for the fallback test.
  const notifier = (args) =>
    cycle.push ? realNotifier(args) : Promise.resolve({ ok: false, error: 'HARNESS_DROPPED' });

  // RentFlow's own cycle (what the API process runs): event processing + webhook push,
  // lease recovery, owner adoption and the Express sender (which must deliver nothing).
  const cycleState = { lastReminders: new Date(8.64e15), lastWaitlist: new Date(8.64e15) };
  const cycle = { running: false, enabled: true, push: true, delivered: 0, runs: 0 };
  const runCycle = async () => {
    if (cycle.running || !cycle.enabled) return null;
    cycle.running = true;
    try {
      const r = await runAutomationCycle({
        env,
        providers,
        worker: 'harness',
        state: cycleState,
        notifier,
      });
      cycle.delivered += r.delivered;
      cycle.runs += 1;
      return r;
    } finally {
      cycle.running = false;
    }
  };
  const cycleTimer = setInterval(
    () => runCycle().catch((e) => log(`cycle error: ${e.message}`)),
    1500,
  );

  // ---- n8n (isolated user folder) ----------------------------------------------------------
  const userFolder = await mkdtemp(path.join(os.tmpdir(), 'rentflow-n8n-p2-home-'));
  const n8nLog = path.join(userFolder, 'n8n.log');
  const n8nEnv = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(([k]) => !/token|secret|key|password/i.test(k)),
    ),
    N8N_USER_FOLDER: userFolder,
    N8N_ENCRYPTION_KEY: secrets.encryption,
    N8N_PORT: String(N8N_PORT),
    N8N_LISTEN_ADDRESS: '127.0.0.1',
    N8N_HOST: '127.0.0.1',
    N8N_PROTOCOL: 'http',
    WEBHOOK_URL: `http://127.0.0.1:${N8N_PORT}/`,
    N8N_SECURE_COOKIE: 'false',
    DB_TYPE: 'sqlite',
    DB_SQLITE_POOL_SIZE: '4',
    GENERIC_TIMEZONE: 'Asia/Karachi',
    TZ: 'Asia/Karachi',
    N8N_BLOCK_ENV_ACCESS_IN_NODE: 'true',
    N8N_DIAGNOSTICS_ENABLED: 'false',
    N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
    N8N_TEMPLATES_ENABLED: 'false',
    N8N_PERSONALIZATION_ENABLED: 'false',
    N8N_COMMUNITY_PACKAGES_ENABLED: 'false',
    N8N_PUBLIC_API_DISABLED: 'true',
    N8N_RUNNERS_ENABLED: 'true',
    // Evidence: this isolated run keeps successful executions so they can be inspected. The
    // production profile keeps NONE on success (personal data) — see docs/AUTOMATION-N8N-PHASE2.md.
    EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'all',
    EXECUTIONS_DATA_SAVE_ON_ERROR: 'all',
    EXECUTIONS_DATA_SAVE_MANUAL_EXECUTIONS: 'true',
    EXECUTIONS_DATA_PRUNE: 'true',
    EXECUTIONS_DATA_MAX_AGE: '336',
    // Unsaved executions (webhook entry workflows) are soft-deleted first; remove them at once.
    EXECUTIONS_DATA_HARD_DELETE_BUFFER: '0',
    EXECUTIONS_DATA_PRUNE_HARD_DELETE_INTERVAL: '1',
    N8N_LOG_LEVEL: 'warn',
  };
  const cli = (args, { allowFail = false } = {}) => {
    const r = spawnSync(process.execPath, [N8N_BIN, ...args], {
      env: n8nEnv,
      encoding: 'utf8',
      timeout: 180_000,
    });
    if (r.status !== 0 && !allowFail)
      throw new Error(`n8n ${args[0]} failed: ${(r.stderr || r.stdout).slice(-800)}`);
    return `${r.stdout}\n${r.stderr}`;
  };

  // Workflows: the TEST profile (adds harness triggers), settings pointing at the simulator.
  const wfDir = path.join(userFolder, 'workflows');
  const settingsFile = path.join(userFolder, 'settings.json');
  writeFileSync(
    settingsFile,
    JSON.stringify({
      rentflow_origin: `http://127.0.0.1:${API_PORT}`,
      brevo_base_url: sim.url,
      waha_base_url: sim.url,
      sender_email: 'notifications@rentflow.invalid',
      sender_name: 'RentFlow (simulated)',
      app_base_url: 'http://127.0.0.1:5173',
      ...(live && {
        email_provider_mode: 'live',
        brevo_base_url: 'https://api.brevo.com',
        sender_email: live.senderEmail,
        sender_name: live.senderName || 'RentFlow',
        ...(live.templateIdsPath && {
          app_base_url: 'https://rentflow.software',
          test_brevo_invoice_pdf: live.invoicePdf ?? '',
        }),
      }),
      ...(liveWhatsapp && {
        whatsapp_provider_mode: 'live',
        waha_base_url: liveWhatsapp.baseUrl,
        waha_session: liveWhatsapp.session,
      }),
    }),
  );
  const build = spawnSync(
    process.execPath,
    [
      path.join(PHASE2, 'build-workflows.mjs'),
      '--profile',
      'test',
      '--out',
      wfDir,
      '--settings',
      settingsFile,
      ...(live?.templateIdsPath ? ['--brevo-template-ids', live.templateIdsPath] : []),
    ],
    { encoding: 'utf8' },
  );
  if (build.status !== 0) throw new Error(build.stderr);

  // Credentials: plain values go to n8n's importer once, which encrypts them with
  // N8N_ENCRYPTION_KEY; the temporary file is removed immediately afterwards.
  const restricted = { allowedHttpRequestDomains: 'domains', allowedDomains: '127.0.0.1' };
  const credentialsFile = path.join(userFolder, 'credentials.tmp.json');
  const credentialValues = {
    coreHmac: { hmacSecret: secrets.core },
    coreBearer: { token: secrets.core, ...restricted },
    receiptsHmac: { hmacSecret: secrets.receipts },
    receiptsBearer: { token: secrets.receipts, ...restricted },
    // Phase 2B: the push signing secret, verified natively by the Webhook node's JWT Auth.
    eventWebhook: { keyType: 'passphrase', secret: secrets.eventWebhook, algorithm: 'HS256' },
    brevoWebhook: { name: 'X-RentFlow-Webhook-Token', value: secrets.brevoWebhook },
    wahaWebhook: { name: 'X-RentFlow-Webhook-Token', value: secrets.wahaWebhook },
    wahaInboundWebhook: { name: 'X-RentFlow-Webhook-Token', value: secrets.wahaInboundWebhook },
    conversationHmac: { hmacSecret: secrets.conversation },
    conversationBearer: { token: secrets.conversation, ...restricted },
    // Live: a placeholder only — the operator replaces it in the n8n editor (never seen here).
    brevoApi: live
      ? {
          apiKey: live.apiKey ?? 'REPLACE-IN-N8N-EDITOR',
          allowedHttpRequestDomains: 'domains',
          allowedDomains: 'api.brevo.com',
        }
      : { apiKey: secrets.brevoKey, ...restricted },
    // Live WhatsApp: a placeholder only — the operator types the WAHA key in the n8n editor.
    wahaApi: liveWhatsapp
      ? {
          name: 'X-Api-Key',
          value: 'REPLACE-IN-N8N-EDITOR',
          allowedHttpRequestDomains: 'domains',
          allowedDomains: new URL(liveWhatsapp.baseUrl).hostname,
        }
      : { name: 'X-Api-Key', value: secrets.wahaKey, ...restricted },
    testTrigger: { name: 'X-Harness-Token', value: secrets.testTrigger },
    wrongHmac: { hmacSecret: secrets.wrong },
    wrongBearer: { token: secrets.wrong, ...restricted },
  };
  writeFileSync(
    credentialsFile,
    JSON.stringify(
      Object.entries(CRED).map(([key, c]) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        data: credentialValues[key],
      })),
    ),
  );
  try {
    cli(['import:credentials', `--input=${credentialsFile}`]);
  } finally {
    rmSync(credentialsFile, { force: true });
  }
  cli(['import:workflow', '--separate', `--input=${wfDir}`]);
  const ids = WF;

  // ---- n8n process control (start / crash / restart) --------------------------------------
  let proc = null;
  const startN8n = async () => {
    proc = spawn(process.execPath, [N8N_BIN, 'start'], {
      env: n8nEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks = [];
    proc.stdout.on('data', (d) => chunks.push(d));
    proc.stderr.on('data', (d) => chunks.push(d));
    proc.on('exit', () => writeFileSync(n8nLog, Buffer.concat(chunks), { flag: 'a' }));
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${N8N_PORT}/healthz/readiness`);
        if (res.ok) return;
      } catch {
        /* not up yet */
      }
      await sleep(1000);
    }
    throw new Error('n8n did not become ready');
  };
  /** Hard stop (process killed, no graceful shutdown) — a crash from n8n's point of view. */
  const killN8n = async () => {
    if (!proc) return;
    const p = proc;
    proc = null;
    const gone = new Promise((resolve) => p.once('exit', resolve));
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F']);
    else p.kill('SIGKILL');
    await gone;
  };
  await startN8n();

  // Publishing ("activating") through n8n's local REST API, as an owner account generated for
  // this throw-away instance only (never stored; the instance is deleted at the end).
  // Sub-workflows first: n8n refuses to publish a workflow whose sub-workflows are unpublished.
  const rest = `http://127.0.0.1:${N8N_PORT}/rest`;
  const browserId = rnd(12);
  let cookie = '';
  const restCall = async (method, url, body) => {
    const res = await fetch(`${rest}${url}`, {
      method,
      headers: { 'content-type': 'application/json', cookie, 'browser-id': browserId },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.getSetCookie?.() ?? [];
    if (set.length) cookie = set.map((c) => c.split(';')[0]).join('; ');
    const json = await res.json().catch(() => null);
    if (!res.ok)
      throw new Error(
        `n8n REST ${method} ${url}: ${res.status} ${JSON.stringify(json).slice(0, 300)}`,
      );
    return json?.data ?? json;
  };
  await restCall('POST', '/owner/setup', {
    email: 'harness-owner@rentflow.invalid',
    firstName: 'Harness',
    lastName: 'Owner',
    // Random and never stored, unless a local editor session (screenshots) supplies its own.
    password: ownerPassword ?? `Hx${rnd(18)}9`,
  });
  const publish = async (key) => {
    const wf = await restCall('GET', `/workflows/${WF[key]}`);
    await restCall('POST', `/workflows/${WF[key]}/activate`, { versionId: wf.versionId });
  };
  const order = [
    'S1',
    'S6',
    'S3',
    'S4',
    'S5',
    'S1X',
    'S3X',
    'S4X',
    'S5X',
    // Batch F: Flo on WhatsApp (inbound + event-driven replies, sweep, reply recovery).
    'F1',
    'F2',
    'F3',
    'S2',
    'W12',
    'W0',
    'W1',
    'W2',
    'W3',
    'W4',
    'W5',
    'W6',
    'W7',
    'W8',
    'W9',
    'W13',
    'T1',
    'T2',
    'T3',
    'T4',
  ];
  for (const key of order) if (!publishOnly || publishOnly.includes(key)) await publish(key);

  const trigger = async (slug, body = {}) => {
    const res = await fetch(`http://127.0.0.1:${N8N_PORT}/webhook/rf-test/${slug}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-harness-token': secrets.testTrigger },
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, body: json };
  };
  const postWebhook = async (pathName, headerName, token, body) => {
    const res = await fetch(`http://127.0.0.1:${N8N_PORT}/webhook/${pathName}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(headerName && { [headerName]: token }) },
      body: JSON.stringify(body),
    });
    return res.status;
  };
  /** A push exactly as RentFlow signs it (or with deliberate defects, for negative tests). */
  const signPush = (claims, { now = new Date(), secret = secrets.eventWebhook } = {}) =>
    signEventPush(secret, claims, now);
  const postPush = (body, token) =>
    postWebhook('rentflow-event', token === null ? null : 'authorization', `Bearer ${token}`, body);
  const dbPath = path.join(userFolder, '.n8n', 'database.sqlite');
  const executions = () => {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return db
        .prepare(
          'SELECT id, workflowId, status, mode, startedAt, stoppedAt FROM execution_entity ORDER BY id',
        )
        .all();
    } finally {
      db.close();
    }
  };

  // ---- RentFlow API client (genuine business operations) ------------------------------------
  const client = () => {
    const agent = request.agent(app);
    const csrf = async () => (await agent.get('/api/v1/auth/csrf')).body.csrfToken;
    const send =
      (method) =>
      async (url, body, headers = {}) => {
        const token = await csrf(); // first, so the CSRF cookie is in the jar for the request
        return agent[method](`/api/v1${url}`)
          .set({ ...headers, 'X-CSRF-Token': token })
          .send(body);
      };
    return {
      get: (url) => agent.get(`/api/v1${url}`),
      post: send('post'),
      put: send('put'),
      patch: send('patch'),
    };
  };

  const stop = async () => {
    clearInterval(cycleTimer);
    await killN8n();
    await sim.close();
    await new Promise((resolve) => server.close(resolve));
    await disconnectDatabase();
    await replSet.stop();
    rmSync(uploadDir, { recursive: true, force: true });
  };
  const cleanupN8nFolder = () => rmSync(userFolder, { recursive: true, force: true });

  return {
    env,
    app,
    sim,
    secrets,
    ids,
    userFolder,
    dbPath,
    n8nLog,
    cycle,
    runCycle,
    startN8n,
    killN8n,
    trigger,
    postWebhook,
    signPush,
    postPush,
    executions,
    client,
    cli,
    restCall,
    stop,
    cleanupN8nFolder,
  };
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `check` until it returns a truthy value (or throws after `ms`). */
export async function until(check, { ms = 60_000, every = 500, label = 'condition' } = {}) {
  const deadline = Date.now() + ms;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(every);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
