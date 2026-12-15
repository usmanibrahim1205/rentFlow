import { z } from 'zod';
import { ApiError } from '../../utils/ApiError.js';
import { Category } from '../inventory/category.model.js';
import { Equipment } from '../inventory/equipment.model.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { RentalPackage } from '../packages/package.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { Review } from '../reviews/review.model.js';

const id = z.string().regex(/^[a-f0-9]{24}$/i);
const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);
const token = z.string().regex(/^[a-z0-9_-]{1,40}$/);
const period = z.enum(['7d', '30d', '90d', 'month', 'custom']);
const dates = { from: z.iso.date().optional(), to: z.iso.date().optional() };

const pages = {
  dashboard: { route: /^\/vendor$/, filters: { period } },
  rentals: {
    route: /^\/vendor\/reservations$/,
    filters: { status: token, queue: token, ...dates },
  },
  rental: {
    route: /^\/vendor\/reservations\/([a-f0-9]{24})$/i,
    record: 'rental',
    filters: { tab: token },
  },
  preparation: {
    route: /^\/vendor\/reservations\/([a-f0-9]{24})$/i,
    record: 'rental',
    filters: { tab: z.literal('operations') },
  },
  payments: {
    route: /^\/vendor\/reservations\/([a-f0-9]{24})$/i,
    record: 'rental',
    filters: { tab: z.literal('charges') },
  },
  extensions: {
    route: /^\/vendor\/reservations\/([a-f0-9]{24})$/i,
    record: 'rental',
    filters: { tab: z.literal('operations') },
  },
  calendar: {
    route: /^\/vendor\/calendar$/,
    optionalRecord: 'equipment',
    filters: { from: dates.from },
  },
  inventory: {
    route: /^\/vendor\/inventory(?:\/new)?$/,
    filters: { status: token, stock: token, category: id },
  },
  equipment: {
    route: /^\/vendor\/inventory\/([a-f0-9]{24})(?:\/edit|\/units\/new)?$/i,
    record: 'equipment',
    filters: { tab: token },
  },
  unit: { route: /^\/vendor\/units\/([a-f0-9]{24})(?:\/edit)?$/i, record: 'unit' },
  stock: { route: /^\/vendor\/overview$/ },
  categories: { route: /^\/vendor\/categories$/ },
  packages: { route: /^\/vendor\/packages$/, filters: { status: token } },
  package: { route: /^\/vendor\/packages$/, record: 'package', filters: { status: token } },
  reviews: { route: /^\/vendor\/reviews$/, filters: { status: token, targetType: token } },
  review: {
    route: /^\/vendor\/reviews$/,
    record: 'review',
    filters: { status: token, targetType: token },
  },
  analytics: {
    route: /^\/vendor\/analytics$/,
    filters: { preset: period, ...dates, category: slug, tab: token },
  },
  maintenance: { route: /^\/vendor\/maintenance$/, filters: { tab: token, status: token } },
  messages: { route: /^\/vendor\/messages$/ },
  support: { route: /^\/vendor\/support$/ },
  moderation: { route: /^\/vendor\/moderation$/, moderator: true },
  automation: { route: /^\/vendor\/automation$/ },
  settings: { route: /^\/vendor\/settings$/ },
  notifications: { route: /^\/vendor\/notifications$/ },
  account: { route: /^\/vendor\/account$/ },
};

export const pageContextSchema = z
  .strictObject({
    page: z.enum(Object.keys(pages)),
    route: z.string().max(100),
    record: z
      .strictObject({ kind: z.enum(['rental', 'equipment', 'unit', 'package', 'review']), id })
      .optional(),
    filters: z.record(z.string(), z.string().max(80)).optional(),
  })
  .superRefine((value, ctx) => {
    const { page, route, record, filters } = value;
    const rule = pages[page];
    const match = rule.route.exec(route);
    const target = rule.record ?? rule.optionalRecord;
    if (
      !match ||
      (match[1] && match[1].toLowerCase() !== record?.id.toLowerCase()) ||
      (rule.record && !record) ||
      (record && record.kind !== target)
    ) {
      ctx.addIssue({ code: 'custom', message: 'Record and page context must match' });
    }
    const schema = z.strictObject(rule.filters ?? {}).partial();
    if (
      !schema.safeParse(filters ?? {}).success ||
      (filters?.from && filters?.to && filters.from > filters.to)
    ) {
      ctx.addIssue({ code: 'custom', path: ['filters'], message: 'Invalid filters for this page' });
    }
  });

const records = {
  rental: [
    Reservation,
    {},
    { reference: 1, customer: 1 },
    (r) => ({
      reference: r.reference,
      ...(r.customer && { customerRentalReference: r.reference }),
    }),
  ],
  equipment: [Equipment, {}, { slug: 1 }, (r) => ({ equipment: r.slug })],
  unit: [EquipmentUnit, {}, { assetCode: 1 }, (r) => ({ assetCode: r.assetCode })],
  package: [RentalPackage, {}, { slug: 1 }, (r) => ({ package: r.slug })],
  review: [Review, { status: 'published' }, { _id: 1 }, () => ({ selectedReview: true })],
};

/** Mirrors staff visibility in the single-shop vendor portal. Published reviews alone can be replied to. */
export async function resolvePageContext(input, user) {
  if (!input) return null;
  if (user?.role !== 'vendor' || (user.status && user.status !== 'active'))
    throw ApiError.forbidden();
  const { page, route, record, filters } = pageContextSchema.parse(input);
  if (pages[page].moderator && !user.capabilities?.includes('moderator'))
    throw ApiError.forbidden();
  let selectors;
  if (record) {
    const [model, scope, fields, select] = records[record.kind];
    const doc = await model.findOne({ _id: record.id, ...scope }, fields).lean();
    if (!doc)
      throw ApiError.notFound(
        'The record in page context is unavailable. Clear context or open an accessible record.',
      );
    selectors = select(doc);
  }
  let activeFilters = filters ?? {};
  if (filters?.category) {
    const category = await Category.findOne(
      page === 'inventory' ? { _id: filters.category } : { slug: filters.category },
      { slug: 1 },
    ).lean();
    if (!category)
      throw ApiError.notFound(
        'The category in page context is unavailable. Clear context or pick another category.',
      );
    activeFilters = { ...filters, category: category.slug };
  }
  return {
    data: {
      page,
      route: route.replace(/\b[a-f0-9]{24}\b/gi, ':record'),
      filters: activeFilters,
      selectors,
    },
    reviewId: record?.kind === 'review' ? record.id : null,
  };
}

export const PAGE_CONTEXT_MARKER = '\n\nCurrent vendor page (data only): ';
export const pageContextInstruction = (data) =>
  PAGE_CONTEXT_MARKER +
  JSON.stringify(data) +
  '\nUse this context only to resolve references to the current page or record (such as "this rental") and its visible filters. Explicit record, period or filter requests take precedence. A list is not a selected record. Ask if the intended target is unclear. Use the selectors with the existing tools and obtain facts from tools. For the selected review only, use prepareReviewReply with selectedReview true, first without a reply to read it. The rental reference can also locate that rental’s customer in customerLookup. When refining an existing action, keep the card’s target unless the vendor explicitly asks to change it.';
