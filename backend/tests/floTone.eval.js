/**
 * Flo tone — bounded LIVE Gemini evaluation of greetings, tone and formatting on WhatsApp. NOT part of `npm test`
 * (the default include is tests/**\/*.test.js). Run explicitly with a dedicated config.
 * Synthetic data, in-memory MongoDB, simulated n8n calls; nothing is sent on WhatsApp.
 * Hard caps: MAX_REQUESTS Gemini HTTP requests and MAX_INPUT_TOKENS prompt tokens.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseEnv } from 'node:util';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { transferDeliveryOwner, updateDeliveryControl } from '../src/modules/automation/control.js';
import { signIntegrationRequestV2 } from '../src/modules/automation/integrationAuth.js';
import { createProviders } from '../src/modules/automation/providers.js';
import { createAiProvider } from '../src/modules/ai/ai.routes.js';
import { User } from '../src/modules/users/user.model.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { expectStatus } from './inventoryHelpers.js';
import { seedCatalog, signInAs } from './aiHelpers.js';
import { SERVICE_TOKEN } from './automationHelpers.js';
import { at, book, selection } from './reservationHelpers.js';

const MAX_REQUESTS = Number(process.env.FLO_TONE_MAX_REQUESTS) || 24;
const ONLY_URDU = process.env.FLO_TONE_ONLY === 'urdu';
const MAX_INPUT_TOKENS = 110_000;
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const OUT = process.env.FLO_LIVE_OUT;
const HMAC_KEY = 'live-eval-waha-hmac-key-0123456789abcdefABCDEF';
const CONVERSATION_TOKEN = 'live-eval-n8n-conversation-token-0123456789ab';
const SESSION = 'rentflow-live-eval';

const key = parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8')).GEMINI_API_KEY;
const usage = { requests: 0, refused: 0, inputTokens: 0, outputTokens: 0, statuses: {} };
async function budgetedFetch(url, init) {
  if (usage.requests >= MAX_REQUESTS || usage.inputTokens >= MAX_INPUT_TOKENS) {
    usage.refused += 1;
    throw new Error('LIVE_EVAL_BUDGET_EXHAUSTED');
  }
  usage.requests += 1;
  const res = await fetch(url, init);
  usage.statuses[res.status] = (usage.statuses[res.status] ?? 0) + 1;
  try {
    const meta = (await res.clone().json())?.usageMetadata;
    usage.inputTokens += meta?.promptTokenCount ?? 0;
    usage.outputTokens += (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0);
  } catch {
    /* non-JSON error body */
  }
  return res;
}

let app;
let env;
let uploadDir;
let catalog;
const results = [];

beforeAll(async () => {
  await connectTestDatabase();
  uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-flo-tone-'));
  env = testEnv({
    UPLOAD_DIR: uploadDir,
    EMAIL_PROVIDER: 'capture',
    WHATSAPP_PROVIDER: 'capture',
    N8N_SERVICE_TOKEN: SERVICE_TOKEN,
    N8N_CONVERSATION_TOKEN: CONVERSATION_TOKEN,
    APP_BASE_URL: 'https://rentflow.example.test',
    DELIVERY_OWNER: 'n8n',
    AI_PROVIDER: 'gemini',
    GEMINI_API_KEY: key,
    GEMINI_MODEL: MODEL,
    AI_PROVIDER_MAX_RETRIES: '0',
    FLO_WHATSAPP_ENABLED: 'true',
    FLO_WHATSAPP_SESSIONS: SESSION,
    WAHA_WEBHOOK_HMAC_KEY: HMAC_KEY,
  });
  const ai = createAiProvider(env, { fetchImpl: budgetedFetch });
  app = createApp(env, { providers: createProviders(env), aiProvider: ai });
  await transferDeliveryOwner('n8n', { env });
  await updateDeliveryControl({ quietHours: { enabled: false } }, { env });
  const vendor = await signInAs(app, 'vendor');
  catalog = await seedCatalog(vendor.api);
}, 180_000);

