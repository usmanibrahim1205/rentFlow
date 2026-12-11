import mongoose from 'mongoose';

/**
 * Batch C: reports of inappropriate reviews and abusive conversations / messages.
 * Bounded, validated reasons only; a short optional note. One OPEN report per reporter
 * and subject (unique partial index), so repeating a report cannot flood the queue.
 */
export const REPORT_SUBJECTS = Object.freeze(['review', 'conversation', 'message']);
export const REVIEW_REPORT_REASONS = Object.freeze([
  'offensive',
  'spam',
  'personal_information',
  'off_topic',
  'not_genuine',
  'other',
]);
export const MESSAGE_REPORT_REASONS = Object.freeze([
  'harassment',
  'spam',
  'scam',
  'personal_information',
  'inappropriate',
  'other',
]);
export const REPORT_STATUSES = Object.freeze(['open', 'actioned', 'dismissed']);
export const REPORT_NOTE_MAX = 500;

const { ObjectId } = mongoose.Schema.Types;

const reportSchema = new mongoose.Schema(
  {
    subjectType: { type: String, enum: REPORT_SUBJECTS, required: true },
    // Review id, conversation id, or message id.
    subject: { type: ObjectId, required: true },
    // For message reports: the conversation (moderation access is scoped to it).
    conversation: { type: ObjectId, ref: 'Conversation', default: null },
    reporter: { type: ObjectId, ref: 'User', required: true },
    reporterRole: { type: String, enum: ['customer', 'vendor'], required: true },
    reason: { type: String, required: true, maxlength: 40 },
    note: { type: String, default: '', maxlength: REPORT_NOTE_MAX },
    status: { type: String, enum: REPORT_STATUSES, default: 'open', required: true },
    resolution: {
      by: { type: ObjectId, ref: 'User', default: null },
      at: { type: Date, default: null },
      action: { type: String, default: null }, // hidden | restored | locked | dismissed …
      note: { type: String, default: '', maxlength: 500 },
    },
  },
  { timestamps: true },
);
reportSchema.index(
  { subjectType: 1, subject: 1, reporter: 1 },
  { unique: true, partialFilterExpression: { status: 'open' } },
);
reportSchema.index({ status: 1, createdAt: -1 }); // moderation queue
reportSchema.index({ subjectType: 1, subject: 1, status: 1 });
reportSchema.index({ conversation: 1, status: 1 }, { sparse: true });

export const Report = mongoose.models.Report ?? mongoose.model('Report', reportSchema);

/**
 * Append-only audit of moderation access to private conversations and of actions taken on
 * them (who, what, why, when). Message text is never copied into it.
 */
const accessSchema = new mongoose.Schema(
  {
    actor: { type: ObjectId, ref: 'User', required: true },
    action: {
      type: String,
      enum: [
        'conversation_viewed',
        'conversation_locked',
        'conversation_unlocked',
        'message_hidden',
        'message_restored',
        'report_dismissed',
      ],
      required: true,
    },
    conversation: { type: ObjectId, ref: 'Conversation', required: true },
    message: { type: ObjectId, default: null },
    report: { type: ObjectId, default: null },
    reason: { type: String, default: '', maxlength: 500 },
    at: { type: Date, required: true },
  },
  { versionKey: false },
);
accessSchema.index({ conversation: 1, at: 1 });
accessSchema.index({ actor: 1, at: -1 });
for (const hook of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
  'replaceOne',
]) {
  accessSchema.pre(hook, function refuse() {
    throw new Error('Moderation audit records are append-only');
  });
}
export const ModerationAccess =
  mongoose.models.ModerationAccess ?? mongoose.model('ModerationAccess', accessSchema);
