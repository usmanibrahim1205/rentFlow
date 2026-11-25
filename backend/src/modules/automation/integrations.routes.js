import { createHmac, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { NotificationJob } from './automation.models.js';
import { OFFICIAL_RESEND_URL } from './providers.js';
import { idParams, n8nClaimSchema, n8nResultSchema } from './automation.schemas.js';
import { runReminders } from './reminders.js';
import { evaluateWaitlist } from './waitlist.js';
import {
  claimJob,
  finalizeJob,
  markProviderCalled,
  parkIfWindowClosed,
  prepareMessage,
  processEvents,
  recoverExpiredJobs,
  suppressionReason,
} from './worker.js';

export const SIGNATURE_WINDOW_MS = 5 * 60_000;

/** HMAC-SHA256 hex of `${timestamp}.${rawBody}` with the service token. */
export function signIntegrationRequest(token, timestamp, rawBody = '') {
  return createHmac('sha256', token).update(`${timestamp}.${rawBody}`).digest('hex');
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Service authentication for n8n → RentFlow calls. These are NOT browser
 * endpoints: no cookies, no CSRF token. Instead every request must carry
 *   Authorization: Bearer <N8N_SERVICE_TOKEN>
 *   X-RentFlow-Timestamp: <unix ms>          (within ±5 minutes)
 *   X-RentFlow-Signature: <hex HMAC-SHA256(token, `${timestamp}.${raw body}`)>
 * so a captured request cannot be altered, and replays are bounded to the
 * window (and are idempotent anyway: results are bound to claim tokens).
 */
export function serviceAuth(token) {
  return (req, res, next) => {
    const auth = req.get('authorization') ?? '';
    const timestamp = req.get('x-rentflow-timestamp') ?? '';
    const signature = req.get('x-rentflow-signature') ?? '';
    if (!auth.startsWith('Bearer ') || !safeEqual(auth.slice(7), token)) {
      return next(new ApiError(401, 'SERVICE_UNAUTHENTICATED', 'Invalid service credentials'));
    }
    const ts = Number(timestamp);
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > SIGNATURE_WINDOW_MS) {
      return next(new ApiError(401, 'SIGNATURE_EXPIRED', 'Missing or stale request timestamp'));
    }
    const expected = signIntegrationRequest(token, timestamp, req.rawBody?.toString('utf8') ?? '');
    if (!safeEqual(signature, expected)) {
      return next(new ApiError(401, 'SIGNATURE_INVALID', 'Invalid request signature'));
    }
    return next();
  };
}

/**
 * `/api/v1/integrations/n8n/*` — what n8n may do, and nothing more:
 * claim its own delivery jobs, report their results, and trigger the
 * scheduler / waitlist / recovery runs that Express performs itself. It cannot
 * change reservations, money or recipients, or send arbitrary messages.
 */
/**
 * n8n reports what its provider endpoint was (RENTFLOW_DELIVERY_ENVIRONMENT).
 * "live" is accepted only when it is declared AND, for email, the endpoint
 * really was the official Resend host. Running in n8n never implies "live".
 */
export function classifyN8nEnvironment(channel, { environment, providerHost }) {
  if (environment === 'mock') return 'mock';
  if (environment !== 'live') return 'unverified';
  if (channel === 'email') {
    return providerHost === new URL(OFFICIAL_RESEND_URL).hostname ? 'live' : 'unverified';
  }
  return providerHost ? 'live' : 'unverified';
}

export function createN8nRoutes({ env }) {
  const router = Router();
  if (!env.N8N_SERVICE_TOKEN) {
    router.use((req, res, next) => next(ApiError.notFound('Integration disabled')));
    return router;
  }
  router.use(serviceAuth(env.N8N_SERVICE_TOKEN));
  const worker = 'n8n';

  router.get('/health', (req, res) => {
    res.json({ ok: true, deliveryOwner: env.DELIVERY_OWNER });
  });

  /** Claims due n8n-owned jobs. Content, recipient and eligibility come from RentFlow. */
  router.post('/jobs/claim', validate({ body: n8nClaimSchema }), async (req, res) => {
    const { limit, channels, templates } = req.body;
    const filter = {
      ...(channels && { channel: op({ $in: channels }) }),
      ...(templates && { template: op({ $in: templates }) }),
    };
    const items = [];
    for (let i = 0; i < limit * 3 && items.length < limit; i += 1) {
      const job = await claimJob({ owner: 'n8n', worker, filter });
      if (!job) break;
      const reason = await suppressionReason(job);
      const prepared = reason ? null : await prepareMessage(job, env);
      if (reason || prepared.suppress) {
        await finalizeJob(job, job.claimToken, {
          outcome: 'suppressed',
          reason: reason ?? prepared.suppress,
        });
        continue;
      }
      // Resend's 24-hour deduplication window has closed: a person decides.
      if (await parkIfWindowClosed(job)) continue;
      // Handing the job to n8n = the provider may be called from now on.
      await markProviderCalled(job);
      items.push({
        jobId: String(job._id),
        claimToken: job.claimToken,
        leaseUntil: job.leaseUntil,
        channel: job.channel,
        template: job.template,
        idempotencyKey: job.idempotencyKey,
        ...prepared.message,
      });
    }
    res.json({ items });
  });

  /** Reports a delivery result. Bound to the claim token: replays change nothing. */
  router.post(
    '/jobs/:id/result',
    validate({ params: idParams, body: n8nResultSchema }),
    async (req, res) => {
      const job = await NotificationJob.findById(req.validated.params.id).lean();
      if (!job || job.owner !== 'n8n') throw ApiError.notFound('Job not found');
      const { claimToken, ...result } = req.body;
      if (job.status !== 'processing' || job.claimToken !== claimToken) {
        if (job.finalizedClaimToken && safeEqual(job.finalizedClaimToken, claimToken)) {
          return res.json({ accepted: false, duplicate: true, status: job.status });
        }
        throw new ApiError(409, 'STALE_CLAIM', 'This claim is no longer current');
      }
      const outcome = await finalizeJob(job, claimToken, {
        ...result,
        environment: classifyN8nEnvironment(job.channel, result),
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
      return res.json({ accepted: true, duplicate: false, status: outcome.status });
    },
  );

  /** Scheduled reminders: RentFlow decides eligibility, recipients and content. */
  router.post('/reminders/run', async (req, res) => {
    const reminders = await runReminders();
    const events = await processEvents({ env });
    res.json({ reminders, eventsProcessed: events });
  });

  router.post('/waitlist/evaluate', async (req, res) => {
    const result = await evaluateWaitlist();
    const events = await processEvents({ env });
    res.json({ ...result, eventsProcessed: events });
  });

  /** Recovers abandoned claims and reports what needs a person. */
  router.post('/jobs/recover', async (req, res) => {
    const recovered = await recoverExpiredJobs();
    const [failed, uncertain, waiting] = await Promise.all([
      NotificationJob.countDocuments({ status: 'failed' }),
      NotificationJob.countDocuments({ status: 'uncertain' }),
      NotificationJob.countDocuments({ status: op({ $in: ['pending', 'retry'] }) }),
    ]);
    res.json({ recovered, failed, uncertain, waiting });
  });

  // Nothing else exists here (never falls through to browser routes).
  router.use((req, res, next) => next(ApiError.notFound('Unknown integration endpoint')));

  return router;
}