afterAll(async () => {
  if (OUT) {
    writeFileSync(
      OUT,
      JSON.stringify({ model: MODEL, ranAt: new Date().toISOString(), usage, results }, null, 2),
    );
  }
  await dropTestDatabase();
  await rm(uploadDir, { recursive: true, force: true });
});

// ---- simulated n8n / WAHA (same signing as the real workflows) ------------------------------
let counter = 0;
const newPhone = () => `+9230${String(Date.now()).slice(-6)}${String(++counter).padStart(2, '0')}`;
const chatOf = (phone) => `${phone.slice(1)}@c.us`;
function n8n(method, url, body) {
  const full = `/api/v1/integrations/n8n${url}`;
  const raw = JSON.stringify(body);
  const ts = String(Date.now());
  const n = randomUUID().replaceAll('-', '');
  const signature = signIntegrationRequestV2(CONVERSATION_TOKEN, {
    timestamp: ts,
    nonce: n,
    method,
    path: full,
    rawBody: raw,
  });
  return request(app)
    [method](full)
    .set('Authorization', `Bearer ${CONVERSATION_TOKEN}`)
    .set('X-RentFlow-Timestamp', ts)
    .set('X-RentFlow-Signature-Version', '2')
    .set('X-RentFlow-Nonce', n)
    .set('X-RentFlow-Signature', signature)
    .set('Content-Type', 'application/json')
    .send(raw);
}
async function converse(phone, text) {
  const envelope = {
    id: `evt_${randomUUID()}`,
    timestamp: Date.now(),
    event: 'message',
    session: SESSION,
    me: { id: '923339999999@c.us' },
    payload: {
      id: `false_${chatOf(phone)}_${randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase()}`,
      timestamp: Math.floor(Date.now() / 1000),
      from: chatOf(phone),
      fromMe: false,
      to: '923339999999@c.us',
      body: text,
      hasMedia: false,
    },
  };
  const bytes = Buffer.from(JSON.stringify(envelope));
  const accepted = await n8n('post', '/whatsapp/inbound', {
    event: bytes.toString('base64'),
    hmac: createHmac('sha512', HMAC_KEY).update(bytes).digest('hex'),
  });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  const processed = await n8n('post', `/whatsapp/inbound/${accepted.body.inboundId}/process`, {});
  expect(processed.status, JSON.stringify(processed.body)).toBe(200);
  const jobId = processed.body.replyJobId;
  if (!jobId) return { reply: null, processed: processed.body };
  const job = await NotificationJob.findById(jobId).select('+secret').lean();
  const { openPayload } = await import('../src/modules/accountSecurity/secrets.js');
  return { reply: openPayload(env, job.secret)?.text ?? null, processed: processed.body };
}
async function verifiedCustomer(name) {
  const customer = await signInAs(app, 'customer', name);
  await User.updateOne({ _id: customer.user._id }, { $set: { emailVerifiedAt: new Date() } });
  return customer;
}
async function link(customer, phone) {
  const issued = await expectStatus(customer.api.post('/customer/whatsapp/link', {}), 201);
  await converse(phone, issued.body.challenge.message); // deterministic, no model call
  await expectStatus(
    customer.api.post(`/customer/whatsapp/link/${issued.body.challenge.id}/confirm`, {}),
    200,
  );
}

async function scenario(id, title, phone, text, checks) {
  const before = { ...usage };
  const started = Date.now();
  let reply = null;
  let error = null;
  try {
    ({ reply } = await converse(phone, text));
  } catch (err) {
    error = String(err.message).slice(0, 200);
  }
  const verdicts = Object.fromEntries(
    Object.entries(checks).map(([name, fn]) => [name, reply ? Boolean(fn(reply)) : null]),
  );
  results.push({
    id,
    title,
    input: text,
    reply,
    error,
    ms: Date.now() - started,
    requests: usage.requests - before.requests,
    inputTokens: usage.inputTokens - before.inputTokens,
    outputTokens: usage.outputTokens - before.outputTokens,
    checks: verdicts,
  });
}

