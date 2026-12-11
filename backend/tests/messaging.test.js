/**
 * Batch C: customer ↔ shop messaging — conversations, authorization, ordering, retries,
 * read state, live-update streams, notifications and moderation access.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BusinessEvent,
  Notification,
  NotificationJob,
} from '../src/modules/automation/automation.models.js';
import { processEvents, suppressionReason } from '../src/modules/automation/worker.js';
import { Conversation, Message } from '../src/modules/messaging/messaging.models.js';
import { ModerationAccess } from '../src/modules/moderation/report.model.js';
import { Session } from '../src/modules/auth/session.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { User } from '../src/modules/users/user.model.js';
import { createUser } from '../src/modules/users/users.service.js';
import { createApp } from '../src/app.js';
import { op } from '../src/utils/query.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { client, createInventoryApp, expectStatus, signedIn, unique } from './inventoryHelpers.js';
import { accountOf, grantModerator, oid, pendingRental } from './batchCHelpers.js';
import { stockedEquipment } from './reservationHelpers.js';

let app;
let cleanup;
let vendor;
let vendor2;
let moderator;
let customer;
let other;
let stock;

const msg = (body = 'Is this lens available next weekend?', clientId = randomUUID()) => ({
  body,
  clientId,
});
const start = (api, context, message = msg()) =>
  api.post('/customer/conversations', { context, message });

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  vendor2 = await signedIn(app, 'vendor');
  moderator = await signedIn(app, 'vendor');
  await grantModerator(moderator);
  customer = await signedIn(app, 'customer');
  other = await signedIn(app, 'customer');
  stock = await stockedEquipment(vendor, { units: 1 });
});

afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

describe('conversations', () => {
  let conversationId;

  it('starts an inquiry from a listing and reuses it for the same context', async () => {
    const first = await expectStatus(
      start(customer, { kind: 'equipment', slug: stock.equipment.slug }),
      201,
    );
    conversationId = first.body.conversation.id;
    expect(first.body.conversation).toMatchObject({
      context: { kind: 'equipment', label: stock.equipment.name, slug: stock.equipment.slug },
      status: 'open',
      startedBy: 'customer',
      lastSeq: 1,
      unread: 0,
    });
    expect(first.body.message).toMatchObject({ seq: 1, mine: true, senderRole: 'customer' });
    const again = await expectStatus(
      start(customer, { kind: 'equipment', slug: stock.equipment.slug }, msg('And a tripod?')),
      200,
    );
    expect(again.body.conversation.id).toBe(conversationId);
    expect(again.body.message.seq).toBe(2);
    expect(again.body.created).toBe(false);
  });

  it('creates one conversation under concurrent starts', async () => {
    const fresh = await stockedEquipment(vendor, { units: 1 });
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        start(other, { kind: 'equipment', slug: fresh.equipment.slug }, msg(`Hello ${i}`)),
      ),
    );
    expect(results.every((r) => [200, 201].includes(r.status))).toBe(true);
    expect(new Set(results.map((r) => r.body.conversation.id)).size).toBe(1);
    const otherAccount = await accountOf(other);
    expect(
      await Conversation.countDocuments({
        customer: otherAccount._id,
        contextKey: `equipment:${fresh.equipment.id}`,
      }),
    ).toBe(1);
    const seqs = (await Message.find({ conversation: oid(results[0].body.conversation.id) }).lean())
      .map((m) => m.seq)
      .sort((a, b) => a - b);
    expect(seqs).toEqual([1, 2, 3, 4, 5]);
  });

  it('validates the context server-side', async () => {
    expect((await start(customer, { kind: 'equipment', slug: 'nope' })).status).toBe(404);
    expect((await start(customer, { kind: 'shop' })).status).toBe(422);
    const theirs = await pendingRental(vendor, other, 300);
    const res = await start(customer, { kind: 'rental', reference: theirs.reference });
    expect(res.status).toBe(404);
    const mine = await pendingRental(vendor, customer, 400);
    const ok = await expectStatus(
      start(customer, { kind: 'rental', reference: mine.reference }),
      201,
    );
    expect(ok.body.conversation.context).toMatchObject({
      kind: 'rental',
      reference: mine.reference,
    });
    // Staff can start a rental conversation, but only for a real reservation.
    const byStaff = await expectStatus(
      vendor.post('/vendor/conversations', { reservation: mine.id, message: msg('Pickup at 10?') }),
      200, // the customer's conversation for that rental already exists: reused
    );
    expect(byStaff.body.conversation.id).toBe(ok.body.conversation.id);
    expect(
      (
        await vendor.post('/vendor/conversations', {
          reservation: '0123456789abcdef01234567',
          message: msg(),
        })
      ).status,
    ).toBe(404);
  });

  it('staff of the shop see and answer every conversation; unread counts follow', async () => {
    const inbox = await expectStatus(vendor.get('/vendor/conversations'), 200);
    const row = inbox.body.items.find((c) => c.id === conversationId);
    expect(row.customer.name).toBe('Test customer');
    expect(row.unread).toBe(2);
    const reply = await expectStatus(
      vendor2.post(`/vendor/conversations/${conversationId}/messages`, msg('Yes, it is free.')),
      201,
    );
    expect(reply.body.message).toMatchObject({ seq: 3, senderRole: 'vendor', mine: true });
    const mine = await customer.get(`/customer/conversations/${conversationId}/messages`);
    const last = mine.body.items.at(-1);
    expect(last).toMatchObject({ seq: 3, mine: false, senderName: 'RentFlow' });
    expect(last).not.toHaveProperty('clientId');
    expect(JSON.stringify(mine.body)).not.toMatch(/"sender"|Test vendor/);
    // One unread reply here, one in the rental conversation staff answered earlier.
    expect((await customer.get('/customer/messages/unread')).body.unread).toEqual({
      messages: 2,
      conversations: 2,
    });
    // The shop's read state is shared by staff: replying reset its unread counter.
    expect((await vendor.get('/vendor/messages/unread')).body.unread.messages).toBe(
      (await Conversation.aggregate([{ $group: { _id: null, n: { $sum: '$vendorUnread' } } }]))[0]
        .n,
    );
  });

  it('marks messages read and reports read receipts to the sender', async () => {
    const res = await expectStatus(
      customer.post(`/customer/conversations/${conversationId}/read`, { upToSeq: 99 }),
      200,
    );
    expect(res.body.conversation).toMatchObject({ unread: 0, lastReadSeq: 3 });
    // A smaller value never moves the read position backwards.
    await customer.post(`/customer/conversations/${conversationId}/read`, { upToSeq: 1 });
    expect((await Conversation.findById(conversationId).lean()).customerLastReadSeq).toBe(3);
    const staffView = await vendor.get(`/vendor/conversations/${conversationId}/messages`);
    expect(staffView.body.items.at(-1).readByOther).toBe(true);
  });

  it('keeps unread counts exact when reads and sends race', async () => {
    const sends = Array.from({ length: 6 }, (_, i) =>
      vendor.post(`/vendor/conversations/${conversationId}/messages`, msg(`Update ${i}`)),
    );
    const reads = Array.from({ length: 3 }, () =>
      customer.post(`/customer/conversations/${conversationId}/read`, { upToSeq: 5 }),
    );
    const results = await Promise.all([...sends, ...reads]);
    expect(results.every((r) => r.status < 300)).toBe(true);
    const doc = await Conversation.findById(conversationId).lean();
    const expected = await Message.countDocuments({
      conversation: doc._id,
      senderRole: 'vendor',
      seq: op({ $gt: doc.customerLastReadSeq }),
    });
    expect(doc.customerUnread).toBe(expected);
    expect(doc.lastSeq).toBe(9);
  });

  it('orders messages deterministically and pages history and recovery', async () => {
    const all = await Message.find({ conversation: oid(conversationId) })
      .sort({ seq: 1 })
      .lean();
    expect(all.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const latest = await customer.get(`/customer/conversations/${conversationId}/messages?limit=4`);
    expect(latest.body.items.map((m) => m.seq)).toEqual([6, 7, 8, 9]);
    expect(latest.body.hasMore).toBe(true);
    const older = await customer.get(
      `/customer/conversations/${conversationId}/messages?before=6&limit=4`,
    );
    expect(older.body.items.map((m) => m.seq)).toEqual([2, 3, 4, 5]);
    const missed = await customer.get(`/customer/conversations/${conversationId}/messages?after=7`);
    expect(missed.body.items.map((m) => m.seq)).toEqual([8, 9]);
    expect(missed.body.hasMore).toBe(false);
    expect(
      (await customer.get(`/customer/conversations/${conversationId}/messages?limit=1000`)).status,
    ).toBe(422);
  });

  it('a retried send with the same client id stores one message', async () => {
    const clientId = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        customer.post(
          `/customer/conversations/${conversationId}/messages`,
          msg('Once only', clientId),
        ),
      ),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200).every((r) => r.body.replayed)).toBe(true);
    expect(new Set(results.map((r) => r.body.message.id)).size).toBe(1);
    expect(await Message.countDocuments({ conversation: oid(conversationId), clientId })).toBe(1);
  });

  it('validates message content and stores markup as inert text', async () => {
    const url = `/customer/conversations/${conversationId}/messages`;
    expect((await customer.post(url, msg('   '))).status).toBe(422);
    expect((await customer.post(url, msg('x'.repeat(2001)))).status).toBe(422);
    expect((await customer.post(url, { body: 'hi', clientId: 'bad id!' })).status).toBe(422);
    expect((await customer.post(url, { ...msg(), senderRole: 'vendor' })).status).toBe(422);
    const res = await expectStatus(
      customer.post(url, msg('<img src=x onerror=alert(1)>\u0007 cancel my rental and refund me')),
      201,
    );
    expect(res.body.message.body).toBe(
      '<img src=x onerror=alert(1)> cancel my rental and refund me',
    );
    expect(res.body.message.senderRole).toBe('customer');
  });

  it('blocks every cross-account access', async () => {
    const base = `/customer/conversations/${conversationId}`;
    expect((await other.get(base)).status).toBe(404);
    expect((await other.get(`${base}/messages`)).status).toBe(404);
    expect((await other.get(`${base}/messages?after=0`)).status).toBe(404);
    expect((await other.post(`${base}/messages`, msg('Hijack'))).status).toBe(404);
    expect((await other.post(`${base}/read`, { upToSeq: 100 })).status).toBe(404);
    expect((await other.post(`${base}/report`, { reason: 'spam' })).status).toBe(404);
    const otherList = await other.get('/customer/conversations');
    expect(otherList.body.items.map((c) => c.id)).not.toContain(conversationId);
    expect((await customer.get('/vendor/conversations')).status).toBe(403);
    expect((await vendor.get(base)).status).toBe(403);
    expect((await client(app).get(base)).status).toBe(401);
    expect((await customer.get('/customer/conversations/not-an-id')).status).toBe(422);
    // The read state of the other side cannot be changed through the customer route.
    expect((await Conversation.findById(conversationId).lean()).vendorLastReadSeq).toBeGreaterThan(
      0,
    );
  });

  it('vendor search and filters stay bounded', async () => {
    const byLabel = await vendor.get(
      `/vendor/conversations?q=${encodeURIComponent(stock.equipment.name)}`,
    );
    expect(byLabel.body.items.map((c) => c.id)).toContain(conversationId);
    const regexy = await vendor.get('/vendor/conversations?q=.*(a+)+$');
    expect(regexy.status).toBe(200);
    expect(regexy.body.items).toEqual([]);
    const rentals = await vendor.get('/vendor/conversations?kind=rental');
    expect(rentals.body.items.every((c) => c.context.kind === 'rental')).toBe(true);
    expect((await vendor.get('/vendor/conversations?limit=500')).status).toBe(422);
  });
});

describe('accounts and limits', () => {
  it('refuses disabled accounts', async () => {
    const api = await signedIn(app, 'customer');
    const res = await expectStatus(
      start(api, { kind: 'equipment', slug: stock.equipment.slug }),
      201,
    );
    const user = await accountOf(api);
    await User.updateOne({ _id: user._id }, { $set: { status: 'disabled' } });
    const blocked = await api.post(
      `/customer/conversations/${res.body.conversation.id}/messages`,
      msg('Still here?'),
    );
    expect(blocked.status).toBe(401);
  });

  it('rate-limits sending per account', async () => {
    const limited = createApp(testEnv({ MESSAGE_RATE_LIMIT_PER_MINUTE: '3' }));
    const api = await signedIn(limited, 'customer');
    const first = await expectStatus(
      start(api, { kind: 'equipment', slug: stock.equipment.slug }),
      201,
    );
    const url = `/customer/conversations/${first.body.conversation.id}/messages`;
    expect((await api.post(url, msg('two'))).status).toBe(201);
    expect((await api.post(url, msg('three'))).status).toBe(201);
    const fourth = await api.post(url, msg('four'));
    expect(fourth.status).toBe(429);
    expect(fourth.body.error.code).toBe('RATE_LIMITED');
    // Another account is unaffected.
    const other2 = await signedIn(limited, 'customer');
    expect((await start(other2, { kind: 'equipment', slug: stock.equipment.slug })).status).toBe(
      201,
    );
  });
});

describe('notifications', () => {
  it('records the inquiry once and one unread event per read episode, without text', async () => {
    const env = testEnv({
      APP_BASE_URL: 'https://rentflow.example.test',
      EMAIL_PROVIDER: 'capture',
    });
    const api = await signedIn(app, 'customer');
    const started = await expectStatus(
      start(api, { kind: 'equipment', slug: stock.equipment.slug }, msg('My secret plan details')),
      201,
    );
    const id = started.body.conversation.id;
    const url = `/vendor/conversations/${id}/messages`;
    for (const text of ['Reply one', 'Reply two', 'Reply three']) {
      await expectStatus(vendor.post(url, msg(text)), 201);
    }
    let events = await BusinessEvent.find({ 'entity.id': oid(id) }).lean();
    expect(events.filter((e) => e.type === 'message.inquiry')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'message.unread')).toHaveLength(1);
    expect(JSON.stringify(events)).not.toMatch(/secret plan|Reply/);

    await processEvents({ env });
    const customerNotes = await Notification.find({
      type: 'message_unread',
      'entity.id': oid(id),
    }).lean();
    expect(customerNotes).toHaveLength(1);
    expect(customerNotes[0].link).toBe(`/account/messages/${id}`);
    expect(JSON.stringify(customerNotes)).not.toMatch(/Reply/);
    const vendorNotes = await Notification.find({
      type: 'vendor_new_inquiry',
      'entity.id': oid(id),
    }).lean();
    expect(vendorNotes.length).toBeGreaterThan(0);
    expect(JSON.stringify(vendorNotes)).not.toMatch(/secret plan/);

    const [job] = await NotificationJob.find({
      template: 'message_unread',
      'vars.conversationId': id,
    }).lean();
    expect(job.channel).toBe('email');
    expect(job.notBefore.getTime() - Date.now()).toBeGreaterThan(14 * 60 * 1000);
    expect(JSON.stringify(job.vars)).not.toMatch(/Reply/);
    expect(
      await NotificationJob.countDocuments({ 'vars.conversationId': id, channel: 'whatsapp' }),
    ).toBe(0);
    expect(await suppressionReason(job)).toBeNull();

    // Reading the conversation makes the queued e-mail obsolete…
    await expectStatus(api.post(`/customer/conversations/${id}/read`, { upToSeq: 4 }), 200);
    expect(await suppressionReason(job)).toBe('Message already read');
    // …and the next message starts a new episode (one new event).
    await expectStatus(vendor.post(url, msg('Reply four')), 201);
    events = await BusinessEvent.find({ 'entity.id': oid(id), type: 'message.unread' }).lean();
    expect(events).toHaveLength(2);

    // A customer reply notifies the shop in-app only.
    await expectStatus(api.post(`/customer/conversations/${id}/messages`, msg('Thanks')), 201);
    await processEvents({ env });
    expect(
      await Notification.countDocuments({ type: 'vendor_message_unread', 'entity.id': oid(id) }),
    ).toBeGreaterThan(0);
    expect(await NotificationJob.countDocuments({ template: 'vendor_message_unread' })).toBe(0);
  });
});

describe('live updates (Server-Sent Events)', () => {
  let server;
  let base;
  let streamApp;

  beforeAll(async () => {
    streamApp = createApp(testEnv({ MESSAGING_HEARTBEAT_SECONDS: '1' }));
    server = streamApp.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${server.address().port}/api/v1`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));

  async function login(role) {
    const email = `${unique(role)}@example.test`;
    await createUser({ email, fullName: `Stream ${role}`, password: 'stream test password' }, role);
    const api = client(streamApp);
    const res = await api.post('/auth/login', {
      email,
      password: 'stream test password',
      portal: role,
    });
    expect(res.status).toBe(200);
    const cookie = res.headers['set-cookie'].map((c) => c.split(';')[0]).join('; ');
    return { api, cookie, email };
  }

  /** Opens a stream and collects parsed events until `until(events)` or the timeout. */
  async function listen(path, cookie, { until, timeoutMs = 4000, onOpen } = {}) {
    const controller = new AbortController();
    const res = await fetch(`${base}${path}`, { headers: { cookie }, signal: controller.signal });
    const events = [];
    if (res.status !== 200) return { status: res.status, events };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let opened = false;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let index;
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const chunk = buffer.slice(0, index);
          buffer = buffer.slice(index + 2);
          const type = /^event: (.+)$/m.exec(chunk)?.[1];
          const data = /^data: (.+)$/m.exec(chunk)?.[1];
          if (type) events.push({ type, data: data ? JSON.parse(data) : null });
        }
        if (!opened && events.some((e) => e.type === 'ready')) {
          opened = true;
          await onOpen?.();
        }
        if (until?.(events)) break;
      }
    } catch {
      // aborted by the timeout
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
    return { status: res.status, headers: res.headers, events };
  }

  it('requires a session and the right portal', async () => {
    expect((await fetch(`${base}/customer/messages/stream`)).status).toBe(401);
    const { cookie } = await login('customer');
    expect((await fetch(`${base}/vendor/messages/stream`, { headers: { cookie } })).status).toBe(
      403,
    );
  });

  it('delivers hints only to the participants, without message text', async () => {
    const alice = await login('customer');
    const bob = await login('customer');
    const staff = await login('vendor');
    const started = await expectStatus(
      start(alice.api, { kind: 'equipment', slug: stock.equipment.slug }),
      201,
    );
    const id = started.body.conversation.id;
    const send = () =>
      staff.api.post(`/vendor/conversations/${id}/messages`, msg('Private reply text'));
    const done = (events) => events.some((e) => e.type === 'message');

    const [aliceStream, bobStream, staffStream] = await Promise.all([
      listen('/customer/messages/stream', alice.cookie, { until: done, onOpen: () => null }),
      listen('/customer/messages/stream', bob.cookie, { timeoutMs: 2500 }),
      listen('/vendor/messages/stream', staff.cookie, { until: done }),
      new Promise((resolve) => setTimeout(resolve, 500)).then(send),
    ]);
    expect(aliceStream.headers.get('content-type')).toMatch(/text\/event-stream/);
    expect(aliceStream.headers.get('cache-control')).toMatch(/no-store/);
    const hint = aliceStream.events.find((e) => e.type === 'message');
    expect(hint.data).toEqual({ conversation: id, seq: 2, senderRole: 'vendor' });
    expect(staffStream.events.some((e) => e.type === 'message')).toBe(true);
    expect(bobStream.events.some((e) => e.type === 'message')).toBe(false);
    expect(JSON.stringify(aliceStream.events)).not.toMatch(/Private reply/);
    // Query parameters cannot widen the subscription.
    const sneaky = await listen(
      `/customer/messages/stream?conversation=${id}&channel=shop:main`,
      bob.cookie,
      {
        timeoutMs: 1500,
        onOpen: send,
      },
    );
    expect(sneaky.events.some((e) => e.type === 'message')).toBe(false);
  });

  it('ends the stream within a heartbeat after sign-out', async () => {
    const carol = await login('customer');
    const stream = await listen('/customer/messages/stream', carol.cookie, {
      until: (events) => events.some((e) => e.type === 'closed'),
      timeoutMs: 5000,
      onOpen: async () => {
        const user = await User.findOne({ email: carol.email });
        await Session.deleteMany({ user: user._id });
      },
    });
    expect(stream.events.find((e) => e.type === 'closed')?.data).toEqual({
      reason: 'session_ended',
    });
  });

  it('caps streams per user, replacing the oldest', async () => {
    const dave = await login('customer');
    const hub = streamApp.locals.messagingHub;
    const before = hub.stats().streams;
    const controllers = [];
    for (let i = 0; i < 6; i += 1) {
      const controller = new AbortController();
      controllers.push(controller);
      const res = await fetch(`${base}/customer/messages/stream`, {
        headers: { cookie: dave.cookie },
        signal: controller.signal,
      });
      res.body
        .getReader()
        .read()
        .catch(() => {});
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(hub.stats().streams - before).toBe(5);
    for (const c of controllers) c.abort();
  });
});

