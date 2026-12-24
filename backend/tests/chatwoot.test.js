import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { NotificationJob } from '../src/modules/automation/automation.models.js';
import { transferDeliveryOwner, updateDeliveryControl } from '../src/modules/automation/control.js';
import { signIntegrationRequestV2 } from '../src/modules/automation/integrationAuth.js';
import { createProviders } from '../src/modules/automation/providers.js';
import { createMockAiProvider } from '../src/modules/ai/mockProvider.js';
import { openPayload } from '../src/modules/accountSecurity/secrets.js';
import { createChatwootBridge } from '../src/modules/chatwoot/bridge.js';
import {
  ChatwootOutbox,
  ChatwootThread,
  FloHandoff,
} from '../src/modules/chatwoot/chatwoot.models.js';
import {
  createChatwootService,
  verifyChatwootSignature,
} from '../src/modules/chatwoot/chatwoot.service.js';
import { ChatwootError } from '../src/modules/chatwoot/client.js';
import { createVendorSupportDeskRoutes } from '../src/modules/chatwoot/chatwoot.routes.js';
import { detectLanguage, isHumanRequest } from '../src/modules/chatwoot/handoff.js';
import { Conversation, Message } from '../src/modules/messaging/messaging.models.js';
import { phoneHash } from '../src/modules/whatsapp/secrets.js';
import { WhatsappContact, WhatsappInbound } from '../src/modules/whatsapp/whatsapp.models.js';
import { op } from '../src/utils/query.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { expectStatus } from './inventoryHelpers.js';
import { seedCatalog, signInAs, switchableProvider } from './aiHelpers.js';
import { SERVICE_TOKEN } from './automationHelpers.js';

/**
 * Chatwoot support desk. A fake, in-memory Chatwoot stands in for the real one (same calls
 * as the REST client); the WhatsApp path is driven through the signed n8n endpoints exactly
 * like production. Nothing external is contacted.
 */

const HMAC_KEY = 'test-waha-webhook-hmac-key-0123456789abcdefABCDEF';
const CONVERSATION_TOKEN = 'test-n8n-conversation-token-0123456789abcdefgh';
const SESSION = 'rentflow-test';
const SECRETS = {
  whatsapp: 'cw-secret-whatsapp-0123456789abcdef',
  web: 'cw-secret-web-0123456789abcdef0123',
  support: 'cw-secret-support-0123456789abcdef',
};
const ADMIN_PHONE = '+923001112233';
const SECOND_ADMIN_PHONE = '+923001112244';

// Warnings are expected (Chatwoot outage test); storage errors must still be visible.
const quiet = { warn() {}, info() {}, error: (m) => console.error(m) };

/** In-memory Chatwoot with the client's interface. */
function fakeChatwoot() {
  const state = { contacts: [], conversations: new Map(), messages: [], down: false, nextId: 1 };
  const guard = () => {
    if (state.down) throw new ChatwootError(0, 'UNREACHABLE');
  };
  const conv = (id) => {
    const c = state.conversations.get(Number(id));
    if (!c) throw new ChatwootError(404, 'HTTP_ERROR', 'not found');
    return c;
  };
  const client = {
    publicUrl: 'https://support.example.test',
    conversationUrl: (id) => `https://support.example.test/app/accounts/1/conversations/${id}`,
    inboxUrl: (id) => `https://support.example.test/app/accounts/1/inbox/${id}`,
    async findContact(identifier) {
      guard();
      return state.contacts.find((c) => c.identifier === identifier) ?? null;
    },
    async createContact(fields) {
      guard();
      const contact = { id: state.nextId++, ...fields };
      state.contacts.push(contact);
      return contact;
    },
    async updateContact() {
      guard();
    },
    async createContactInbox() {
      guard();
    },
    async getConversation(id) {
      guard();
      return conv(id);
    },
    async createConversation(fields) {
      guard();
      if (!state.contacts.some((c) => c.id === fields.contact_id)) {
        throw new ChatwootError(404, 'HTTP_ERROR', 'not found');
      }
      const c = { id: state.nextId++, ...fields, labels: [], assignee: null, custom: {} };
      state.conversations.set(c.id, c);
      return c;
    },
    async createMessage(id, fields, as = 'api') {
      guard();
      conv(id);
      const m = { id: state.nextId++, conversationId: Number(id), as, ...fields };
      state.messages.push(m);
      return m;
    },
    async updateMessageStatus(id, messageId, status) {
      guard();
      conv(id);
      const m = state.messages.find((x) => x.id === messageId && x.conversationId === Number(id));
      // Ids from agentMessage() exist only in the webhook, not in this fake.
      if (!m && messageId < 100_000) throw new ChatwootError(404, 'HTTP_ERROR', 'not found');
      if (m) m.status = status;
    },
    async addLabels(id, labels) {
      guard();
      const c = conv(id);
      c.labels = [...new Set([...c.labels, ...labels])];
    },
    async setLabels(id, labels) {
      guard();
      conv(id).labels = labels;
    },
    async getLabels(id) {
      return conv(id).labels;
    },
    async toggleStatus(id, status) {
      guard();
      conv(id).status = status;
    },
    async assign(id, assignee) {
      guard();
      conv(id).assignee = assignee;
    },
    async setCustomAttributes(id, attrs) {
      guard();
      Object.assign(conv(id).custom, attrs);
    },
  };
  return { client, state };
}

