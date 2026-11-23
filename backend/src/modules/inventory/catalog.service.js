import { ApiError } from '../../utils/ApiError.js';
import { op, paginate } from '../../utils/query.js';
import { Category } from './category.model.js';
import { Equipment } from './equipment.model.js';
import { equipmentFilter, SORTS } from './equipment.service.js';

/**
 * Read-only public catalogue. Only active equipment in active categories is
 * ever returned; the route layer serialises results with public allowlists.
 */
export const catalogService = {
  async listCategories() {
    const categories = await Category.find({ status: 'active' }).sort({ name: 1 }).limit(500);
    const rows = await Equipment.aggregate([
      { $match: { status: 'active', category: { $in: categories.map((c) => c._id) } } },
      { $group: { _id: '$category', count: { $sum: 1 } } },
    ]);
    const counts = new Map(rows.map((row) => [row._id.toString(), row.count]));
    return categories.map((category) => ({
      category,
      equipmentCount: counts.get(category._id.toString()) ?? 0,
    }));
  },

  async listEquipment(query) {
    let category = null;
    let categoryFilter;

    if (query.category) {
      category = await Category.findOne({ slug: query.category, status: 'active' });
      if (!category) throw ApiError.notFound('Category not found');
      categoryFilter = category._id;
    } else {
      const active = await Category.find({ status: 'active' }, { _id: 1 }).lean();
      categoryFilter = op({ $in: active.map((c) => c._id) });
    }

    const filter = equipmentFilter({ ...query, status: 'active', category: categoryFilter });
    const page = await paginate(
      Equipment.find(filter).sort(SORTS[query.sort]).populate('category', 'name slug status'),
      Equipment.countDocuments(filter),
      query,
    );
    return { ...page, category };
  },

  async getEquipment(slug) {
    const equipment = await Equipment.findOne({ slug, status: 'active' }).populate(
      'category',
      'name slug status',
    );
    if (!equipment || equipment.category?.status !== 'active') {
      throw ApiError.notFound('Equipment not found');
    }
    return equipment;
  },
};
