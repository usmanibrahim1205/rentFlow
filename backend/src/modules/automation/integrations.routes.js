import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { NotificationJob } from './automation.models.js';
import { OFFICIAL_RESEND_URL } from './providers.js';
import {
  idParams,
  n8nCheckpointSchema,
  n8nClaimSchema,
  n8nDispatchSchema,
  n8nEventClaimOneSchema,
  n8nEventClaimSchema,
  n8nHealthSchema,
  n8nReceiptSchema,
  n8nResultSchema,
  n8nWorkflowErrorSchema,
} from './automation.schemas.js';
import { controlView, getDeliveryControl } from './control.js';
import { dispatchEvent } from './dispatch.js';
import { claimEvent as claimHandoffEvent, claimEvents } from './handoff.js';
import {
  consumeEventPush,
  credentialLimiter,
  failedAuthLimiter,
  PAYMENTS_SCOPE,
  requireAccess,
  serviceAuthentication,
  signIntegrationRequest,
  signIntegrationRequestV2,
  SIGNATURE_WINDOW_MS,
  sourceAllowlist,
} from './integrationAuth.js';
import {
  applyPendingReceipts,
  checkpoint,
  claimMessages,
  markAccepted,
  normaliseDispatchResult,
  recordHealth,
  recordReceipt,
  recordWorkflowError,
  redact,
  settleWhatsappSlot,
} from './n8nDelivery.js';
import { runReminders } from './reminders.js';
import { evaluateWaitlist } from './waitlist.js';
import { finalizeJob, processEvents, recoverExpiredJobs } from './worker.js';
import { createWhatsappIntegrationRoutes } from '../whatsapp/whatsapp.routes.js';
import { ingestNayapayEmail, nayapayEmailSchema } from '../payments/emailIngestion.js';

// Re-exported: the signing helpers moved to integrationAuth.js (automation Phase 1).
export { SIGNATURE_WINDOW_MS, signIntegrationRequest, signIntegrationRequestV2 };

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

const OFFICIAL_EMAIL_HOSTS = Object.freeze({
  resend: new URL(OFFICIAL_RESEND_URL).hostname,
  brevo: 'api.brevo.com',
});

/**
 * n8n reports what its provider endpoint was (RENTFLOW_DELIVERY_ENVIRONMENT).
 * "live" is accepted only when it is declared AND, for email, the endpoint
 * really was the official host of the provider (Resend unless stated).
 * Running in n8n never implies "live".
 */
export function classifyN8nEnvironment(
  channel,
  { environment, providerHost },
  provider = 'resend',
) {
  if (environment === 'mock') return 'mock';
  if (environment !== 'live') return 'unverified';
  if (channel === 'email') {
    const official = OFFICIAL_EMAIL_HOSTS[provider] ?? OFFICIAL_EMAIL_HOSTS.resend;
    return providerHost === official ? 'live' : 'unverified';
  }
  return providerHost ? 'live' : 'unverified';
}

/**
 * `/api/v1/integrations/n8n/*` — what n8n may do, and nothing more.
 *
 * Legacy (Phase 10B, v1 or v2 signature): claim its own delivery jobs, report
 * results bound to the claim token, ask RentFlow to run reminders, waitlist
 * evaluation and lease recovery.
 *
 * Automation Phase 1 (v2 signature only): claim events and dispatch them
 * (RentFlow chooses the recipient and enforces consent and relevance), the
 * pre-send checkpoint, provider receipts, provider health and workflow
 * heartbeats, workflow errors, and the operational configuration.
 *
 * n8n cannot change reservations, money or users, choose recipients, or obtain
 * an address for a message it has not claimed.
 */
