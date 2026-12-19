import { z } from 'zod';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { AiProviderError } from '../ai/providers.js';
import { sanitizeText } from '../ai/responses.js';
import { finishUsage, reserveUsage } from '../ai/usage.js';
import { isDuplicateKey, senderTxnKey } from './audit.js';
import { attachReceipt, paymentDeadline } from './intents.service.js';
import { PAYABLE_INTENT_STATUSES, PaymentIntent } from './paymentIntent.model.js';
import {
  compareWithIntent,
  normalizeFields,
  RECEIPT_FIELDS,
  runReceiptExtraction,
} from './receiptExtraction.js';
import { providerCopy, sha256Of, validateReceipt } from './receiptFiles.js';

export const MAX_RECEIPTS_PER_PAYMENT = 3;
const MAX_EXTRACTION_ATTEMPTS = 3;
const UPLOAD_LOCK_MS = 2 * 60 * 1000;
const STALE_EXTRACTION_MS = 3 * 60 * 1000;
const MAX_PROVIDER_BYTES = 4 * 1024 * 1024;
// Failures a retry cannot fix (the file itself is the problem).
const PERMANENT = new Set([
  'INVALID_RECEIPT',
  'RECEIPT_TOO_LARGE',
  'INVALID_IMAGE',
  'IMAGE_TOO_LARGE',
]);

/** Fields a customer may correct (strings only; unknown keys are refused). */
export const receiptCorrectionsSchema = z.strictObject(
  Object.fromEntries(RECEIPT_FIELDS.map((f) => [f, z.string().trim().max(160).optional()])),
);

const friendly = {
  AI_DISABLED: 'Automatic reading is not available right now. Your receipt is saved.',
  RATE_LIMITED: 'Too many receipts were read just now. Try reading it again in a minute.',
  TIMEOUT: 'Reading the receipt took too long. You can try again.',
  MALFORMED_RESPONSE: 'The receipt could not be read automatically. You can try again.',
  INVALID_RECEIPT: 'This file could not be read. Upload a clearer copy.',
  RECEIPT_TOO_LARGE: 'This file is too large to read automatically.',
};

/**
 * Customer receipt evidence for a prepaid booking. Uploading stores the file
 * privately and attaches it (hash + identifier duplicate protection from the
 * Foundations); reading it with Gemini runs separately and at most once per
 * receipt at a time. A failed reading never removes the receipt, and nothing
 * here changes the payment status beyond "receipt submitted" or touches money.
 */
