import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import {
  idParams,
  objectId,
  slugSchema,
  textLine,
  textParagraph,
} from '../inventory/inventory.schemas.js';
import '../inventory/category.model.js';
import { signalInventoryAvailable } from '../inventory/availabilitySignals.js';
import { Equipment } from '../inventory/equipment.model.js';
import { chooseSlug, slugInUse } from '../inventory/slug.js';
import { isBookable } from '../reservations/availability.js';
import { MAX_COMPONENT_QUANTITY, MAX_PACKAGE_COMPONENTS, RentalPackage } from './package.model.js';

// ---- validation --------------------------------------------------------------

const componentsSchema = z
  .array(
    z.strictObject({
      equipment: objectId('equipment'),
      quantity: z
        .number({ error: 'Quantity must be a number' })
        .int('Quantity must be a whole number')
        .min(1, 'Quantity must be at least 1')
        .max(MAX_COMPONENT_QUANTITY, `Quantity must be at most ${MAX_COMPONENT_QUANTITY}`),
    }),
  )
  .min(1, 'Add at least one item')
  .max(MAX_PACKAGE_COMPONENTS, `At most ${MAX_PACKAGE_COMPONENTS} items`)
  .superRefine((list, ctx) => {
    const seen = new Set();
    list.forEach((component, index) => {
      if (seen.has(component.equipment)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'equipment'],
          message: 'Each item can only be listed once — adjust its quantity instead',
        });
      }
      seen.add(component.equipment);
    });
  });

const fields = {
  name: textLine('Name', { min: 2, max: 120 }),
  description: textParagraph('Description', 2000),
  components: componentsSchema,
};

export const packageCreateSchema = z.strictObject({
  ...fields,
  description: fields.description.default(''),
  slug: slugSchema(80).optional(),
});

export const packageUpdateSchema = z
  .strictObject(fields)
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Provide at least one field to update');

const listQuery = z.object({
  status: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.enum(['active', 'archived', 'all']).default('all'),
  ),
});

// ---- service -------------------------------------------------------------------

const EQUIPMENT_FIELDS = 'name slug brand model status category pricing images';
export const populateComponents = {
  path: 'components.equipment',
  select: EQUIPMENT_FIELDS,
  populate: { path: 'category', select: 'name slug status' },
};

/** Every component must reference existing, bookable equipment. */
async function assertValidComponents(components) {
  const docs = await Equipment.find({
    _id: op({ $in: components.map((c) => c.equipment) }),
  }).populate('category', 'status');
  const byId = new Map(docs.map((doc) => [String(doc._id), doc]));
  const details = [];
  components.forEach((component, index) => {
    const equipment = byId.get(String(component.equipment));
    if (!equipment) {
      details.push({
        location: 'body',
        path: `components.${index}.equipment`,
        message: 'Equipment not found',
      });
    } else if (!isBookable(equipment)) {
      details.push({
        location: 'body',
        path: `components.${index}.equipment`,
        message: `${equipment.name} is archived or in an archived category`,
      });
    }
  });
  if (details.length) throw ApiError.validation(details);
}

async function findOrThrow(id) {
  const pkg = await RentalPackage.findById(id).populate(populateComponents);
  if (!pkg) throw ApiError.notFound('Package not found');
  return pkg;
}

async function save(pkg) {
  try {
    await pkg.save();
  } catch (error) {
    if (error?.code === 11000) throw slugInUse(pkg.slug);
    throw error;
  }
  return findOrThrow(pkg._id);
}

export const packagesService = {
  async list({ status }) {
    const filter = status === 'all' ? {} : { status };
    return RentalPackage.find(filter)
      .sort({ status: 1, name: 1 })
      .limit(500)
      .populate(populateComponents);
  },

  get: findOrThrow,

  async create({ slug, ...input }) {
    await assertValidComponents(input.components);
    const chosen = await chooseSlug(RentalPackage, {
      explicit: slug,
      source: input.name,
      maxLength: 80,
    });
    return save(new RentalPackage({ ...input, slug: chosen }));
  },

  async update(id, changes) {
    const pkg = await RentalPackage.findById(id);
    if (!pkg) throw ApiError.notFound('Package not found');
    if (changes.components) await assertValidComponents(changes.components);
    pkg.set(changes);
    return save(pkg);
  },

  async archive(id) {
    const pkg = await RentalPackage.findById(id);
    if (!pkg) throw ApiError.notFound('Package not found');
    if (pkg.status === 'archived')
      throw new ApiError(409, 'INVALID_STATE', 'Package is already archived');
    pkg.set({ status: 'archived', archivedAt: new Date() });
    return save(pkg);
  },

  async restore(id) {
    const pkg = await RentalPackage.findById(id);
    if (!pkg) throw ApiError.notFound('Package not found');
    if (pkg.status === 'active')
      throw new ApiError(409, 'INVALID_STATE', 'Package is not archived');
    await assertValidComponents(pkg.components);
    pkg.set({ status: 'active', archivedAt: null });
    const restored = await save(pkg);
    await signalInventoryAvailable(
      restored.components.map((c) => c.equipment?._id ?? c.equipment),
      { reason: 'package_restored' },
    );
    return restored;
  },

  /** Active packages whose every component is currently bookable. */
  async listPublic() {
    const packages = await RentalPackage.find({ status: 'active' })
      .sort({ name: 1 })
      .limit(200)
      .populate(populateComponents);
    return packages.filter((pkg) => pkg.components.every((c) => isBookable(c.equipment)));
  },

  async getPublic(slug) {
    const pkg = await RentalPackage.findOne({ slug, status: 'active' }).populate(
      populateComponents,
    );
    if (!pkg || !pkg.components.every((c) => isBookable(c.equipment))) {
      throw ApiError.notFound('Package not found');
    }
    return pkg;
  },
};

