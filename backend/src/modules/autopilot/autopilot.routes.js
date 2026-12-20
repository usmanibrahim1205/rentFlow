import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { runTransaction } from '../../config/transactions.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { idParams } from '../inventory/inventory.schemas.js';
import { loadReservation, persist } from '../operations/common.js';
import { checkoutDraft, customerHandoverView } from '../operations/handoverDraft.js';
import { inspectionDraft } from '../operations/inspectionAssist.js';
import { ensureAllocations } from '../operations/lifecycle.js';
import { createLossService } from '../operations/loss.service.js';
import {
  bulkInspectionSchema,
  lossDeclarationSchema,
  lossRecoverySchema,
  unitParams,
} from '../operations/operations.schemas.js';
import { createRefundService } from '../operations/refund.service.js';
import { createRentalService } from '../operations/rental.service.js';
import { PAYMENT_METHODS } from '../operations/ledger.model.js';
import { createOnlinePaymentService } from '../payments/online.service.js';
import { receiptUpload } from '../payments/receiptFiles.js';
import { createReceiptService } from '../payments/receipts.service.js';
import { idempotencyKeySchema, referenceParams } from '../reservations/reservation.schemas.js';
import { vendorReservation } from '../reservations/serializers.js';
import { exceptionQueue } from './exceptions.js';
import { getLifecyclePolicy, updateLifecyclePolicy } from './policy.js';
import { runAutopilot } from './runner.js';

function idempotencyKey(req) {
  const key = idempotencyKeySchema.safeParse(req.get('idempotency-key') ?? undefined);
  if (!key.success) {
    throw ApiError.validation([
      { location: 'headers', path: 'Idempotency-Key', message: key.error.issues[0].message },
    ]);
  }
  return key.data;
}

const bool = z.boolean();
const hours = (max) => z.number().int().min(1).max(max);
export const lifecyclePolicySchema = z.strictObject({
  version: z.number().int().min(0),
  paused: bool.optional(),
  preparation: z
    .strictObject({
      autoStart: bool,
      leadHours: hours(168),
      autoReady: bool,
      autoSubstitute: bool,
    })
    .partial()
    .optional(),
  handover: z
    .strictObject({
      requireRentalPaid: bool,
      requireDepositCollected: bool,
      digitalAcknowledgement: bool,
    })
    .partial()
    .optional(),
  extensions: z
    .strictObject({ autoApprove: bool, paymentHoldMinutes: z.number().int().min(10).max(240) })
    .partial()
    .optional(),
  monitoring: z
    .strictObject({
      overdueEscalationHours: hours(240),
      maxRepeatReminders: z.number().int().min(1).max(30),
    })
    .partial()
    .optional(),
  noShow: z
    .strictObject({ autoCancel: bool, cancelAfterMinutes: z.number().int().min(60).max(4320) })
    .partial()
    .optional(),
  settlement: z
    .strictObject({
      applyDepositToCharges: bool,
      autoChargeMissingAccessories: bool,
      createRefundTasks: bool,
      autoComplete: bool,
      completeWithOutstanding: bool,
    })
    .partial()
    .optional(),
  inspection: z
    .strictObject({ autoAnalyze: bool, maxAutoAnalysesPerDay: z.number().int().min(0).max(500) })
    .partial()
    .optional(),
});

const refundRecordSchema = z.strictObject({
  amount: z.number().int().positive(),
  method: z.enum(PAYMENT_METHODS),
  reference: z.string().trim().min(4, "Enter the transfer's reference").max(80),
  note: z.string().trim().max(500).default(''),
  sentAt: z.coerce.date().optional(),
  confirmTransferSent: z.literal(true, { error: 'Confirm that you have sent the transfer' }),
});
const refundListQuery = z.object({
  status: z.enum(['due', 'paid', 'closed', 'all']).default('due'),
});

