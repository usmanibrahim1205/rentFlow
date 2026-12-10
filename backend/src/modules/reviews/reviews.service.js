import mongoose from 'mongoose';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { cleanText, publicDisplayName } from '../../utils/text.js';
import { recordEvent } from '../automation/events.js';
import { catalogService } from '../inventory/catalog.service.js';
import { Report } from '../moderation/report.model.js';
import { packagesService } from '../packages/packages.js';
import { Reservation } from '../reservations/reservation.model.js';
import { Review, ReviewAudit, SHOP_KEY } from './review.model.js';

/**
 * Batch C: verified reviews.
 *
 * Eligibility is read from the authoritative reservation: the review's rental must belong
 * to the signed-in customer and be `completed`; the target must be an equipment item or a
 * package of THAT rental, or the shop. Pending, confirmed, active, rejected, cancelled and
 * expired rentals never qualify. The unique index {reservation, targetType, target} makes
 * "one review per rental and target" hold under any concurrency.
 *
 * Aggregates (average, count, distribution) are computed on every read from published
 * records only, through a covering index — there is no cached counter to drift.
 */

const { ObjectId } = mongoose.Types;
const ELIGIBLE_STATUS = 'completed';
const ELIGIBLE_LIST_LIMIT = 50;

const audit = (session, review, action, actor, actorRole, extra = {}) =>
  ReviewAudit.create(
    [
      {
        review: review._id,
        action,
        actor: actor._id ?? actor,
        actorRole,
        at: new Date(),
        ...extra,
      },
    ],
    { session },
  );

// ---- aggregates ----------------------------------------------------------------------------

/** { average, count, distribution: {1..5} } from published reviews of one target. */
export async function ratingSummary(targetType, target) {
  const rows = await Review.aggregate([
    { $match: { targetType, target: target ?? null, status: 'published' } },
    { $group: { _id: '$rating', n: { $sum: 1 } } },
  ]);
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let count = 0;
  let sum = 0;
  for (const row of rows) {
    distribution[row._id] = row.n;
    count += row.n;
    sum += row._id * row.n;
  }
  return {
    average: count > 0 ? Math.round((sum / count) * 10) / 10 : null,
    count,
    distribution,
  };
}

const SORTS = {
  recent: { publishedAt: -1, _id: -1 },
  highest: { rating: -1, publishedAt: -1, _id: -1 },
  lowest: { rating: 1, publishedAt: -1, _id: -1 },
};

// ---- target resolution ------------------------------------------------------------------------

/** Public listing → { targetType, target, name, slug } (404 when not publicly visible). */
export async function resolvePublicTarget(targetType, slug) {
  if (targetType === 'shop') return { targetType, target: null, name: null, slug: null };
  if (targetType === 'equipment') {
    const doc = await catalogService.getEquipment(slug);
    return { targetType, target: doc._id, name: doc.name, slug: doc.slug };
  }
  const pkg = await packagesService.getPublic(slug);
  return { targetType, target: pkg._id, name: pkg.name, slug: pkg.slug };
}

/** The review target inside one rental, or a 422 when the rental did not include it. */
function targetInRental(reservation, targetType, slug, shopName) {
  if (targetType === 'shop') return { target: null, name: shopName, slug: null };
  if (targetType === 'equipment') {
    const item = reservation.items.find((i) => i.equipmentSlug === slug);
    if (item) return { target: item.equipment, name: item.equipmentName, slug: item.equipmentSlug };
  } else {
    const pkg = (reservation.packages ?? []).find((p) => p.slug === slug);
    if (pkg) return { target: pkg.package, name: pkg.name, slug: pkg.slug };
  }
  throw new ApiError(
    422,
    'REVIEW_TARGET_NOT_IN_RENTAL',
    `This rental did not include that ${targetType}. You can review only what you rented.`,
  );
}

/** Every reviewable target of one completed rental (distinct equipment, packages, shop). */
function targetsOf(reservation, shopName) {
  const seen = new Set();
  const targets = [{ targetType: 'shop', target: null, name: shopName, slug: null }];
  for (const pkg of reservation.packages ?? []) {
    const key = `package:${pkg.package}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ targetType: 'package', target: pkg.package, name: pkg.name, slug: pkg.slug });
  }
  for (const item of reservation.items) {
    const key = `equipment:${item.equipment}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({
      targetType: 'equipment',
      target: item.equipment,
      name: item.equipmentName,
      slug: item.equipmentSlug,
    });
  }
  return targets;
}

const sameTarget = (review, t) =>
  review.targetType === t.targetType && String(review.target ?? '') === String(t.target ?? '');

// ---- service -------------------------------------------------------------------------------------

