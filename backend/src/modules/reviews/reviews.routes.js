import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { REVIEW_REPORT_REASONS, REPORT_NOTE_MAX } from '../moderation/report.model.js';
import { RESPONSE_BODY_MAX, REVIEW_BODY_MAX, REVIEW_BODY_MIN } from './review.model.js';

// ---- schemas -------------------------------------------------------------------------------

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const idParams = z.strictObject({ id: objectId });
const slug = z.string().trim().toLowerCase().min(1).max(80);
const slugParams = z.strictObject({ slug });
const rating = z.coerce
  .number({ error: 'Choose a rating from 1 to 5' })
  .int('Choose a whole-star rating')
  .min(1, 'Choose a rating from 1 to 5')
  .max(5, 'Choose a rating from 1 to 5');
const ratingStrict = z
  .number({ error: 'Choose a rating from 1 to 5' })
  .int('Choose a whole-star rating')
  .min(1, 'Choose a rating from 1 to 5')
  .max(5, 'Choose a rating from 1 to 5');
const body = z
  .string()
  .trim()
  .min(REVIEW_BODY_MIN, `Write at least ${REVIEW_BODY_MIN} characters`)
  .max(REVIEW_BODY_MAX, `Keep the review under ${REVIEW_BODY_MAX} characters`);

export const createReviewSchema = z
  .strictObject({
    reservation: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^RF-[A-Z0-9]{4,12}$/, 'Invalid rental reference'),
    targetType: z.enum(['equipment', 'package', 'shop']),
    target: slug.optional(),
    rating: ratingStrict,
    body,
  })
  .refine((v) => v.targetType === 'shop' || Boolean(v.target), {
    message: 'Choose what you are reviewing',
    path: ['target'],
  });
const updateReviewSchema = z
  .strictObject({ rating: ratingStrict.optional(), body: body.optional() })
  .refine((v) => v.rating !== undefined || v.body !== undefined, {
    message: 'Nothing to change',
  });
const listQuery = z.object({
  page: z.coerce.number().int().min(1).max(100).default(1),
  limit: z.coerce.number().int().min(1).max(20).default(10),
});
const publicListQuery = listQuery.extend({
  sort: z.enum(['recent', 'highest', 'lowest']).default('recent'),
  rating: rating.optional(),
});
const vendorListQuery = listQuery.extend({
  targetType: z.enum(['equipment', 'package', 'shop']).optional(),
  status: z.enum(['published', 'hidden', 'all']).default('published'),
  rating: rating.optional(),
  reported: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
});
const responseSchema = z.strictObject({
  body: z
    .string()
    .trim()
    .min(2, 'Write a response')
    .max(RESPONSE_BODY_MAX, `Keep the response under ${RESPONSE_BODY_MAX} characters`),
});
export const reviewReportSchema = z.strictObject({
  reason: z.enum(REVIEW_REPORT_REASONS),
  note: z.string().trim().max(REPORT_NOTE_MAX).optional().default(''),
});

// ---- serializers ------------------------------------------------------------------------------

/** Public view: privacy-safe name only — no customer id, no rental reference. */
export function publicReview(review, shopName) {
  return {
    id: String(review._id),
    rating: review.rating,
    body: review.body,
    displayName: review.displayName,
    verifiedRental: true,
    publishedAt: review.publishedAt,
    editedAt: review.editedAt,
    response: review.response
      ? {
          body: review.response.body,
          at: review.response.at,
          editedAt: review.response.editedAt,
          from: shopName,
        }
      : null,
  };
}

export function customerReview(review, shopName) {
  return {
    ...publicReview(review, shopName),
    targetType: review.targetType,
    target: { name: review.targetName, slug: review.targetSlug },
    reservation: review.reservationReference,
    status: review.status,
    hidden:
      review.status === 'hidden'
        ? { at: review.moderation?.hiddenAt, reason: review.moderation?.reason }
        : null,
    canEdit: review.status === 'published',
  };
}

export function vendorReview(review, shopName) {
  return {
    ...publicReview(review, shopName),
    targetType: review.targetType,
    target: { name: review.targetName, slug: review.targetSlug },
    reservation: review.reservationReference,
    status: review.status,
    openReports: review.openReports ?? 0,
    hidden:
      review.status === 'hidden'
        ? { at: review.moderation?.hiddenAt, reason: review.moderation?.reason }
        : null,
  };
}

// ---- rate limits --------------------------------------------------------------------------------

