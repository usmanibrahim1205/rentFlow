import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { op, paginate } from '../../utils/query.js';
import { Reservation } from '../reservations/reservation.model.js';
import { User } from '../users/user.model.js';
import {
  BusinessEvent,
  CapturedMessage,
  Notification,
  NotificationJob,
} from './automation.models.js';
import {
  automationSettingsSchema,
  capturedListQuery,
  idParams,
  jobListQuery,
  notificationListQuery,
  auditListQuery,
  pauseSchema,
  preferencesSchema,
  resolveJobSchema,
  retryJobSchema,
  suppressionListQuery,
  waitlistJoinSchema,
  waitlistListQuery,
} from './automation.schemas.js';
import {
  capturedView,
  jobView,
  notificationView,
  preferencesView,
  vendorWaitlistView,
  waitlistView,
} from './serializers.js';
import { getAutomationSettings, updateAutomationSettings } from './settings.js';
import {
  activeDeliveryOwner,
  CONTROL_ID,
  controlView,
  getDeliveryControl,
  HEALTH_STALE_MS,
  updateDeliveryControl,
} from './control.js';
import { AutomationControl, AutomationHealth, DeliverySuppression } from './n8n.models.js';
import { scheduleRunner } from './runner.js';
import { liveEmailRecipients, liveWhatsappRecipients } from '../../config/env.js';
import { SecurityAuditEvent } from '../accountSecurity/accountSecurity.models.js';
import { handoffCounts } from './handoff.js';
import { evaluateWaitlist, waitlistService } from './waitlist.js';
import { retryJob } from './worker.js';
import { createSecurityNotifier } from '../accountSecurity/notify.js';
import {
  applyPreferences,
  confirmPhone,
  consentHistory,
  requestPhoneCode,
} from '../accountSecurity/phone.service.js';
import { phoneCodeSchema } from '../users/user.schemas.js';

// ---- in-app notifications (every signed-in user, own notifications only) ----------

export function createNotificationRoutes({ authenticate }) {
  const router = Router();
  router.use(authenticate);
  const mine = (req) => ({ recipient: req.user._id });

  router.get('/', validate({ query: notificationListQuery }), async (req, res) => {
    const { unread, page, limit } = req.validated.query;
    const filter = { ...mine(req), ...(unread === 'true' && { readAt: null }) };
    const { items, pagination } = await paginate(
      Notification.find(filter).sort({ createdAt: -1, _id: -1 }).lean(),
      Notification.countDocuments(filter),
      { page, limit },
    );
    res.json({ items: items.map(notificationView), pagination });
  });

  router.get('/unread-count', async (req, res) => {
    res.json({ unread: await Notification.countDocuments({ ...mine(req), readAt: null }) });
  });

  router.post('/read-all', async (req, res) => {
    const result = await Notification.updateMany(
      { ...mine(req), readAt: null },
      { $set: { readAt: new Date() } },
    );
    res.json({ updated: result.modifiedCount });
  });

  router.post('/:id/read', validate({ params: idParams }), async (req, res) => {
    // Scoped by recipient: someone else's notification is simply "not found".
    const updated = await Notification.findOneAndUpdate(
      { _id: req.validated.params.id, ...mine(req) },
      [{ $set: { readAt: { $ifNull: ['$readAt', '$$NOW'] } } }],
      { returnDocument: 'after', updatePipeline: true },
    ).lean();
    if (!updated) throw ApiError.notFound('Notification not found');
    res.json({ notification: notificationView(updated) });
  });

  return router;
}

// ---- own notification preferences ----------------------------------------------------

