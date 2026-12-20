import { Router } from 'express';
import rateLimit from 'express-rate-limit';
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
import {
  createExtensionRequestService,
  customerExtensionRequest,
  requestQuoteView,
  vendorExtensionRequest,
} from './extensionRequest.service.js';
import { createFinanceService } from './finance.service.js';
import {
  createHandoverService,
  customerCredentialView,
  recordWrongCode,
} from './handover.service.js';
import { maintenanceService } from './maintenance.service.js';
import { automateRequest } from '../autopilot/extensions.js';
import {
  acceptRevisedSchema,
  chargeDecisionSchema,
  checkoutSchema,
  completeSchema,
  evidenceParams,
  evidenceQuery,
  extendSchema,
  extensionRequestListQuery,
  extensionRequestParams,
  extensionRequestSchema,
  extensionSchema,
  handoverVerifySchema,
  inspectionParams,
  inspectionSchema,
  ledgerEntrySchema,
  maintenanceCompleteSchema,
  maintenanceListQuery,
  maintenanceNoteSchema,
  maintenanceOpenSchema,
  prepareAllSchema,
  prepareUnitSchema,
  reassignSchema,
  rejectRequestSchema,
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
import { customerTimeline, vendorTimeline } from './timeline.js';

const MAX_EVIDENCE_PER_UNIT = 20;
const EVIDENCE_STATES = {
  checkout: ['prepared', 'checked_out'],
  return: ['checked_out', 'returned'],
  inspection: ['returned', 'inspected'],
  // Phase 1: evidence for a loss / theft / non-return declaration (before or after it).
  loss: ['checked_out', 'lost'],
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

/** Batch B: per-user limiter for handover credential generation and verification. */
const handoverLimiter = (name, limit, windowMs) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `handover:${name}:${req.user?._id ?? 'anonymous'}`,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many attempts. Please wait a moment.')),
  });

/** Runs a checkout / return; a wrong manual handover code still counts towards the lock. */
async function withHandoverAccounting(work) {
  try {
    return await work();
  } catch (error) {
    if (error?.wrongCodeFor) await recordWrongCode(error.wrongCodeFor);
    throw error;
  }
}

/** Vendor rental operations, maintenance, finance and settings: `/api/v1/vendor/...`. */
const AUTO_ANALYSIS_DELAY_MS = 60_000;

