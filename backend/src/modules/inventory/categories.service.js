import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { activeReservationsFor, blockedByReservations } from '../reservations/integrity.js';
import { signalInventoryAvailable } from './availabilitySignals.js';
import { Category } from './category.model.js';
import { Equipment } from './equipment.model.js';
import { chooseSlug, slugInUse } from './slug.js';

const notFound = () => ApiError.notFound('Category not found');

async function findOrThrow(id) {
  const category = await Category.findById(id);
  if (!category) throw notFound();
  return category;
}

/** Number of non-archived equipment items per category id. */
async function activeEquipmentCounts(categoryIds) {
  if (categoryIds.length === 0) return new Map();
  const rows = await Equipment.aggregate([
    { $match: { category: { $in: categoryIds }, status: 'active' } },
    { $group: { _id: '$category', count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((row) => [row._id.toString(), row.count]));
}

async function saveWithUniqueSlug(category) {
  try {
    return await category.save();
  } catch (error) {
    if (error?.code === 11000) throw slugInUse(category.slug);
    throw error;
  }
}

export const categoriesService = {
  async list({ status }) {
    const filter = status === 'all' ? {} : { status };
    // A single business has tens of categories; the cap keeps the query bounded.
    const categories = await Category.find(filter).sort({ status: 1, name: 1 }).limit(500);
    const counts = await activeEquipmentCounts(categories.map((c) => c._id));
    return categories.map((category) => ({
      category,
      equipmentCount: counts.get(category._id.toString()) ?? 0,
    }));
  },

  async get(id) {
    const category = await findOrThrow(id);
    const counts = await activeEquipmentCounts([category._id]);
    return { category, equipmentCount: counts.get(category._id.toString()) ?? 0 };
  },

  async create({ name, slug, description = '' }) {
    const chosen = await chooseSlug(Category, { explicit: slug, source: name, maxLength: 60 });
    return saveWithUniqueSlug(new Category({ name, slug: chosen, description }));
  },

  async update(id, changes) {
    const category = await findOrThrow(id);
    if (changes.slug && changes.slug !== category.slug) {
      if (await Category.exists({ slug: changes.slug, _id: op({ $ne: category._id }) })) {
        throw slugInUse(changes.slug);
      }
    }
    category.set(changes);
    return saveWithUniqueSlug(category);
  },

  /**
   * Archiving hides the category and all of its equipment from the public
   * catalogue. Equipment records, units and images are left untouched.
   */
  async archive(id) {
    await runTransaction(async (session) => {
      const now = new Date();
      const category = await Category.findById(id).session(session);
      if (!category) throw notFound();
      if (category.status === 'archived') {
        throw new ApiError(409, 'INVALID_STATE', 'Category is already archived');
      }
      const equipmentIds = (
        await Equipment.find({ category: category._id }, { _id: 1 }).session(session).lean()
      ).map((doc) => doc._id);

      const affected = await activeReservationsFor({ equipmentIds }, { session, now });
      if (affected.length > 0) {
        throw blockedByReservations(
          'CATEGORY_HAS_RESERVATIONS',
          `Equipment in “${category.name}” has upcoming reservations. Resolve them before archiving.`,
          affected,
        );
      }
      // Write every equipment document's allocation token so a reservation
      // allocating any of them concurrently hits a write conflict.
      if (equipmentIds.length > 0) {
        await Equipment.updateMany(
          {
            _id: op({ $in: [...equipmentIds].sort((a, b) => String(a).localeCompare(String(b))) }),
          },
          { $inc: { allocationRevision: 1 } },
          { session },
        );
      }
      await Category.updateOne(
        { _id: category._id },
        { $set: { status: 'archived', archivedAt: now }, $inc: { __v: 1 } },
        { session },
      );
    });
    return findOrThrow(id);
  },

  async restore(id) {
    const category = await findOrThrow(id);
    if (category.status === 'active') {
      throw new ApiError(409, 'INVALID_STATE', 'Category is not archived');
    }
    category.set({ status: 'active', archivedAt: null });
    const restored = await category.save();
    const equipment = await Equipment.find(
      { category: restored._id, status: 'active' },
      { _id: 1 },
    ).lean();
    await signalInventoryAvailable(
      equipment.map((e) => e._id),
      { reason: 'category_restored' },
    );
    return restored;
  },
};