export function createPreferenceRoutes({ authenticate, env }) {
  const router = Router();
  router.use(authenticate);
  const notify = createSecurityNotifier(env);
  // Per IP on top of the per-account cooldowns, caps and attempt limits (challenges.js).
  const phoneLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: env.ACCOUNT_RECOVERY_RATE_LIMIT_MAX,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many requests. Please try again later.')),
  });

  // WhatsApp delivery window shown with the preferences, so a customer knows that an
  // update raised during quiet hours waits until they end (read from delivery control).
  const whatsappSchedule = async () => {
    const control = await AutomationControl.findById(CONTROL_ID, { quietHours: 1 }).lean();
    const quiet = control?.quietHours;
    return {
      quietHours: quiet?.enabled
        ? { start: quiet.start, end: quiet.end, timezone: quiet.timezone ?? 'Asia/Karachi' }
        : null,
    };
  };

  router.get('/me/preferences', async (req, res) => {
    res.json({
      preferences: { ...preferencesView(req.user), whatsappSchedule: await whatsappSchedule() },
    });
  });

  router.put('/me/preferences', validate({ body: preferencesSchema }), async (req, res) => {
    // Milestone C: a new number is unconfirmed and needs fresh consent; every consent
    // change is recorded (accountSecurity/phone.service.js).
    const { phone, notificationPreferences: prefs } = req.body;
    const user = await applyPreferences({ user: req.user, phone, prefs, ip: req.ip });
    res.json({
      preferences: { ...preferencesView(user), whatsappSchedule: await whatsappSchedule() },
    });
  });

  router.get('/me/consents', async (req, res) => {
    res.json({ items: await consentHistory(req.user) });
  });

  // ---- phone verification (WhatsApp code) ----
  router.post('/me/phone/verification', phoneLimiter, async (req, res) => {
    const issued = await requestPhoneCode({ env, user: req.user, ip: req.ip, notify });
    res.status(202).json({
      verification: {
        sent: true,
        channel: 'whatsapp',
        expiresAt: issued.expiresAt,
        retryAfterSeconds: issued.retryAfterSeconds,
        ...(issued.secretForTests && { secretForTests: issued.secretForTests }),
      },
    });
  });

  router.post(
    '/me/phone/verify',
    phoneLimiter,
    validate({ body: phoneCodeSchema }),
    async (req, res) => {
      const user = await confirmPhone({ env, user: req.user, code: req.body.code, ip: req.ip });
      res.json({ preferences: preferencesView(user) });
    },
  );

  return router;
}

// ---- customer waitlist -----------------------------------------------------------------

export function createCustomerWaitlistRoutes() {
  const router = Router();

  router.post('/waitlist', validate({ body: waitlistJoinSchema }), async (req, res) => {
    const entry = await waitlistService.join(req.user, req.body);
    res.status(201).json({ entry: waitlistView(entry) });
  });

  router.get('/waitlist', validate({ query: waitlistListQuery }), async (req, res) => {
    const { items, pagination } = await waitlistService.list(req.user, req.validated.query);
    res.json({ items: items.map(waitlistView), pagination });
  });

  router.get('/waitlist/:id', validate({ params: idParams }), async (req, res) => {
    res.json({ entry: waitlistView(await waitlistService.get(req.user, req.validated.params.id)) });
  });

  router.post('/waitlist/:id/cancel', validate({ params: idParams }), async (req, res) => {
    res.json({
      entry: waitlistView(await waitlistService.cancel(req.user, req.validated.params.id)),
    });
  });

  return router;
}

// ---- vendor automation area ------------------------------------------------------------

const ATTENTION_JOB_STATUSES = ['failed', 'uncertain'];