// ---- serializers ---------------------------------------------------------------

function sumOf(pkg, pick) {
  return pkg.components.reduce((sum, c) => sum + pick(c.equipment.pricing) * c.quantity, 0);
}

export function vendorPackage(pkg) {
  return {
    id: String(pkg._id),
    name: pkg.name,
    slug: pkg.slug,
    description: pkg.description,
    components: pkg.components.map((c) => ({
      equipment: c.equipment?.name
        ? {
            id: String(c.equipment._id),
            name: c.equipment.name,
            slug: c.equipment.slug,
            status: c.equipment.status,
            categoryStatus: c.equipment.category?.status ?? null,
            bookable: isBookable(c.equipment),
          }
        : { id: String(c.equipment), name: null, bookable: false },
      quantity: c.quantity,
    })),
    bookable: pkg.components.every((c) => isBookable(c.equipment)),
    status: pkg.status,
    archivedAt: pkg.archivedAt,
    createdAt: pkg.createdAt,
    updatedAt: pkg.updatedAt,
  };
}

export function publicPackage(pkg, storage) {
  return {
    slug: pkg.slug,
    name: pkg.name,
    description: pkg.description,
    components: pkg.components.map((c) => ({
      equipment: {
        slug: c.equipment.slug,
        name: c.equipment.name,
        brand: c.equipment.brand,
        model: c.equipment.model,
        // Public catalogue category (same fields as /catalog/equipment), so the
        // storefront can show and filter packages by what they include.
        category: c.equipment.category?.slug
          ? { name: c.equipment.category.name, slug: c.equipment.category.slug }
          : null,
        primaryImage: c.equipment.images?.[0]
          ? { url: storage.urlFor(c.equipment.images[0].key) }
          : null,
      },
      quantity: c.quantity,
    })),
    // Indicative per-day price; the reservation quote prices the real period.
    pricing: {
      currency: 'PKR',
      dailyRateTotal: sumOf(pkg, (p) => p.dailyRate),
      securityDepositTotal: sumOf(pkg, (p) => p.securityDeposit),
    },
  };
}

// ---- routes ----------------------------------------------------------------------

const byId = validate({ params: idParams });

export function createVendorPackageRoutes() {
  const router = Router();
  const json = (pkg) => ({ package: vendorPackage(pkg) });

  router.get('/packages', validate({ query: listQuery }), async (req, res) => {
    const packages = await packagesService.list(req.validated.query);
    res.json({ items: packages.map(vendorPackage) });
  });
  router.post('/packages', validate({ body: packageCreateSchema }), async (req, res) => {
    res.status(201).json(json(await packagesService.create(req.body)));
  });
  router.get('/packages/:id', byId, async (req, res) => {
    res.json(json(await packagesService.get(req.validated.params.id)));
  });
  router.patch(
    '/packages/:id',
    validate({ params: idParams, body: packageUpdateSchema }),
    async (req, res) => {
      res.json(json(await packagesService.update(req.validated.params.id, req.body)));
    },
  );
  router.post('/packages/:id/archive', byId, async (req, res) => {
    res.json(json(await packagesService.archive(req.validated.params.id)));
  });
  router.post('/packages/:id/restore', byId, async (req, res) => {
    res.json(json(await packagesService.restore(req.validated.params.id)));
  });
  return router;
}

const publicSlugParams = z.object({ slug: z.string().trim().toLowerCase().max(80) });

export function createPublicPackageRoutes({ imageStorage }) {
  const router = Router();
  router.get('/packages', async (req, res) => {
    const packages = await packagesService.listPublic();
    res.json({ items: packages.map((pkg) => publicPackage(pkg, imageStorage)) });
  });
  router.get('/packages/:slug', validate({ params: publicSlugParams }), async (req, res) => {
    const pkg = await packagesService.getPublic(req.validated.params.slug);
    res.json({ package: publicPackage(pkg, imageStorage) });
  });
  return router;
}
