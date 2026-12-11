import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { containsAny, op, paginate } from '../../utils/query.js';
import { activeReservationsFor, blockedByReservations } from '../reservations/integrity.js';
import { signalInventoryAvailable } from './availabilitySignals.js';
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
async function assignableCategory(categoryId, session = null) {
  const category = await Category.findById(categoryId, CATEGORY_FIELDS).session(session).lean();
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
      // Prefix the brand unless the name already starts with it ("Sony A7 IV").
      source:
        fields.brand && !fields.name.toLowerCase().startsWith(fields.brand.toLowerCase())
          ? `${fields.brand} ${fields.name}`
          : fields.name,
      maxLength: 80,
    });
    return save(new Equipment({ ...fields, slug: chosen }));
  },

  /**
   * Partial update. The slug never changes, so renames keep existing links
   * working. Price changes never affect existing reservations (they keep
   * pricing snapshots); open quotations see the change on submission.
   */
  async update(id, { pricing, ...fields }) {
    const equipment = await findOrThrow(id);
    const applyChanges = () => {
      equipment.set(fields);
      for (const [key, value] of Object.entries(pricing ?? {})) {
        equipment.set(`pricing.${key}`, value);
      }
    };

    if (fields.category && fields.category !== equipment.category._id.toString()) {
      // Moving equipment keeps it bookable (the target must be active), so
      // reservations stay valid. The move writes the target category so it
      // serialises against a concurrent archive of that category.
      await runTransaction(async (session) => {
        await assignableCategory(fields.category, session);
        await Category.updateOne(
          { _id: fields.category, status: 'active' },
          { $inc: { __v: 1 } },
          { session },
        );
        applyChanges();
        await equipment.save({ session });
      });
      return findOrThrow(id);
    }

    applyChanges();
    return save(equipment);
  },

  /**
   * Archiving is refused while reservations still hold this equipment. Runs
   * in a transaction that writes the equipment document's allocation token,
   * so it cannot interleave with a reservation allocating the same equipment.
   */
  async archive(id) {
    await runTransaction(async (session) => {
      const now = new Date();
      const equipment = await Equipment.findById(id).session(session);
      if (!equipment) throw notFound();
      if (equipment.status === 'archived') {
        throw new ApiError(409, 'INVALID_STATE', 'Equipment is already archived');
      }
      const affected = await activeReservationsFor(
        { equipmentIds: [equipment._id] },
        { session, now },
      );
      if (affected.length > 0) {
        throw blockedByReservations(
          'EQUIPMENT_HAS_RESERVATIONS',
          `${equipment.name} has upcoming reservations. Cancel or complete them before archiving.`,
          affected,
        );
      }
      await Equipment.updateOne(
        { _id: equipment._id, status: 'active' },
        { $set: { status: 'archived', archivedAt: now }, $inc: { allocationRevision: 1, __v: 1 } },
        { session },
      );
    });
    return findOrThrow(id);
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
    const restored = await save(equipment);
    await signalInventoryAvailable([restored._id], { reason: 'equipment_restored' });
    return restored;
  },
};
