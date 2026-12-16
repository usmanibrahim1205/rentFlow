import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { Review } from '../reviews/review.model.js';
import { Category } from './category.model.js';
import { Equipment } from './equipment.model.js';
import { equipmentFilter, SORTS } from './equipment.service.js';

const ratings = [
  {
    $lookup: {
      from: Review.collection.name,
      localField: '_id',
      foreignField: 'target',
      pipeline: [
        { $match: { targetType: 'equipment', status: 'published' } },
        { $group: { _id: null, average: { $avg: '$rating' }, count: { $sum: 1 } } },
      ],
      as: 'rating',
    },
  },
  { $set: { rating: { $first: '$rating' } } },
];

const reviewSorts = {
  popular: { 'rating.count': -1, 'rating.average': -1, ...SORTS.name },
  rating: { 'rating.average': -1, 'rating.count': -1, ...SORTS.name },
};

/**
 * Read-only public catalogue. Only active equipment in active categories is
 * ever returned; the route layer serialises results with public allowlists.
 */
export const catalogService = {
  async listCategories({ includeFacets = false } = {}) {
    const categories = await Category.find({ status: 'active' }).sort({ name: 1 }).limit(500);
    const match = { $match: { status: 'active', category: { $in: categories.map((c) => c._id) } } };
    const byCategory = { $group: { _id: '$category', count: { $sum: 1 } } };
    const [facets] = await Equipment.aggregate(
      includeFacets
        ? [
            match,
            {
              $facet: {
                categories: [byCategory],
                brands: [
                  { $match: { brand: { $gt: '' } } },
                  { $group: { _id: '$brand', count: { $sum: 1 } } },
                  { $sort: { _id: 1 } },
                  { $project: { _id: 0, name: '$_id', count: 1 } },
                ],
                summary: [
                  {
                    $group: {
                      _id: null,
                      minPrice: { $min: '$pricing.dailyRate' },
                      maxPrice: { $max: '$pricing.dailyRate' },
                      availableCount: {
                        $sum: { $cond: [{ $gt: ['$unitCounts.available', 0] }, 1, 0] },
                      },
                    },
                  },
                ],
              },
            },
          ]
        : [match, { $facet: { categories: [byCategory] } }],
    );
    const counts = new Map(facets.categories.map((row) => [row._id.toString(), row.count]));
    const items = categories.map((category) => ({
      category,
      equipmentCount: counts.get(category._id.toString()) ?? 0,
    }));
    if (!includeFacets) return items;

    const { minPrice = null, maxPrice = null, availableCount = 0 } = facets.summary[0] ?? {};
    return { items, facets: { minPrice, maxPrice, availableCount, brands: facets.brands } };
  },

  async listEquipment(query) {
    const slugs = query.category && [...new Set(query.category)];
    const active = await Category.find(
      { status: 'active', ...(slugs && { slug: op({ $in: slugs }) }) },
      slugs?.length === 1 ? undefined : { _id: 1 },
    ).lean();
    if (slugs && active.length !== slugs.length) throw ApiError.notFound('Category not found');

    const filter = equipmentFilter({
      ...query,
      status: 'active',
      category: op({ $in: active.map((category) => category._id) }),
    });
    if (query.brand) filter.brand = query.brand;
    const { minPrice, maxPrice } = query;
    if (minPrice !== undefined || maxPrice !== undefined) {
      filter['pricing.dailyRate'] = op({
        ...(minPrice !== undefined && { $gte: minPrice }),
        ...(maxPrice !== undefined && { $lte: maxPrice }),
      });
    }

    const reviewSort = reviewSorts[query.sort];
    const { page, limit } = query;
    const window = [
      { $sort: reviewSort ?? SORTS[query.sort] },
      { $skip: (page - 1) * limit },
      { $limit: limit },
    ];
    const [items, total] = await Promise.all([
      Equipment.aggregate([
        { $match: filter },
        ...(reviewSort ? [...ratings, ...window] : [...window, ...ratings]),
      ]),
      Equipment.countDocuments(filter),
    ]);
    await Equipment.populate(items, { path: 'category', select: 'name slug status' });
    return {
      items,
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
      category: slugs?.length === 1 ? active[0] : null,
    };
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
