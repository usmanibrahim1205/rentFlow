import { Router } from 'express';
import { imageUpload } from '../../middleware/imageUpload.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { idParams } from '../inventory/inventory.schemas.js';
import { Reservation } from '../reservations/reservation.model.js';
import { idempotencyKeySchema, referenceParams } from '../reservations/reservation.schemas.js';
import {
  affectedReservation,
  customerReservation,
  vendorReservation,
} from '../reservations/serializers.js';
import { toId } from './common.js';
import { effectiveStatus } from './lifecycle.js';
import { createExtensionService } from './extension.service.js';
import { createFinanceService } from './finance.service.js';
import { maintenanceService } from './maintenance.service.js';
import {
  chargeDecisionSchema,
  checkoutSchema,
  completeSchema,
  evidenceParams,
  evidenceQuery,
  extendSchema,
  extensionSchema,
  inspectionParams,
  inspectionSchema,
  ledgerEntrySchema,
  maintenanceCompleteSchema,
  maintenanceListQuery,
  maintenanceNoteSchema,
  maintenanceOpenSchema,
  prepareUnitSchema,
  reassignSchema,
  returnSchema,
  settingsSchema,
  unitParams,
} from './operations.schemas.js';
import { vendorDashboard } from './queues.js';
import { createRentalService } from './rental.service.js';
import {
  customerEntry,
  customerSummary,
  extensionQuoteView,
  settingsView,
  vendorEntry,
  vendorInspection,
  vendorMaintenance,
} from './serializers.js';
import { settingsService } from './settings.service.js';

const MAX_EVIDENCE_PER_UNIT = 20;
const EVIDENCE_STATES = {
  checkout: ['prepared', 'checked_out'],
  return: ['checked_out', 'returned'],
  inspection: ['returned', 'inspected'],
};

/** Idempotency-Key header, required for operations that move units or money. */
function idempotencyKey(req) {
  const key = idempotencyKeySchema.safeParse(req.get('idempotency-key') ?? undefined);
  if (!key.success) {
    throw ApiError.validation([
      { location: 'headers', path: 'Idempotency-Key', message: key.error.issues[0].message },
    ]);
  }
  return key.data;
}