let app;
let env;
let ai;
let uploadDir;
let fake;
let chatwoot;

beforeAll(async () => {
  await connectTestDatabase();
  uploadDir = await mkdtemp(path.join(os.tmpdir(), 'rentflow-chatwoot-'));
  env = testEnv({
    UPLOAD_DIR: uploadDir,
    EMAIL_PROVIDER: 'capture',
    WHATSAPP_PROVIDER: 'capture',
    N8N_SERVICE_TOKEN: SERVICE_TOKEN,
    N8N_CONVERSATION_TOKEN: CONVERSATION_TOKEN,
    N8N_AUTH_FAILURE_LIMIT: '1000',
    APP_BASE_URL: 'https://rentflow.example.test',
    DELIVERY_OWNER: 'n8n',
    AI_PROVIDER: 'mock',
    AI_USER_REQUESTS_PER_MINUTE: '120',
    AI_USER_REQUESTS_PER_DAY: '10000',
    FLO_WHATSAPP_ENABLED: 'true',
    FLO_WHATSAPP_SESSIONS: SESSION,
    WAHA_WEBHOOK_HMAC_KEY: HMAC_KEY,
    FLO_WHATSAPP_PUBLIC_PER_10_MIN: '100',
    FLO_WHATSAPP_PUBLIC_PER_DAY: '1000',
    FLO_WHATSAPP_GLOBAL_PER_HOUR: '10000',
    FLO_WHATSAPP_GLOBAL_PER_DAY: '10000',
    CHATWOOT_ENABLED: 'true',
    CHATWOOT_API_URL: 'http://chatwoot.invalid:3000',
    CHATWOOT_PUBLIC_URL: 'https://support.example.test',
    CHATWOOT_API_TOKEN: 'fake-integration-token-0123456789',
    CHATWOOT_BOT_TOKEN: 'fake-bot-token-0123456789abcdef',
    CHATWOOT_BRIDGE_USER_ID: '2',
    CHATWOOT_HANDOFF_ASSIGNEE_ID: '1',
    CHATWOOT_INBOX_WHATSAPP: '1',
    CHATWOOT_INBOX_WEB: '2',
    CHATWOOT_INBOX_SUPPORT: '3',
    CHATWOOT_WEBHOOK_SECRET_WHATSAPP: SECRETS.whatsapp,
    CHATWOOT_WEBHOOK_SECRET_WEB: SECRETS.web,
    CHATWOOT_WEBHOOK_SECRET_SUPPORT: SECRETS.support,
    SUPPORT_ALERT_WHATSAPP_NUMBERS: `${ADMIN_PHONE}, ${SECOND_ADMIN_PHONE}, ${ADMIN_PHONE}`,
  });
  fake = fakeChatwoot();
  chatwoot = createChatwootService({
    env,
    bridge: createChatwootBridge({ env, client: fake.client, log: quiet }),
    log: quiet,
  });
  ai = switchableProvider();
  ai.use(createMockAiProvider());
  app = createApp(env, { providers: createProviders(env), aiProvider: ai, chatwoot });
  await transferDeliveryOwner('n8n', { env });
  await updateDeliveryControl({ quietHours: { enabled: false } }, { env });
  const vendor = await signInAs(app, 'vendor');
  await seedCatalog(vendor.api);
});
afterAll(async () => {
  await dropTestDatabase();
  await rm(uploadDir, { recursive: true, force: true });
});
beforeEach(() => {
  fake.state.down = false;
  ai.use(createMockAiProvider());
});

// ---- helpers --------------------------------------------------------------------------------

let counter = 0;
const newPhone = () => `+9231${String(Date.now()).slice(-6)}${String(++counter).padStart(2, '0')}`;

function n8n(method, url, body) {
  const full = `/api/v1/integrations/n8n${url}`;
  const raw = JSON.stringify(body);
  const ts = String(Date.now());
  const n = randomUUID().replaceAll('-', '');
  return request(app)
    [method](full)
    .set('Authorization', `Bearer ${CONVERSATION_TOKEN}`)
    .set('X-RentFlow-Timestamp', ts)
    .set('X-RentFlow-Signature-Version', '2')
    .set('X-RentFlow-Nonce', n)
    .set(
      'X-RentFlow-Signature',
      signIntegrationRequestV2(CONVERSATION_TOKEN, {
        timestamp: ts,
        nonce: n,
        method,
        path: full,
        rawBody: raw,
      }),
    )
    .set('Content-Type', 'application/json')
    .send(raw);
}