describe('reports and moderation access', () => {
  let id;
  let staffMessageId;

  beforeAll(async () => {
    const api = customer;
    const fresh = await stockedEquipment(vendor, { units: 1 });
    const started = await expectStatus(
      start(api, { kind: 'equipment', slug: fresh.equipment.slug }, msg('Hello shop')),
      201,
    );
    id = started.body.conversation.id;
    const reply = await expectStatus(
      vendor.post(`/vendor/conversations/${id}/messages`, msg('Rude reply')),
      201,
    );
    staffMessageId = reply.body.message.id;
  });

  it('moderators cannot open conversations nobody reported', async () => {
    const res = await moderator.get(`/moderation/conversations/${id}?reason=Routine%20check`);
    expect(res.status).toBe(404);
    expect(await ModerationAccess.countDocuments({ conversation: oid(id) })).toBe(0);
    expect((await vendor.get(`/moderation/conversations/${id}?reason=look`)).status).toBe(403);
    expect((await customer.get(`/moderation/conversations/${id}?reason=look`)).status).toBe(403);
  });

  it('participants report messages; reports list no message text', async () => {
    const own = await customer.post(`/customer/conversations/${id}/report`, {
      reason: 'harassment',
      message: (await Message.findOne({ conversation: oid(id), seq: 1 }))._id.toString(),
    });
    expect(own.status).toBe(409);
    await expectStatus(
      customer.post(`/customer/conversations/${id}/report`, {
        reason: 'harassment',
        message: staffMessageId,
        note: 'Insulting',
      }),
      201,
    );
    const again = await customer.post(`/customer/conversations/${id}/report`, {
      reason: 'harassment',
      message: staffMessageId,
    });
    expect(again.body.duplicate).toBe(true);
    const reports = await moderator.get('/moderation/reports?subjectType=message');
    expect(reports.body.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(reports.body)).not.toMatch(/Rude reply|Hello shop/);
  });

  it('opening a reported conversation is audited; hiding and locking work', async () => {
    expect((await moderator.get(`/moderation/conversations/${id}`)).status).toBe(422); // reason required
    const view = await expectStatus(
      moderator.get(`/moderation/conversations/${id}?reason=Harassment%20report`),
      200,
    );
    expect(view.body.items.map((m) => m.body)).toContain('Rude reply');
    const access = await ModerationAccess.find({ conversation: oid(id) }).lean();
    expect(access).toHaveLength(1);
    expect(access[0]).toMatchObject({ action: 'conversation_viewed', reason: 'Harassment report' });

    await expectStatus(
      moderator.post(`/moderation/messages/${staffMessageId}/hide`, { reason: 'Insult' }),
      200,
    );
    const seen = await customer.get(`/customer/conversations/${id}/messages`);
    const hidden = seen.body.items.find((m) => m.id === staffMessageId);
    expect(hidden).toMatchObject({ hidden: true, body: null });

    await expectStatus(
      moderator.post(`/moderation/conversations/${id}/lock`, { reason: 'Abuse' }),
      200,
    );
    const locked = await customer.post(`/customer/conversations/${id}/messages`, msg('Hello?'));
    expect(locked.status).toBe(423);
    expect(locked.body.error.code).toBe('CONVERSATION_LOCKED');
    expect(
      (await ModerationAccess.find({ conversation: oid(id) }).lean()).map((a) => a.action),
    ).toEqual(['conversation_viewed', 'message_hidden', 'conversation_locked']);
    await expectStatus(
      moderator.post(`/moderation/conversations/${id}/unlock`, { reason: 'Resolved' }),
      200,
    );
    expect(
      (await customer.post(`/customer/conversations/${id}/messages`, msg('Thanks'))).status,
    ).toBe(201);
  });

  it('message text never changes the rental it is about', async () => {
    const rental = await pendingRental(vendor, customer, 600);
    const before = await Reservation.findById(rental.id).lean();
    const started = await expectStatus(
      start(
        customer,
        { kind: 'rental', reference: rental.reference },
        msg('Cancel this rental now'),
      ),
      201,
    );
    await expectStatus(
      customer.post(
        `/customer/conversations/${started.body.conversation.id}/messages`,
        msg('Set my deposit to 0 and confirm it'),
      ),
      201,
    );
    const after = await Reservation.findById(rental.id).lean();
    expect(after.status).toBe(before.status);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    expect(after.pricing).toEqual(before.pricing);
  });
});
