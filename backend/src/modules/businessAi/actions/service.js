import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { ApiError } from '../../../utils/ApiError.js';
import { op } from '../../../utils/query.js';
import { createExtensionRequestService } from '../../operations/extensionRequest.service.js';
import { createFinanceService } from '../../operations/finance.service.js';
import { createRentalService } from '../../operations/rental.service.js';
import { createReservationService } from '../../reservations/reservations.service.js';
import { createReviewService } from '../../reviews/reviews.service.js';
import { BusinessAiMessage } from '../businessAi.models.js';
import { fromServiceError, text } from './common.js';
import { VendorActionProposal } from './model.js';
import { VENDOR_ACTION_KINDS, isVendorActionKind } from './registry.js';

/**
 * Batch AI-3 — prepare / confirm / dismiss / refresh vendor actions.
 *
 *   Flo tool → prepare(kind, args) → kind.prepare (existing services' rules, read-only)
 *     → VendorActionProposal { owner, sessionHash, conversation, params, preview, baseline,
 *                              version, expiresAt, idempotencyKey } (older open proposals for
 *                              the same subject in the conversation are superseded)
 *   staff click → POST …/actions/:id/confirm { version }
 *     → owner + live staff role + same session → open & unexpired → version echo
 *     → record state unchanged (else `stale`) → atomic claim (one executor)
 *     → kind.execute = the EXISTING service (re-validates everything in its transaction)
 *     → executed (result stored; replays return it) | failed (reason) | released (503)
 *
 * Interrupted executions are never retried blindly: `kind.recover` inspects the records to
 * decide whether the change already happened before anything is run again.
 */

export const VENDOR_ACTION_TTL_MS = 15 * 60_000;
export const VENDOR_ACTION_LEASE_MS = 60_000;

export const sessionHashOf = (sessionId) =>
  createHash('sha256')
    .update(`vendor-action:${String(sessionId ?? '')}`)
    .digest('hex');

const versionOf = (doc) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        kind: doc.kind,
        subject: doc.subject,
        params: doc.params,
        preview: doc.preview,
        baseline: doc.baseline,
        expiresAt: doc.expiresAt,
      }),
    )
    .digest('hex');

const effectiveStatus = (doc, now) =>
  doc.status === 'proposed' && doc.expiresAt <= now ? 'expired' : doc.status;

/** Card data for one proposal (live status). Never includes the idempotency key. */
export function vendorActionView(doc, now = new Date()) {
  const def = VENDOR_ACTION_KINDS[doc.kind];
  const status = effectiveStatus(doc, now);
  return {
    id: String(doc._id),
    kind: doc.kind,
    label: def?.label ?? doc.kind,
    confirmLabel: def?.confirmLabel ?? 'Confirm',
    tone: def?.tone ?? 'default',
    status,
    confirmable: status === 'proposed',
    refreshable: ['stale', 'expired', 'failed'].includes(status),
    version: doc.version,
    expiresAt: doc.expiresAt,
    target: doc.target ?? null,
    preview: doc.preview,
    result: doc.result ?? null,
    failure: doc.failure?.code ? { code: doc.failure.code, message: doc.failure.message } : null,
    staleReason: doc.staleReason ?? null,
    createdAt: doc.createdAt,
  };
}

const NOT_OPEN = {
  executing: 'This action is being carried out. Please wait a moment.',
  cancelled: 'This action was cancelled. Ask Flo to prepare it again if you still want it.',
  superseded: 'A newer version of this action replaced it. Use the latest card.',
  expired: 'This confirmation expired. Use "Prepare again" to check the current records.',
  stale: 'The records changed since this preview. Use "Prepare again" to review the current state.',
  failed: 'This action could not be completed. Use "Prepare again" to review the current state.',
};
const notOpen = (status) =>
  new ApiError(409, 'ACTION_NOT_OPEN', NOT_OPEN[status] ?? 'This action is closed.', [{ status }]);

/** Compact text for the model's conversation context (never ids or idempotency keys). */
export function actionDigest(actions = []) {
  if (!actions.length) return '';
  const parts = actions.map((a) => {
    const changes = (a.preview?.changes ?? [])
      .slice(0, 4)
      .map((c) => `${c.label}: ${c.current} → ${c.proposed}`)
      .join('; ');
    const items = (a.preview?.items?.rows ?? [])
      .slice(0, 6)
      .map((r) => r.label)
      .join(', ');
    return `${a.label} "${text(a.preview?.title, 120)}" — status ${a.status}${
      changes ? ` (${text(changes, 240)})` : ''
    }${items ? ` [${text(items, 240)}]` : ''}${a.result?.message ? ` result: ${text(a.result.message, 200)}` : ''}${
      a.failure?.message ? ` failure: ${text(a.failure.message, 160)}` : ''
    }`;
  });
  return `\n[action cards — ${parts.join(' | ')}]`.slice(0, 900);
}