function perUser(env, name, { windowMs, limit }, message) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${name}:${req.user?._id ?? 'anonymous'}`,
    skip: () => env.isTest,
    handler: (req, res, next) => next(new ApiError(429, 'RATE_LIMITED', message)),
  });
}

// ---- routes ---------------------------------------------------------------------------------------

/** `/api/v1/catalog/...` — public, read-only, bounded pages. */
export function createPublicReviewRoutes({ reviews, env }) {
  const router = Router();
  const list = (targetType) => async (req, res) => {
    const result = await reviews.listPublic(
      targetType,
      req.validated.params?.slug,
      req.validated.query,
    );
    res.json({
      target: result.target,
      summary: result.summary,
      items: result.items.map((r) => publicReview(r, env.BUSINESS_NAME)),
      pagination: result.pagination,
    });
  };
  router.get(
    '/equipment/:slug/reviews',
    validate({ params: slugParams, query: publicListQuery }),
    list('equipment'),
  );
  router.get(
    '/packages/:slug/reviews',
    validate({ params: slugParams, query: publicListQuery }),
    list('package'),
  );
  router.get('/shop/reviews', validate({ query: publicListQuery }), list('shop'));
  router.get('/shop', async (req, res) => {
    res.json({ shop: await reviews.shopSummary() });
  });
  return router;
}

export function createCustomerReviewRoutes({ reviews, env }) {
  const router = Router();
  const writeLimit = perUser(
    env,
    'review-write',
    { windowMs: 60 * 60 * 1000, limit: 30 },
    'Too many review changes. Try again later.',
  );
  const reportLimit = perUser(
    env,
    'review-report',
    { windowMs: 60 * 60 * 1000, limit: 20 },
    'Too many reports. Try again later.',
  );
  const view = (r) => customerReview(r, env.BUSINESS_NAME);
  router.use('/reviews', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/reviews/eligible', async (req, res) => {
    res.json(await reviews.eligible(req.user));
  });
  router.get('/reviews', validate({ query: listQuery }), async (req, res) => {
    const { items, pagination } = await reviews.listMine(req.user, req.validated.query);
    res.json({ items: items.map(view), pagination });
  });
  router.post('/reviews', writeLimit, validate({ body: createReviewSchema }), async (req, res) => {
    const { review } = await reviews.create(req.user, req.body);
    res.status(201).json({ review: view(review) });
  });
  router.patch(
    '/reviews/:id',
    writeLimit,
    validate({ params: idParams, body: updateReviewSchema }),
    async (req, res) => {
      res.json({ review: view(await reviews.update(req.user, req.validated.params.id, req.body)) });
    },
  );
  router.delete('/reviews/:id', writeLimit, validate({ params: idParams }), async (req, res) => {
    await reviews.remove(req.user, req.validated.params.id);
    res.status(204).end();
  });
  router.post(
    '/reviews/:id/report',
    reportLimit,
    validate({ params: idParams, body: reviewReportSchema }),
    async (req, res) => {
      const { duplicate } = await reviews.report(req.user, req.validated.params.id, req.body);
      res.status(duplicate ? 200 : 201).json({ reported: true, duplicate });
    },
  );
  return router;
}

export function createVendorReviewRoutes({ reviews, env }) {
  const router = Router();
  const view = (r) => vendorReview(r, env.BUSINESS_NAME);
  router.use('/reviews', (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/reviews', validate({ query: vendorListQuery }), async (req, res) => {
    const [{ items, pagination }, shop] = await Promise.all([
      reviews.listForVendor(req.validated.query),
      reviews.shopSummary(),
    ]);
    res.json({ items: items.map(view), pagination, shop });
  });
  router.put(
    '/reviews/:id/response',
    validate({ params: idParams, body: responseSchema }),
    async (req, res) => {
      res.json({
        review: view(await reviews.respond(req.user, req.validated.params.id, req.body)),
      });
    },
  );
  router.delete('/reviews/:id/response', validate({ params: idParams }), async (req, res) => {
    res.json({ review: view(await reviews.removeResponse(req.user, req.validated.params.id)) });
  });
  router.post(
    '/reviews/:id/report',
    validate({ params: idParams, body: reviewReportSchema }),
    async (req, res) => {
      const { duplicate } = await reviews.report(req.user, req.validated.params.id, req.body);
      res.status(duplicate ? 200 : 201).json({ reported: true, duplicate });
    },
  );
  return router;
}
