import mongoose from 'mongoose';

const { ObjectId, Mixed } = mongoose.Schema.Types;

/**
 * Phase 7 persistence: customer AI conversations, their messages and an
 * aggregate-friendly request log. No hidden model reasoning, raw provider
 * payloads, prompts, secrets or full tool payloads are stored.
 */

// Chatwoot: `human` — written by a person on the support desk; `system` — Flo's handoff notes.
export const AI_SOURCES = Object.freeze([
  'gemini',
  'mock',
  'unavailable',
  'disabled',
  'human',
  'system',
]);

const conversationSchema = new mongoose.Schema(
  {
    customer: { type: ObjectId, ref: 'User', required: true },
    title: { type: String, trim: true, maxlength: 120, default: 'New conversation' },
    // Bounded deterministic summary of older turns (no extra model call).
    summary: { type: String, maxlength: 2000, default: '' },
    messageCount: { type: Number, default: 0 },
    lastMessageAt: { type: Date, default: null },
    // A per-conversation lock: one AI request at a time per conversation.
    busyUntil: { type: Date, default: null },
    provider: { type: String, default: null },
    model: { type: String, default: null },
  },
  { timestamps: true },
);
conversationSchema.index({ customer: 1, updatedAt: -1 });

export const AiConversation =
  mongoose.models.AiConversation ?? mongoose.model('AiConversation', conversationSchema);

const toolCallSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    ok: { type: Boolean, required: true },
    errorCode: { type: String, default: null },
    durationMs: { type: Number, default: 0 },
    // Fetched by the orchestrator itself (mandatory data), not requested by the model.
    auto: { type: Boolean, default: false },
    cached: { type: Boolean, default: false },
    // Phase 10C: why a final answer was rejected by validation (bounded diagnostics, no prompts).
    problems: { type: [String], default: undefined },
  },
  { _id: false },
);

const messageSchema = new mongoose.Schema(
  {
    conversation: { type: ObjectId, ref: 'AiConversation', required: true },
    customer: { type: ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['user', 'assistant'], required: true },
    text: { type: String, maxlength: 8000, default: '' },
    // Client-supplied context for a user message (slugs, period, reference) — validated.
    context: { type: Mixed, default: null },
    // Validated, grounded structured answer (assistant messages only).
    structured: { type: Mixed, default: null },
    // Metadata only: which tools ran and whether they succeeded.
    toolCalls: { type: [toolCallSchema], default: [] },
    source: { type: String, enum: [...AI_SOURCES, null], default: null },
    provider: { type: String, default: null },
    model: { type: String, default: null },
    status: { type: String, enum: ['ok', 'error', 'degraded'], default: 'ok' },
    errorCode: { type: String, default: null },
    usage: {
      inputTokens: { type: Number, default: null },
      outputTokens: { type: Number, default: null },
      totalTokens: { type: Number, default: null },
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
messageSchema.index({ conversation: 1, createdAt: 1, _id: 1 });
messageSchema.index({ customer: 1, createdAt: -1 });

export const AiMessage = mongoose.models.AiMessage ?? mongoose.model('AiMessage', messageSchema);

/**
 * One row per AI request (successful or not): limits and vendor aggregates.
 * Holds no message text. Rows expire after 90 days.
 */
const requestLogSchema = new mongoose.Schema(
  {
    // Batch E: absent only for a public (unlinked) WhatsApp sender, identified by waContact.
    user: {
      type: ObjectId,
      ref: 'User',
      default: null,
      required() {
        return !this.waContact;
      },
    },
    waContact: { type: ObjectId, ref: 'WhatsappContact', default: undefined },
    channel: { type: String, enum: ['web', 'whatsapp'], default: 'web' },
    // customer_assistant | inspection_analysis | maintenance_analysis | business_insights | analytics_question
    feature: { type: String, default: 'customer_assistant' },
    provider: { type: String, required: true },
    model: { type: String, default: null },
    ok: { type: Boolean, required: true },
    errorCode: { type: String, default: null },
    durationMs: { type: Number, default: 0 },
    toolCalls: { type: Number, default: 0 },
    providerCalls: { type: Number, default: 0 }, // model rounds
    httpAttempts: { type: Number, default: 0 }, // provider HTTP requests incl. retries
    images: { type: Number, default: 0 },
    imageBytes: { type: Number, default: 0 },
    inputTokens: { type: Number, default: null },
    outputTokens: { type: Number, default: null },
    totalTokens: { type: Number, default: null },
    // Reserved before the call so concurrent requests count against limits.
    state: { type: String, enum: ['started', 'finished'], default: 'started' },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
requestLogSchema.index({ user: 1, createdAt: -1 });
requestLogSchema.index({ feature: 1, createdAt: -1 });
requestLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

export const AiRequestLog =
  mongoose.models.AiRequestLog ?? mongoose.model('AiRequestLog', requestLogSchema);
