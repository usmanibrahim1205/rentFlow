import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { idParams } from '../inventory/inventory.schemas.js';
import { referenceParams } from '../reservations/reservation.schemas.js';
import { Reservation } from '../reservations/reservation.model.js';
import { ApiError } from '../../utils/ApiError.js';
import { createDocumentService, documentSummary } from './documents.service.js';
import { renderDocumentPdf } from './pdf.js';

const numberShape = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^(INV|SUP|ADJ|RCT|DRF)-\d{4}-\d{6}$/, 'Invalid document number');

async function sendPdf(res, document) {
  const pdf = await renderDocumentPdf(document.snapshot);
  res.set('Content-Type', 'application/pdf');
  res.set('Content-Disposition', `attachment; filename="${document.number}.pdf"`);
  // Financial documents: never stored by shared caches or kept by the browser.
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.send(pdf);
}

/** Customer: own rental documents only. Mounted inside the customer portal. */
export function createCustomerDocumentRoutes({ env }) {
  const router = Router();
  const documents = createDocumentService({ env });

  router.get(
    '/reservations/:reference/documents',
    validate({ params: referenceParams }),
    async (req, res) => {
      const items = await documents.forCustomer(req.user, req.validated.params.reference);
      res.json({ items: items.map(documentSummary) });
    },
  );

  router.get(
    '/reservations/:reference/documents/:number/pdf',
    validate({ params: referenceParams.extend({ number: numberShape }) }),
    async (req, res) => {
      const { reference, number } = req.validated.params;
      await sendPdf(res, await documents.customerDocument(req.user, reference, number));
    },
  );

  return router;
}

/** Vendor (shop staff): documents of any rental of the shop. Mounted inside the vendor portal. */
export function createVendorDocumentRoutes({ env }) {
  const router = Router();
  const documents = createDocumentService({ env });

  router.get('/reservations/:id/documents', validate({ params: idParams }), async (req, res) => {
    if (!(await Reservation.exists({ _id: req.validated.params.id }))) {
      throw ApiError.notFound('Reservation not found');
    }
    const items = await documents.listForReservation(req.validated.params.id);
    res.json({ items: items.map(documentSummary) });
  });

  router.get(
    '/documents/:number/pdf',
    validate({ params: z.object({ number: numberShape }) }),
    async (req, res) => {
      await sendPdf(res, await documents.vendorDocument(req.validated.params.number));
    },
  );

  return router;
}
