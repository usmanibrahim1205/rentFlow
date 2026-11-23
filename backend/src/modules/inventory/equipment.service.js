import { ApiError } from '../../utils/ApiError.js';
import { containsAny, op, paginate } from '../../utils/query.js';
import { Category } from './category.model.js';
import { Equipment } from './equipment.model.js';
import { chooseSlug, slugInUse } from './slug.js';

const CATEGORY_FIELDS = 'name slug status';
const SEARCH_FIELDS = ['name', 'brand', 'model', 'slug'];

export const SORTS = Object.freeze({
  name: { name: 1, _id: 1 },
  newest: { createdAt: -1, _id: -1 },
  updated: { updatedAt: -1, _id: -1 },
  'price-asc': { 'pricing.dailyRate': 1, name: 1, _id: 1 },
  'price-desc': { 'pricing.dailyRate': -1, name: 1, _id: 1 },
});

const notFound = () => ApiError.notFound('Equipment not found');
const categoryProblem = (message) =>
  ApiError.validation([{ location: 'body', path: 'category', message }]);

/** Equipment may only be placed in an existing, active category. */
async function assignableCategory(categoryId) {
  const category = await Category.findById(categoryId, CATEGORY_FIELDS).lean();
  if (!category) throw categoryProblem('Category not found');
  if (category.status !== 'active') throw categoryProblem('Category is archived');
  return category;
}

async function findOrThrow(id) {
  const equipment = await Equipment.findById(id).populate('category', CATEGORY_FIELDS);
  if (!equipment) throw notFound();
  return equipment;
}

async function save(equipment) {
  try {
    await equipment.save();
  } catch (error) {
    if (error?.code === 11000) throw slugInUse(equipment.slug);
    throw error;
  }
  return equipment.populate('category', CATEGORY_FIELDS);
}

/** Shared filter builder for vendor and public listings. */
export function equipmentFilter({ status, category, stock, search }) {
  const filter = {};
  if (status && status !== 'all') filter.status = status;
  if (category) filter.category = category;
  if (stock === 'available') filter['unitCounts.available'] = op({ $gt: 0 });
  if (stock === 'unavailable') filter['unitCounts.available'] = 0;
  if (search) filter.$or = containsAny(SEARCH_FIELDS, search);
  return filter;
}

export const equipmentService = {
  findOrThrow,

  async list(query) {
    const filter = equipmentFilter(query);
    return paginate(
      Equipment.find(filter).sort(SORTS[query.sort]).populate('category', CATEGORY_FIELDS),
      Equipment.countDocuments(filter),
      query,
    );
  },

  async create({ slug, ...fields }) {
    await assignableCategory(fields.category);
    const chosen = await chooseSlug(Equipment, {
      explicit: slug,
      source: [fields.brand, fields.name].filter(Boolean).join(' '),
      maxLength: 80,
    });
    return save(new Equipment({ ...fields, slug: chosen }));
  },

  /** Partial update. The slug never changes, so renames keep existing links working. */
  async update(id, { pricing, ...fields }) {
    const equipment = await findOrThrow(id);

    if (fields.category && fields.category !== equipment.category._id.toString()) {
      await assignableCategory(fields.category);
    }
    equipment.set(fields);
    for (const [key, value] of Object.entries(pricing ?? {})) {
      equipment.set(`pricing.${key}`, value);
    }
    return save(equipment);
  },

  async archive(id) {
    const equipment = await findOrThrow(id);
    if (equipment.status === 'archived') {
      throw new ApiError(409, 'INVALID_STATE', 'Equipment is already archived');
    }
    equipment.set({ status: 'archived', archivedAt: new Date() });
    return save(equipment);
  },

  async restore(id) {
    const equipment = await findOrThrow(id);
    if (equipment.status === 'active') {
      throw new ApiError(409, 'INVALID_STATE', 'Equipment is not archived');
    }
    if (equipment.category.status !== 'active') {
      throw new ApiError(
        409,
        'CATEGORY_ARCHIVED',
        'Restore its category first, or move the equipment to an active category',
      );
    }
    equipment.set({ status: 'active', archivedAt: null });
    return save(equipment);
  },
};