export function createVendorOperationsRoutes({ evidenceStorage, logger = console }) {
  const router = Router();
  const rentals = createRentalService();
  const extensions = createExtensionService();
  const extensionRequests = createExtensionRequestService();
  const handovers = createHandoverService();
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

  // Batch AI-3: "Mark all as prepared" — every eligible allocated unit in one transaction.
  router.post(
    '/reservations/:id/preparation/prepare-all',
    validate({ params: idParams, body: prepareAllSchema }),
    async (req, res) => {
      const result = await rentals.prepareUnits(req.validated.params.id, req.user, {
        accessoriesVerified: [],
        notes: req.body.notes,
      });
      res.json(
        json(result.reservation, {
          prepared: result.prepared,
          alreadyPrepared: result.alreadyPrepared,
          skipped: result.skipped,
          progress: result.progress,
        }),
      );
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
      const key = idempotencyKey(req);
      const { reservation, replayed } = await withHandoverAccounting(() =>
        rentals.checkout(req.validated.params.id, req.user, req.body, { idempotencyKey: key }),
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

  // ---- Batch B: operational timeline -------------------------------------------------

  router.get('/reservations/:id/timeline', validate({ params: idParams }), async (req, res) => {
    res.json({ timeline: await vendorTimeline(req.validated.params.id) });
  });

  // ---- Batch B: customer extension requests ----------------------------------------

  router.get(
    '/extension-requests',
    validate({ query: extensionRequestListQuery }),
    async (req, res) => {
      const items = await extensionRequests.listForVendor(req.validated.query);
      res.json({ items: items.map(vendorExtensionRequest) });
    },
  );

  router.get(
    '/reservations/:id/extension-requests',
    validate({ params: idParams }),
    async (req, res) => {
      const items = await extensionRequests.listForReservation(req.validated.params.id);
      res.json({ items: items.map(vendorExtensionRequest) });
    },
  );

  router.get('/extension-requests/:id', validate({ params: idParams }), async (req, res) => {
    const view = await extensionRequests.review(req.validated.params.id);
    res.json({
      request: vendorExtensionRequest({
        ...view.request.toObject(),
        reservation: view.reservation,
      }),
      current: view.fresh ? extensionQuoteView(view.fresh) : null,
      termsChanged: view.termsChanged,
      conflicts: view.conflicts,
      inapplicable: view.inapplicable,
    });
  });

  router.post(
    '/extension-requests/:id/approve',
    validate({ params: idParams }),
    async (req, res) => {
      const result = await extensionRequests.approve(req.validated.params.id, req.user);
      const body = {
        outcome: result.outcome,
        request: vendorExtensionRequest(result.request),
        reservation: vendorReservation(result.reservation),
        replayed: result.replayed,
      };
      if (result.outcome === 'expired') {
        throw new ApiError(409, 'REQUEST_EXPIRED', result.reason, body);
      }
      res.json(body);
    },
  );

  router.post(
    '/extension-requests/:id/reject',
    validate({ params: idParams, body: rejectRequestSchema }),
    async (req, res) => {
      const { request, replayed } = await extensionRequests.reject(
        req.validated.params.id,
        req.user,
        req.body,
      );
      res.json({ request: vendorExtensionRequest(request), replayed });
    },
  );

  // ---- Batch B: QR / code handover verification (read-only) -------------------------

  router.post(
    '/handover/verify',
    handoverLimiter('verify', 30, 60_000),
    validate({ body: handoverVerifySchema }),
    async (req, res) => {
      const result = await handovers.verify(req.body);
      res.set('Cache-Control', 'no-store');
      res.json({
        purpose: result.credential.purpose,
        method: result.method,
        expiresAt: result.credential.expiresAt,
        problems: result.problems,
        reservation: vendorReservation(result.reservation),
      });
    },
  );

  // ---- returns and inspection -------------------------------------------------------

  router.post(
    '/reservations/:id/returns',
    validate({ params: idParams, body: returnSchema }),
    async (req, res) => {
      const key = idempotencyKey(req);
      const { reservation, replayed } = await withHandoverAccounting(() =>
        rentals.recordReturn(req.validated.params.id, req.user, req.body, { idempotencyKey: key }),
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
          // Return photos queue one automatic AI analysis a minute after the last photo
          // (persisted; the autopilot sweep runs it once the unit is returned).
          ...(['return', 'inspection'].includes(stage) && {
            $set: {
              'allocations.$.autoAnalysis': {
                dueAt: new Date(Date.now() + AUTO_ANALYSIS_DELAY_MS),
                requestedBy: req.user._id,
                attempts: 0,
                lastError: '',
              },
            },
          }),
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
export function createCustomerOperationsRoutes({ payments = null } = {}) {
  const router = Router();
  const extensions = createExtensionService();
  const extensionRequests = createExtensionRequestService();
  const handovers = createHandoverService();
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

  // Batch B: chronological rental timeline (recorded events + upcoming steps).
  router.get(
    '/reservations/:reference/timeline',
    validate({ params: referenceParams }),
    async (req, res) => {
      res.json({ timeline: await customerTimeline(req.user, req.validated.params.reference) });
    },
  );

  // Batch B: pickup / return handover credentials (QR + manual code).
  router.get(
    '/reservations/:reference/handover-credentials',
    validate({ params: referenceParams }),
    async (req, res) => {
      const { purpose, active } = await handovers.status(req.user, req.validated.params.reference);
      res.json({
        purpose,
        active: active ? { purpose: active.purpose, expiresAt: active.expiresAt } : null,
      });
    },
  );

  router.post(
    '/reservations/:reference/handover-credentials',
    handoverLimiter('issue', 20, 10 * 60_000),
    validate({ params: referenceParams }),
    async (req, res) => {
      const issued = await handovers.issue(req.user, req.validated.params.reference);
      // The secret parts exist only in this response: never cache it.
      res.set('Cache-Control', 'no-store');
      res.status(201).json({ credential: customerCredentialView(issued) });
    },
  );

  // Batch B: customers no longer extend directly; they send a request the shop decides on.
  router.post('/reservations/:reference/extend', () => {
    throw new ApiError(
      410,
      'EXTENSION_REQUEST_REQUIRED',
      'Extensions are now requested and approved by the rental team. Send an extension request instead.',
    );
  });

  router.get(
    '/reservations/:reference/extension-requests',
    validate({ params: referenceParams }),
    async (req, res) => {
      const items = await extensionRequests.listForCustomer(
        req.user,
        req.validated.params.reference,
      );
      res.json({ items: items.map(customerExtensionRequest) });
    },
  );

  router.post(
    '/reservations/:reference/extension-requests',
    validate({ params: referenceParams, body: extensionRequestSchema }),
    async (req, res) => {
      const { request, replayed } = await extensionRequests.submit(
        req.user,
        req.validated.params.reference,
        req.body,
        { idempotencyKey: idempotencyKey(req) },
      );
      // Phase 5: priced, available and unchanged → approved now (nothing to pay) or an
      // online payment opens with the extra time held; otherwise the shop decides.
      let current = request;
      if (!replayed) {
        try {
          ({ request: current } = await automateRequest(request._id, { settings: payments }));
        } catch (error) {
          if (!(error instanceof ApiError)) throw error; // the sweep retries; shop can decide
        }
      }
      res
        .status(replayed ? 200 : 201)
        .json({ request: customerExtensionRequest(current ?? request), replayed });
    },
  );

  router.post(
    '/reservations/:reference/extension-requests/:requestId/withdraw',
    validate({ params: extensionRequestParams }),
    async (req, res) => {
      const { reference, requestId } = req.validated.params;
      const { request, replayed } = await extensionRequests.withdraw(
        req.user,
        reference,
        requestId,
      );
      res.json({ request: customerExtensionRequest(request), replayed });
    },
  );

  router.post(
    '/reservations/:reference/extension-requests/:requestId/accept',
    validate({ params: extensionRequestParams, body: acceptRevisedSchema }),
    async (req, res) => {
      const { reference, requestId } = req.validated.params;
      const result = await extensionRequests.accept(req.user, reference, requestId, req.body);
      const body = {
        outcome: result.outcome,
        request: customerExtensionRequest(result.request),
        reservation: customerReservation(result.reservation),
        replayed: result.replayed,
      };
      if (result.outcome === 'revised') {
        throw new ApiError(
          409,
          'QUOTE_CHANGED',
          'The terms changed again. Please review the updated terms.',
          { ...body, quote: requestQuoteView(result.request.revisedQuote) },
        );
      }
      if (result.outcome === 'expired') {
        throw new ApiError(409, 'REQUEST_EXPIRED', result.reason, body);
      }
      res.json(body);
    },
  );

  return router;
}