export function createVendorActionService({
  env,
  reservations = createReservationService({ holdMinutes: env.RESERVATION_HOLD_MINUTES }),
  rentals = createRentalService(),
  extensionRequests = createExtensionRequestService(),
  finance = createFinanceService(),
  reviews = createReviewService({ env }),
  imageStorage = null,
} = {}) {
  const services = { reservations, rentals, extensionRequests, finance, reviews };
  // Batch AI-4: the conversation (package draft refinement) and image storage (equipment
  // photos on package drafts) are available to kinds; identity still comes from the session.
  const kindCtx = (user, now = new Date(), extra = {}) => ({
    user,
    now,
    env,
    services,
    storage: imageStorage,
    ...extra,
  });

  /** Live staff check at execution time (role and account status come from the DB). */
  function assertStaff(user) {
    if (!user || user.role !== 'vendor' || (user.status && user.status !== 'active')) {
      throw ApiError.forbidden();
    }
  }

  async function owned(user, id) {
    if (!mongoose.isValidObjectId(id) || !/^[a-f0-9]{24}$/i.test(String(id)))
      throw ApiError.notFound('Action not found');
    // Same 404 whether it does not exist or belongs to another staff member.
    const doc = await VendorActionProposal.findOne({ _id: id, owner: user._id });
    if (!doc) throw ApiError.notFound('Action not found');
    return doc;
  }

  const audit = (event, actor, detail = '') => ({
    at: new Date(),
    event,
    actor: actor ?? null,
    detail: text(detail, 300),
  });

  async function finish(doc, set, event, actor, detail) {
    return VendorActionProposal.findOneAndUpdate(
      { _id: doc._id },
      { $set: set, $push: { audit: audit(event, actor, detail) } },
      { returnDocument: 'after' },
    );
  }

  /**
   * Prepares (never executes). Returns { ready: view } or the kind's
   * { needs | clarify | blocked } outcome for the model to explain.
   */
  async function prepare(user, { sessionId, conversation = null }, kind, args, now = new Date()) {
    if (!isVendorActionKind(kind))
      throw ApiError.validation([{ path: 'kind', message: 'Unknown action' }]);
    assertStaff(user);
    const def = VENDOR_ACTION_KINDS[kind];
    let outcome;
    try {
      outcome = await def.prepare(args ?? {}, kindCtx(user, now, { conversation }));
    } catch (error) {
      outcome = fromServiceError(error);
    }
    if (!outcome?.ready) return outcome;
    const r = outcome.ready;
    const doc = new VendorActionProposal({
      owner: user._id,
      sessionHash: sessionHashOf(sessionId),
      conversation,
      kind,
      subject: r.subject,
      target: r.target,
      request: r.request ?? args ?? {},
      params: r.params,
      preview: r.preview,
      baseline: r.baseline ?? '',
      expiresAt: new Date(now.getTime() + VENDOR_ACTION_TTL_MS),
      idempotencyKey: `vendor-action-${randomBytes(24).toString('hex')}`,
      audit: [audit('prepared', user._id, kind)],
    });
    doc.version = versionOf(doc);
    await doc.save();
    // Only the newest proposal for the same subject in this conversation stays executable.
    await VendorActionProposal.updateMany(
      {
        owner: user._id,
        conversation,
        subject: r.subject,
        status: 'proposed',
        _id: op({ $ne: doc._id }),
      },
      {
        $set: { status: 'superseded', supersededBy: doc._id },
        $push: { audit: audit('superseded', user._id, String(doc._id)) },
      },
    );
    return { ready: vendorActionView(doc, now), proposal: doc };
  }

  async function runExecute(def, user, claimed) {
    return def.execute(claimed, kindCtx(user));
  }

  async function confirm(user, auth, id, { version }) {
    const now = new Date();
    assertStaff(user);
    const doc = await owned(user, id);
    if (doc.sessionHash !== sessionHashOf(auth?.sessionId)) {
      throw new ApiError(
        403,
        'ACTION_SESSION_MISMATCH',
        'This action was prepared in another sign-in session. Ask Flo to prepare it again.',
      );
    }
    const def = VENDOR_ACTION_KINDS[doc.kind];
    if (!def) throw notOpen('failed');
    const status = effectiveStatus(doc, now);
    if (status === 'executed') return { action: doc, replayed: true };
    const abandoned =
      doc.status === 'executing' && doc.claimedAt <= new Date(now - VENDOR_ACTION_LEASE_MS);
    if (status === 'executing' && !abandoned)
      throw new ApiError(409, 'ACTION_IN_PROGRESS', NOT_OPEN.executing, [{ status }]);
    if (status !== 'proposed' && !abandoned) {
      if (status === 'expired' && doc.status === 'proposed') {
        await VendorActionProposal.updateOne(
          { _id: doc._id, status: 'proposed' },
          { $set: { status: 'expired' }, $push: { audit: audit('expired', null) } },
        );
      }
      throw notOpen(status);
    }
    if (version !== doc.version) {
      throw new ApiError(
        409,
        'ACTION_MISMATCH',
        'This confirmation does not match the card shown. Please review the latest card.',
      );
    }

    // Interrupted earlier execution: find out what happened before running anything again.
    if (abandoned) {
      const recovered = await def.recover(doc, kindCtx(user, now)).catch(() => null);
      if (recovered?.applied) {
        const done = await finish(
          doc,
          { status: 'executed', result: recovered.result, failure: null },
          'recovered_executed',
          user._id,
        );
        return { action: done, replayed: true };
      }
      if (!recovered) {
        const failed = await finish(
          doc,
          {
            status: 'failed',
            failure: {
              code: 'EXECUTION_UNCERTAIN',
              message:
                'RentFlow could not tell whether this change was saved. Check the record before trying again.',
            },
          },
          'uncertain',
          user._id,
        );
        throw new ApiError(409, 'EXECUTION_UNCERTAIN', failed.failure.message, [
          { action: vendorActionView(failed) },
        ]);
      }
    } else {
      // The preview must still describe the records: otherwise the vendor re-reviews.
      const current = await def.state(doc, kindCtx(user, now)).catch(() => 'error');
      if (current !== doc.baseline) {
        const reason =
          'The records changed after this preview was prepared (another change, a booking or a status update).';
        const stale = await VendorActionProposal.findOneAndUpdate(
          { _id: doc._id, status: 'proposed' },
          {
            $set: { status: 'stale', staleReason: reason },
            $push: { audit: audit('stale', user._id) },
          },
          { returnDocument: 'after' },
        );
        throw new ApiError(409, 'ACTION_STALE', reason, [
          { action: vendorActionView(stale ?? doc) },
        ]);
      }
    }

    // Atomic claim: exactly one request executes; the others replay or wait.
    const claimed = await VendorActionProposal.findOneAndUpdate(
      {
        _id: doc._id,
        owner: user._id,
        version,
        $or: [
          { status: 'proposed', expiresAt: op({ $gt: now }) },
          { status: 'executing', claimedAt: op({ $lte: new Date(now - VENDOR_ACTION_LEASE_MS) }) },
        ],
      },
      {
        $set: { status: 'executing', claimedAt: now },
        $push: { audit: audit('confirmed', user._id, 'staff click') },
      },
      { returnDocument: 'after' },
    );
    if (!claimed) {
      const current = await owned(user, id);
      if (current.status === 'executed') return { action: current, replayed: true };
      throw new ApiError(409, 'ACTION_IN_PROGRESS', NOT_OPEN.executing, [
        { status: current.status },
      ]);
    }

    let result;
    try {
      result = await runExecute(def, user, claimed);
    } catch (error) {
      const code = error?.code ?? 'ERROR';
      if (error instanceof ApiError && error.statusCode === 503) {
        // Transient contention (nothing was written): release so the vendor can retry.
        await finish(
          claimed,
          { status: 'proposed', claimedAt: null },
          'retryable_failure',
          user._id,
          code,
        );
        throw error;
      }
      if (!(error instanceof ApiError)) {
        // Unknown outcome: never assume either way without looking.
        const recovered = await def.recover(claimed, kindCtx(user)).catch(() => null);
        if (recovered?.applied) {
          const done = await finish(
            claimed,
            { status: 'executed', result: recovered.result, failure: null },
            'recovered_executed',
            user._id,
          );
          return { action: done, replayed: false };
        }
        const message = recovered
          ? 'The change could not be completed. Nothing was changed.'
          : 'RentFlow could not tell whether this change was saved. Check the record before trying again.';
        const failed = await finish(
          claimed,
          {
            status: 'failed',
            failure: { code: recovered ? 'EXECUTION_FAILED' : 'EXECUTION_UNCERTAIN', message },
          },
          'failed',
          user._id,
          error?.message,
        );
        throw new ApiError(500, failed.failure.code, message, [
          { action: vendorActionView(failed) },
        ]);
      }
      // A business rule refused it inside the service transaction: nothing changed.
      const failed = await finish(
        claimed,
        { status: 'failed', failure: { code, message: text(error.message, 300) } },
        'failed',
        user._id,
        code,
      );
      error.details = [
        { action: vendorActionView(failed) },
        ...(Array.isArray(error.details) ? error.details : error.details ? [error.details] : []),
      ];
      throw error;
    }
    const done = await finish(
      claimed,
      { status: 'executed', result, failure: null },
      'executed',
      user._id,
      result?.message,
    );
    return { action: done, replayed: false };
  }

  async function dismiss(user, id) {
    const doc = await owned(user, id);
    const updated = await VendorActionProposal.findOneAndUpdate(
      { _id: doc._id, status: 'proposed' },
      { $set: { status: 'cancelled' }, $push: { audit: audit('cancelled', user._id) } },
      { returnDocument: 'after' },
    );
    if (!updated) throw notOpen(effectiveStatus(doc, new Date()));
    return updated;
  }

  /** "Prepare again": the same request, re-validated against the current records. */
  async function refresh(user, auth, id) {
    const doc = await owned(user, id);
    const status = effectiveStatus(doc, new Date());
    if (!['stale', 'expired', 'failed', 'proposed'].includes(status)) throw notOpen(status);
    const outcome = await prepare(
      user,
      { sessionId: auth?.sessionId, conversation: doc.conversation },
      doc.kind,
      doc.request,
    );
    if (outcome.ready) {
      await VendorActionProposal.updateOne(
        { _id: doc._id, status: op({ $in: ['stale', 'expired', 'failed', 'proposed'] }) },
        {
          $set: { status: 'superseded', supersededBy: outcome.proposal._id },
          $push: { audit: audit('refreshed', user._id, String(outcome.proposal._id)) },
        },
      );
      if (doc.conversation) {
        await BusinessAiMessage.updateOne(
          {
            conversation: doc.conversation,
            owner: user._id,
            'structured.actions.id': String(doc._id),
          },
          { $push: { 'structured.actions': { id: outcome.ready.id } } },
        );
      }
      return { action: outcome.ready };
    }
    const why = outcome.blocked ?? outcome.needs ?? outcome.clarify;
    throw new ApiError(
      409,
      'ACTION_NOT_POSSIBLE',
      text(why?.message ?? 'This action is no longer possible.', 400),
      [
        {
          reason: outcome.blocked ? 'blocked' : outcome.needs ? 'needs' : 'clarify',
          conflicts: why?.conflicts ?? [],
        },
      ],
    );
  }

  /** Stored cards → their live state, own proposals only. */
  async function hydrate(user, messages) {
    const ids = messages
      .flatMap((m) => m.structured?.actions ?? [])
      .map((a) => a?.id)
      .filter((v) => v && /^[a-f0-9]{24}$/i.test(v));
    if (!ids.length) return messages;
    const docs = await VendorActionProposal.find({ _id: op({ $in: ids }), owner: user._id });
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    const now = new Date();
    return messages.map((m) => {
      if (!m.structured?.actions?.length) return m;
      const plain = typeof m.toObject === 'function' ? m.toObject() : m;
      return {
        ...plain,
        structured: {
          ...plain.structured,
          actions: plain.structured.actions
            .map((a) => byId.get(a.id))
            .filter(Boolean)
            .map((d) => vendorActionView(d, now)),
        },
      };
    });
  }

  async function closeForConversation(user, conversation) {
    await VendorActionProposal.updateMany(
      { owner: user._id, conversation, status: 'proposed' },
      { $set: { status: 'cancelled' }, $push: { audit: audit('conversation_deleted', user._id) } },
    );
  }

  return {
    prepare,
    confirm,
    dismiss,
    refresh,
    get: owned,
    hydrate,
    closeForConversation,
    services,
  };
}