/** Vendor rental operations, maintenance, finance and settings: `/api/v1/vendor/...`. */
export function createVendorOperationsRoutes({ evidenceStorage, logger = console }) {
  const router = Router();
  const rentals = createRentalService();
  const extensions = createExtensionService();
  const finance = createFinanceService();
  const json = (doc, extra = {}) => ({ reservation: vendorReservation(doc), ...extra });
  const reservationUnit = validate({ params: unitParams });

  router.get('/dashboard', async (req, res) => {
    const now = new Date();
    const { counts, previews } = await vendorDashboard(now);
    const compact = (doc) => {
      const allocations = doc.allocations?.length
        ? doc.allocations
        : doc.items.flatMap((item) => item.units.map(() => ({ state: 'allocated' })));
      return {
        id: String(doc._id),
        reference: doc.reference,
        status: effectiveStatus(doc, now),
        customerName: doc.customerSnapshot.fullName,
        startAt: doc.startAt,
        endAt: doc.endAt,
        units: allocations.length,
        unitsOut: allocations.filter((a) => a.state === 'checked_out').length,
        unitsToInspect: allocations.filter((a) => a.state === 'returned').length,
        openFlags: (doc.attention ?? []).filter((f) => !f.resolvedAt).map((f) => f.message),
      };
    };
    res.json({
      now,
      counts,
      queues: Object.fromEntries(
        Object.entries(previews).map(([queue, docs]) => [queue, docs.map(compact)]),
      ),
    });
  });

  // ---- preparation and pickup ----------------------------------------------------

  router.post(
    '/reservations/:id/preparation/start',
    validate({ params: idParams }),
    async (req, res) => {
      res.json(json(await rentals.startPreparation(req.validated.params.id, req.user)));
    },
  );

  router.post(
    '/reservations/:id/units/:unitId/prepare',
    validate({ params: unitParams, body: prepareUnitSchema }),
    async (req, res) => {
      const { id, unitId } = req.validated.params;
      res.json(json(await rentals.prepareUnit(id, unitId, req.user, req.body)));
    },
  );

  router.post(
    '/reservations/:id/preparation/ready',
    validate({ params: idParams }),
    async (req, res) => {
      res.json(json(await rentals.markReady(req.validated.params.id, req.user)));
    },
  );

  router.post(
    '/reservations/:id/checkout',
    validate({ params: idParams, body: checkoutSchema }),
    async (req, res) => {
      const { reservation, replayed } = await rentals.checkout(
        req.validated.params.id,
        req.user,
        req.body,
        { idempotencyKey: idempotencyKey(req) },
      );
      res.json(json(reservation, { replayed }));
    },
  );

  // ---- extension ------------------------------------------------------------------

  router.post(
    '/reservations/:id/extension-quote',
    validate({ params: idParams, body: extensionSchema }),
    async (req, res) => {
      const { quote } = await extensions.quote({ id: req.validated.params.id }, req.body, {
        actorType: 'vendor',
      });
      res.json({ quote: extensionQuoteView(quote) });
    },
  );

  router.post(
    '/reservations/:id/extend',
    validate({ params: idParams, body: extendSchema }),
    async (req, res) => {
      const { reservation, replayed } = await extensions.extend(
        { id: req.validated.params.id },
        req.body,
        {
          actorType: 'vendor',
          actor: req.user._id,
          idempotencyKey: idempotencyKey(req),
        },
      );
      res.json(json(reservation, { replayed }));
    },
  );

  // ---- returns and inspection -------------------------------------------------------

  router.post(
    '/reservations/:id/returns',
    validate({ params: idParams, body: returnSchema }),
    async (req, res) => {
      const { reservation, replayed } = await rentals.recordReturn(
        req.validated.params.id,
        req.user,
        req.body,
        { idempotencyKey: idempotencyKey(req) },
      );
      res.json(json(reservation, { replayed }));
    },
  );

  router.post(
    '/reservations/:id/units/:unitId/inspection',
    validate({ params: unitParams, body: inspectionSchema }),
    async (req, res) => {
      const { id, unitId } = req.validated.params;
      const { reservation, inspection, affected } = await rentals.inspect(
        id,
        unitId,
        req.user,
        req.body,
      );
      res.status(201).json(
        json(reservation, {
          inspection: vendorInspection(inspection),
          affectedReservations: affected.map((doc) => affectedReservation(doc)),
        }),
      );
    },
  );

  router.post(
    '/reservations/:id/inspections/:inspectionId/charges',
    validate({ params: inspectionParams, body: chargeDecisionSchema }),
    async (req, res) => {
      const { id, inspectionId } = req.validated.params;
      const { reservation, inspection } = await rentals.decideCharges(
        id,
        inspectionId,
        req.user,
        req.body,
      );
      res.json(json(reservation, { inspection: vendorInspection(inspection) }));
    },
  );

  router.post(
    '/reservations/:id/complete',
    validate({ params: idParams, body: completeSchema }),
    async (req, res) => {
      res.json(json(await rentals.complete(req.validated.params.id, req.user, req.body)));
    },
  );

  // ---- replacement --------------------------------------------------------------------

  router.get('/reservations/:id/units/:unitId/replacements', reservationUnit, async (req, res) => {
    const { id, unitId } = req.validated.params;
    const { candidates } = await rentals.replacementCandidates(id, unitId);
    res.json({
      items: candidates.map((u) => ({
        id: String(u._id),
        assetCode: u.assetCode,
        conditionGrade: u.conditionGrade,
      })),
    });
  });

  router.post(
    '/reservations/:id/units/:unitId/reassign',
    validate({ params: unitParams, body: reassignSchema }),
    async (req, res) => {
      const { id, unitId } = req.validated.params;
      res.json(json(await rentals.reassign(id, unitId, req.user, req.body)));
    },
  );

  // ---- finance --------------------------------------------------------------------------

  router.get('/reservations/:id/finance', validate({ params: idParams }), async (req, res) => {
    const view = await finance.vendorView(req.validated.params.id);
    res.json({
      summary: view.summary,
      lateFees: view.lateFees,
      entries: view.entries.map(vendorEntry),
      inspections: view.inspections.map(vendorInspection),
    });
  });

  router.post(
    '/reservations/:id/ledger',
    validate({ params: idParams, body: ledgerEntrySchema }),
    async (req, res) => {
      const { reservation, entry, replayed } = await finance.record(
        req.validated.params.id,
        req.user,
        req.body,
        { idempotencyKey: idempotencyKey(req) },
      );
      res
        .status(replayed ? 200 : 201)
        .json(json(reservation, { entry: vendorEntry(entry), replayed }));
    },
  );

  // ---- private evidence photos -------------------------------------------------------

  router.post(
    '/reservations/:id/units/:unitId/evidence',
    validate({ params: unitParams, query: evidenceQuery }),
    imageUpload,
    async (req, res) => {
      const { id, unitId } = req.validated.params;
      const { stage } = req.validated.query;
      if (!(await Reservation.exists({ _id: toId(id), 'allocations.unit': toId(unitId) }))) {
        throw ApiError.notFound('That unit is not part of this reservation');
      }
      const key = await evidenceStorage.save(req.image.buffer, req.image.extension);
      // Atomic: only while the unit is at a stage this evidence belongs to,
      // and below the per-unit photo limit.
      const updated = await Reservation.findOneAndUpdate(
        {
          _id: toId(id),
          allocations: op({
            $elemMatch: {
              unit: toId(unitId),
              state: op({ $in: EVIDENCE_STATES[stage] }),
              [`evidence.${MAX_EVIDENCE_PER_UNIT - 1}`]: op({ $exists: false }),
            },
          }),
        },
        {
          $push: {
            'allocations.$.evidence': {
              key,
              stage,
              contentType: req.image.contentType,
              size: req.image.size,
              uploadedBy: req.user._id,
              at: new Date(),
            },
          },
          $inc: { __v: 1 },
        },
        { returnDocument: 'after' },
      );
      if (!updated) {
        await evidenceStorage.remove(key).catch((error) => logger.error(error.message));
        throw new ApiError(
          409,
          'EVIDENCE_NOT_ALLOWED',
          `${stage} photos can't be added at this stage (or the ${MAX_EVIDENCE_PER_UNIT}-photo limit was reached)`,
        );
      }
      res.status(201).json(json(updated));
    },
  );

  // Evidence is never served statically: only signed-in vendors, only keys
  // recorded on a reservation, never cached by shared caches.
  router.get('/evidence/:key', validate({ params: evidenceParams }), async (req, res) => {
    const { key } = req.validated.params;
    const owner = await Reservation.findOne(
      { 'allocations.evidence.key': key },
      { 'allocations.evidence': 1 },
    ).lean();
    const record = owner?.allocations?.flatMap((a) => a.evidence ?? []).find((e) => e.key === key);
    if (!record) throw ApiError.notFound('Evidence not found');
    res.set('Cache-Control', 'private, no-store');
    res.set('Cross-Origin-Resource-Policy', 'same-site');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type(record.contentType);
    res.sendFile(evidenceStorage.pathFor(key), (error) => {
      if (error && !res.headersSent)
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Evidence not found' } });
    });
  });

  // ---- maintenance ------------------------------------------------------------------------

  router.get('/maintenance', validate({ query: maintenanceListQuery }), async (req, res) => {
    const { items, pagination } = await maintenanceService.list(req.validated.query);
    res.json({ items: items.map(vendorMaintenance), pagination });
  });

  router.post('/maintenance', validate({ body: maintenanceOpenSchema }), async (req, res) => {
    const { record, affected } = await maintenanceService.open(req.user, req.body);
    res.status(201).json({
      maintenance: vendorMaintenance(record),
      affectedReservations: affected.map((doc) => affectedReservation(doc)),
    });
  });

  router.get('/maintenance/:id', validate({ params: idParams }), async (req, res) => {
    res.json({
      maintenance: vendorMaintenance(await maintenanceService.get(req.validated.params.id)),
    });
  });

  router.post('/maintenance/:id/start', validate({ params: idParams }), async (req, res) => {
    res.json({
      maintenance: vendorMaintenance(await maintenanceService.start(req.validated.params.id)),
    });
  });

  router.post(
    '/maintenance/:id/notes',
    validate({ params: idParams, body: maintenanceNoteSchema }),
    async (req, res) => {
      const record = await maintenanceService.addNote(req.validated.params.id, req.user, req.body);
      res.json({ maintenance: vendorMaintenance(record) });
    },
  );

  router.post(
    '/maintenance/:id/complete',
    validate({ params: idParams, body: maintenanceCompleteSchema }),
    async (req, res) => {
      const record = await maintenanceService.complete(req.validated.params.id, req.user, req.body);
      res.json({ maintenance: vendorMaintenance(record) });
    },
  );

  // ---- settings ------------------------------------------------------------------------------

  router.get('/settings/operations', async (req, res) => {
    res.json({ settings: settingsView(await settingsService.get()) });
  });

  router.put('/settings/operations', validate({ body: settingsSchema }), async (req, res) => {
    res.json({ settings: settingsView(await settingsService.update(req.user, req.body)) });
  });

  return router;
}