export function createReceiptService({ env, storage, provider, load, onReadingDone = null }) {
  const limits = {
    maxToolCalls: 1,
    maxProviderCalls: Math.min(env.AI_MAX_PROVIDER_CALLS, 3),
    deadlineMs: Math.min(env.AI_REQUEST_DEADLINE_MS, 45_000),
    maxRetries: env.AI_PROVIDER_MAX_RETRIES,
    maxOutputTokens: Math.min(env.AI_MAX_OUTPUT_TOKENS, 1024),
  };
  const enabled = () => Boolean(provider) && provider.kind !== 'disabled';

  async function loadIntent(user, reference) {
    const { reservation, intent } = await load(user, reference);
    if (!intent) {
      throw new ApiError(409, 'RECEIPT_NOT_EXPECTED', 'This booking does not take receipts online');
    }
    return { reservation, intent };
  }

  async function upload(user, reference, file, now = new Date()) {
    if (!storage) throw new ApiError(503, 'RECEIPTS_UNAVAILABLE', 'Receipt upload is unavailable');
    const type = await validateReceipt(file.buffer);
    const sha256 = sha256Of(file.buffer);
    const { intent } = await loadIntent(user, reference);
    if (!PAYABLE_INTENT_STATUSES.includes(intent.status) || paymentDeadline(intent) <= now) {
      throw new ApiError(
        409,
        'PAYMENT_WINDOW_CLOSED',
        'The payment window for this booking has closed',
      );
    }
    const same = intent.receipts.find((r) => r.sha256 === sha256);
    if (same) return { receipt: same, replayed: true };
    if (intent.receipts.length >= MAX_RECEIPTS_PER_PAYMENT) {
      throw new ApiError(409, 'RECEIPT_LIMIT', 'No more receipts can be added to this payment');
    }

    // One upload per payment at a time (a stale lock from a crashed request expires).
    const locked = await PaymentIntent.findOneAndUpdate(
      {
        _id: intent._id,
        $or: [
          { receiptUploadLock: null },
          { receiptUploadLock: op({ $lte: new Date(now - UPLOAD_LOCK_MS) }) },
        ],
      },
      { $set: { receiptUploadLock: now } },
      { returnDocument: 'after' },
    );
    if (!locked) {
      throw new ApiError(409, 'RECEIPT_UPLOAD_IN_PROGRESS', 'A receipt is already being uploaded');
    }
    let key = null;
    try {
      key = await storage.save(file.buffer, type.extension);
      const result = await runTransaction((session) =>
        attachReceipt(session, intent._id, {
          receipt: {
            storageKey: key,
            contentType: type.contentType,
            size: file.buffer.length,
            sha256,
          },
          actor: user._id,
          now,
        }),
      );
      if (result.replayed) {
        await storage.remove(key);
        key = null;
      }
      return { receipt: result.receipt, replayed: result.replayed };
    } catch (error) {
      if (key) await storage.remove(key).catch(() => {});
      throw error;
    } finally {
      await PaymentIntent.updateOne(
        { _id: intent._id, receiptUploadLock: now },
        { $set: { receiptUploadLock: null } },
      );
    }
  }

  /** Atomically claims a receipt for reading; null when another reading owns it or it is done. */
  async function claim(intentId, receipt, now) {
    const attempts = (receipt.extraction?.attempts ?? 0) + 1;
    const startedAt = now;
    const claimed = await PaymentIntent.findOneAndUpdate(
      {
        _id: intentId,
        receipts: op({
          $elemMatch: {
            _id: receipt._id,
            $or: [
              { extraction: null },
              {
                'extraction.status': { $in: ['failed', 'unavailable'] },
                'extraction.retryable': true,
              },
              {
                'extraction.status': 'pending',
                'extraction.startedAt': { $lte: new Date(now - STALE_EXTRACTION_MS) },
              },
            ],
          },
        }),
      },
      { $set: { 'receipts.$.extraction': { status: 'pending', startedAt, attempts } } },
      { returnDocument: 'after' },
    );
    return claimed ? { startedAt, attempts } : null;
  }

  async function save(intentId, receiptId, startedAt, extraction, set = {}) {
    return PaymentIntent.updateOne(
      {
        _id: intentId,
        receipts: op({ $elemMatch: { _id: receiptId, 'extraction.startedAt': startedAt } }),
      },
      { $set: { 'receipts.$.extraction': extraction, ...set } },
    );
  }

  /**
   * Reads one receipt. Safe to call repeatedly: an unchanged receipt that was
   * read (or is being read) is never sent to Gemini again; only a failed,
   * retryable reading is attempted again, at most 3 times.
   */
  async function extract(user, intentId, receiptId, now = new Date()) {
    const intent = await PaymentIntent.findOne({ _id: intentId, customer: user._id });
    const receipt = intent?.receipts.id(receiptId);
    if (!receipt) throw ApiError.notFound('Receipt not found');
    const lease = await claim(intent._id, receipt, now);
    if (!lease) return;
    const base = { startedAt: lease.startedAt, attempts: lease.attempts };
    const fail = (code, message) =>
      save(intent._id, receipt._id, lease.startedAt, {
        ...base,
        status: code === 'AI_DISABLED' ? 'unavailable' : 'failed',
        error: { code, message: friendly[code] ?? message },
        retryable: !PERMANENT.has(code) && lease.attempts < MAX_EXTRACTION_ATTEMPTS,
        completedAt: new Date(),
      });

    if (!enabled()) return fail('AI_DISABLED', friendly.AI_DISABLED);
    let log;
    try {
      log = await reserveUsage({
        user,
        feature: 'receipt_extraction',
        limits: { perMinute: env.AI_RECEIPT_PER_MINUTE, perDay: env.AI_RECEIPT_PER_DAY },
        provider: provider.kind,
        model: provider.model,
      });
    } catch (error) {
      return fail(error?.status === 429 ? 'RATE_LIMITED' : 'INTERNAL_ERROR', error.message);
    }

    const progress = {};
    const started = Date.now();
    let document;
    try {
      document = await providerCopy(storage, receipt, {
        maxBytes: MAX_PROVIDER_BYTES,
        isProduction: env.isProduction,
      });
      const outcome = await runReceiptExtraction({ provider, document, limits, progress });
      const { documentKind, ...raw } = outcome.response;
      const normalized = normalizeFields(raw);
      const comparison = compareWithIntent(normalized, intent, { documentKind });
      const extraction = {
        ...base,
        status: documentKind === 'payment_receipt' ? 'completed' : 'unreadable',
        documentKind,
        raw, // as printed (sanitised)
        normalized, // deterministic, server-side
        comparison,
        provider: provider.kind,
        model: outcome.model,
        retryable: false,
        completedAt: new Date(),
      };
      // Sender-side identifiers feed the cross-payment duplicate index. NayaPay's own id
      // comes from the incoming email later; the two are never required to be equal.
      const keyed = senderTxnKey(normalized.sourceInstitution, normalized.senderTxnId);
      const reusedHere =
        keyed &&
        intent.receipts.some((r) => !r._id.equals(receipt._id) && r.senderTxnKey === keyed);
      const ids =
        keyed && !reusedHere && !receipt.senderTxnKey
          ? {
              'receipts.$.sourceInstitution': normalized.sourceInstitution,
              'receipts.$.senderTxnId': normalized.senderTxnId,
              'receipts.$.senderTxnKey': keyed,
            }
          : {};
      if (reusedHere) comparison.discrepancies.push('sender_txn_id_reused');
      try {
        await save(intent._id, receipt._id, lease.startedAt, extraction, ids);
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        comparison.discrepancies.push('sender_txn_id_reused');
        await save(intent._id, receipt._id, lease.startedAt, extraction);
      }
      await finishUsage(log, {
        ok: true,
        model: outcome.model,
        durationMs: Date.now() - started,
        providerCalls: outcome.providerCalls,
        httpAttempts: outcome.httpAttempts,
        images: 1,
        imageBytes: document.bytes,
        ...outcome.usage,
      });
    } catch (error) {
      const code =
        error instanceof AiProviderError || error instanceof ApiError
          ? error.code
          : 'INTERNAL_ERROR';
      await fail(code, 'The receipt could not be read automatically.');
      await finishUsage(log, {
        ok: false,
        errorCode: code,
        durationMs: Date.now() - started,
        providerCalls: progress.providerCalls ?? 0,
        httpAttempts: progress.httpAttempts ?? 0,
        images: document ? 1 : 0,
        imageBytes: document?.bytes ?? 0,
        ...(progress.usage ?? {}),
      });
    }
  }

  /** Starts reading in the background: leaving the page never loses the result. */
  function extractInBackground(user, intentId, receiptId, logger = console) {
    // A finished reading may complete the evidence for a payment that already arrived.
    const task = extract(user, intentId, receiptId)
      .then(() => onReadingDone?.(intentId))
      .catch((error) => logger.error(`[receipts] extraction failed: ${error?.message}`));
    return task;
  }

  /**
   * Stores the customer's corrections NEXT TO the extraction. They are shown
   * back as the customer's own statement and are never treated as verified.
   */
  async function correct(user, reference, receiptId, input, now = new Date()) {
    const values = input;
    const { intent } = await loadIntent(user, reference);
    if (!PAYABLE_INTENT_STATUSES.includes(intent.status) && intent.status !== 'needs_review') {
      throw new ApiError(409, 'RECEIPT_LOCKED', 'This receipt can no longer be changed');
    }
    if (!intent.receipts.id(receiptId)) throw ApiError.notFound('Receipt not found');
    const clean = Object.fromEntries(
      Object.entries(values)
        .map(([k, v]) => [k, sanitizeText(v ?? '').slice(0, 160) || null])
        .filter(([, v]) => v !== null),
    );
    await PaymentIntent.updateOne(
      { _id: intent._id, 'receipts._id': receiptId },
      {
        $set: {
          'receipts.$.corrections': { values: clean, at: now, by: user._id, verified: false },
        },
        $push: {
          history: {
            from: intent.status,
            to: intent.status,
            event: 'receipt_corrected',
            at: now,
            actorType: 'customer',
            actor: user._id,
          },
        },
      },
    );
  }

  async function file(user, reference, receiptId) {
    const { intent } = await loadIntent(user, reference);
    const receipt = intent.receipts.id(receiptId);
    if (!receipt || !storage) throw ApiError.notFound('Receipt not found');
    return { path: storage.pathFor(receipt.storageKey), contentType: receipt.contentType };
  }

  return { enabled, upload, extract, extractInBackground, correct, file, loadIntent };
}

