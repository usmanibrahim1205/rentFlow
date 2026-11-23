import { Router } from 'express';
import { imageUpload } from '../../middleware/imageUpload.js';
import { validate } from '../../middleware/validate.js';
import { Category } from './category.model.js';
import { categoriesService } from './categories.service.js';
import { Equipment } from './equipment.model.js';
import { equipmentService } from './equipment.service.js';
import { createImagesService } from './images.service.js';
import {
  categoryCreateSchema,
  categoryListQuery,
  categoryUpdateSchema,
  equipmentCreateSchema,
  equipmentUpdateSchema,
  idParams,
  imageParams,
  unitCreateSchema,
  unitListQuery,
  unitStatusSchema,
  unitUpdateSchema,
  vendorEquipmentQuery,
} from './inventory.schemas.js';
import { vendorCategory, vendorEquipment, vendorUnit } from './serializers.js';
import { EquipmentUnit } from './unit.model.js';
import { unitsService } from './units.service.js';

const byId = validate({ params: idParams });

/**
 * Vendor inventory management. Mounted inside the vendor portal router, so
 * every route here already requires a signed-in vendor.
 */
export function createVendorInventoryRoutes({ imageStorage }) {
  const router = Router();
  const images = createImagesService(imageStorage);
  const equipmentJson = (doc) => ({ equipment: vendorEquipment(doc, imageStorage) });

  // ---- overview ------------------------------------------------------------

  router.get('/inventory/summary', async (req, res) => {
    const tally = async (Model, match = {}) => {
      const rows = await Model.aggregate([
        { $match: match },
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]);
      return Object.fromEntries(rows.map((row) => [row._id, row.count]));
    };
    const [categories, equipment, units, withoutStock] = await Promise.all([
      tally(Category),
      tally(Equipment),
      tally(EquipmentUnit),
      Equipment.countDocuments({ status: 'active', 'unitCounts.available': 0 }),
    ]);
    res.json({
      categories: { active: categories.active ?? 0, archived: categories.archived ?? 0 },
      equipment: {
        active: equipment.active ?? 0,
        archived: equipment.archived ?? 0,
        activeWithoutAvailableUnits: withoutStock,
      },
      units: {
        available: units.available ?? 0,
        maintenance: units.maintenance ?? 0,
        retired: units.retired ?? 0,
      },
    });
  });

  // ---- categories ----------------------------------------------------------

  const categoryJson = ({ category, equipmentCount }) => ({
    category: vendorCategory(category, { equipmentCount }),
  });

  router.get('/categories', validate({ query: categoryListQuery }), async (req, res) => {
    const rows = await categoriesService.list(req.validated.query);
    res.json({
      items: rows.map(({ category, equipmentCount }) =>
        vendorCategory(category, { equipmentCount }),
      ),
    });
  });

  router.post('/categories', validate({ body: categoryCreateSchema }), async (req, res) => {
    const category = await categoriesService.create(req.body);
    res.status(201).json({ category: vendorCategory(category, { equipmentCount: 0 }) });
  });

  router.get('/categories/:id', byId, async (req, res) => {
    res.json(categoryJson(await categoriesService.get(req.validated.params.id)));
  });

  router.patch(
    '/categories/:id',
    validate({ params: idParams, body: categoryUpdateSchema }),
    async (req, res) => {
      await categoriesService.update(req.validated.params.id, req.body);
      res.json(categoryJson(await categoriesService.get(req.validated.params.id)));
    },
  );

  router.post('/categories/:id/archive', byId, async (req, res) => {
    await categoriesService.archive(req.validated.params.id);
    res.json(categoryJson(await categoriesService.get(req.validated.params.id)));
  });

  router.post('/categories/:id/restore', byId, async (req, res) => {
    await categoriesService.restore(req.validated.params.id);
    res.json(categoryJson(await categoriesService.get(req.validated.params.id)));
  });

  // ---- equipment -----------------------------------------------------------

  router.get('/equipment', validate({ query: vendorEquipmentQuery }), async (req, res) => {
    const { items, pagination } = await equipmentService.list(req.validated.query);
    res.json({ items: items.map((doc) => vendorEquipment(doc, imageStorage)), pagination });
  });

  router.post('/equipment', validate({ body: equipmentCreateSchema }), async (req, res) => {
    res.status(201).json(equipmentJson(await equipmentService.create(req.body)));
  });

  router.get('/equipment/:id', byId, async (req, res) => {
    res.json(equipmentJson(await equipmentService.findOrThrow(req.validated.params.id)));
  });

  router.patch(
    '/equipment/:id',
    validate({ params: idParams, body: equipmentUpdateSchema }),
    async (req, res) => {
      res.json(equipmentJson(await equipmentService.update(req.validated.params.id, req.body)));
    },
  );

  router.post('/equipment/:id/archive', byId, async (req, res) => {
    res.json(equipmentJson(await equipmentService.archive(req.validated.params.id)));
  });

  router.post('/equipment/:id/restore', byId, async (req, res) => {
    res.json(equipmentJson(await equipmentService.restore(req.validated.params.id)));
  });

  // ---- images --------------------------------------------------------------

  router.post('/equipment/:id/images', byId, imageUpload, async (req, res) => {
    res.status(201).json(equipmentJson(await images.add(req.validated.params.id, req.image)));
  });

  router.delete(
    '/equipment/:id/images/:imageId',
    validate({ params: imageParams }),
    async (req, res) => {
      const { id, imageId } = req.validated.params;
      res.json(equipmentJson(await images.remove(id, imageId)));
    },
  );

  router.post(
    '/equipment/:id/images/:imageId/primary',
    validate({ params: imageParams }),
    async (req, res) => {
      const { id, imageId } = req.validated.params;
      res.json(equipmentJson(await images.makePrimary(id, imageId)));
    },
  );

  // ---- physical units ------------------------------------------------------

  router.get(
    '/equipment/:id/units',
    validate({ params: idParams, query: unitListQuery }),
    async (req, res) => {
      const units = await unitsService.listForEquipment(
        req.validated.params.id,
        req.validated.query,
      );
      res.json({ items: units.map(vendorUnit) });
    },
  );

  router.post(
    '/equipment/:id/units',
    validate({ params: idParams, body: unitCreateSchema }),
    async (req, res) => {
      const unit = await unitsService.create(req.validated.params.id, req.body);
      res.status(201).json({ unit: vendorUnit(unit) });
    },
  );

  router.get('/units/:id', byId, async (req, res) => {
    res.json({ unit: vendorUnit(await unitsService.get(req.validated.params.id)) });
  });

  router.patch(
    '/units/:id',
    validate({ params: idParams, body: unitUpdateSchema }),
    async (req, res) => {
      res.json({ unit: vendorUnit(await unitsService.update(req.validated.params.id, req.body)) });
    },
  );

  router.post(
    '/units/:id/status',
    validate({ params: idParams, body: unitStatusSchema }),
    async (req, res) => {
      const unit = await unitsService.changeStatus(req.validated.params.id, req.body);
      res.json({ unit: vendorUnit(unit) });
    },
  );

  return router;
}
