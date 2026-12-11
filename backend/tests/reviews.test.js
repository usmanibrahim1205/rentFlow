/**
 * Batch C: verified reviews, rating aggregates, shop responses and review moderation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BusinessEvent,
  Notification,
  NotificationJob,
} from '../src/modules/automation/automation.models.js';
import { processEvents } from '../src/modules/automation/worker.js';
import { Report } from '../src/modules/moderation/report.model.js';
import { Reservation } from '../src/modules/reservations/reservation.model.js';
import { Review, ReviewAudit } from '../src/modules/reviews/review.model.js';
import { connectTestDatabase, dropTestDatabase, testEnv } from './helpers.js';
import { createInventoryApp, expectStatus, signedIn } from './inventoryHelpers.js';
import {
  booked,
  complete,
  completedEquipmentRental,
  grantModerator,
  makePackage,
  oid,
  pendingRental,
} from './batchCHelpers.js';
import { selection } from './reservationHelpers.js';

let app;
let cleanup;
let vendor;
let moderator;
let customer;
let other;
let rental; // a completed equipment rental of `customer`

const review = (overrides = {}) => ({
  reservation: rental.reference,
  targetType: 'equipment',
  target: rental.stock.equipment.slug,
  rating: 4,
  body: 'Sharp lens, clean sensor, easy pickup.',
  ...overrides,
});
const publicReviews = (slug, query = '') =>
  app && customer.get(`/catalog/equipment/${slug}/reviews${query}`);

beforeAll(async () => {
  await connectTestDatabase();
  ({ app, cleanup } = await createInventoryApp());
  vendor = await signedIn(app, 'vendor');
  moderator = await signedIn(app, 'vendor');
  await grantModerator(moderator);
  customer = await signedIn(app, 'customer');
  other = await signedIn(app, 'customer');
  rental = await completedEquipmentRental(vendor, customer);
});

afterAll(async () => {
  await dropTestDatabase();
  await cleanup();
});

describe('eligibility', () => {
  it('lists the reviewable targets of completed rentals only', async () => {
    const pending = await pendingRental(vendor, customer, 100);
    const res = await expectStatus(customer.get('/customer/reviews/eligible'), 200);
    const refs = res.body.items.map((i) => i.reference);
    expect(refs).toContain(rental.reference);
    expect(refs).not.toContain(pending.reference);
    const entry = res.body.items.find((i) => i.reference === rental.reference);
    expect(entry.targets.map((t) => t.targetType).sort()).toEqual(['equipment', 'shop']);
    expect(entry.targets.every((t) => t.canReview)).toBe(true);
    expect(res.headers['cache-control']).toMatch(/no-store/);
  });

  it.each(['pending_confirmation', 'confirmed', 'active', 'rejected', 'cancelled', 'expired'])(
    'refuses a %s rental',
    async (status) => {
      const pending = await pendingRental(vendor, customer, 200 + Math.floor(Math.random() * 500));
      if (status !== 'pending_confirmation') {
        await Reservation.updateOne({ _id: oid(pending.id) }, { $set: { status } });
      }
      const res = await expectStatus(
        customer.post('/customer/reviews', {
          reservation: pending.reference,
          targetType: 'equipment',
          target: pending.stock.equipment.slug,
          rating: 5,
          body: 'Should not be allowed yet.',
        }),
        409,
      );
      expect(res.body.error.code).toBe('RENTAL_NOT_COMPLETED');
    },
  );

  it("refuses another customer's rental and equipment that was not rented", async () => {
    const res = await expectStatus(other.post('/customer/reviews', review()), 404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    const unrelated = await pendingRental(vendor, other, 900);
    const wrong = await expectStatus(
      customer.post('/customer/reviews', review({ target: unrelated.stock.equipment.slug })),
      422,
    );
    expect(wrong.body.error.code).toBe('REVIEW_TARGET_NOT_IN_RENTAL');
    const pkg = await expectStatus(
      customer.post('/customer/reviews', review({ targetType: 'package', target: 'no-such-kit' })),
      422,
    );
    expect(pkg.body.error.code).toBe('REVIEW_TARGET_NOT_IN_RENTAL');
  });

  it('vendors and anonymous users cannot write verified reviews', async () => {
    expect((await vendor.post('/customer/reviews', review())).status).toBe(403);
    const anon = (await import('./inventoryHelpers.js')).client(app);
    expect((await anon.post('/customer/reviews', review())).status).toBe(401);
  });
});

describe('writing reviews', () => {
  it('validates the rating and text', async () => {
    for (const rating of [0, 6, 3.5, '5', null]) {
      const res = await customer.post('/customer/reviews', review({ rating }));
      expect(res.status, String(rating)).toBe(422);
    }
    expect((await customer.post('/customer/reviews', review({ body: 'short' }))).status).toBe(422);
    expect(
      (await customer.post('/customer/reviews', review({ body: 'x'.repeat(2001) }))).status,
    ).toBe(422);
    expect(
      (await customer.post('/customer/reviews', { ...review(), customer: 'someone' })).status,
    ).toBe(422);
  });

  it('allows exactly one review per rental and target under concurrent submissions', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () => customer.post('/customer/reviews', review({ rating: 4 }))),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(5);
    expect(
      await Review.countDocuments({ reservation: oid(rental.id), targetType: 'equipment' }),
    ).toBe(1);
    const created = results.find((r) => r.status === 201).body.review;
    expect(created).toMatchObject({
      rating: 4,
      verifiedRental: true,
      displayName: 'Test C.',
      status: 'published',
      reservation: rental.reference,
    });
  });

  it('shows published reviews with an accurate summary, no private fields', async () => {
    const res = await expectStatus(publicReviews(rental.stock.equipment.slug), 200);
    expect(res.body.summary).toEqual({
      average: 4,
      count: 1,
      distribution: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 0 },
    });
    expect(res.body.items).toHaveLength(1);
    const text = JSON.stringify(res.body);
    for (const leak of [rental.reference, 'customer', '@example.test', 'reservation']) {
      expect(text.includes(leak), leak).toBe(false);
    }
  });

  it('keeps an honest empty state for unreviewed listings', async () => {
    const { pkg } = await makePackage(vendor);
    const res = await expectStatus(customer.get(`/catalog/packages/${pkg.slug}/reviews`), 200);
    expect(res.body.summary).toEqual({
      average: null,
      count: 0,
      distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    });
    expect(res.body.items).toEqual([]);
    expect((await customer.get('/catalog/equipment/no-such-thing/reviews')).status).toBe(404);
  });

  it('updates aggregates on edit and delete, and republishes on the same record', async () => {
    const mine = await expectStatus(customer.get('/customer/reviews'), 200);
    const id = mine.body.items.find((r) => r.targetType === 'equipment').id;
    await expectStatus(customer.patch(`/customer/reviews/${id}`, { rating: 2 }), 200);
    let res = await publicReviews(rental.stock.equipment.slug);
    expect(res.body.summary).toMatchObject({ average: 2, count: 1 });

    // Another customer cannot touch it.
    expect((await other.patch(`/customer/reviews/${id}`, { rating: 5 })).status).toBe(404);
    expect((await other.delete(`/customer/reviews/${id}`)).status).toBe(404);

    await expectStatus(customer.delete(`/customer/reviews/${id}`), 204);
    res = await publicReviews(rental.stock.equipment.slug);
    expect(res.body.summary.count).toBe(0);
    const stored = await Review.findById(id).lean();
    expect(stored).toMatchObject({ status: 'deleted', body: '' });

    const again = await expectStatus(
      customer.post('/customer/reviews', review({ rating: 5 })),
      201,
    );
    expect(again.body.review.id).toBe(id);
    res = await publicReviews(rental.stock.equipment.slug);
    expect(res.body.summary).toMatchObject({ average: 5, count: 1 });
    const actions = (await ReviewAudit.find({ review: oid(id) }).lean()).map((a) => a.action);
    expect(actions).toEqual(['created', 'edited', 'deleted', 'republished']);
    // No review text is copied into the audit trail.
    expect(JSON.stringify(await ReviewAudit.find({ review: oid(id) }).lean())).not.toMatch(
      /Sharp lens/,
    );
  });

  it('sorts, filters by rating and bounds pages', async () => {
    const stock = rental.stock;
    for (const rating of [1, 3]) {
      const extra = await completedEquipmentRental(vendor, customer, { stock });
      await expectStatus(
        customer.post('/customer/reviews', {
          reservation: extra.reference,
          targetType: 'equipment',
          target: stock.equipment.slug,
          rating,
          body: `A ${rating}-star experience overall.`,
        }),
        201,
      );
    }
    const lowest = await publicReviews(stock.equipment.slug, '?sort=lowest');
    expect(lowest.body.items.map((r) => r.rating)).toEqual([1, 3, 5]);
    const highest = await publicReviews(stock.equipment.slug, '?sort=highest');
    expect(highest.body.items.map((r) => r.rating)).toEqual([5, 3, 1]);
    const threes = await publicReviews(stock.equipment.slug, '?rating=3');
    expect(threes.body.items.map((r) => r.rating)).toEqual([3]);
    expect(threes.body.pagination.total).toBe(1);
    expect(threes.body.summary.count).toBe(3); // summary is never filtered
    expect(lowest.body.summary.average).toBe(3);
    expect((await publicReviews(stock.equipment.slug, '?limit=500')).status).toBe(422);
  });

  it('stores markup as inert text and strips control characters', async () => {
    const res = await expectStatus(
      customer.post('/customer/reviews', {
        reservation: rental.reference,
        targetType: 'shop',
        rating: 5,
        body: '<script>alert(1)</script>\u0000 <img src=x onerror=alert(2)> ‮great staff',
      }),
      201,
    );
    expect(res.body.review.body).toBe(
      '<script>alert(1)</script> <img src=x onerror=alert(2)> great staff',
    );
    const shop = await expectStatus(customer.get('/catalog/shop/reviews'), 200);
    expect(shop.headers['content-type']).toMatch(/application\/json/);
    expect(shop.body.items[0].body).toContain('<script>');
  });
});

describe('product, package and shop ratings stay separate', () => {
  it('a package review is not an equipment review, and the shop rating is independent', async () => {
    const { pkg, stock } = await makePackage(vendor);
    const rentalOfPackage = await booked(
      customer,
      selection({ packages: [{ package: pkg.slug, quantity: 1 }] }),
    );
    await complete(vendor, rentalOfPackage.id);
    await expectStatus(
      customer.post('/customer/reviews', {
        reservation: rentalOfPackage.reference,
        targetType: 'package',
        target: pkg.slug,
        rating: 1,
        body: 'The kit was missing a cable.',
      }),
      201,
    );
    const pkgReviews = await customer.get(`/catalog/packages/${pkg.slug}/reviews`);
    expect(pkgReviews.body.summary).toMatchObject({ average: 1, count: 1 });
    const equipmentReviews = await publicReviews(stock.equipment.slug);
    expect(equipmentReviews.body.summary.count).toBe(0);
    const shop = await expectStatus(customer.get('/catalog/shop'), 200);
    expect(shop.body.shop.rating).toMatchObject({ average: 5, count: 1 });
    expect(shop.body.shop.name).toBe('RentFlow');
  });
});

describe('shop responses', () => {
  let target;
  beforeAll(async () => {
    const list = await expectStatus(vendor.get('/vendor/reviews?targetType=shop'), 200);
    target = list.body.items[0];
  });

  it('staff respond publicly; customers cannot; nobody but the author changes the review', async () => {
    expect(
      (await customer.put(`/vendor/reviews/${target.id}/response`, { body: 'Hi' })).status,
    ).toBe(403);
    const res = await expectStatus(
      vendor.put(`/vendor/reviews/${target.id}/response`, { body: 'Thank you <b>so</b> much!' }),
      200,
    );
    expect(res.body.review.response).toMatchObject({
      body: 'Thank you <b>so</b> much!',
      from: 'RentFlow',
    });
    // Editing the response keeps the original time and records the edit.
    const edited = await expectStatus(
      vendor.put(`/vendor/reviews/${target.id}/response`, { body: 'Thank you!' }),
      200,
    );
    expect(edited.body.review.response.editedAt).toBeTruthy();
    expect(edited.body.review.rating).toBe(5);
    // Staff have no way to edit or delete the customer's text.
    expect((await vendor.patch(`/customer/reviews/${target.id}`, { rating: 1 })).status).toBe(403);
    expect((await vendor.delete(`/customer/reviews/${target.id}`)).status).toBe(403);
    expect((await vendor.patch(`/vendor/reviews/${target.id}`, { rating: 1 })).status).toBe(404);

    await expectStatus(vendor.delete(`/vendor/reviews/${target.id}/response`), 200);
    const actions = (await ReviewAudit.find({ review: oid(target.id) }).lean()).map(
      (a) => a.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(['response_created', 'response_edited', 'response_deleted']),
    );
  });

  it('notifies in-app without review text, and only the first response', async () => {
    await expectStatus(
      vendor.put(`/vendor/reviews/${target.id}/response`, { body: 'Thanks again' }),
      200,
    );
    await processEvents({ env: testEnv() });
    const responded = await BusinessEvent.find({ type: 'review.responded' }).lean();
    expect(responded).toHaveLength(2); // two creations (one after the deletion above)
    const notes = await Notification.find({ type: 'review_response' }).lean();
    expect(notes.length).toBeGreaterThan(0);
    expect(JSON.stringify(notes)).not.toMatch(/Thanks again|Thank you/);
    expect(await NotificationJob.countDocuments({ template: 'review_response' })).toBe(0);
    const vendorNotes = await Notification.find({ type: 'vendor_new_review' }).lean();
    expect(vendorNotes.length).toBeGreaterThan(0);
    expect(JSON.stringify(vendorNotes)).not.toMatch(/script|lens/);
    expect(JSON.stringify(await BusinessEvent.find({ type: /^review\./ }).lean())).not.toMatch(
      /Sharp lens|alert/,
    );
  });
});

describe('reporting and moderation', () => {
  let target;
  beforeAll(async () => {
    const res = await publicReviews(rental.stock.equipment.slug, '?sort=lowest');
    target = res.body.items[0]; // the 1-star review
  });

  it('only moderators reach the moderation area', async () => {
    expect((await vendor.get('/moderation/reports')).status).toBe(403);
    expect((await customer.get('/moderation/reports')).status).toBe(403);
    expect((await moderator.get('/moderation/reports')).status).toBe(200);
  });

  it('refuses to hide an unreported review (a low rating is not a reason)', async () => {
    const res = await expectStatus(
      moderator.post(`/moderation/reviews/${target.id}/hide`, { reason: 'offensive' }),
      409,
    );
    expect(res.body.error.code).toBe('REPORT_REQUIRED');
    // The moderator's own report alone is not enough either.
    await expectStatus(
      moderator.post(`/vendor/reviews/${target.id}/report`, { reason: 'offensive' }),
      201,
    );
    expect(
      (await moderator.post(`/moderation/reviews/${target.id}/hide`, { reason: 'offensive' })).body
        .error.code,
    ).toBe('REPORT_REQUIRED');
  });

  it('dedupes reports, refuses self-reports, validates reasons', async () => {
    expect(
      (await customer.post(`/customer/reviews/${target.id}/report`, { reason: 'spam' })).status,
    ).toBe(409);
    expect(
      (await other.post(`/customer/reviews/${target.id}/report`, { reason: 'rude' })).status,
    ).toBe(422);
    const first = await other.post(`/customer/reviews/${target.id}/report`, {
      reason: 'personal_information',
      note: 'Contains a phone number',
    });
    expect(first.status).toBe(201);
    const again = await other.post(`/customer/reviews/${target.id}/report`, { reason: 'spam' });
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect(await Report.countDocuments({ subject: oid(target.id), status: 'open' })).toBe(2);
  });

  it('hides and restores with an audit trail, and hidden reviews leave the aggregates', async () => {
    const before = (await publicReviews(rental.stock.equipment.slug)).body.summary;
    const hidden = await expectStatus(
      moderator.post(`/moderation/reviews/${target.id}/hide`, {
        reason: 'personal_information',
        note: 'Phone number in text',
      }),
      200,
    );
    expect(hidden.body.review.status).toBe('hidden');
    const after = (await publicReviews(rental.stock.equipment.slug)).body;
    expect(after.summary.count).toBe(before.count - 1);
    expect(after.items.map((r) => r.id)).not.toContain(target.id);
    expect(await Report.countDocuments({ subject: oid(target.id), status: 'open' })).toBe(0);

    const detail = await expectStatus(moderator.get(`/moderation/reviews/${target.id}`), 200);
    const hideEntry = detail.body.history.find((h) => h.action === 'hidden');
    expect(hideEntry).toMatchObject({
      actorRole: 'moderator',
      reason: 'personal_information',
      fromStatus: 'published',
      toStatus: 'hidden',
    });
    const stored = await ReviewAudit.findOne({ review: oid(target.id), action: 'hidden' }).lean();
    expect(String(stored.actor)).toBe(String((await grantModerator(moderator))._id));

    // The author sees it is hidden and cannot edit it; staff cannot respond to it.
    const mine = await customer.get('/customer/reviews');
    expect(mine.body.items.find((r) => r.id === target.id).hidden.reason).toBe(
      'personal_information',
    );
    expect((await customer.patch(`/customer/reviews/${target.id}`, { rating: 5 })).status).toBe(
      409,
    );
    expect((await vendor.put(`/vendor/reviews/${target.id}/response`, { body: 'Hi' })).status).toBe(
      404,
    );

    await expectStatus(
      moderator.post(`/moderation/reviews/${target.id}/restore`, { note: 'Edited' }),
      200,
    );
    expect((await publicReviews(rental.stock.equipment.slug)).body.summary.count).toBe(
      before.count,
    );
  });

  it('a hidden review cannot be deleted and written again to dodge moderation', async () => {
    await expectStatus(
      other.post(`/customer/reviews/${target.id}/report`, { reason: 'spam' }),
      201,
    );
    await expectStatus(
      moderator.post(`/moderation/reviews/${target.id}/hide`, { reason: 'spam' }),
      200,
    );
    await expectStatus(customer.delete(`/customer/reviews/${target.id}`), 204);
    const stored = await Review.findById(target.id).lean();
    const res = await customer.post('/customer/reviews', {
      reservation: stored.reservationReference,
      targetType: 'equipment',
      target: rental.stock.equipment.slug,
      rating: 1,
      body: 'Trying to post the same thing again.',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('REVIEW_MODERATED');
  });

  it('dismissing a report keeps the review and records it', async () => {
    const shopReview = (await vendor.get('/vendor/reviews?targetType=shop')).body.items[0];
    await expectStatus(
      other.post(`/customer/reviews/${shopReview.id}/report`, { reason: 'other' }),
      201,
    );
    const open = await moderator.get('/moderation/reports?subjectType=review');
    const report = open.body.items.find((r) => r.subject === shopReview.id);
    await expectStatus(
      moderator.post(`/moderation/reports/${report.id}/dismiss`, { note: 'Fine' }),
      200,
    );
    expect((await Review.findById(shopReview.id).lean()).openReports).toBe(0);
    expect(
      await ReviewAudit.countDocuments({ review: oid(shopReview.id), action: 'report_dismissed' }),
    ).toBe(1);
  });
});