/** Vendor: lifecycle autopilot controls, exceptions, refunds, loss, prefilled drafts. */
export function createVendorAutopilotRoutes({ settings = null } = {}) {
  const router = Router();
  const rentals = createRentalService();
  const loss = createLossService();
  const refunds = createRefundService();
  const json = (doc, extra = {}) => ({ reservation: vendorReservation(doc), ...extra });

  router.get('/automation/lifecycle-policy', async (req, res) => {
    res.json({ policy: await getLifecyclePolicy() });
  });
  router.put(
    '/automation/lifecycle-policy',
    validate({ body: lifecyclePolicySchema }),
    async (req, res) => {
      res.json({ policy: await updateLifecyclePolicy(req.user, req.body) });
    },
  );
  // Runs one autopilot pass now (the same idempotent pass the server runs every minute).
  router.post('/automation/lifecycle/run', async (req, res) => {
    res.json({ report: await runAutopilot({ settings }) });
  });

  router.get('/exceptions', async (req, res) => {
    res.json(await exceptionQueue());
  });

  router.get('/refunds', validate({ query: refundListQuery }), async (req, res) => {
    res.json({ items: await refunds.list(req.validated.query) });
  });
  router.get('/refunds/:id', validate({ params: idParams }), async (req, res) => {
    res.json({ refund: await refunds.detail(req.validated.params.id) });
  });
  router.post(
    '/refunds/:id/transfer',
    validate({ params: idParams, body: refundRecordSchema }),
    async (req, res) => {
      const { replayed } = await refunds.recordTransfer(
        req.validated.params.id,
        req.user,
        req.body,
      );
      res.json({ refund: await refunds.detail(req.validated.params.id), replayed });
    },
  );

  router.get(
    '/reservations/:id/checkout-draft',
    validate({ params: idParams }),
    async (req, res) => {
      const doc = await loadReservation({ _id: req.validated.params.id });
      ensureAllocations(doc);
      res.json({ draft: await checkoutDraft(doc) });
    },
  );

  router.get(
    '/reservations/:id/units/:unitId/inspection-draft',
    validate({ params: unitParams }),
    async (req, res) => {
      const { id, unitId } = req.validated.params;
      const { draft } = await inspectionDraft(id, unitId);
      res.json({ draft });
    },
  );

  // One confirmation for every returned unit with nothing to report (staff checked them).
  router.post(
    '/reservations/:id/inspections/unchanged',
    validate({ params: idParams, body: bulkInspectionSchema }),
    async (req, res) => {
      const result = await rentals.inspectUnchanged(req.validated.params.id, req.user, req.body);
      res.json(
        json(result.reservation, {
          inspected: result.inspected,
          skipped: result.skipped,
        }),
      );
    },
  );

  router.post(
    '/reservations/:id/units/:unitId/loss',
    validate({ params: unitParams, body: lossDeclarationSchema }),
    async (req, res) => {
      const { id, unitId } = req.validated.params;
      const { reservation, replayed } = await loss.declare(id, unitId, req.user, req.body, {
        idempotencyKey: idempotencyKey(req),
      });
      res.json(json(reservation, { replayed }));
    },
  );
  router.post(
    '/reservations/:id/units/:unitId/loss/recover',
    validate({ params: unitParams, body: lossRecoverySchema }),
    async (req, res) => {
      const { id, unitId } = req.validated.params;
      const { reservation } = await loss.recover(id, unitId, req.user, req.body);
      res.json(json(reservation));
    },
  );

  return router;
}

const startPaymentSchema = z.strictObject({
  include: z
    .array(z.enum(['deposit', 'charges']))
    .min(1)
    .max(2)
    .default(['deposit', 'charges']),
});
const acknowledgeSchema = z.strictObject({
  snapshotHash: z.string().regex(/^[a-f0-9]{64}$/, 'Reload the handover details'),
  accept: z.literal(true, { error: 'Confirm the condition, accessories, terms and amounts' }),
});

const receiptLimiter = rateLimit({
  windowMs: 10 * 60_000,
  limit: 20,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: (req) => `online-receipt:${req.user?._id ?? 'anonymous'}`,
  handler: (req, res, next) =>
    next(new ApiError(429, 'RATE_LIMITED', 'Too many uploads. Please wait a moment.')),
});

