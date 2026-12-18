import mongoose from 'mongoose';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { escapeRegex, op } from '../../utils/query.js';
import { cleanText } from '../../utils/text.js';
import { recordEvent } from '../automation/events.js';
import { ModerationAccess, Report } from '../moderation/report.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { resolvePublicTarget } from '../reviews/reviews.service.js';
import { SHOP_KEY } from '../reviews/review.model.js';
import { customerChannel, shopChannel } from './hub.js';
import { Conversation, GENERAL_SUPPORT_LABEL, Message, PREVIEW_MAX } from './messaging.models.js';

/**
 * Batch C: customer ↔ shop conversations.
 *
 * Authorization is decided here, on every call, from the authenticated account:
 *   - a customer reaches only conversations whose `customer` is their own id;
 *   - shop staff (role vendor) reach the shop's conversations (one shop, see
 *     docs/BATCH-C-REPORT.md §6);
 *   - anything else answers 404, exactly like a conversation that does not exist.
 * Message text never changes a rental, payment or account: this module writes only
 * conversations, messages, reports and events.
 */

const HISTORY_MAX = 50;
const RECOVERY_MAX = 100;
const LIST_MAX = 30;
const other = (role) => (role === 'customer' ? 'vendor' : 'customer');
const preview = (text) => (text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX)}…` : text);
const isObjectId = (value) => mongoose.isValidObjectId(value);

export function createMessagingService({ hub = null, hooks = {} } = {}) {
  // Chatwoot support desk (filled in after creation): mirror sends, reads and moderation.
  const desk = (name, ...args) =>
    Promise.resolve(hooks[name]?.(...args)).catch((error) =>
      console.error(`[messaging] support desk ${name} failed: ${error?.code ?? error?.message}`),
    );
  // ---- authorization --------------------------------------------------------------------

  function scopeFor(user) {
    if (user.role === 'customer') return { customer: user._id };
    if (user.role === 'vendor') return { shop: SHOP_KEY };
    throw ApiError.forbidden();
  }

  async function load(user, id, session) {
    if (!isObjectId(id)) throw ApiError.notFound('Conversation not found');
    const query = Conversation.findOne({ _id: id, ...scopeFor(user) });
    const doc = await (session ? query.session(session) : query);
    if (!doc) throw ApiError.notFound('Conversation not found');
    return doc;
  }

  // ---- context ------------------------------------------------------------------------------

  /** Server-side check of the context a customer asks about. */
  async function customerContext(user, context) {
    if (context.kind === 'support') {
      return { kind: 'support', id: user._id, label: GENERAL_SUPPORT_LABEL };
    }
    if (context.kind === 'rental') {
      const rental = await Reservation.findOne(
        { customer: user._id, reference: context.reference },
        { reference: 1 },
      ).lean();
      if (!rental) throw ApiError.notFound('Rental not found');
      return {
        kind: 'rental',
        id: rental._id,
        label: rental.reference,
        reference: rental.reference,
      };
    }
    const target = await resolvePublicTarget(context.kind, context.slug);
    return { kind: context.kind, id: target.target, label: target.name, slug: target.slug };
  }

  async function vendorContext(reservationId) {
    if (!isObjectId(reservationId)) throw ApiError.notFound('Reservation not found');
    const rental = await Reservation.findById(reservationId, {
      reference: 1,
      customer: 1,
      customerSnapshot: 1,
    }).lean();
    if (!rental) throw ApiError.notFound('Reservation not found');
    return {
      customer: rental.customer,
      customerName: rental.customerSnapshot?.fullName ?? '',
      context: {
        kind: 'rental',
        id: rental._id,
        label: rental.reference,
        reference: rental.reference,
      },
    };
  }

  /** Finds or creates the one conversation for customer + context (race-safe upsert). */
  async function findOrCreate({ customer, customerName, context, startedBy }) {
    const contextKey = `${context.kind}:${context.id}`;
    const filter = { customer, contextKey };
    try {
      const result = await Conversation.findOneAndUpdate(
        filter,
        {
          // customer and contextKey come from the filter on insert.
          $setOnInsert: {
            shop: SHOP_KEY,
            customerName,
            context,
            startedBy,
            ...(context.kind === 'support' && { lastMessageAt: new Date() }),
          },
        },
        { upsert: true, returnDocument: 'after', includeResultMetadata: true },
      );
      return { conversation: result.value, created: !result.lastErrorObject?.updatedExisting };
    } catch (error) {
      if (error?.code !== 11000) throw error;
      return { conversation: await Conversation.findOne(filter), created: false };
    }
  }

  // ---- send ----------------------------------------------------------------------------------

  async function send(user, conversationId, { body, clientId }, options = {}) {
    const role = user.role;
    const text = cleanText(body);
    if (!text) {
      throw ApiError.validation([{ location: 'body', path: 'body', message: 'Write a message' }]);
    }
    const scope = scopeFor(user);
    let result;
    try {
      result = await runTransaction(async (session) => {
        const now = new Date();
        const conversation = await Conversation.findOneAndUpdate(
          { _id: conversationId, ...scope, status: 'open' },
          {
            $inc: { lastSeq: 1, [`${other(role)}Unread`]: 1 },
            $set: { lastMessageAt: now, lastSenderRole: role, lastPreview: preview(text) },
          },
          { session, returnDocument: 'after' },
        );
        if (!conversation) {
          const exists = await Conversation.exists({ _id: conversationId, ...scope }).session(
            session,
          );
          if (!exists) throw ApiError.notFound('Conversation not found');
          throw new ApiError(
            423,
            'CONVERSATION_LOCKED',
            'This conversation was closed by moderation. No new messages can be sent.',
          );
        }
        const seq = conversation.lastSeq;
        // The sender has read everything up to their own message.
        conversation[`${role}LastReadSeq`] = seq;
        conversation[`${role}Unread`] = 0;
        await conversation.save({ session });
        const [message] = await Message.create(
          [
            {
              conversation: conversation._id,
              seq,
              senderRole: role,
              sender: user._id,
              body: text,
              clientId,
              ...(options.chatwootMessageId && { chatwootMessageId: options.chatwootMessageId }),
            },
          ],
          { session },
        );
        return { conversation, message, replayed: false };
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // The same clientId was already stored (a retry or a double click): replay it.
      const message = await Message.findOne({
        conversation: conversationId,
        sender: user._id,
        clientId,
      });
      if (!message) throw error;
      return { conversation: await load(user, conversationId), message, replayed: true };
    }
    await afterSend(result.conversation, result.message);
    await desk('afterSend', result.conversation, result.message, options);
    return result;
  }

  /**
   * After commit: real-time hints, and at most ONE unread notification per conversation per
   * "read episode" — the dedupe key includes the recipient's read position, which changes
   * only when they read. A burst of messages therefore produces one notification.
   */
  async function afterSend(conversation, message) {
    publish(conversation, 'message', {
      conversation: String(conversation._id),
      seq: message.seq,
      senderRole: message.senderRole,
    });
    const recipient = other(message.senderRole);
    if (
      message.seq === 1 &&
      message.senderRole === 'customer' &&
      conversation.context.kind !== 'support'
    )
      return; // inquiry event covers listing and rental starts
    const lastRead = conversation[`${recipient}LastReadSeq`] ?? 0;
    try {
      await recordEvent(null, {
        type: recipient === 'customer' ? 'message.unread' : 'message.vendor_unread',
        customer: conversation.customer,
        entity: { kind: 'conversation', id: conversation._id },
        actorType: message.senderRole,
        actor: message.sender,
        data: {
          conversationId: String(conversation._id),
          seq: message.seq,
          contextKind: conversation.context.kind,
          contextLabel: conversation.context.label,
        },
        dedupeKey: `msg-unread:${conversation._id}:${recipient}:${lastRead}`,
      });
    } catch (error) {
      // Notifications are best effort; the message and unread counters are already stored.
      console.error(`Could not record unread-message event: ${error?.code ?? error?.message}`);
    }
  }

  function publish(conversation, type, data) {
    if (!hub) return;
    hub.publish(customerChannel(String(conversation.customer)), type, data);
    hub.publish(shopChannel(conversation.shop ?? SHOP_KEY), type, data);
  }

  // ---- start -----------------------------------------------------------------------------------

  async function startAsCustomer(user, { context, message }) {
    const resolved = await customerContext(user, context);
    const { conversation, created } = await findOrCreate({
      customer: user._id,
      customerName: user.fullName,
      context: resolved,
      startedBy: 'customer',
    });
    if (resolved.kind === 'support') {
      if (created)
        publish(conversation, 'conversation', { conversation: String(conversation._id) });
      // A moderator lock applies to the thread even when the customer returns via Contact Us.
      return { conversation, created };
    }
    const sent = await send(user, conversation._id, message);
    if (created) {
      await recordEvent(null, {
        type: 'message.inquiry',
        customer: user._id,
        entity: { kind: 'conversation', id: conversation._id },
        actorType: 'customer',
        actor: user._id,
        data: {
          conversationId: String(conversation._id),
          contextKind: resolved.kind,
          contextLabel: resolved.label,
        },
        dedupeKey: `msg-inquiry:${conversation._id}`,
      }).catch(() => null);
    }
    return { ...sent, created };
  }

  async function startAsVendor(user, { reservation, message }) {
    const resolved = await vendorContext(reservation);
    const { conversation, created } = await findOrCreate({ ...resolved, startedBy: 'vendor' });
    const sent = await send(user, conversation._id, message);
    return { ...sent, created };
  }

  // ---- read state ---------------------------------------------------------------------------------

  async function markRead(user, conversationId, { upToSeq }) {
    const role = user.role;
    const conversation = await runTransaction(async (session) => {
      const doc = await load(user, conversationId, session);
      const target = Math.min(Math.max(doc[`${role}LastReadSeq`] ?? 0, upToSeq), doc.lastSeq);
      const unread = await Message.countDocuments({
        conversation: doc._id,
        senderRole: other(role),
        seq: op({ $gt: target }),
      }).session(session);
      doc[`${role}LastReadSeq`] = target;
      doc[`${role}Unread`] = unread;
      // A write even when nothing changed: concurrent sends then conflict and retry, so the
      // count can never be computed from a snapshot that misses a new message.
      doc.markModified(`${role}Unread`);
      await doc.save({ session });
      return doc;
    });
    publish(conversation, 'read', {
      conversation: String(conversation._id),
      role,
      seq: conversation[`${role}LastReadSeq`],
    });
    if (role === 'customer')
      await desk('customerRead', conversation, conversation.customerLastReadSeq);
    return conversation;
  }

  async function unreadTotal(user) {
    const field = user.role === 'customer' ? 'customerUnread' : 'vendorUnread';
    const [row] = await Conversation.aggregate([
      { $match: { ...scopeFor(user), [field]: op({ $gt: 0 }) } },
      { $group: { _id: null, messages: { $sum: `$${field}` }, conversations: { $sum: 1 } } },
    ]);
    return { messages: row?.messages ?? 0, conversations: row?.conversations ?? 0 };
  }

  // ---- lists and history ---------------------------------------------------------------------------

  async function list(user, { unread, kind, q, before, limit }) {
    const field = user.role === 'customer' ? 'customerUnread' : 'vendorUnread';
    const filter = { ...scopeFor(user), lastMessageAt: op({ $ne: null }) };
    if (unread) filter[field] = op({ $gt: 0 });
    if (kind) filter['context.kind'] = kind;
    if (q && user.role === 'vendor') {
      const pattern = new RegExp(escapeRegex(q), 'i');
      filter.$or = [{ customerName: pattern }, { 'context.label': pattern }];
    }
    if (before) filter.lastMessageAt = op({ $ne: null, $lt: before });
    const items = await Conversation.find(filter)
      .sort({ lastMessageAt: -1, _id: -1 })
      .limit(Math.min(limit, LIST_MAX) + 1)
      .lean();
    const hasMore = items.length > limit;
    return { items: items.slice(0, limit), hasMore };
  }

  async function messages(user, conversationId, { before, after, limit }) {
    const conversation = await load(user, conversationId);
    const filter = { conversation: conversation._id };
    let rows;
    let hasMore;
    if (after !== undefined) {
      // Recovery: everything after the client's last seq, oldest first.
      const take = Math.min(limit, RECOVERY_MAX);
      rows = await Message.find({ ...filter, seq: op({ $gt: after }) })
        .sort({ seq: 1 })
        .limit(take + 1)
        .lean();
      hasMore = rows.length > take;
      rows = rows.slice(0, take);
    } else {
      // History: the page before `before` (or the latest page), returned oldest first.
      const take = Math.min(limit, HISTORY_MAX);
      rows = await Message.find(before ? { ...filter, seq: op({ $lt: before }) } : filter)
        .sort({ seq: -1 })
        .limit(take + 1)
        .lean();
      hasMore = rows.length > take;
      rows = rows.slice(0, take).reverse();
    }
    return { conversation, items: rows, hasMore };
  }

  // ---- reports ---------------------------------------------------------------------------------------

  async function report(user, conversationId, { reason, note, message: messageId }) {
    const conversation = await load(user, conversationId);
    let subjectType = 'conversation';
    let subject = conversation._id;
    if (messageId) {
      const message = isObjectId(messageId)
        ? await Message.findOne(
            { _id: messageId, conversation: conversation._id },
            { senderRole: 1 },
          ).lean()
        : null;
      if (!message) throw ApiError.notFound('Message not found');
      if (message.senderRole === user.role) {
        throw new ApiError(409, 'OWN_MESSAGE', 'You cannot report your own message.');
      }
      subjectType = 'message';
      subject = message._id;
    }
    try {
      const doc = await Report.create({
        subjectType,
        subject,
        conversation: conversation._id,
        reporter: user._id,
        reporterRole: user.role,
        reason,
        note: cleanText(note),
      });
      return { report: doc, duplicate: false };
    } catch (error) {
      if (error?.code !== 11000) throw error;
      return { report: null, duplicate: true };
    }
  }

  // ---- moderation (moderator capability; every access is audited) -----------------------------------

  async function reportedConversation(conversationId) {
    if (!isObjectId(conversationId)) throw ApiError.notFound('Conversation not found');
    const reports = await Report.find({ conversation: conversationId })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    // Private conversations are opened for moderation only when someone reported them.
    if (reports.length === 0) throw ApiError.notFound('No report concerns this conversation');
    const conversation = await Conversation.findById(conversationId).lean();
    if (!conversation) throw ApiError.notFound('Conversation not found');
    return { conversation, reports };
  }

  async function moderationView(moderator, conversationId, { before, limit, reason }) {
    const { conversation, reports } = await reportedConversation(conversationId);
    const take = Math.min(limit, HISTORY_MAX);
    const rows = await Message.find(
      before
        ? { conversation: conversation._id, seq: op({ $lt: before }) }
        : { conversation: conversation._id },
    )
      .sort({ seq: -1 })
      .limit(take + 1)
      .lean();
    await ModerationAccess.create({
      actor: moderator._id,
      action: 'conversation_viewed',
      conversation: conversation._id,
      report: reports[0]._id,
      reason,
      at: new Date(),
    });
    return {
      conversation,
      reports,
      items: rows.slice(0, take).reverse(),
      hasMore: rows.length > take,
    };
  }

  async function setLocked(moderator, conversationId, locked, reason) {
    const { conversation } = await reportedConversation(conversationId);
    const now = new Date();
    const updated = await Conversation.findOneAndUpdate(
      { _id: conversation._id, status: locked ? 'open' : 'locked' },
      {
        $set: locked
          ? { status: 'locked', moderation: { lockedAt: now, lockedBy: moderator._id, reason } }
          : { status: 'open', 'moderation.lockedAt': null },
      },
      { returnDocument: 'after' },
    );
    if (!updated) {
      throw new ApiError(
        409,
        'NO_CHANGE',
        `The conversation is already ${locked ? 'locked' : 'open'}.`,
      );
    }
    if (locked) {
      await Report.updateMany(
        { conversation: conversation._id, status: 'open' },
        {
          $set: {
            status: 'actioned',
            resolution: { by: moderator._id, at: now, action: 'locked', note: reason },
          },
        },
      );
    }
    await ModerationAccess.create({
      actor: moderator._id,
      action: locked ? 'conversation_locked' : 'conversation_unlocked',
      conversation: conversation._id,
      reason,
      at: now,
    });
    publish(updated, 'conversation', { conversation: String(updated._id), status: updated.status });
    await desk('moderated', updated, locked);
    return updated;
  }

  async function hideMessage(moderator, messageId, reason) {
    if (!isObjectId(messageId)) throw ApiError.notFound('Message not found');
    const message = await Message.findById(messageId);
    if (!message) throw ApiError.notFound('Message not found');
    await reportedConversation(message.conversation);
    if (message.hidden?.at) throw new ApiError(409, 'NO_CHANGE', 'The message is already hidden.');
    const now = new Date();
    message.hidden = { at: now, by: moderator._id, reason };
    await message.save();
    await Report.updateMany(
      { subjectType: 'message', subject: message._id, status: 'open' },
      {
        $set: {
          status: 'actioned',
          resolution: { by: moderator._id, at: now, action: 'hidden', note: reason },
        },
      },
    );
    const conversation =
      (await Conversation.findOneAndUpdate(
        { _id: message.conversation, lastSeq: message.seq },
        { $set: { lastPreview: 'Message hidden by moderation' } },
        { returnDocument: 'after' },
      )) ?? (await Conversation.findById(message.conversation));
    await ModerationAccess.create({
      actor: moderator._id,
      action: 'message_hidden',
      conversation: message.conversation,
      message: message._id,
      reason,
      at: now,
    });
    publish(conversation, 'message_hidden', {
      conversation: String(conversation._id),
      seq: message.seq,
    });
    return message;
  }

  return {
    load,
    send,
    startAsCustomer,
    startAsVendor,
    markRead,
    unreadTotal,
    list,
    messages,
    report,
    moderationView,
    setLocked,
    hideMessage,
    auditDismiss: (moderator, reportDoc, note) =>
      ModerationAccess.create({
        actor: moderator._id,
        action: 'report_dismissed',
        conversation: reportDoc.conversation,
        report: reportDoc._id,
        reason: note,
        at: new Date(),
      }),
  };
}