/** Customer lifecycle views and extensions: `/api/v1/customer/reservations/:reference/...`. */
export function createCustomerOperationsRoutes() {
  const router = Router();
  const extensions = createExtensionService();
  const finance = createFinanceService();
  const scope = (req) => ({ customer: req.user._id, reference: req.validated.params.reference });

  router.get(
    '/reservations/:reference/charges',
    validate({ params: referenceParams }),
    async (req, res) => {
      const view = await finance.customerView(req.user, req.validated.params.reference);
      res.json({
        summary: customerSummary(view.summary),
        lateFees: view.lateFees,
        entries: view.entries.map(customerEntry),
      });
    },
  );

  router.post(
    '/reservations/:reference/extension-quote',
    validate({ params: referenceParams, body: extensionSchema }),
    async (req, res) => {
      const { quote } = await extensions.quote(scope(req), req.body, { actorType: 'customer' });
      res.json({ quote: extensionQuoteView(quote) });
    },
  );

  router.post(
    '/reservations/:reference/extend',
    validate({ params: referenceParams, body: extendSchema }),
    async (req, res) => {
      const { reservation, replayed } = await extensions.extend(scope(req), req.body, {
        actorType: 'customer',
        actor: req.user._id,
        idempotencyKey: idempotencyKey(req),
      });
      res.json({ reservation: customerReservation(reservation), replayed });
    },
  );

  return router;
}
