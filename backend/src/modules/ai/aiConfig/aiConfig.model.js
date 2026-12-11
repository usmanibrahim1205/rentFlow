import mongoose from 'mongoose';

/**
 * The AI provider configuration saved from the vendor portal (System Settings
 * → AI configuration). One document per provider; RentFlow has one provider,
 * Google Gemini, so `_id` is always 'gemini'.
 *
 * The API key is stored ENCRYPTED (see credentialCipher.js) in `secret`, which
 * is never selected unless asked for explicitly. `last4` exists only to show a
 * masked hint ("••••wxyz"); the full key never leaves the server.
 */
const secretSchema = new mongoose.Schema(
  {
    ciphertext: { type: String, required: true },
    iv: { type: String, required: true },
    tag: { type: String, required: true },
    keyId: { type: String, required: true },
  },
  { _id: false },
);

const testSchema = new mongoose.Schema(
  {
    ok: { type: Boolean, required: true },
    code: { type: String, default: null },
    model: { type: String, default: null },
    source: { type: String, enum: ['portal', 'environment'], default: 'portal' },
    at: { type: Date, required: true },
  },
  { _id: false },
);

const aiProviderConfigSchema = new mongoose.Schema(
  {
    _id: { type: String, enum: ['gemini'] },
    model: { type: String, required: true, maxlength: 80 },
    secret: { type: secretSchema, required: true, select: false },
    last4: { type: String, required: true, maxlength: 4 },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    lastTest: { type: testSchema, default: null },
  },
  { timestamps: true, collection: 'aiproviderconfigs', versionKey: false },
);

export const AiProviderConfig =
  mongoose.models.AiProviderConfig ?? mongoose.model('AiProviderConfig', aiProviderConfigSchema);
