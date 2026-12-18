import mongoose from 'mongoose';
import { SHOP_KEY } from '../reviews/review.model.js';

/**
 * Batch C: customer ↔ shop messaging. MongoDB is the only message store.
 *
 * A Conversation has exactly one customer, the shop (`shop`, see SHOP_KEY) and one
 * authorized context: a listing inquiry, one of the customer's rentals, or general support.
 * `{customer, contextKey}` is unique, so the same customer and context always reuse one
 * conversation, even under concurrent starts.
 *
 * Messages carry a per-conversation sequence number (`seq`) allocated by an atomic `$inc`
 * on the conversation inside the same transaction as the insert: ordering is total and
 * deterministic, and "everything after seq N" is how clients recover missed messages.
 * Messages are never embedded in the conversation (no unbounded arrays).
 */

// Retain the legacy support context for conversations already created in production.
export const CONTEXT_KINDS = Object.freeze(['equipment', 'package', 'rental', 'support']);
export const CONVERSATION_STATUSES = Object.freeze(['open', 'locked']);
export const MESSAGE_BODY_MAX = 2000;
export const PREVIEW_MAX = 140;

const { ObjectId } = mongoose.Schema.Types;

const conversationSchema = new mongoose.Schema(
  {
    customer: { type: ObjectId, ref: 'User', required: true },
    shop: { type: String, default: SHOP_KEY, required: true },
    // Snapshot for the shop's inbox (search); the customer's real account is `customer`.
    customerName: { type: String, default: '' },
    context: {
      kind: { type: String, enum: CONTEXT_KINDS, required: true },
      id: { type: ObjectId, required: true }, // Listing, reservation, or customer for general support
      label: { type: String, default: '' }, // listing name / rental reference
      slug: { type: String, default: null }, // listings
      reference: { type: String, default: null }, // rentals
    },
    contextKey: { type: String, required: true },
    status: { type: String, enum: CONVERSATION_STATUSES, default: 'open', required: true },
    startedBy: { type: String, enum: ['customer', 'vendor'], required: true },
    lastSeq: { type: Number, default: 0, min: 0 },
    lastMessageAt: { type: Date, default: null },
    lastSenderRole: { type: String, enum: ['customer', 'vendor', null], default: null },
    lastPreview: { type: String, default: '', maxlength: PREVIEW_MAX + 1 },
    // Read state per side. The shop's read state is shared by its staff (one inbox).
    customerLastReadSeq: { type: Number, default: 0, min: 0 },
    vendorLastReadSeq: { type: Number, default: 0, min: 0 },
    customerUnread: { type: Number, default: 0, min: 0 },
    vendorUnread: { type: Number, default: 0, min: 0 },
    moderation: {
      lockedAt: { type: Date, default: null },
      lockedBy: { type: ObjectId, ref: 'User', default: null },
      reason: { type: String, default: '' },
    },
  },
  { timestamps: true },
);
conversationSchema.index({ customer: 1, contextKey: 1 }, { unique: true });
conversationSchema.index({ customer: 1, lastMessageAt: -1, _id: -1 }); // customer inbox
conversationSchema.index({ shop: 1, lastMessageAt: -1, _id: -1 }); // shop inbox
conversationSchema.index(
  { shop: 1, vendorUnread: 1 },
  { partialFilterExpression: { vendorUnread: { $gt: 0 } } },
); // shop unread total
conversationSchema.index(
  { customer: 1, customerUnread: 1 },
  { partialFilterExpression: { customerUnread: { $gt: 0 } } },
); // customer unread total

export const Conversation =
  mongoose.models.Conversation ?? mongoose.model('Conversation', conversationSchema);

const messageSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: 'Conversation', required: true },
    seq: { type: Number, required: true, min: 1 },
    senderRole: { type: String, enum: ['customer', 'vendor'], required: true },
    sender: { type: ObjectId, ref: 'User', required: true },
    body: { type: String, required: true, maxlength: MESSAGE_BODY_MAX },
    // Client-generated idempotency id: a retried send returns the stored message.
    clientId: { type: String, required: true, maxlength: 64 },
    // Chatwoot: the desk message this is (a shop reply written there), and whether the
    // customer's read receipt has been passed on.
    chatwootMessageId: { type: Number, default: undefined },
    chatwootRead: { type: Boolean, default: undefined },
    hidden: {
      at: { type: Date, default: null },
      by: { type: ObjectId, ref: 'User', default: null },
      reason: { type: String, default: '' },
    },
  },
  // createdAt is the server time of persistence; messages are never edited.
  { timestamps: { createdAt: true, updatedAt: false } },
);
messageSchema.index({ conversation: 1, seq: 1 }, { unique: true }); // ordering + pagination
messageSchema.index({ conversation: 1, sender: 1, clientId: 1 }, { unique: true }); // retries
messageSchema.index({ conversation: 1, senderRole: 1, seq: 1 }); // unread recount

export const Message = mongoose.models.Message ?? mongoose.model('Message', messageSchema);
