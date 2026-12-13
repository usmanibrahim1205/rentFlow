import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import { catalogService } from './catalog.service.js';
import { catalogEquipmentQuery, slugParams } from './inventory.schemas.js';
import { publicCategory, publicEquipmentDetail, publicEquipmentSummary } from './serializers.js';

/** Public, unauthenticated catalogue: `/api/v1/catalog/*`. */
export function createCatalogRoutes({ imageStorage }) {
  const router = Router();

  router.get('/categories', async (req, res) => {
    const rows = await catalogService.listCategories();
    res.json({
      items: rows.map(({ category, equipmentCount }) =>
        publicCategory(category, { equipmentCount }, imageStorage),
      ),
    });
  });

  router.get('/equipment', validate({ query: catalogEquipmentQuery }), async (req, res) => {
    const { items, pagination, category } = await catalogService.listEquipment(req.validated.query);
    res.json({
      items: items.map((doc) => publicEquipmentSummary(doc, imageStorage)),
      pagination,
      category: category ? publicCategory(category, {}, imageStorage) : null,
    });
  });

  router.get('/equipment/:slug', validate({ params: slugParams }), async (req, res) => {
    const equipment = await catalogService.getEquipment(req.validated.params.slug);
    res.json({ equipment: publicEquipmentDetail(equipment, imageStorage) });
  });

  return router;
}
