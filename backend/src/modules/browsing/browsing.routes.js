import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { objectId } from '../inventory/inventory.schemas.js';
import {
  LISTING_KINDS,
  MAX_RECENT,
  MAX_WISHLIST,
  RECENT_RETENTION_DAYS,
  RecentView,
  WishlistEntry,
} from './browsing.models.js';
import { describeListings, findAnyListing, findPublishedListing } from './listings.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const slug = z.string().trim().toLowerCase().max(80).regex(SLUG, 'Invalid listing');
const kind = z.enum(LISTING_KINDS);
const listingParams = z.object({ kind, slug });
const listingBody = z.strictObject({ kind, slug });

const importSchema = z.strictObject({
  items: z.array(listingBody).min(1).max(60),
});
const mergeSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        kind,
        slug,
        viewedAt: z.iso.datetime({ offset: true }).transform((v) => new Date(v)),
      }),
    )
    .max(MAX_RECENT),
});

const listingNotFound = () => ApiError.notFound('This listing is not in the catalogue');

/**
 * Customer wishlist and recently viewed listings (Batch A). Mounted inside the customer
 * portal router, so every route requires a signed-in customer, and every query is scoped
 * to `req.user._id` — no route takes a customer id, so one account can never read or
 * change another's lists.
 */
export function createCustomerBrowsingRoutes({ imageStorage }) {
  const router = Router();
  const writeLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 120,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `browsing:${req.user?._id ?? 'anonymous'}`,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many changes at once. Please slow down.')),
  });

  // ---- wishlist ------------------------------------------------------------------------

  async function wishlistView(customer) {
    const entries = await WishlistEntry.find({ customer })
      .sort({ createdAt: -1, _id: -1 })
      .limit(MAX_WISHLIST)
      .lean();
    const described = await describeListings(entries, imageStorage);
    return entries.map((entry, index) => ({
      id: String(entry._id),
      kind: entry.kind,
      savedAt: entry.createdAt,
      ...described[index],
    }));
  }

  /** Adds a published listing (idempotent). Returns { created }. */
  async function save(customer, listingKind, listing) {
    const key = { customer, kind: listingKind, target: listing._id };
    if (await WishlistEntry.exists(key)) return { created: false };
    if ((await WishlistEntry.countDocuments({ customer })) >= MAX_WISHLIST) {
      throw new ApiError(
        409,
        'WISHLIST_FULL',
        `Your wishlist can hold ${MAX_WISHLIST} items. Remove some to save more.`,
      );
    }
    try {
      await WishlistEntry.create(key);
      return { created: true };
    } catch (error) {
      if (error?.code === 11000) return { created: false }; // a concurrent save won
      throw error;
    }
  }

  router.get('/wishlist', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ items: await wishlistView(req.user._id), limit: MAX_WISHLIST });
  });

  router.put(
    '/wishlist/:kind/:slug',
    writeLimiter,
    validate({ params: listingParams }),
    async (req, res) => {
      const { kind: listingKind, slug: listingSlug } = req.validated.params;
      const listing = await findPublishedListing(listingKind, listingSlug);
      if (!listing) throw listingNotFound();
      const { created } = await save(req.user._id, listingKind, listing);
      res.status(created ? 201 : 200).json({ saved: { kind: listingKind, slug: listing.slug } });
    },
  );

  // Before `/:kind/:slug`: removes an entry whose listing may no longer exist.
  router.delete(
    '/wishlist/entries/:id',
    writeLimiter,
    validate({ params: z.object({ id: objectId('entry') }) }),
    async (req, res) => {
      await WishlistEntry.deleteOne({ _id: req.validated.params.id, customer: req.user._id });
      res.status(204).end();
    },
  );

  router.delete(
    '/wishlist/:kind/:slug',
    writeLimiter,
    validate({ params: listingParams }),
    async (req, res) => {
      const { kind: listingKind, slug: listingSlug } = req.validated.params;
      const listing = await findAnyListing(listingKind, listingSlug);
      if (listing) {
        await WishlistEntry.deleteOne({
          customer: req.user._id,
          kind: listingKind,
          target: listing._id,
        });
      }
      res.status(204).end(); // idempotent: removing something not saved is not an error
    },
  );

  // One-time import of the old device-only "saved" list, only when the customer asks.
  router.post(
    '/wishlist/import',
    writeLimiter,
    validate({ body: importSchema }),
    async (req, res) => {
      let added = 0;
      let skipped = 0;
      for (const item of req.body.items) {
        const listing = await findPublishedListing(item.kind, item.slug);
        if (!listing) {
          skipped += 1;
          continue;
        }
        try {
          if ((await save(req.user._id, item.kind, listing)).created) added += 1;
        } catch (error) {
          if (error?.code !== 'WISHLIST_FULL') throw error;
          skipped += 1;
        }
      }
      res.json({ added, skipped, items: await wishlistView(req.user._id) });
    },
  );

  // ---- recently viewed ------------------------------------------------------------------

  /** Keeps only the newest MAX_RECENT views for the customer. */
  async function trim(customer) {
    const stale = await RecentView.find({ customer }, { _id: 1 })
      .sort({ viewedAt: -1, _id: -1 })
      .skip(MAX_RECENT)
      .lean();
    if (stale.length) await RecentView.deleteMany({ _id: op({ $in: stale.map((d) => d._id) }) });
  }

  /** Upserts a view; an older timestamp never moves an existing entry backwards. */
  async function record(customer, listingKind, target, viewedAt) {
    try {
      await RecentView.updateOne(
        { customer, kind: listingKind, target },
        { $max: { viewedAt } },
        { upsert: true },
      );
    } catch (error) {
      if (error?.code !== 11000) throw error; // concurrent upsert of the same view
    }
  }

  router.get('/recently-viewed', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const since = new Date(Date.now() - RECENT_RETENTION_DAYS * DAY_MS);
    const views = await RecentView.find({ customer: req.user._id, viewedAt: op({ $gt: since }) })
      .sort({ viewedAt: -1, _id: -1 })
      .limit(MAX_RECENT)
      .lean();
    const described = await describeListings(views, imageStorage);
    // Unpublished, archived or deleted listings are left out (not shown as stale cards).
    const items = views
      .map((view, index) => ({ kind: view.kind, viewedAt: view.viewedAt, ...described[index] }))
      .filter((item) => item.state === 'available')
      .map(({ kind: k, viewedAt, listing }) => ({ kind: k, viewedAt, listing }));
    res.json({ items, limit: MAX_RECENT, retentionDays: RECENT_RETENTION_DAYS });
  });

  router.post(
    '/recently-viewed',
    writeLimiter,
    validate({ body: listingBody }),
    async (req, res) => {
      const listing = await findPublishedListing(req.body.kind, req.body.slug);
      if (!listing) throw listingNotFound();
      await record(req.user._id, req.body.kind, listing._id, new Date());
      await trim(req.user._id);
      res.status(204).end();
    },
  );

  // Guest history from this browser, sent once right after sign-in. Timestamps are the
  // browser's: future ones are clamped to now, ones past the retention period ignored.
  router.post(
    '/recently-viewed/merge',
    writeLimiter,
    validate({ body: mergeSchema }),
    async (req, res) => {
      const now = Date.now();
      let merged = 0;
      for (const item of req.body.items) {
        const at = Math.min(item.viewedAt.getTime(), now);
        if (at < now - RECENT_RETENTION_DAYS * DAY_MS) continue;
        const listing = await findPublishedListing(item.kind, item.slug);
        if (!listing) continue;
        await record(req.user._id, item.kind, listing._id, new Date(at));
        merged += 1;
      }
      await trim(req.user._id);
      res.json({ merged });
    },
  );

  router.delete('/recently-viewed', writeLimiter, async (req, res) => {
    await RecentView.deleteMany({ customer: req.user._id });
    res.status(204).end();
  });

  return router;
}