export function createN8nRoutes({ env, notifier = null, whatsapp = null, paymentMatcher = null }) {
  const router = Router();
  if (!env.N8N_SERVICE_TOKEN) {
    router.use((req, res, next) => next(ApiError.notFound('Integration disabled')));
    return router;
  }
  router.use(sourceAllowlist(env));
  router.use(failedAuthLimiter({ limit: env.N8N_AUTH_FAILURE_LIMIT }));
  router.use(serviceAuthentication(env));
  router.use(credentialLimiter(env));

  const legacy = (scope) => requireAccess(scope);
  const v2 = (scope) => requireAccess(scope, { v2: true });

  router.get('/health', legacy('ops'), async (req, res) => {
    const control = await getDeliveryControl(env);
    res.json({ ok: true, deliveryOwner: control.deliveryOwner });
  });

  // ---- delivery jobs -------------------------------------------------------------------------

  /** Claims due n8n-owned jobs. Recipient and eligibility always come from RentFlow. */
  router.post(
    '/jobs/claim',
    legacy('delivery'),
    validate({ body: n8nClaimSchema }),
    async (req, res) => {
      const { limit, channels, templates, eventId, origin, jobId } = req.body;
      const { items, blocked } = await claimMessages({
        env,
        limit,
        channels,
        templates,
        eventId,
        origin,
        jobId,
      });
      res.json({ items, blocked });
    },
  );

  /** Pre-send checkpoint (dispatched jobs): only `proceed: true` allows the provider call. */
  router.post(
    '/jobs/:id/sending',
    v2('delivery'),
    validate({ params: idParams, body: n8nCheckpointSchema }),
    async (req, res) => {
      res.json(await checkpoint(req.validated.params.id, req.body, { env }));
    },
  );

  /** Reports a delivery result. Bound to the claim token: replays change nothing. */
  router.post(
    '/jobs/:id/result',
    legacy('delivery'),
    validate({ params: idParams, body: n8nResultSchema }),
    async (req, res) => {
      const job = await NotificationJob.findById(req.validated.params.id).lean();
      if (!job || job.owner !== 'n8n') throw ApiError.notFound('Job not found');
      const { claimToken, ...reported } = req.body;
      if (job.status !== 'processing' || job.claimToken !== claimToken) {
        if (job.finalizedClaimToken && safeEqual(job.finalizedClaimToken, claimToken)) {
          return res.json({ accepted: false, duplicate: true, status: job.status });
        }
        throw new ApiError(409, 'STALE_CLAIM', 'This claim is no longer current');
      }
      let result = {
        ...reported,
        errorMessage: reported.errorMessage
          ? redact(reported.errorMessage, 300)
          : reported.errorMessage,
      };
      if (['dispatch', 'security', 'conversation'].includes(job.origin)) {
        result = normaliseDispatchResult(job, result);
      }
      const outcome = await finalizeJob(job, claimToken, {
        ...result,
        environment: classifyN8nEnvironment(job.channel, result, result.provider),
      });
      if (!outcome.accepted) {
        // Lost a race with an identical report that was recorded first.
        const now = await NotificationJob.findById(job._id, {
          status: 1,
          finalizedClaimToken: 1,
        }).lean();
        if (now?.finalizedClaimToken && safeEqual(now.finalizedClaimToken, claimToken)) {
          return res.json({ accepted: false, duplicate: true, status: now.status });
        }
        throw new ApiError(409, 'STALE_CLAIM', 'This claim is no longer current');
      }
      // Phase 2B: the WhatsApp pacing slot is measured from the real send attempt.
      if (
        ['dispatch', 'security', 'conversation'].includes(job.origin) &&
        job.channel === 'whatsapp'
      ) {
        await settleWhatsappSlot(job, result, { env });
      }
      // Phase 4: a provider message id proves acceptance only, never delivery. The job's
      // provider status starts at `accepted`; only a receipt can move it to delivered.
      if (outcome.status === 'delivered' && result.providerMessageId) {
        await markAccepted(job._id);
      }
      // Receipts that arrived before this result can now be matched.
      if (result.providerMessageId) await applyPendingReceipts(job._id);
      return res.json({ accepted: true, duplicate: false, status: outcome.status });
    },
  );

  // ---- events (Phase 1) ---------------------------------------------------------------------

  /** Claims ready events (the sweep path, and recovery of expired claims). */
  router.post(
    '/events/claim',
    v2('events'),
    validate({ body: n8nEventClaimSchema }),
    async (req, res) => {
      res.json({ items: await claimEvents({ env, limit: req.body.limit, types: req.body.types }) });
    },
  );

  /** Claims the event named by the webhook push. */
  router.post(
    '/events/:id/claim',
    v2('events'),
    validate({ params: idParams, body: n8nEventClaimOneSchema }),
    async (req, res) => {
      const eventId = req.validated.params.id;
      // A webhook push (Phase 2B): its signature, expiry and single use are checked
      // before the claim, so a captured push cannot be replayed.
      if (req.body.pushToken) {
        await consumeEventPush(env.N8N_EVENT_WEBHOOK_TOKEN, req.body.pushToken, { eventId });
      }
      res.json({ item: await claimHandoffEvent(eventId, { env }) });
    },
  );

  /** n8n's routing decision for a claimed event; RentFlow decides recipients. */
  router.post(
    '/events/:id/dispatch',
    v2('events'),
    validate({ params: idParams, body: n8nDispatchSchema }),
    async (req, res) => {
      res.json(await dispatchEvent(req.validated.params.id, req.body, { env }));
    },
  );

  // ---- receipts, health, errors, configuration (Phase 1) --------------------------------------

  router.post(
    '/receipts',
    v2('receipts'),
    validate({ body: n8nReceiptSchema }),
    async (req, res) => {
      res.json(await recordReceipt(req.body));
    },
  );

  router.post('/health', v2('ops'), validate({ body: n8nHealthSchema }), async (req, res) => {
    res.json(await recordHealth(req.body));
  });

  router.post(
    '/workflow-errors',
    v2('ops'),
    validate({ body: n8nWorkflowErrorSchema }),
    async (req, res) => {
      res.json(await recordWorkflowError(req.body));
    },
  );

  router.get('/config', v2('ops'), async (req, res) => {
    res.json({ config: await controlView(await getDeliveryControl(env)) });
  });

  // ---- scheduled runs (legacy) -----------------------------------------------------------------

  /** Scheduled reminders: RentFlow decides eligibility, recipients and content. */
  router.post('/reminders/run', legacy('ops'), async (req, res) => {
    const reminders = await runReminders();
    const events = await processEvents({ env, notifier });
    res.json({ reminders, eventsProcessed: events });
  });

  router.post('/waitlist/evaluate', legacy('ops'), async (req, res) => {
    const result = await evaluateWaitlist();
    const events = await processEvents({ env, notifier });
    res.json({ ...result, eventsProcessed: events });
  });

  /** Recovers abandoned claims and reports what needs a person. */
  router.post('/jobs/recover', legacy('ops'), async (req, res) => {
    const recovered = await recoverExpiredJobs();
    const [failed, uncertain, waiting] = await Promise.all([
      NotificationJob.countDocuments({ status: 'failed' }),
      NotificationJob.countDocuments({ status: 'uncertain' }),
      NotificationJob.countDocuments({ status: op({ $in: ['pending', 'retry', 'deferred'] }) }),
    ]);
    res.json({ recovered, failed, uncertain, waiting });
  });

  // ---- Batch E: Flo WhatsApp inbound (scope `conversation`, v2 signatures only) ----------
  router.use(createWhatsappIntegrationRoutes({ env, whatsapp, requireAccess }));

  // ---- Prepaid Phase 4: NayaPay notification emails (scope `payments`, v2 only) ------------
  // Evidence intake only: records the email and (when genuine) the money received.
  // Never matches, confirms a booking or posts to the ledger.
  router.post(
    '/payments/nayapay/emails',
    v2(PAYMENTS_SCOPE),
    validate({ body: nayapayEmailSchema }),
    async (req, res) => {
      const result = await ingestNayapayEmail(req.body, {
        env,
        credential: req.integration.credential,
      });
      // After commit: try to match it now (the recovery sweep retries if this is interrupted).
      if (result.incomingPaymentId && result.outcome === 'accepted') {
        paymentMatcher?.trigger('incoming', result.incomingPaymentId);
      }
      res.status(result.replayed ? 200 : 201).json(result);
    },
  );

  // Nothing else exists here (never falls through to browser routes).
  router.use((req, res, next) => next(ApiError.notFound('Unknown integration endpoint')));

  return router;
}