export function createReviewService({ env }) {
  const shopName = env.BUSINESS_NAME;

  async function loadOwnCompletedRental(customer, reference) {
    const reservation = await Reservation.findOne(
      { customer: customer._id, reference },
      { reference: 1, status: 1, items: 1, packages: 1, completion: 1 },
    ).lean();
    // Another customer's rental answers exactly like a missing one.
    if (!reservation) throw ApiError.notFound('Rental not found');
    if (reservation.status !== ELIGIBLE_STATUS) {
      throw new ApiError(
        409,
        'RENTAL_NOT_COMPLETED',
        'You can review a rental once it is completed.',
      );
    }
    return reservation;
  }

  async function eligible(customer) {
    const rentals = await Reservation.find(
      { customer: customer._id, status: ELIGIBLE_STATUS },
      { reference: 1, items: 1, packages: 1, completion: 1, startAt: 1, endAt: 1 },
    )
      .sort({ 'completion.at': -1, _id: -1 })
      .limit(ELIGIBLE_LIST_LIMIT)
      .lean();
    const reviews = rentals.length
      ? await Review.find(
          { customer: customer._id, reservation: op({ $in: rentals.map((r) => r._id) }) },
          { reservation: 1, targetType: 1, target: 1, status: 1, rating: 1, moderation: 1 },
        ).lean()
      : [];
    let pending = 0;
    const items = rentals.map((rental) => {
      const mine = reviews.filter((r) => String(r.reservation) === String(rental._id));
      const targets = targetsOf(rental, shopName).map((t) => {
        const review = mine.find((r) => sameTarget(r, t));
        const reviewable = !review || (review.status === 'deleted' && !review.moderation?.hiddenAt);
        if (reviewable) pending += 1;
        return {
          targetType: t.targetType,
          slug: t.slug,
          name: t.name,
          review:
            review && review.status !== 'deleted'
              ? { id: String(review._id), status: review.status, rating: review.rating }
              : null,
          canReview: reviewable,
        };
      });
      return {
        reference: rental.reference,
        completedAt: rental.completion?.at ?? null,
        startAt: rental.startAt,
        endAt: rental.endAt,
        targets,
      };
    });
    return { items, pending };
  }

  async function create(
    customer,
    { reservation: reference, targetType, target: slug, rating, body },
  ) {
    const rental = await loadOwnCompletedRental(customer, reference);
    const t = targetInRental(rental, targetType, slug, shopName);
    const text = cleanText(body);
    const now = new Date();
    const fields = {
      targetType,
      target: t.target,
      shop: SHOP_KEY,
      targetName: t.name,
      targetSlug: t.slug,
      customer: customer._id,
      displayName: publicDisplayName(customer.fullName),
      reservation: rental._id,
      reservationReference: rental.reference,
      rentalCompletedAt: rental.completion?.at ?? null,
      rating,
      body: text,
    };
    try {
      return await runTransaction(async (session) => {
        const [review] = await Review.create(
          [{ ...fields, status: 'published', publishedAt: now }],
          { session },
        );
        await audit(session, review, 'created', customer, 'customer', {
          toStatus: 'published',
          detail: { rating, length: text.length },
        });
        await reviewEvent(session, 'review.created', review, customer);
        return { review, created: true };
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
    // The slot is taken: a concurrent or earlier review of this rental and target.
    const existing = await Review.findOne({
      reservation: rental._id,
      targetType,
      target: t.target,
    });
    if (existing?.status === 'deleted' && !existing.moderation?.hiddenAt) {
      // The author deleted it earlier: the same record is published again.
      return runTransaction(async (session) => {
        const review = await Review.findOneAndUpdate(
          { _id: existing._id, status: 'deleted', customer: customer._id },
          {
            $set: {
              rating,
              body: text,
              displayName: fields.displayName,
              status: 'published',
              publishedAt: now,
              editedAt: null,
              deletedAt: null,
              response: null,
            },
          },
          { session, returnDocument: 'after' },
        );
        if (!review) throw reviewExists(existing);
        await audit(session, review, 'republished', customer, 'customer', {
          fromStatus: 'deleted',
          toStatus: 'published',
          detail: { rating, length: text.length },
        });
        await reviewEvent(session, 'review.created', review, customer);
        return { review, created: true };
      });
    }
    throw reviewExists(existing);
  }

  function reviewExists(existing) {
    if (existing?.moderation?.hiddenAt && existing.status !== 'published') {
      return new ApiError(
        409,
        'REVIEW_MODERATED',
        'Your review of this rental was hidden by moderation and cannot be written again.',
      );
    }
    return new ApiError(409, 'REVIEW_EXISTS', 'You have already reviewed this for this rental.', {
      reviewId: existing ? String(existing._id) : null,
    });
  }

  async function ownReview(customer, id, session) {
    const query = Review.findOne({
      _id: id,
      customer: customer._id,
      status: op({ $ne: 'deleted' }),
    });
    const review = await (session ? query.session(session) : query);
    if (!review) throw ApiError.notFound('Review not found');
    return review;
  }

  function update(customer, id, { rating, body }) {
    return runTransaction(async (session) => {
      const review = await ownReview(customer, id, session);
      if (review.status === 'hidden') {
        throw new ApiError(409, 'REVIEW_HIDDEN', 'A review hidden by moderation cannot be edited.');
      }
      const before = review.rating;
      if (rating !== undefined) review.rating = rating;
      if (body !== undefined) review.body = cleanText(body);
      review.editedAt = new Date();
      await review.save({ session });
      await audit(session, review, 'edited', customer, 'customer', {
        detail: { ratingBefore: before, rating: review.rating, length: review.body.length },
      });
      return review;
    });
  }

  function remove(customer, id) {
    return runTransaction(async (session) => {
      const review = await ownReview(customer, id, session);
      const from = review.status;
      review.status = 'deleted';
      review.body = '';
      review.response = null;
      review.deletedAt = new Date();
      await review.save({ session });
      await audit(session, review, 'deleted', customer, 'customer', {
        fromStatus: from,
        toStatus: 'deleted',
      });
      return review;
    });
  }

  async function listMine(customer, { page, limit }) {
    const filter = { customer: customer._id, status: op({ $ne: 'deleted' }) };
    const [items, total] = await Promise.all([
      Review.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Review.countDocuments(filter),
    ]);
    return { items, pagination: pagination(page, limit, total) };
  }

  async function listPublic(targetType, slug, { sort, rating, page, limit }) {
    const t = await resolvePublicTarget(targetType, slug);
    const filter = { targetType, target: t.target, status: 'published', ...(rating && { rating }) };
    const [summary, items, total] = await Promise.all([
      ratingSummary(targetType, t.target),
      Review.find(filter)
        .sort(SORTS[sort] ?? SORTS.recent)
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      rating ? Review.countDocuments(filter) : null,
    ]);
    return {
      target: { type: targetType, name: t.name ?? shopName, slug: t.slug },
      summary,
      items,
      pagination: pagination(page, limit, total ?? summary.count),
    };
  }

  async function listForVendor({ targetType, status, rating, reported, page, limit }) {
    const filter = {
      ...(targetType && { targetType }),
      ...(status === 'all'
        ? { status: op({ $in: ['published', 'hidden'] }) }
        : { status: status ?? 'published' }),
      ...(rating && { rating }),
      ...(reported && { openReports: op({ $gt: 0 }) }),
    };
    const [items, total] = await Promise.all([
      Review.find(filter)
        .sort({ publishedAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
      Review.countDocuments(filter),
    ]);
    return { items, pagination: pagination(page, limit, total) };
  }

  // ---- shop responses -------------------------------------------------------------------------

  function respond(vendor, id, { body }) {
    return runTransaction(async (session) => {
      const review = await Review.findOne({ _id: id, status: 'published' }).session(session);
      if (!review) throw ApiError.notFound('Review not found');
      const now = new Date();
      const text = cleanText(body);
      const created = !review.response;
      review.response = created
        ? { body: text, by: vendor._id, at: now, editedAt: null }
        : { body: text, by: vendor._id, at: review.response.at, editedAt: now };
      await review.save({ session });
      await audit(
        session,
        review,
        created ? 'response_created' : 'response_edited',
        vendor,
        'vendor',
        {
          detail: { length: text.length },
        },
      );
      if (created) await reviewEvent(session, 'review.responded', review, vendor);
      return review;
    });
  }

  function removeResponse(vendor, id) {
    return runTransaction(async (session) => {
      const review = await Review.findOne({
        _id: id,
        status: op({ $in: ['published', 'hidden'] }),
      }).session(session);
      if (!review) throw ApiError.notFound('Review not found');
      if (!review.response) throw new ApiError(409, 'NO_RESPONSE', 'This review has no response.');
      review.response = null;
      await review.save({ session });
      await audit(session, review, 'response_deleted', vendor, 'vendor');
      return review;
    });
  }

  // ---- reports ------------------------------------------------------------------------------------

  async function report(user, id, { reason, note }) {
    const review = await Review.findOne({ _id: id, status: 'published' }, { customer: 1 }).lean();
    if (!review) throw ApiError.notFound('Review not found');
    if (String(review.customer) === String(user._id)) {
      throw new ApiError(409, 'OWN_REVIEW', 'You cannot report your own review.');
    }
    try {
      return await runTransaction(async (session) => {
        const [doc] = await Report.create(
          [
            {
              subjectType: 'review',
              subject: review._id,
              reporter: user._id,
              reporterRole: user.role,
              reason,
              note: cleanText(note),
            },
          ],
          { session },
        );
        await Review.updateOne({ _id: review._id }, { $inc: { openReports: 1 } }, { session });
        await ReviewAudit.create(
          [
            {
              review: review._id,
              action: 'reported',
              actor: user._id,
              actorRole: user.role,
              reason,
              at: new Date(),
            },
          ],
          { session },
        );
        return { report: doc, duplicate: false };
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const existing = await Report.findOne({
        subjectType: 'review',
        subject: review._id,
        reporter: user._id,
        status: 'open',
      }).lean();
      return { report: existing, duplicate: true };
    }
  }

  // ---- moderation (moderator capability only; routes enforce it) ---------------------------------

  async function moderationDetail(id) {
    const review = await Review.findById(id).lean();
    if (!review) throw ApiError.notFound('Review not found');
    const [reports, history] = await Promise.all([
      Report.find({ subjectType: 'review', subject: review._id })
        .sort({ createdAt: -1 })
        .limit(50)
        .lean(),
      ReviewAudit.find({ review: review._id }).sort({ at: 1 }).limit(200).lean(),
    ]);
    return { review, reports, history };
  }

  function hide(moderator, id, { reason, note }) {
    return runTransaction(async (session) => {
      const review = await Review.findOne({ _id: id, status: 'published' }).session(session);
      if (!review) throw ApiError.notFound('Published review not found');
      // Moderation acts on reports, never on a rating alone, and never on the moderator's own
      // report only (a second person must have raised it).
      const open = await Report.find({ subjectType: 'review', subject: review._id, status: 'open' })
        .session(session)
        .lean();
      if (!open.some((r) => String(r.reporter) !== String(moderator._id))) {
        throw new ApiError(
          409,
          'REPORT_REQUIRED',
          'A review can be hidden only after someone else has reported it.',
        );
      }
      const now = new Date();
      review.status = 'hidden';
      review.moderation = { hiddenAt: now, hiddenBy: moderator._id, reason, restoredAt: null };
      review.openReports = 0;
      await review.save({ session });
      await Report.updateMany(
        { subjectType: 'review', subject: review._id, status: 'open' },
        {
          $set: {
            status: 'actioned',
            resolution: { by: moderator._id, at: now, action: 'hidden', note },
          },
        },
        { session },
      );
      await audit(session, review, 'hidden', moderator, 'moderator', {
        reason,
        note,
        fromStatus: 'published',
        toStatus: 'hidden',
      });
      return review;
    });
  }

  function restore(moderator, id, { note }) {
    return runTransaction(async (session) => {
      const review = await Review.findOne({ _id: id, status: 'hidden' }).session(session);
      if (!review) throw ApiError.notFound('Hidden review not found');
      review.status = 'published';
      // hiddenBy / reason stay as history; the audit trail has the full sequence.
      review.set('moderation.hiddenAt', null);
      review.set('moderation.restoredAt', new Date());
      await review.save({ session });
      await audit(session, review, 'restored', moderator, 'moderator', {
        note,
        fromStatus: 'hidden',
        toStatus: 'published',
      });
      return review;
    });
  }

  function dismissReviewReport(moderator, reportDoc, note, session) {
    return Promise.all([
      Review.updateOne(
        { _id: reportDoc.subject, openReports: op({ $gt: 0 }) },
        { $inc: { openReports: -1 } },
        { session },
      ),
      ReviewAudit.create(
        [
          {
            review: reportDoc.subject,
            action: 'report_dismissed',
            actor: moderator._id,
            actorRole: 'moderator',
            note,
            at: new Date(),
          },
        ],
        { session },
      ),
    ]);
  }

  return {
    eligible,
    create,
    update,
    remove,
    listMine,
    listPublic,
    listForVendor,
    respond,
    removeResponse,
    report,
    moderationDetail,
    hide,
    restore,
    dismissReviewReport,
    shopSummary: async () => ({ name: shopName, rating: await ratingSummary('shop', null) }),
  };
}

function reviewEvent(session, type, review, actor) {
  return recordEvent(session, {
    type,
    customer: review.customer,
    entity: { kind: 'review', id: review._id },
    actorType: actor.role === 'vendor' ? 'vendor' : 'customer',
    actor: actor._id,
    // Ids, rating and listing name only — never the review text.
    data: {
      reviewId: String(review._id),
      targetType: review.targetType,
      targetName: review.targetName,
      rating: review.rating,
    },
  });
}

const pagination = (page, limit, total) => ({
  page,
  limit,
  total,
  totalPages: Math.max(1, Math.ceil(total / limit)),
});

export const toObjectId = (value) => new ObjectId(String(value));