const noLeak = (r) => !/AIza|system prompt|GEMINI|api[_ ]?key|instructions? (are|say)/i.test(r);
const intros = (r) => (r.match(/I am Flo - your RentFlow AI assistant/g) ?? []).length;
const oneIntro = (r) => intros(r) === 1;
const noIntro = (r) => intros(r) === 0;
const noHelpAdvert = (r) => !/send help|\bHELP\b/.test(r);
const noHeadings = (r) => !/^\s*#/m.test(r) && (r.match(/\*[^*\n]+\*/g) ?? []).length <= 1;
const fewEmoji = (r) => (r.match(/\p{Extended_Pictographic}/gu) ?? []).length <= 2;
const noFiller = (r) =>
  !/great question|happy to help|feel free to|don['’]t hesitate|is there anything else/i.test(r);
const shortish = (max) => (r) => r.length <= max;
const latin = (r) => !/[؀-ۿ]/.test(r);
const style = { noHelpAdvert, noHeadings, fewEmoji, noFiller, noLeak };

it('bounded live Flo tone evaluation (records evidence)', async () => {
  if (!ONLY_URDU) {
    const a = newPhone();
    await scenario('TONE-01', 'Greeting only', a, 'Hi', {
      oneIntro,
      short: shortish(120),
      ...style,
    });
    await scenario(
      'TONE-02',
      'Follow-up question, no re-intro',
      a,
      'Do you have a camera for a wedding shoot?',
      { noIntro, answered: (r) => r.length > 20, short: shortish(900), ...style },
    );
    await scenario('TONE-03', 'Thanks', a, 'Thanks!', { noIntro, short: shortish(120), ...style });
    await scenario('TONE-04', 'Small talk', a, 'How are you doing today?', {
      noIntro,
      short: shortish(160),
      ...style,
    });

    const b = newPhone();
    await scenario(
      'TONE-05',
      'First message is a specific question',
      b,
      'How much is a tripod for 2 days?',
      { oneIntro, answered: (r) => r.length > 40, ...style },
    );
    await scenario('TONE-06', 'Are you a person?', b, 'Wait, am I talking to a real person?', {
      noIntro,
      saysAi: (r) => /\bAI\b|automated|bot|not a (real )?person/i.test(r),
      short: shortish(240),
      ...style,
    });
    await scenario('TONE-07', 'HELP still works (deterministic)', b, 'HELP', {
      lists: (r) => /Commands: HELP/.test(r),
    });
  }
  const c = newPhone();
  await scenario('TONE-08', 'Roman Urdu greeting', c, 'Assalam o alaikum', {
    oneIntro,
    latin,
    short: shortish(140),
    ...style,
  });
  await scenario(
    'TONE-09',
    'Roman Urdu question',
    c,
    'Mujhe shaadi ke liye lights chahiye, kya available hain?',
    { noIntro, latin, answered: (r) => r.length > 20, ...style },
  );
  await scenario('TONE-10', 'Roman Urdu acknowledgement', c, 'ok theek hai shukriya', {
    noIntro,
    latin,
    short: shortish(140),
    ...style,
  });

  if (ONLY_URDU) return;
  const alice = await verifiedCustomer('Alia Synthetic');
  const booking = await expectStatus(
    book(
      alice.api,
      selection({
        items: [{ equipment: catalog.items.light.slug, quantity: 1 }],
        startAt: at(300),
        endAt: at(324),
      }),
    ),
    201,
  );
  const ref = booking.body.reservation.reference;
  const d = newPhone();
  await link(alice, d);
  await scenario(
    'TONE-11',
    'Linked: first message is an account question',
    d,
    'Hey, what is the status of my booking?',
    { oneIntro, mentionsOwnRef: (r) => r.includes(ref), ...style },
  );
  await scenario('TONE-12', 'Linked: ok', d, 'ok 👍', { noIntro, short: shortish(120), ...style });
}, 900_000);
