import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { idParams } from '../inventory/inventory.schemas.js';
import { IGNORE_KINDS } from './incomingPayment.model.js';
import { receiptUpload } from './receiptFiles.js';

/**
 * Vendor payment reconciliation: `/api/v1/vendor/payments/...` (inside the vendor
 * portal router, so every route needs a signed-in, active vendor). Every decision
 * carries an explicit reason; receipts and refund proofs are served privately.
 */
const reason = z.string().trim().max(1000);
const objectId = z.string().regex(/^[a-f0-9]{24}$/i, 'Unknown record');
const page = z.coerce.number().int().min(1).max(10_000).default(1);

const listQuery = z.object({
  view: z
    .enum([
      'review',
      'pending',
      'unmatched',
      'late',
      'duplicate',
      'amount',
      'refunds',
      'verified',
      'ignored',
      'emails',
      'all',
    ])
    .default('review'),
  search: z.string().trim().max(100).optional(),
  page,
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const candidatesQuery = z.object({
  search: z.string().trim().max(100).optional(),
  purpose: z.enum(['booking', 'balance']).default('booking'),
});
const receiptParams = idParams.extend({ receiptId: objectId });

const schemas = {
  confirm: z.strictObject({ reservationId: objectId, reason }),
  replace: z
    .strictObject({
      startAt: z.coerce.date().optional(),
      endAt: z.coerce.date().optional(),
      reason,
    })
    .refine((v) => Boolean(v.startAt) === Boolean(v.endAt), {
      message: 'Give both the new pickup and return times, or neither',
      path: ['endAt'],
    }),
  correction: z.strictObject({ message: z.string().trim().max(500), reason }),
  refundDue: z.strictObject({ reason }),
  refund: z.strictObject({
    amount: z.number().int().positive(),
    method: z.enum(['nayapay', 'bank_transfer', 'mobile_wallet', 'cash', 'other']),
    reference: z.string().trim().min(1, "Enter the refund's transaction reference").max(80),
    refundedAt: z.coerce.date(),
    note: z.string().trim().max(500).default(''),
    reason,
  }),
  setAside: z.strictObject({ kind: z.enum(IGNORE_KINDS), reason }),
  applyToBalance: z.strictObject({ reservationId: objectId, reason }),
  reopen: z.strictObject({ reason }),
};

function sendPrivateFile(res, file, name) {
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Cross-Origin-Resource-Policy', 'same-site');
  res.set(
    'Content-Disposition',
    file.contentType === 'application/pdf' ? `attachment; filename="${name}.pdf"` : 'inline',
  );
  res.type(file.contentType);
  res.sendFile(file.path, (error) => {
    if (error && !res.headersSent)
      res.status(404).json({ error: { code: 'NOT_FOUND', message: 'File not found' } });
  });
}

export function createVendorReconciliationRoutes({ reconciliation }) {
  const router = Router();
  // Financial actions: a modest per-vendor limit stops runaway retries.
  const actionLimiter = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => `recon:${req.user?._id}`,
  });

  router.get('/payments/summary', async (req, res) => {
    res.json(await reconciliation.overview());
  });

  router.get('/payments', validate({ query: listQuery }), async (req, res) => {
    res.json(await reconciliation.list(req.validated.query));
  });

  router.get('/payments/:id', validate({ params: idParams }), async (req, res) => {
    res.json(await reconciliation.detail(req.validated.params.id));
  });

  router.get(
    '/payments/:id/candidates',
    validate({ params: idParams, query: candidatesQuery }),
    async (req, res) => {
      res.json({
        items: await reconciliation.candidates(req.validated.params.id, req.validated.query),
      });
    },
  );

  router.get(
    '/payments/:id/receipts/:receiptId/file',
    validate({ params: receiptParams }),
    async (req, res) => {
      const { id, receiptId } = req.validated.params;
      sendPrivateFile(res, await reconciliation.receiptFile(id, receiptId), 'receipt');
    },
  );

  router.get('/payments/:id/refund/evidence', validate({ params: idParams }), async (req, res) => {
    sendPrivateFile(
      res,
      await reconciliation.refundEvidenceFile(req.validated.params.id),
      'refund',
    );
  });

  const action = (path, schema, run) =>
    router.post(
      `/payments/:id/${path}`,
      actionLimiter,
      validate({ params: idParams, body: schema }),
      async (req, res) => {
        const result = await run(req.validated.params.id, req.user, req.body);
        res.json({ result, case: await reconciliation.detail(req.validated.params.id) });
      },
    );
  action('confirm', schemas.confirm, reconciliation.confirm);
  action('replacement', schemas.replace, reconciliation.replace);
  action('correction-request', schemas.correction, reconciliation.requestCorrection);
  action('refund-due', schemas.refundDue, reconciliation.markRefundDue);
  action('refund', schemas.refund, reconciliation.recordRefund);
  action('set-aside', schemas.setAside, reconciliation.setAside);
  action('reopen', schemas.reopen, reconciliation.reopen);
  action('apply-to-balance', schemas.applyToBalance, reconciliation.applyToBalance);

  router.post(
    '/payments/:id/refund/evidence',
    actionLimiter,
    validate({ params: idParams }),
    receiptUpload,
    async (req, res) => {
      const result = await reconciliation.attachRefundEvidence(
        req.validated.params.id,
        req.user,
        req.file,
      );
      res.status(201).json({ result, case: await reconciliation.detail(req.validated.params.id) });
    },
  );

  return router;
}