export function createVendorAutomationRoutes({ env, providers }) {
  const router = Router();

  router.get('/automation/status', async (req, res) => {
    const [byStatus, failedEvents, capturedCount, control, handoff] = await Promise.all([
      NotificationJob.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      BusinessEvent.countDocuments({ status: 'failed' }),
      CapturedMessage.estimatedDocumentCount(),
      getDeliveryControl(env),
      handoffCounts(),
    ]);
    res.json({
      worker: {
        enabled: env.AUTOMATION_WORKER_ENABLED,
        intervalSeconds: env.AUTOMATION_WORKER_SECONDS,
      },
      // The persistent single active sender (not this process's DELIVERY_OWNER).
      deliveryOwner: control.deliveryOwner,
      eventRouting: control.eventRouting,
      handoff,
      providers: {
        email: providers.email.describe(),
        whatsapp: providers.whatsapp.describe(),
        inApp: {
          provider: 'rentflow',
          state: 'active',
          detail: 'Stored in RentFlow and shown in the app.',
        },
      },
      n8n: {
        state: env.N8N_SERVICE_TOKEN ? 'configured' : 'disabled',
        detail: env.N8N_SERVICE_TOKEN
          ? `Integration endpoints enabled; ${control.deliveryOwner === 'n8n' ? 'n8n delivers email/WhatsApp jobs' : 'Express delivers jobs'}. RentFlow cannot see whether n8n is running.`
          : 'N8N_SERVICE_TOKEN is not set; integration endpoints are off.',
      },
      jobs: Object.fromEntries(byStatus.map((row) => [row._id, row.count])),
      failedEvents,
      capturedMessages: capturedCount,
    });
  });

  router.get('/automation/jobs', validate({ query: jobListQuery }), async (req, res) => {
    const { status, channel, page, limit } = req.validated.query;
    const filter = {
      ...(status === 'attention'
        ? { status: op({ $in: ATTENTION_JOB_STATUSES }) }
        : status !== 'all' && { status }),
      ...(channel && { channel }),
    };
    const { items, pagination } = await paginate(
      NotificationJob.find(filter).sort({ updatedAt: -1, _id: -1 }).lean(),
      NotificationJob.countDocuments(filter),
      { page, limit },
    );
    const users = await User.find(
      { _id: op({ $in: items.map((j) => j.recipient) }) },
      { fullName: 1, email: 1, phone: 1 },
    ).lean();
    const byId = new Map(users.map((u) => [String(u._id), u]));
    res.json({ items: items.map((j) => jobView(j, byId.get(String(j.recipient)))), pagination });
  });

  router.post(
    '/automation/jobs/:id/retry',
    validate({ params: idParams, body: retryJobSchema }),
    async (req, res) => {
      const job = await retryJob(req.validated.params.id, {
        vendor: req.user,
        confirmPossibleDuplicate: req.body.confirmPossibleDuplicate === true,
        owner: await activeDeliveryOwner(env),
      });
      if (!job) {
        const exists = await NotificationJob.exists({ _id: req.validated.params.id });
        if (!exists) throw ApiError.notFound('Job not found');
        throw new ApiError(409, 'NOT_RETRYABLE', 'Only failed or uncertain jobs can be retried');
      }
      const user = await User.findById(job.recipient, { fullName: 1, email: 1, phone: 1 }).lean();
      res.json({ job: jobView(job, user) });
    },
  );

  // ---- Milestone E: health, controls, suppression, audit, manual resolution ----

  /** Everything an operator needs to judge whether messages can go out — no secrets. */
  router.get('/automation/health', async (req, res) => {
    const now = new Date();
    const control = await getDeliveryControl(env);
    const [view, snapshots, reminders, waitlist, attention] = await Promise.all([
      controlView(control, now),
      AutomationHealth.find().sort({ kind: 1, name: 1 }).lean(),
      scheduleRunner(control, 'reminder-scheduler', now),
      scheduleRunner(control, 'waitlist-evaluator', now),
      NotificationJob.aggregate([
        { $match: { status: op({ $in: ['failed', 'uncertain', 'deferred'] }) } },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
    ]);
    res.json({
      control: {
        ...view,
        paused: Boolean(control.pause?.all),
        pauseReason: control.pause?.reason ?? null,
      },
      snapshots: snapshots.map((h) => ({
        kind: h.kind,
        name: h.name,
        channel: h.channel ?? null,
        state: h.state,
        detail: h.detail ?? null,
        checkedAt: h.checkedAt,
        stale: now - new Date(h.receivedAt) > HEALTH_STALE_MS,
      })),
      schedules: { reminders, waitlist },
      live: {
        email: {
          enabled: Boolean(env.N8N_LIVE_EMAIL_ENABLED),
          testRecipients: liveEmailRecipients(env).length,
        },
        whatsapp: {
          enabled: Boolean(env.N8N_LIVE_WHATSAPP_ENABLED),
          testRecipients: liveWhatsappRecipients(env).length,
        },
      },
      attention: Object.fromEntries(attention.map((row) => [row._id, row.count])),
    });
  });

  /** Emergency brake: pause or resume delivery (everything, or one channel). Audited. */
  router.post('/automation/control/pause', validate({ body: pauseSchema }), async (req, res) => {
    const { channel, paused, reason = null } = req.body;
    const by = `vendor:${req.user._id}`;
    const patch =
      channel === 'all'
        ? { pause: { all: paused, reason: paused ? reason : null } }
        : { channels: { [channel]: { paused, pausedReason: paused ? reason : null } } };
    const control = await updateDeliveryControl(patch, { env, by });
    res.json({ control: { ...(await controlView(control)), paused: Boolean(control.pause?.all) } });
  });

  /** Addresses RentFlow will not message automatically (bounces, blocks, complaints). */
  router.get(
    '/automation/suppressions',
    validate({ query: suppressionListQuery }),
    async (req, res) => {
      const { channel, page, limit } = req.validated.query;
      const filter = channel ? { channel } : {};
      const { items, pagination } = await paginate(
        DeliverySuppression.find(filter).sort({ createdAt: -1, _id: -1 }).lean(),
        DeliverySuppression.countDocuments(filter),
        { page, limit },
      );
      const users = await User.find(
        { _id: op({ $in: items.map((s) => s.user).filter(Boolean) }) },
        { fullName: 1 },
      ).lean();
      const names = new Map(users.map((u) => [String(u._id), u.fullName]));
      res.json({
        items: items.map((s) => ({
          id: String(s._id),
          channel: s.channel,
          reason: s.reason,
          provider: s.provider,
          customer: s.user ? { id: String(s.user), name: names.get(String(s.user)) ?? null } : null,
          since: s.createdAt,
        })),
        pagination,
      });
    },
  );

  /** Who changed delivery controls, and account-security activity (no hashes, no secrets). */
  router.get('/automation/audit', validate({ query: auditListQuery }), async (req, res) => {
    const { kind, page, limit } = req.validated.query;
    if (kind === 'control') {
      const control = await AutomationControl.findById('delivery', { history: 1 }).lean();
      const all = [...(control?.history ?? [])].reverse();
      const items = all.slice((page - 1) * limit, page * limit).map((h) => ({
        version: h.version,
        change: h.change,
        by: h.by,
        at: h.at,
      }));
      return res.json({
        items,
        pagination: { page, limit, total: all.length, pages: Math.ceil(all.length / limit) },
      });
    }
    const { items, pagination } = await paginate(
      SecurityAuditEvent.find({}).sort({ at: -1, _id: -1 }).lean(),
      SecurityAuditEvent.countDocuments({}),
      { page, limit },
    );
    const users = await User.find(
      { _id: op({ $in: items.map((e) => e.user).filter(Boolean) }) },
      { fullName: 1 },
    ).lean();
    const names = new Map(users.map((u) => [String(u._id), u.fullName]));
    res.json({
      items: items.map((e) => ({
        id: String(e._id),
        action: e.action,
        outcome: e.outcome,
        reason: e.reason,
        channel: e.channel,
        customer: e.user ? { id: String(e.user), name: names.get(String(e.user)) ?? null } : null,
        at: e.at,
      })),
      pagination,
    });
  });

  /**
   * Closes an UNCERTAIN job without sending anything: the recipient confirmed it arrived, or
   * staff decided not to resend. (Resending is the separate retry action, which warns first.)
   */
  router.post(
    '/automation/jobs/:id/resolve',
    validate({ params: idParams, body: resolveJobSchema }),
    async (req, res) => {
      const now = new Date();
      const received = req.body.resolution === 'received';
      const decision = {
        by: req.user._id,
        at: now,
        previousStatus: 'uncertain',
        decision: received ? 'resolved_received' : 'resolved_not_resent',
        acknowledgedPossibleDuplicate: false,
      };
      const job = await NotificationJob.findOneAndUpdate(
        { _id: req.validated.params.id, status: 'uncertain' },
        {
          $set: received
            ? { status: 'delivered', confirmedDeliveredAt: now, leaseUntil: null }
            : {
                status: 'failed',
                leaseUntil: null,
                lastError: {
                  code: 'CLOSED_BY_STAFF',
                  message: 'Closed without resending after an uncertain send',
                  retryable: false,
                },
              },
          $push: { manualRetries: decision },
        },
        { returnDocument: 'after' },
      ).lean();
      if (!job) {
        const exists = await NotificationJob.exists({ _id: req.validated.params.id });
        if (!exists) throw ApiError.notFound('Job not found');
        throw new ApiError(409, 'NOT_UNCERTAIN', 'Only uncertain jobs can be resolved');
      }
      const user = await User.findById(job.recipient, { fullName: 1, email: 1, phone: 1 }).lean();
      res.json({ job: jobView(job, user) });
    },
  );

  router.get('/automation/captured', validate({ query: capturedListQuery }), async (req, res) => {
    const { items, pagination } = await paginate(
      CapturedMessage.find().sort({ createdAt: -1, _id: -1 }).lean(),
      CapturedMessage.countDocuments(),
      req.validated.query,
    );
    res.json({ items: items.map(capturedView), pagination });
  });

  router.get('/automation/settings', async (req, res) => {
    res.json({ settings: await getAutomationSettings() });
  });

  router.put(
    '/automation/settings',
    validate({ body: automationSettingsSchema }),
    async (req, res) => {
      res.json({ settings: await updateAutomationSettings(req.user, req.body) });
    },
  );

  router.get('/automation/waitlist', validate({ query: waitlistListQuery }), async (req, res) => {
    const { items, pagination } = await waitlistService.listForVendor(req.validated.query);
    res.json({ items: items.map(vendorWaitlistView), pagination });
  });

  router.post('/automation/waitlist/evaluate', async (req, res) => {
    res.json(await evaluateWaitlist());
  });

  router.get('/automation/missed-pickups', async (req, res) => {
    const docs = await Reservation.find(
      { attention: op({ $elemMatch: { type: 'missed_pickup', resolvedAt: null } }) },
      { reference: 1, status: 1, startAt: 1, endAt: 1, customerSnapshot: 1, attention: 1 },
    )
      .sort({ startAt: 1 })
      .limit(100)
      .lean();
    res.json({
      items: docs.map((d) => ({
        id: String(d._id),
        reference: d.reference,
        status: d.status,
        customerName: d.customerSnapshot.fullName,
        startAt: d.startAt,
        endAt: d.endAt,
        detectedAt: d.attention.find((f) => f.type === 'missed_pickup' && !f.resolvedAt)
          ?.detectedAt,
      })),
    });
  });

  return router;
}
