import { Router } from 'express';
import { z } from 'zod';
import { runTransaction } from '../../config/transactions.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { cleanText } from '../../utils/text.js';
import { isModerator } from '../users/user.model.js';
import { customerReview } from '../reviews/reviews.routes.js';
import { Review } from '../reviews/review.model.js';
import { Report, REPORT_STATUSES, REPORT_SUBJECTS, REVIEW_REPORT_REASONS } from './report.model.js';

/**
 * `/api/v1/moderation/*` — only for active staff accounts holding the `moderator`
 * capability (granted by an operator CLI, never through the API).
 *
 * Reviews: inspect reports, hide (only after someone else reported it) or restore, dismiss
 * reports. Conversations: content is opened ONLY for a conversation that has a report, and
 * every opening and action is written to the append-only ModerationAccess audit. Report
 * lists never include message text.
 */

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const idParams = z.strictObject({ id: objectId });
const note = z.string().trim().max(500).optional().default('');
const reasonText = z.string().trim().min(3, 'Give a reason').max(500);

export function requireModerator(req, res, next) {
  if (!req.user) return next(ApiError.unauthenticated());
  if (!isModerator(req.user)) return next(ApiError.forbidden());
  return next();
}

const reportView = (r) => ({
  id: String(r._id),
  subjectType: r.subjectType,
  subject: String(r.subject),
  conversation: r.conversation ? String(r.conversation) : null,
  reporterRole: r.reporterRole,
  reason: r.reason,
  note: r.note,
  status: r.status,
  createdAt: r.createdAt,
  resolution: r.resolution?.at
    ? { at: r.resolution.at, action: r.resolution.action, note: r.resolution.note }
    : null,
});

export function createModerationRoutes({ authenticate, reviews, messaging, env }) {
  const router = Router();
  router.use(authenticate, requireModerator, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/access', (req, res) => res.json({ moderator: true }));

  router.get(
    '/reports',
    validate({
      query: z.object({
        status: z.enum([...REPORT_STATUSES, 'all']).default('open'),
        subjectType: z.enum(REPORT_SUBJECTS).optional(),
        page: z.coerce.number().int().min(1).max(100).default(1),
        limit: z.coerce.number().int().min(1).max(50).default(20),
      }),
    }),
    async (req, res) => {
      const { status, subjectType, page, limit } = req.validated.query;
      const filter = {
        ...(status !== 'all' && { status }),
        ...(subjectType && { subjectType }),
      };
      const [items, total] = await Promise.all([
        Report.find(filter)
          .sort({ createdAt: -1, _id: -1 })
          .skip((page - 1) * limit)
          .limit(limit)
          .lean(),
        Report.countDocuments(filter),
      ]);
      res.json({
        items: items.map(reportView),
        pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      });
    },
  );

  router.post(
    '/reports/:id/dismiss',
    validate({ params: idParams, body: z.strictObject({ note }) }),
    async (req, res) => {
      const text = cleanText(req.body.note);
      const report = await runTransaction(async (session) => {
        const doc = await Report.findOneAndUpdate(
          { _id: req.validated.params.id, status: 'open' },
          {
            $set: {
              status: 'dismissed',
              resolution: { by: req.user._id, at: new Date(), action: 'dismissed', note: text },
            },
          },
          { session, returnDocument: 'after' },
        );
        if (!doc) throw ApiError.notFound('Open report not found');
        if (doc.subjectType === 'review')
          await reviews.dismissReviewReport(req.user, doc, text, session);
        return doc;
      });
      if (report.subjectType !== 'review') await messaging.auditDismiss(req.user, report, text);
      res.json({ report: reportView(report) });
    },
  );

  // ---- reviews -------------------------------------------------------------------------------

  router.get('/reviews', async (req, res) => {
    const items = await Review.find({ openReports: op({ $gt: 0 }) })
      .sort({ updatedAt: -1 })
      .limit(50)
      .lean();
    res.json({ items: items.map((r) => customerReview(r, env.BUSINESS_NAME)) });
  });

  router.get('/reviews/:id', validate({ params: idParams }), async (req, res) => {
    const { review, reports, history } = await reviews.moderationDetail(req.validated.params.id);
    res.json({
      review: { ...customerReview(review, env.BUSINESS_NAME), openReports: review.openReports },
      reports: reports.map(reportView),
      history: history.map((h) => ({
        action: h.action,
        actorRole: h.actorRole,
        reason: h.reason,
        note: h.note,
        fromStatus: h.fromStatus,
        toStatus: h.toStatus,
        at: h.at,
      })),
    });
  });

  router.post(
    '/reviews/:id/hide',
    validate({
      params: idParams,
      body: z.strictObject({ reason: z.enum(REVIEW_REPORT_REASONS), note }),
    }),
    async (req, res) => {
      const review = await reviews.hide(req.user, req.validated.params.id, {
        reason: req.body.reason,
        note: cleanText(req.body.note),
      });
      res.json({ review: customerReview(review, env.BUSINESS_NAME) });
    },
  );

  router.post(
    '/reviews/:id/restore',
    validate({ params: idParams, body: z.strictObject({ note }) }),
    async (req, res) => {
      const review = await reviews.restore(req.user, req.validated.params.id, {
        note: cleanText(req.body.note),
      });
      res.json({ review: customerReview(review, env.BUSINESS_NAME) });
    },
  );

  // ---- reported conversations ------------------------------------------------------------------

  router.get(
    '/conversations/:id',
    validate({
      params: idParams,
      query: z.object({
        reason: reasonText,
        before: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(50).default(30),
      }),
    }),
    async (req, res) => {
      const view = await messaging.moderationView(
        req.user,
        req.validated.params.id,
        req.validated.query,
      );
      res.json({
        conversation: {
          id: String(view.conversation._id),
          status: view.conversation.status,
          context: { kind: view.conversation.context.kind, label: view.conversation.context.label },
          customer: { name: view.conversation.customerName },
        },
        reports: view.reports.map(reportView),
        items: view.items.map((m) => ({
          id: String(m._id),
          seq: m.seq,
          senderRole: m.senderRole,
          body: m.body,
          hidden: Boolean(m.hidden?.at),
          createdAt: m.createdAt,
        })),
        hasMore: view.hasMore,
      });
    },
  );

  for (const [path, locked] of [
    ['lock', true],
    ['unlock', false],
  ]) {
    router.post(
      `/conversations/:id/${path}`,
      validate({ params: idParams, body: z.strictObject({ reason: reasonText }) }),
      async (req, res) => {
        const doc = await messaging.setLocked(
          req.user,
          req.validated.params.id,
          locked,
          cleanText(req.body.reason),
        );
        res.json({ conversation: { id: String(doc._id), status: doc.status } });
      },
    );
  }

  router.post(
    '/messages/:id/hide',
    validate({ params: idParams, body: z.strictObject({ reason: reasonText }) }),
    async (req, res) => {
      const message = await messaging.hideMessage(
        req.user,
        req.validated.params.id,
        cleanText(req.body.reason),
      );
      res.json({ message: { id: String(message._id), hidden: true } });
    },
  );

  return router;
}