/** Customer-facing view of one receipt (no storage keys). */
export function receiptView(receipt, now = new Date()) {
  let x = receipt.extraction;
  // A reading interrupted (e.g. by a restart) is offered for retry instead of spinning
  // forever; the claim rules already let a stale reading be taken over.
  if (x?.status === 'pending' && now - new Date(x.startedAt) > STALE_EXTRACTION_MS) {
    x = {
      ...x,
      status: 'failed',
      retryable: true,
      error: { code: 'TIMEOUT', message: friendly.TIMEOUT },
    };
  }
  return {
    id: String(receipt._id),
    submittedAt: receipt.submittedAt,
    contentType: receipt.contentType,
    size: receipt.size,
    extraction: x
      ? {
          status: x.status,
          documentKind: x.documentKind ?? null,
          fields: x.raw
            ? Object.fromEntries(
                RECEIPT_FIELDS.map((f) => [
                  f,
                  { printed: x.raw[f] ?? null, value: x.normalized?.[f] ?? null },
                ]),
              )
            : null,
          comparison: x.comparison ?? null,
          error: x.error ?? null,
          retryable: Boolean(x.retryable),
          completedAt: x.completedAt ?? null,
        }
      : { status: 'queued' },
    corrections: receipt.corrections
      ? { values: receipt.corrections.values, at: receipt.corrections.at, verified: false }
      : null,
  };
}
