import { op } from '../../../../utils/query.js';
import { RESPONSE_BODY_MAX, Review } from '../../../reviews/review.model.js';
import { VENDOR_ROUTES, link } from '../../blocks.js';
import { escapeRegex, pktDate } from '../../common.js';
import { clarify, fingerprint, needs, text } from '../common.js';

/**
 * Review responses — published by the EXISTING `reviews.respond` (published reviews only,
 * audit record, `review.responded` event). Flo may draft the reply from the actual review;
 * it never hides reviews, changes ratings or writes customer feedback.
 */

const reviewsLink = link('Open reviews', VENDOR_ROUTES.reviews());

async function findReview({ customer, equipment, rating, contains, reference, id }) {
  const clauses = [{ status: 'published' }];
  if (id) clauses.push({ _id: id });
  if (reference) clauses.push({ reservationReference: String(reference).toUpperCase() });
  if (customer) clauses.push({ displayName: new RegExp(escapeRegex(customer), 'i') });
  if (equipment) clauses.push({ targetName: new RegExp(escapeRegex(equipment), 'i') });
  if (rating) clauses.push({ rating });
  if (contains) clauses.push({ body: new RegExp(escapeRegex(String(contains).slice(0, 60)), 'i') });
  if (clauses.length === 1)
    return needs(
      'review',
      'Ask which review (customer name, equipment, rating or a phrase from it).',
    );
  const found = await Review.find({ $and: clauses }).sort({ publishedAt: -1 }).limit(8).lean();
  if (found.length === 1) return { review: found[0] };
  if (!found.length)
    return needs(
      'review',
      'No published review matches. Ask the vendor to describe it differently.',
    );
  return clarify(
    'review',
    found.map((r) => ({
      customer: text(r.displayName, 60),
      about: text(r.targetName, 60) || 'the shop',
      rating: r.rating,
      date: pktDate(r.publishedAt),
      excerpt: text(r.body, 80),
    })),
  );
}

const reviewState = async (id) => {
  const r = await Review.findById(id).lean();
  return r
    ? fingerprint({
        status: r.status,
        edited: r.editedAt,
        response: r.response?.body ?? null,
        body: r.body,
      })
    : 'gone';
};

export const replyReview = {
  kind: 'reply_review',
  label: 'Reply to review',
  confirmLabel: 'Publish reply',
  async prepare({ review: query = {}, reply }) {
    const found = await findReview(query);
    if (!found.review) return found;
    const r = found.review;
    const body = String(reply ?? '').trim();
    if (body.length < 2)
      return needs('reply', 'Draft a reply from the review text and show it, or ask what to say.', {
        review: { rating: r.rating, text: text(r.body, 600), customer: text(r.displayName, 60) },
      });
    if (body.length > RESPONSE_BODY_MAX)
      return needs('reply', `Keep the reply under ${RESPONSE_BODY_MAX} characters.`);
    return {
      ready: {
        subject: `review:${r._id}:response`,
        target: {
          type: 'review',
          id: String(r._id),
          label: `Review by ${text(r.displayName, 60)}`,
        },
        params: { reviewId: String(r._id), body },
        preview: {
          title: `Reply to ${text(r.displayName, 60)}'s ${r.rating}-star review`,
          facts: [
            { label: 'Customer', value: text(r.displayName, 60) },
            { label: 'About', value: text(r.targetName, 80) || 'The shop' },
            { label: 'Rating', value: `${r.rating} of 5` },
            { label: 'Published', value: pktDate(r.publishedAt) },
          ],
          notes: [
            { label: 'Review', body: text(r.body, 2000) || '(rating only, no text)' },
            ...(r.response?.body
              ? [{ label: 'Current reply (will be replaced)', body: text(r.response.body, 1500) }]
              : []),
            { label: 'Proposed reply', body, emphasis: true },
          ],
          effects: [
            'The reply is published under the review for everyone to see.',
            ...(r.response ? [] : ['The customer is notified in the app.']),
            'The review and its rating are not changed.',
          ],
          links: [reviewsLink],
        },
        baseline: await reviewState(r._id),
      },
    };
  },
  state: (proposal) => reviewState(proposal.params.reviewId),
  async execute(proposal, ctx) {
    await ctx.services.reviews.respond(ctx.user, proposal.params.reviewId, {
      body: proposal.params.body,
    });
    return { message: 'Your reply is published under the review.', links: [reviewsLink] };
  },
  async recover(proposal, ctx) {
    const r = await Review.findOne({
      _id: proposal.params.reviewId,
      status: op({ $in: ['published'] }),
    }).lean();
    if (!r) return null;
    return r.response?.body === proposal.params.body &&
      String(r.response.by) === String(ctx.user._id)
      ? { applied: true, result: { message: 'Your reply is published under the review.' } }
      : { applied: false };
  },
};