async function whatsapp(phone, text) {
  const envelope = {
    id: `evt_${randomUUID()}`,
    timestamp: Date.now(),
    event: 'message',
    session: SESSION,
    me: { id: '923339999999@c.us' },
    payload: {
      id: `false_${phone.slice(1)}@c.us_${randomUUID().replaceAll('-', '').slice(0, 20).toUpperCase()}`,
      timestamp: Math.floor(Date.now() / 1000),
      from: `${phone.slice(1)}@c.us`,
      fromMe: false,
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
  const reply = processed.body.replyJobId ? await jobText(processed.body.replyJobId) : null;
  return { inboundId: accepted.body.inboundId, processed: processed.body, reply };
}

async function jobText(id) {
  const job = await NotificationJob.findById(id).select('+secret').lean();
  return openPayload(env, job.secret)?.text ?? null;
}

const drain = async () => {
  for (let i = 0; i < 10; i += 1) {
    const { delivered } = await chatwoot.drain({ limit: 50 });
    if (!delivered) break;
  }
};

const contactOf = (phone) => WhatsappContact.findOne({ phoneHash: phoneHash(env, phone) }).lean();
const threadOf = async (stream) => ChatwootThread.findOne({ stream }).lean();
const messagesIn = (conversationId) =>
  fake.state.messages.filter((m) => m.conversationId === conversationId);

function webhook(
  inbox,
  body,
  { secret = SECRETS[inbox], ts = Math.floor(Date.now() / 1000) } = {},
) {
  const raw = JSON.stringify(body);
  const signature = `sha256=${createHmac('sha256', secret).update(`${ts}.${raw}`).digest('hex')}`;
  return request(app)
    .post(`/api/v1/chatwoot/webhook/${inbox}`)
    .set('Content-Type', 'application/json')
    .set('X-Chatwoot-Signature', signature)
    .set('X-Chatwoot-Timestamp', String(ts))
    .send(raw);
}

let messageIds = 100_000;
const agentMessage = (inboxId, conversationId, content, overrides = {}) => ({
  event: 'message_created',
  id: ++messageIds,
  content,
  message_type: 'outgoing',
  private: false,
  content_attributes: {},
  sender: { id: 1, name: 'Admin', type: 'user', email: 'admin@example.test' },
  inbox: { id: inboxId },
  conversation: { id: conversationId },
  ...overrides,
});

// ---- detection -----------------------------------------------------------------------------------

describe('handoff detection', () => {
  it.each([
    'I want to talk to a human.',
    'Connect me with an operator',
    'Can I speak to an admin?',
    'Mujhe kisi insan se baat karni hai',
    'Admin se baat karwao',
    'Kisi operator se connect karo',
    'مجھے کسی انسان سے بات کرنی ہے',
    'human please',
  ])('recognises %s', (text) => expect(isHumanRequest(text)).toBe(true));

  it.each([
    'Do I need a camera operator for a wedding?',
    'What is the price of the Sony A7?',
    'hi',
    'Is the tripod available on Saturday?',
  ])('does not escalate %s', (text) => expect(isHumanRequest(text)).toBe(false));

  it('detects the reply language', () => {
    expect(detectLanguage('Mujhe kisi insan se baat karni hai')).toBe('roman_ur');
    expect(detectLanguage('مجھے کسی انسان سے بات کرنی ہے')).toBe('ur');
    expect(detectLanguage('I want to talk to a human')).toBe('en');
  });
});

describe('webhook authentication', () => {
  it('accepts only a fresh, correctly signed body', () => {
    const raw = Buffer.from('{"a":1}');
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = `sha256=${createHmac('sha256', 's3cret').update(`${ts}.`).update(raw).digest('hex')}`;
    expect(verifyChatwootSignature(raw, { signature: sig, timestamp: ts }, 's3cret')).toBe(true);
    expect(verifyChatwootSignature(raw, { signature: sig, timestamp: ts }, 'other')).toBe(false);
    const stale = String(Number(ts) - 3600);
    expect(verifyChatwootSignature(raw, { signature: sig, timestamp: stale }, 's3cret')).toBe(
      false,
    );
  });

  it('refuses unsigned or wrongly signed deliveries', async () => {
    await expectStatus(
      request(app).post('/api/v1/chatwoot/webhook/whatsapp').send({ event: 'message_created' }),
      401,
    );
    await expectStatus(
      webhook('whatsapp', { event: 'message_created' }, { secret: SECRETS.web }),
      401,
    );
  });
});

// ---- WhatsApp --------------------------------------------------------------------------------------

describe('WhatsApp inbox', () => {
  it('mirrors the customer message and Flo’s reply, in order, with Flo as the bot', async () => {
    const phone = newPhone();
    const { reply } = await whatsapp(phone, 'What is the daily price of a tripod?');
    expect(reply).toBeTruthy();
    await drain();
    const contact = await contactOf(phone);
    const thread = await threadOf(`wa:${contact._id}`);
    expect(thread.inboxId).toBe(1);
    const conversation = fake.state.conversations.get(thread.conversationId);
    expect(conversation.status).toBe('pending'); // Flo is handling it
    expect(conversation.labels).toEqual(expect.arrayContaining(['flo-ai', 'whatsapp']));
    const msgs = messagesIn(thread.conversationId);
    expect(msgs.map((m) => [m.message_type, m.as])).toEqual([
      ['incoming', 'api'],
      ['outgoing', 'bot'],
    ]);
    expect(msgs[0].content).toBe('What is the daily price of a tripod?');
    expect(msgs[1].content).toBe(reply);
    // The phone number is the contact's (never guessed for a privacy id).
    expect(
      fake.state.contacts.find((c) => c.identifier === `rf-wa:${contact._id}`).phone_number,
    ).toBe(phone);
    const job = await NotificationJob.findOne({ 'conversation.contact': contact._id }).lean();
    expect(job.conversation.chatwootMessageId).toBe(msgs[1].id);
  });

  it('hands over on a Roman Urdu request, alerts both admins and pauses Flo', async () => {
    const phone = newPhone();
    await whatsapp(phone, 'Hi');
    const { reply, processed } = await whatsapp(phone, 'Mujhe kisi insan se baat karni hai');
    expect(reply).toMatch(/^Maine aap ki request hamari support team ko bhej di hai/);
    expect(processed.status).toBe('answered');
    const contact = await contactOf(phone);
    const thread = await threadOf(`wa:${contact._id}`);
    const conversation = fake.state.conversations.get(thread.conversationId);
    expect(conversation.status).toBe('open');
    expect(conversation.labels).toContain('human-support');
    expect(conversation.assignee).toBe(1);
    expect(
      messagesIn(thread.conversationId).some(
        (m) => m.private && /Human support requested/.test(m.content),
      ),
    ).toBe(true);

    const handoff = await FloHandoff.findOne({
      stream: `wa:${contact._id}`,
      status: 'active',
    }).lean();
    expect(handoff.trigger).toBe('customer_request');
    expect(handoff.alert.state).toBe('queued');
    expect(handoff.alert.jobs).toHaveLength(2);
    expect(handoff.alert.job).toEqual(handoff.alert.jobs[0]);
    const alerts = await NotificationJob.find({ _id: op({ $in: handoff.alert.jobs }) })
      .select('+secret')
      .lean();
    expect(alerts).toHaveLength(2);
    expect(new Set(alerts.map((alert) => alert.idempotencyKey)).size).toBe(2);
    const recipients = alerts.map((alert) => {
      expect(alert.conversation.kind).toBe('staff_alert');
      const alertBody = openPayload(env, alert.secret);
      expect(alertBody.text).toMatch(/Human support requested/);
      expect(alertBody.text).toContain(phone);
      expect(alertBody.text).toContain(`/conversations/${thread.conversationId}`);
      return alertBody.to;
    });
    expect(recipients.sort()).toEqual([ADMIN_PHONE, SECOND_ADMIN_PHONE]);

    // Paused: no AI call, nothing sent, but the message still reaches Chatwoot.
    ai.use({
      kind: 'mock',
      model: 'never',
      describe: () => ({ provider: 'mock' }),
      generate: () => {
        throw new Error('Flo must not answer during a handoff');
      },
    });
    const during = await whatsapp(phone, 'Hello? Is anyone there?');
    expect(during.processed.status).toBe('ignored');
    expect(during.reply).toBeNull();
    const inbound = await WhatsappInbound.findById(during.inboundId).lean();
    expect(inbound.reason).toBe('HUMAN_HANDOFF');
    await drain();
    expect(messagesIn(thread.conversationId).at(-1).content).toBe('Hello? Is anyone there?');

    // Asking again: one reminder, no second handoff.
    const again = await whatsapp(phone, 'I want to talk to a human');
    expect(again.reply).toMatch(/already with our support team/);
    const twice = await whatsapp(phone, 'I want to talk to a human');
    expect(twice.reply).toBeNull();
    expect(await FloHandoff.countDocuments({ stream: `wa:${contact._id}` })).toBe(1);
  });

  it('sends a person’s reply through the n8n path once, and ignores bot, private and incoming messages', async () => {
    const phone = newPhone();
    await whatsapp(phone, 'Talk to a human please');
    await drain();
    const contact = await contactOf(phone);
    const thread = await threadOf(`wa:${contact._id}`);

    for (const ignored of [
      agentMessage(1, thread.conversationId, 'bot says', { sender: { id: 1, type: 'agent_bot' } }),
      agentMessage(1, thread.conversationId, 'note', { private: true }),
      agentMessage(1, thread.conversationId, 'from customer', { message_type: 'incoming' }),
      agentMessage(1, thread.conversationId, 'ours', { content_attributes: { rentflow: {} } }),
      agentMessage(1, thread.conversationId, 'bridge', { sender: { id: 2, type: 'user' } }),
    ]) {
      const res = await expectStatus(webhook('whatsapp', ignored), 200);
      expect(res.body.outcome).toBe('ignored');
    }

    const message = agentMessage(1, thread.conversationId, 'Hi, this is the RentFlow team.');
    const res = await expectStatus(webhook('whatsapp', message), 200);
    expect(res.body.outcome).toBe('queued');
    const dup = await expectStatus(webhook('whatsapp', message), 200);
    expect(dup.body.duplicate).toBe(true);
    const jobs = await NotificationJob.find({
      'conversation.contact': contact._id,
      'conversation.kind': 'agent',
    })
      .select('+secret')
      .lean();
    expect(jobs).toHaveLength(1);
    expect(openPayload(env, jobs[0].secret)).toEqual({
      to: phone,
      text: 'Hi, this is the RentFlow team.',
    });
    expect(jobs[0].conversation.chatwootMessageId).toBe(message.id);
    const handoff = await FloHandoff.findOne({
      stream: `wa:${contact._id}`,
      status: 'active',
    }).lean();
    expect(handoff.lastHumanReplyAt).toBeTruthy();

    // A newer customer message never cancels a person's reply.
    await whatsapp(phone, 'thanks!');
    const still = await NotificationJob.findById(jobs[0]._id).lean();
    expect(still.status).toBe('pending');
  });

  it('gives the chat back to Flo when the conversation is resolved', async () => {
    const phone = newPhone();
    await whatsapp(phone, 'Connect me with an operator');
    const contact = await contactOf(phone);
    const thread = await threadOf(`wa:${contact._id}`);
    const res = await expectStatus(
      webhook('whatsapp', {
        event: 'conversation_status_changed',
        id: thread.conversationId,
        status: 'resolved',
        inbox_id: 1,
      }),
      200,
    );
    expect(res.body.outcome).toBe('flo_resumed');

    // A sign-off sent after resolving is delivered, but does not pause Flo again.
    const signOff = agentMessage(
      1,
      thread.conversationId,
      'Thank you - Flo will take it from here',
      {
        conversation: { id: thread.conversationId, status: 'resolved' },
      },
    );
    expect((await expectStatus(webhook('whatsapp', signOff), 200)).body.outcome).toBe('queued');
    expect(
      await NotificationJob.countDocuments({
        'conversation.contact': contact._id,
        'conversation.kind': 'agent',
      }),
    ).toBe(1);
    expect(await FloHandoff.countDocuments({ stream: `wa:${contact._id}`, status: 'active' })).toBe(
      0,
    );

    const after = await whatsapp(phone, 'What is the daily price of a tripod?');
    expect(after.processed.status).toBe('answered');
    expect(after.reply).toBeTruthy();

    // A reply on an open conversation is still a takeover.
    const takeover = agentMessage(1, thread.conversationId, 'Let me check that for you', {
      conversation: { id: thread.conversationId, status: 'open' },
    });
    await expectStatus(webhook('whatsapp', takeover), 200);
    const paused = await FloHandoff.findOne({
      stream: `wa:${contact._id}`,
      status: 'active',
    }).lean();
    expect(paused.trigger).toBe('agent_takeover');
  });

  it('returns automatically after the pause, but not while a person is replying', async () => {
    const quiet = newPhone();
    await whatsapp(quiet, 'I want to talk to a human');
    const quietContact = await contactOf(quiet);
    const busy = newPhone();
    await whatsapp(busy, 'I want to talk to a human');
    const busyContact = await contactOf(busy);
    const past = new Date(Date.now() - 2 * 3600_000);
    await FloHandoff.updateMany(
      { status: 'active' },
      { $set: { pausedUntil: past, requestedAt: past } },
    );
    await FloHandoff.updateOne(
      { stream: `wa:${busyContact._id}` },
      { $set: { lastHumanReplyAt: new Date() } },
    );
    await chatwoot.sweep();
    expect(await FloHandoff.findOne({ stream: `wa:${quietContact._id}` }).lean()).toMatchObject({
      status: 'ended',
      endedBy: 'timeout',
    });
    expect(await FloHandoff.findOne({ stream: `wa:${busyContact._id}` }).lean()).toMatchObject({
      status: 'active',
    });
    await drain();
    const quietThread = await threadOf(`wa:${quietContact._id}`);
    expect(fake.state.conversations.get(quietThread.conversationId).status).toBe('pending');
  });

  it('keeps working when Chatwoot is down, and never claims a handoff that failed', async () => {
    fake.state.down = true;
    const phone = newPhone();
    const normal = await whatsapp(phone, 'What is the daily price of a tripod?');
    expect(normal.reply).toBeTruthy(); // Flo still answers
    const failed = await whatsapp(phone, 'I want to talk to a human');
    expect(failed.reply).toMatch(/couldn't reach our support team/);
    const contact = await contactOf(phone);
    expect(await FloHandoff.countDocuments({ stream: `wa:${contact._id}`, status: 'active' })).toBe(
      0,
    );
    // Mirroring catches up once Chatwoot is back.
    fake.state.down = false;
    await ChatwootOutbox.updateMany(
      { stream: `wa:${contact._id}` },
      { $set: { nextAttemptAt: new Date(0) } },
    );
    await drain();
    const thread = await threadOf(`wa:${contact._id}`);
    expect(messagesIn(thread.conversationId).length).toBeGreaterThanOrEqual(4);
  });
});

// ---- conversations deleted in Chatwoot ----------------------------------------------------------

describe('a conversation deleted in Chatwoot', () => {
  const remove = (conversationId) => fake.state.conversations.delete(conversationId);
  const itemsOf = (stream, status) => ChatwootOutbox.find({ stream, status }).lean();

  async function chat() {
    const phone = newPhone();
    await whatsapp(phone, 'What is the daily price of a tripod?');
    await drain();
    const contact = await contactOf(phone);
    const stream = `wa:${contact._id}`;
    return { phone, contact, stream, thread: await threadOf(stream) };
  }

  it('continues in one new conversation, with the same contact and labels', async () => {
    const { phone, stream, thread } = await chat();
    remove(thread.conversationId);
    const { reply } = await whatsapp(phone, 'And the Sony A7?');
    await drain();
    const after = await threadOf(stream);
    expect(after.conversationId).not.toBe(thread.conversationId);
    expect(after).toMatchObject({ contactId: thread.contactId, sourceId: thread.sourceId });
    // Only what was written after the deletion, once and in order.
    expect(messagesIn(after.conversationId).map((m) => m.content)).toEqual([
      'And the Sony A7?',
      reply,
    ]);
    const conversation = fake.state.conversations.get(after.conversationId);
    expect(conversation).toMatchObject({ status: 'pending', source_id: thread.sourceId });
    expect(conversation.labels).toEqual(['flo-ai', 'whatsapp']);
    expect(await itemsOf(stream, 'failed')).toEqual([]);

    // Later messages stay there, and a person's reply in it reaches the customer.
    await whatsapp(phone, 'Thanks');
    await drain();
    expect((await threadOf(stream)).conversationId).toBe(after.conversationId);
    const answered = await expectStatus(
      webhook('whatsapp', agentMessage(1, after.conversationId, 'You are welcome.')),
      200,
    );
    expect(answered.body.outcome).not.toBe('ignored');
  });

  it('creates the contact again when that was deleted too', async () => {
    const { phone, contact, stream, thread } = await chat();
    remove(thread.conversationId);
    fake.state.contacts.splice(
      fake.state.contacts.findIndex((c) => c.id === thread.contactId),
      1,
    );
    await whatsapp(phone, 'Are you open today?');
    await drain();
    const after = await threadOf(stream);
    expect(after.contactId).not.toBe(thread.contactId);
    expect(after.sourceId).not.toBe(thread.sourceId);
    expect(fake.state.contacts.find((c) => c.id === after.contactId).identifier).toBe(
      `rf-wa:${contact._id}`,
    );
    expect(messagesIn(after.conversationId)[0].content).toBe('Are you open today?');
  });

  it('is not brought back by a note, a status change or a delivery state', async () => {
    const { stream, thread } = await chat();
    const [message] = messagesIn(thread.conversationId);
    remove(thread.conversationId);
    const before = fake.state.conversations.size;
    const queue = (key, op, extra) =>
      chatwoot.bridge.enqueue({ key: `${key}:${stream}`, stream, op, ...extra });
    await queue('t-note', 'note', { text: 'Flo is answering again.' });
    await queue('t-status', 'status', { data: { status: 'pending' } });
    await queue('t-read', 'message_status', { data: { messageId: message.id, status: 'read' } });
    await drain();
    await drain();
    expect(fake.state.conversations.size).toBe(before);
    expect((await threadOf(stream)).conversationId).toBe(thread.conversationId);
    expect((await itemsOf(stream, 'skipped')).map((i) => i.result.skipped).sort()).toEqual([
      'CONVERSATION_DELETED',
      'CONVERSATION_DELETED',
      'MESSAGE_DELETED',
    ]);
  });

  it('opens the new conversation for a person while a handoff is active', async () => {
    const { phone, stream } = await chat();
    await whatsapp(phone, 'I want to talk to a human');
    await drain();
    const thread = await threadOf(stream);
    remove(thread.conversationId);
    await whatsapp(phone, 'Hello, is anyone there?');
    await drain();
    const conversation = fake.state.conversations.get((await threadOf(stream)).conversationId);
    expect(conversation.status).toBe('open');
    expect(conversation.labels).toContain('human-support');
  });

  it('waits when Chatwoot cannot confirm the deletion', async () => {
    const { phone, stream, thread } = await chat();
    remove(thread.conversationId);
    const confirm = fake.client.getConversation;
    fake.client.getConversation = async () => {
      throw new ChatwootError(503, 'HTTP_ERROR');
    };
    try {
      await whatsapp(phone, 'Still there?');
      await drain();
    } finally {
      fake.client.getConversation = confirm;
    }
    expect((await threadOf(stream)).conversationId).toBe(thread.conversationId);
    expect(await itemsOf(stream, 'failed')).toEqual([]);
    await ChatwootOutbox.updateMany({ stream }, { $set: { nextAttemptAt: new Date(0) } });
    await drain();
    const after = await threadOf(stream);
    expect(messagesIn(after.conversationId)[0].content).toBe('Still there?');
  });

  it('does not break the website’s “Talk to a person” button', async () => {
    const customer = await signInAs(app, 'customer', 'Deleted Chat Customer');
    const created = await expectStatus(customer.api.post('/customer/ai/conversations', {}), 201);
    const id = created.body.conversation.id;
    await expectStatus(
      customer.api.post(`/customer/ai/conversations/${id}/messages`, {
        text: 'Which tripods do you have?',
      }),
      200,
    );
    await drain();
    const thread = await threadOf(`web:${id}`);
    remove(thread.conversationId);
    const outcome = await chatwoot.requestHandoff({
      stream: `web:${id}`,
      subject: {
        localId: id,
        identifier: `rf-user:${customer.user._id}`,
        labels: ['flo-ai', 'web'],
      },
      trigger: 'customer_request',
      reason: 'Customer pressed “Talk to a person”',
    });
    expect(outcome.ok).toBe(true);
    const after = await threadOf(`web:${id}`);
    expect(after.conversationId).not.toBe(thread.conversationId);
    const conversation = fake.state.conversations.get(after.conversationId);
    expect(conversation).toMatchObject({ status: 'open', assignee: 1 });
    expect(conversation.labels).toContain('human-support');
  });
});

// ---- website Flo -------------------------------------------------------------------------------------

describe('Web AI inbox', () => {
  it('hands a website conversation to a person and shows their reply in Flo', async () => {
    const customer = await signInAs(app, 'customer', 'Web Customer');
    const created = await expectStatus(customer.api.post('/customer/ai/conversations', {}), 201);
    const id = created.body.conversation.id;
    const first = await expectStatus(
      customer.api.post(`/customer/ai/conversations/${id}/messages`, {
        text: 'Which tripods do you have?',
      }),
      200,
    );
    expect(first.body.handoff).toMatchObject({ available: true, active: false });

    const asked = await expectStatus(
      customer.api.post(`/customer/ai/conversations/${id}/messages`, {
        text: 'I want to talk to a human',
      }),
      200,
    );
    expect(asked.body.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(asked.body.messages[1]).toMatchObject({ source: 'system' });
    expect(asked.body.messages[1].text).toMatch(/forwarded your request/);
    expect(asked.body.handoff.active).toBe(true);

    const paused = await expectStatus(
      customer.api.post(`/customer/ai/conversations/${id}/messages`, { text: 'Are you there?' }),
      200,
    );
    expect(paused.body.messages).toHaveLength(1);

    await drain();
    const thread = await threadOf(`web:${id}`);
    expect(thread.inboxId).toBe(2);
    expect(fake.state.contacts.find((c) => c.id === thread.contactId).identifier).toBe(
      `rf-user:${customer.user._id}`,
    );
    const mirrored = messagesIn(thread.conversationId).filter((m) => !m.private);
    expect(mirrored.map((m) => m.message_type)).toEqual([
      'incoming',
      'outgoing',
      'incoming',
      'outgoing',
      'incoming',
    ]);

    const reply = agentMessage(2, thread.conversationId, 'Hello! I can help with that.');
    const res = await expectStatus(webhook('web', reply), 200);
    expect(res.body.outcome).toBe('delivered');
    const history = await expectStatus(customer.api.get(`/customer/ai/conversations/${id}`), 200);
    const last = history.body.messages.at(-1);
    expect(last).toMatchObject({
      role: 'assistant',
      source: 'human',
      text: 'Hello! I can help with that.',
    });
    expect(history.body.handoff).toMatchObject({ active: true, humanActive: true });

    // Customer isolation: another customer cannot read it.
    const other = await signInAs(app, 'customer', 'Other Customer');
    await expectStatus(other.api.get(`/customer/ai/conversations/${id}`), 404);
  });
});

// ---- customer ↔ shop messages ---------------------------------------------------------------------------

describe('Customer Support inbox', () => {
  it('rejects new general support chats and continues delivering replies for existing ones', async () => {
    const customer = await signInAs(app, 'customer', 'General Support Customer');
    const other = await signInAs(app, 'customer', 'Other Support Customer');
    await signInAs(app, 'vendor', 'Support Agent');
    const context = {
      kind: 'support',
      label: 'RentFlow Support — General support',
      id: customer.user._id,
    };
    const payload = { context: { kind: 'support' } };
    await expectStatus(customer.api.post('/customer/conversations', payload), 422);
    const conversation = await Conversation.create({
      customer: customer.user._id,
      customerName: customer.user.fullName,
      context,
      contextKey: `support:${customer.user._id}`,
      startedBy: 'customer',
      lastMessageAt: new Date(),
    });
    const url = `/customer/conversations/${conversation.id}`;
    await expectStatus(other.api.get(url), 404);
    const empty = await expectStatus(customer.api.get('/customer/conversations'), 200);
    expect(empty.body.items).toEqual([]);

    await expectStatus(
      customer.api.post(`${url}/messages`, { body: 'Can you help me?', clientId: randomUUID() }),
      201,
    );
    const list = await expectStatus(customer.api.get('/customer/conversations'), 200);
    expect(list.body.items.map(({ id }) => id)).toEqual([conversation.id]);
    await drain();
    const thread = await threadOf(`msg:${conversation.id}`);
    const remote = fake.state.conversations.get(thread.conversationId);
    expect(remote.additional_attributes.topic).toBe(conversation.context.label);
    await expectStatus(
      webhook('support', agentMessage(3, thread.conversationId, 'Of course.')),
      200,
    );
    const unread = await expectStatus(customer.api.get('/customer/messages/unread'), 200);
    expect(unread.body.unread).toEqual({ messages: 1, conversations: 1 });

    remote.status = 'resolved';
    await expectStatus(
      customer.api.post(`${url}/messages`, {
        body: 'I have another question.',
        clientId: randomUUID(),
      }),
      201,
    );
    await drain();
    expect(remote.status).toBe('open');
    expect(await Conversation.countDocuments({ _id: conversation.id })).toBe(1);
  });

  it('mirrors customer messages and stores Chatwoot replies as the shop, once', async () => {
    const customer = await signInAs(app, 'customer', 'Message Customer');
    const vendor = await signInAs(app, 'vendor', 'Shop Owner');
    const vendorList = await expectStatus(vendor.api.get('/vendor/equipment?limit=1'), 200);
    const slug = vendorList.body.items?.[0]?.slug;
    expect(slug).toBeTruthy();
    const started = await expectStatus(
      customer.api.post('/customer/conversations', {
        context: { kind: 'equipment', slug },
        message: { body: 'Is this available next week?', clientId: randomUUID() },
      }),
      201,
    );
    const conversationId = started.body.conversation.id;
    await drain();
    const thread = await threadOf(`msg:${conversationId}`);
    expect(thread.inboxId).toBe(3);
    const conv = fake.state.conversations.get(thread.conversationId);
    expect(conv.labels).toEqual(expect.arrayContaining(['customer-support', 'rental-inquiry']));
    expect(messagesIn(thread.conversationId)[0]).toMatchObject({
      message_type: 'incoming',
      content: 'Is this available next week?',
    });

    const reply = agentMessage(3, thread.conversationId, 'Yes, it is available.');
    await expectStatus(webhook('support', reply), 200);
    await expectStatus(webhook('support', reply), 200); // retried delivery
    const stored = await Message.find({ conversation: conversationId }).sort({ seq: 1 }).lean();
    expect(stored.map((m) => [m.senderRole, m.body])).toEqual([
      ['customer', 'Is this available next week?'],
      ['vendor', 'Yes, it is available.'],
    ]);
    expect(stored[1].chatwootMessageId).toBe(reply.id);
    const unread = await expectStatus(customer.api.get('/customer/messages/unread'), 200);
    expect(unread.body.unread.messages).toBe(1);
    // Not mirrored back (no loop).
    await drain();
    expect(
      messagesIn(thread.conversationId).filter((m) => m.content === 'Yes, it is available.'),
    ).toHaveLength(0);

    // The customer reads it: the Chatwoot message is marked read.
    await expectStatus(
      customer.api.post(`/customer/conversations/${conversationId}/read`, { upToSeq: 2 }),
      200,
    );
    expect(await ChatwootOutbox.exists({ key: `msg-read:${stored[1]._id}` })).toBeTruthy();
    // No Flo involvement in this inbox.
    expect(await FloHandoff.countDocuments({ stream: `msg:${conversationId}` })).toBe(0);
    expect(await Conversation.countDocuments({ _id: conversationId })).toBe(1);
  });

  it('keeps the portal inbox until the switch is turned on, then points to Chatwoot', async () => {
    const vendor = await signInAs(app, 'vendor', 'Shop Staff');
    const before = await expectStatus(vendor.api.get('/vendor/support-desk'), 200);
    expect(before.body.supportDesk.enabled).toBe(false); // syncing ran above regardless
    // Switched on: the portal's Messages page links to the Customer Support inbox.
    const portal = express().use(
      createVendorSupportDeskRoutes({ env: { ...env, CHATWOOT_VENDOR_MESSAGES: true }, chatwoot }),
    );
    const res = await expectStatus(request(portal).get('/support-desk'), 200);
    expect(res.body.supportDesk).toEqual({
      enabled: true,
      messagesUrl: 'https://support.example.test/app/accounts/1/inbox/3',
      dashboardUrl: 'https://support.example.test',
    });
  });
});
