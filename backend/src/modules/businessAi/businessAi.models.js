import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Batch AI-2 — Flo for Business persistence. Deliberately SEPARATE from the customer
 * assistant's `AiConversation` / `AiMessage`: a conversation belongs to one signed-in vendor
 * staff account (`owner`), so customer and business histories can never mix, and one staff
 * member never sees another's conversations. No prompts, raw provider payloads, hidden model
 * reasoning or secrets are stored — only the visible conversation, the validated structured
 * answer (built from deterministic tool results) and tool-call metadata.
 */

const conversationSchema = new mongoose.Schema(
  {
    owner: { type: ObjectId, ref: 'User', required: true },
    title: { type: String, trim: true, maxlength: 120, default: 'New conversation' },
    // Bounded deterministic summary of older vendor turns (no extra model call).
    summary: { type: String, maxlength: 2000, default: '' },
    messageCount: { type: Number, default: 0 },
    lastMessageAt: { type: Date, default: null },
    // One AI request at a time per conversation.
    busyUntil: { type: Date, default: null },
  },
  { timestamps: true },
);
conversationSchema.index({ owner: 1, updatedAt: -1 });

export const BusinessAiConversation =
  mongoose.models.BusinessAiConversation ??
  mongoose.model('BusinessAiConversation', conversationSchema);

const toolCallSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    ok: { type: Boolean, required: true },
    errorCode: { type: String, default: null },
    durationMs: { type: Number, default: 0 },
    cached: { type: Boolean, default: false },
    problems: { type: [String], default: undefined },
  },
  { _id: false },
);

const messageSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: 'BusinessAiConversation', required: true },
    owner: { type: ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    text: { type: String, maxlength: 8000, default: '' },
    // Validated structured answer: blocks (metrics, charts, tables, summaries) built by
    // RentFlow from tool results, follow-ups, links and the analytical context (period,
    // filters) used for follow-up questions.
    structured: { type: Mixed, default: null },
    toolCalls: { type: [toolCallSchema], default: [] },
    source: { type: String, default: null },
    model: { type: String, default: null },
    status: { type: String, enum: ['ok', 'error', 'degraded'], default: 'ok' },
    usage: {
      inputTokens: { type: Number, default: null },
      outputTokens: { type: Number, default: null },
      totalTokens: { type: Number, default: null },
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
messageSchema.index({ conversation: 1, createdAt: 1, _id: 1 });
messageSchema.index({ owner: 1, createdAt: -1 });

export const BusinessAiMessage =
  mongoose.models.BusinessAiMessage ?? mongoose.model('BusinessAiMessage', messageSchema);
