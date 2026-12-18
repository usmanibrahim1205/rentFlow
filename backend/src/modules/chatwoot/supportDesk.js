import { op } from '../../utils/query.js';
import { Conversation, Message } from '../messaging/messaging.models.js';
import { SupportIssue, supportService } from '../support/support.js';
import { User } from '../users/user.model.js';
import { ChatwootOutbox } from './chatwoot.models.js';

/**
 * Inbox "RentFlow Customer Support": customer ↔ shop messages (`msg:` streams) and support
 * requests (`issue:` streams). People only — Flo is never involved here.
 *
 *   customer writes in RentFlow  → incoming message in Chatwoot
 *   shop answers in Chatwoot     → stored as the shop's message in RentFlow (same send path:
 *                                  unread counters, live update, notification), idempotent
 *                                  on the Chatwoot message id
 *   customer reads it            → the Chatwoot message is marked read
 * Customers never see which staff member answered ("the shop speaks as the shop").
 */

const CONTEXT_LABEL = {
  equipment: 'rental-inquiry',
  package: 'rental-inquiry',
  rental: 'account-support',
  support: 'account-support',
};

export function createSupportDesk({ env, chatwoot, messaging, log = console }) {
  // Two-way sync runs whenever the Customer Support inbox is configured. Whether the vendor
  // portal still offers its own inbox is a separate switch (CHATWOOT_VENDOR_MESSAGES, read by
  // chatwoot.routes.js): during verification both work, and stay in step.
  const enabled = chatwoot.enabled && Boolean(env.CHATWOOT_INBOX_SUPPORT);
  const bridge = chatwoot.bridge;

  async function customerOf(id) {
    return User.findById(id, { fullName: 1, email: 1 }).lean();
  }

  function msgSubject(conversation, customer) {
    const context = conversation.context ?? {};
    return {
      localId: conversation._id,
      customer: conversation.customer,
      identifier: `rf-user:${conversation.customer}`,
      name: customer?.fullName || conversation.customerName || 'RentFlow customer',
      ...(customer?.email && { email: customer.email }),
      attributes: {
        rentflow_customer_id: String(conversation.customer),
        rentflow_customer: customer?.fullName ?? conversation.customerName ?? '',
      },
      conversationAttributes: {
        topic:
          context.kind === 'support'
            ? context.label
            : `${context.kind ?? 'message'}: ${context.label ?? ''}`.trim(),
        ...(context.reference && { rental: context.reference }),
        ...(context.slug && {
          listing: `${env.APP_BASE_URL}/${context.kind === 'package' ? 'packages' : 'equipment'}/${context.slug}`,
        }),
      },
      labels: ['customer-support', CONTEXT_LABEL[context.kind] ?? 'rental-inquiry'],
    };
  }

  // ---- customer ↔ shop messages ------------------------------------------------------------

  async function mirrorMessage(conversation, message, { fromChatwoot = false } = {}) {
    if (!enabled || fromChatwoot) return;
    const customer = await customerOf(conversation.customer);
    const fromCustomer = message.senderRole === 'customer';
    const hidden = Boolean(message.hidden?.at);
    await bridge.enqueue({
      key: `msg:${message._id}`,
      stream: `msg:${conversation._id}`,
      op: 'message',
      data: {
        ...(fromCustomer
          ? { direction: 'incoming', origin: 'customer' }
          : { direction: 'outgoing', as: 'api', origin: 'vendor_portal' }),
        localMessageId: String(message._id),
      },
      text: hidden ? '[Message hidden by moderation]' : message.body,
      subject: msgSubject(conversation, customer),
    });
    if (fromCustomer && conversation.context.kind === 'support' && message.seq > 1) {
      await bridge.enqueue({
        key: `msg-open:${message._id}`,
        stream: `msg:${conversation._id}`,
        op: 'status',
        data: { status: 'open' },
      });
    }
  }

  async function vendorFor(agent) {
    if (agent?.email) {
      const match = await User.findOne({
        email: String(agent.email).toLowerCase(),
        role: 'vendor',
        status: 'active',
      }).lean();
      if (match) return match;
    }
    // Single-shop: the shop's oldest active staff account speaks for the shop.
    return User.findOne({ role: 'vendor', status: 'active' }).sort({ createdAt: 1, _id: 1 }).lean();
  }

  async function agentReplyMessage({ thread, text, chatwootMessageId, agent }) {
    const conversation = await Conversation.findById(thread.localId).lean();
    if (!conversation) return { outcome: 'conversation_gone' };
    const vendor = await vendorFor(agent);
    if (!vendor) return { outcome: 'no_vendor_account' };
    try {
      const { message } = await messaging.send(
        vendor,
        conversation._id,
        { body: text.slice(0, 2000), clientId: `cw-${chatwootMessageId}` },
        { fromChatwoot: true, chatwootMessageId },
      );
      return { outcome: 'delivered', delivered: true, seq: message.seq };
    } catch (error) {
      if (error?.statusCode === 423 || error?.code === 'CONVERSATION_LOCKED') {
        await bridge.enqueue({
          key: `msg-locked:${chatwootMessageId}`,
          stream: thread.stream,
          op: 'note',
          data: { origin: 'moderation' },
          text: '⚠️ Not delivered: this conversation was locked by moderation in RentFlow.',
        });
        return { outcome: 'locked' };
      }
      throw error;
    }
  }

  /** The customer read up to `seq`: mark the shop's mirrored messages read in Chatwoot. */
  async function customerRead(conversation, seq) {
    if (!enabled) return;
    const rows = await Message.find({
      conversation: conversation._id,
      senderRole: 'vendor',
      seq: op({ $lte: seq }),
      chatwootMessageId: op({ $ne: null }),
      chatwootRead: op({ $ne: true }),
    })
      .select('_id chatwootMessageId')
      .limit(50)
      .lean();
    for (const row of rows) {
      await bridge.enqueue({
        key: `msg-read:${row._id}`,
        stream: `msg:${conversation._id}`,
        op: 'message_status',
        data: { messageId: row.chatwootMessageId, status: 'read' },
      });
      await Message.updateOne({ _id: row._id }, { $set: { chatwootRead: true } });
    }
  }

  async function moderated(conversation, locked) {
    if (!enabled) return;
    await bridge.enqueue({
      key: `msg-mod:${conversation._id}:${locked ? 'locked' : 'open'}:${Date.now()}`,
      stream: `msg:${conversation._id}`,
      op: 'note',
      data: { origin: 'moderation' },
      text: locked
        ? '🔒 Locked by RentFlow moderation: replies here will not reach the customer.'
        : '🔓 Unlocked by RentFlow moderation.',
    });
  }

  // ---- support requests ---------------------------------------------------------------------

  async function issueSubject(doc) {
    const customer = await customerOf(doc.customer);
    return {
      localId: doc._id,
      customer: doc.customer,
      identifier: `rf-user:${doc.customer}`,
      name: customer?.fullName || doc.customerName || 'RentFlow customer',
      ...(customer?.email && { email: customer.email }),
      attributes: {
        rentflow_customer_id: String(doc.customer),
        rentflow_customer: customer?.fullName ?? '',
      },
      conversationAttributes: {
        support_request: doc.reference,
        category: doc.category,
        ...(doc.reservationReference && { rental: doc.reservationReference }),
      },
      labels: ['customer-support', 'account-support'],
    };
  }

  async function mirrorIssue(doc, change, { fromChatwoot = false } = {}) {
    if (!enabled || fromChatwoot) return;
    const stream = `issue:${doc._id}`;
    const subject = await issueSubject(doc);
    if (change === 'created') {
      await bridge.enqueue({
        key: `issue:${doc._id}:created`,
        stream,
        op: 'message',
        data: { direction: 'incoming', origin: 'customer' },
        text: [
          `Support request ${doc.reference} (${doc.category})${doc.reservationReference ? ` — rental ${doc.reservationReference}` : ''}`,
          '',
          doc.description,
        ].join('\n'),
        subject,
      });
    } else if (change === 'responded') {
      const last = doc.responses.at(-1);
      if (!last) return;
      await bridge.enqueue({
        key: `issue:${doc._id}:resp:${new Date(last.at).getTime()}`,
        stream,
        op: 'message',
        data: { direction: 'outgoing', as: 'api', origin: 'vendor_portal' },
        text: last.message,
        subject,
      });
    }
    if (change === 'responded' || change === 'status') {
      const status = doc.status === 'resolved' ? 'resolved' : 'open';
      await bridge.enqueue({
        key: `issue:${doc._id}:status:${doc.statusHistory.length}`,
        stream,
        op: 'status',
        data: { status },
        subject,
      });
    }
  }

  async function agentReplyIssue({ thread, text, agent }) {
    const doc = await SupportIssue.findById(thread.localId).lean();
    if (!doc) return { outcome: 'issue_gone' };
    const vendor = await vendorFor(agent);
    if (!vendor) return { outcome: 'no_vendor_account' };
    // Chatwoot shows the shop's name to customers only as "RentFlow team".
    await supportService.respond(vendor, doc.reference, { message: text.slice(0, 3000) });
    return { outcome: 'delivered', delivered: true };
  }

  async function issueStatus({ thread, status }) {
    const doc = await SupportIssue.findById(thread.localId).lean();
    if (!doc) return;
    const vendor = await vendorFor(null);
    if (!vendor) return;
    const target = status === 'resolved' ? 'resolved' : null;
    if (target && doc.status !== target) {
      await supportService
        .setStatus(vendor, doc.reference, { status: target, note: 'Resolved in Chatwoot' })
        .catch(() => null);
    }
  }

  // ---- history ------------------------------------------------------------------------------

  /**
   * Copies existing conversations and support requests to Chatwoot once. Idempotent: every
   * item has a stable outbox key, so a re-run (or a restart mid-way) adds nothing twice.
   * Nothing in RentFlow is changed or deleted.
   */
  async function backfill({ limit = 2000 } = {}) {
    if (!enabled) return { conversations: 0, messages: 0, issues: 0 };
    if (await ChatwootOutbox.exists({ key: 'backfill:done:v1' })) return { skipped: true };
    let conversations = 0;
    let messages = 0;
    const cursor = Conversation.find({ lastMessageAt: op({ $ne: null }) })
      .sort({ lastMessageAt: 1 })
      .limit(limit)
      .lean()
      .cursor();
    for await (const conversation of cursor) {
      conversations += 1;
      const rows = await Message.find({ conversation: conversation._id }).sort({ seq: 1 }).lean();
      for (const message of rows) {
        await mirrorMessage(conversation, message);
        messages += 1;
      }
    }
    let issues = 0;
    for await (const doc of SupportIssue.find({}).sort({ createdAt: 1 }).limit(limit).cursor()) {
      issues += 1;
      await mirrorIssue(doc, 'created');
      for (const [i, r] of doc.responses.entries()) {
        await bridge.enqueue({
          key: `issue:${doc._id}:resp:${new Date(r.at).getTime()}`,
          stream: `issue:${doc._id}`,
          op: 'message',
          data: { direction: 'outgoing', as: 'api', origin: 'vendor_portal' },
          text: r.message,
          subject: await issueSubject(doc),
        });
        if (i > 50) break;
      }
      if (doc.status === 'resolved') {
        await bridge.enqueue({
          key: `issue:${doc._id}:status:${doc.statusHistory.length}`,
          stream: `issue:${doc._id}`,
          op: 'status',
          data: { status: 'resolved' },
        });
      }
    }
    await ChatwootOutbox.create({
      key: 'backfill:done:v1',
      stream: 'msg:backfill',
      op: 'marker',
      status: 'done',
      doneAt: new Date(),
      data: { conversations, messages, issues },
    }).catch(() => null);
    log.info?.(
      `[chatwoot] history queued: ${conversations} conversations, ${messages} messages, ${issues} support requests`,
    );
    return { conversations, messages, issues };
  }

  chatwoot.register('msg', { agentReply: agentReplyMessage });
  chatwoot.register('issue', { agentReply: agentReplyIssue, statusChanged: issueStatus });

  return { enabled, mirrorMessage, customerRead, moderated, mirrorIssue, backfill };
}