/** Customer: online payments of what is owed, and the digital handover acknowledgement. */
export function createCustomerAutopilotRoutes({
  env = null,
  payments = null,
  storage = null,
  provider = null,
  matcher = null,
  logger = console,
} = {}) {
  const router = Router();
  const online = createOnlinePaymentService({ settings: payments });
  const receipts = env
    ? createReceiptService({
        env,
        storage,
        provider,
        load: online.loadForReceipts,
        onReadingDone: matcher ? (intentId) => matcher.trigger('intent', intentId) : null,
      })
    : null;

  router.get(
    '/reservations/:reference/payments',
    validate({ params: referenceParams }),
    async (req, res) => {
      res.json(await online.view(req.user, req.validated.params.reference));
    },
  );
  router.post(
    '/reservations/:reference/payments',
    validate({ params: referenceParams, body: startPaymentSchema }),
    async (req, res) => {
      const { replayed } = await online.start(req.user, req.validated.params.reference, req.body);
      res
        .status(replayed ? 200 : 201)
        .json({ ...(await online.view(req.user, req.validated.params.reference)), replayed });
    },
  );
  router.post(
    '/reservations/:reference/payments/cancel',
    validate({ params: referenceParams }),
    async (req, res) => {
      await online.cancel(req.user, req.validated.params.reference);
      res.json(await online.view(req.user, req.validated.params.reference));
    },
  );
  router.post(
    '/reservations/:reference/payments/receipts',
    receiptLimiter,
    validate({ params: referenceParams }),
    receiptUpload,
    async (req, res) => {
      if (!receipts)
        throw new ApiError(503, 'RECEIPTS_UNAVAILABLE', 'Receipt upload is unavailable');
      const reference = req.validated.params.reference;
      const { receipt, replayed } = await receipts.upload(req.user, reference, req.file);
      const { intent } = await online.loadForReceipts(req.user, reference);
      receipts.extractInBackground(req.user, intent._id, receipt._id, logger);
      res
        .status(replayed ? 200 : 201)
        .json({ ...(await online.view(req.user, reference)), replayed });
    },
  );

  router.get(
    '/reservations/:reference/handover-review',
    validate({ params: referenceParams }),
    async (req, res) => {
      const doc = await loadReservation({
        customer: req.user._id,
        reference: req.validated.params.reference,
      });
      ensureAllocations(doc);
      res.set('Cache-Control', 'no-store');
      res.json({ review: customerHandoverView(await checkoutDraft(doc)) });
    },
  );
  router.post(
    '/reservations/:reference/handover-review/acknowledge',
    validate({ params: referenceParams, body: acknowledgeSchema }),
    async (req, res) => {
      const review = await runTransaction(async (session) => {
        const now = new Date();
        const doc = await loadReservation(
          { customer: req.user._id, reference: req.validated.params.reference },
          session,
        );
        ensureAllocations(doc);
        const draft = await checkoutDraft(doc, { session, now });
        if (!draft.digitalAcknowledgement) {
          throw new ApiError(
            409,
            'ACKNOWLEDGEMENT_DISABLED',
            'Confirm the details with the shop at pickup',
          );
        }
        if (doc.status !== 'ready_for_pickup') {
          throw new ApiError(409, 'NOT_READY', 'Your equipment is not ready for pickup yet');
        }
        if (draft.snapshotHash !== req.body.snapshotHash) {
          throw new ApiError(
            409,
            'HANDOVER_CHANGED',
            'The handover details changed. Please review them again.',
            { review: customerHandoverView(draft) },
          );
        }
        if (draft.acknowledgement?.current) return customerHandoverView(draft);
        doc.acknowledgements.push({
          stage: 'pickup',
          version: doc.acknowledgements.filter((a) => a.stage === 'pickup').length + 1,
          termsVersion: draft.termsVersion,
          snapshotHash: draft.snapshotHash,
          snapshot: draft.snapshot,
          at: now,
          by: req.user._id,
          channel: 'web',
        });
        await persist(doc, session);
        return customerHandoverView(await checkoutDraft(doc, { session, now }));
      });
      res.json({ review });
    },
  );

  return router;
}
