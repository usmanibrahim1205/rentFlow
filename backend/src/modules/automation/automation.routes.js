import { Router } from 'express';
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
  preferencesSchema,
  retryJobSchema,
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
import { evaluateWaitlist, waitlistService } from './waitlist.js';
import { retryJob } from './worker.js';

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

export function createPreferenceRoutes({ authenticate }) {
  const router = Router();
  router.use(authenticate);

  router.get('/me/preferences', (req, res) => {
    res.json({ preferences: preferencesView(req.user) });
  });

  router.put('/me/preferences', validate({ body: preferencesSchema }), async (req, res) => {
    const user = req.user;
    const { phone, notificationPreferences: prefs } = req.body;
    if (phone !== undefined) user.phone = phone;
    const current = preferencesView(user).notificationPreferences;
    const next = { ...current, ...prefs };
    // Asking to opt in without a phone is an error; removing the phone while
    // opted in simply withdraws consent (below).
    if (prefs.whatsappOptIn === true && !user.phone) {
      throw ApiError.validation([
        {
          location: 'body',
          path: 'phone',
          message: 'Add a mobile number to receive WhatsApp messages',
        },
      ]);
    }
    // Consent is explicit and time-stamped; removing the phone withdraws it.
    if (next.whatsappOptIn && !current.whatsappOptIn) next.whatsappOptInAt = new Date();
    if (!next.whatsappOptIn || !user.phone) {
      next.whatsappOptIn = false;
      next.whatsappOptInAt = null;
    }
    user.notificationPreferences = next;
    await user.save();
    res.json({ preferences: preferencesView(user) });
  });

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
    const [byStatus, failedEvents, capturedCount] = await Promise.all([
      NotificationJob.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      BusinessEvent.countDocuments({ status: 'failed' }),
      CapturedMessage.estimatedDocumentCount(),
    ]);
    res.json({
      worker: {
        enabled: env.AUTOMATION_WORKER_ENABLED,
        intervalSeconds: env.AUTOMATION_WORKER_SECONDS,
      },
      deliveryOwner: env.DELIVERY_OWNER,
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
          ? `Integration endpoints enabled; ${env.DELIVERY_OWNER === 'n8n' ? 'n8n delivers email/WhatsApp jobs' : 'Express delivers jobs'}. RentFlow cannot see whether n8n is running.`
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
