import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { idParams } from '../inventory/inventory.schemas.js';
import '../inventory/category.model.js';
import { Equipment } from '../inventory/equipment.model.js';
import { getOperationalSettings } from '../operations/settings.model.js';
import { packagesService } from '../packages/packages.js';
import { checkAvailability, isBookable } from './availability.js';
import {
  availabilityQuery,
  calendarQuery,
  confirmSchema,
  createReservationSchema,
  customerCancelSchema,
  customerListQuery,
  idempotencyKeySchema,
  quoteRequestSchema,
  reasonSchema,
  referenceParams,
  vendorCalendarQuery,
  vendorListQuery,
  vendorNotesSchema,
} from './reservation.schemas.js';
import { validatePeriod } from './reservations.service.js';
import { receiptUpload } from '../payments/receiptFiles.js';
import { receiptCorrectionsSchema } from '../payments/receipts.service.js';
import { customerReservation, publicQuote, vendorReservation } from './serializers.js';
import { BUSINESS_TIME_ZONE } from './time.js';

const equipmentSlugParams = z.object({ slug: z.string().trim().toLowerCase().max(80) });

/** Calendar months a customer may ask for: the current business month … 12 months ahead. */
function assertCalendarMonth(month, now = new Date()) {
  const current = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE })
    .format(now)
    .slice(0, 7);
  const [y, m] = current.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + 12, 1)).toISOString().slice(0, 7);
  if (month < current || month > last) {
    throw ApiError.validation([
      { location: 'query', path: 'month', message: 'Choose a month from now to 12 months ahead' },
    ]);
  }
}

async function bookableEquipmentBySlug(slug) {
  const equipment = await Equipment.findOne({ slug }).populate('category', 'name slug status');
  if (!isBookable(equipment)) throw ApiError.notFound('Equipment not found');
  return equipment;
}

/** Public, unauthenticated quotation and aggregate availability: `/api/v1/catalog/*`. */
export function createPublicReservationRoutes({ reservations }) {
  const router = Router();

  // POST because the selection can hold many items; it changes nothing.
  router.post('/quotes', validate({ body: quoteRequestSchema }), async (req, res) => {
    res.json({ quote: publicQuote(await reservations.quote(req.body)) });
  });

  router.get(
    '/equipment/:slug/availability',
    validate({ params: equipmentSlugParams, query: availabilityQuery }),
    async (req, res) => {
      const { startAt, endAt, quantity } = req.validated.query;
      validatePeriod({ startAt, endAt }, new Date(), 'query');
      const equipment = await bookableEquipmentBySlug(req.validated.params.slug);
      const { turnaroundMinutes } = await getOperationalSettings();
      const result = await checkAvailability({
        equipment,
        quantity,
        startAt,
        endAt,
        bufferMs: turnaroundMinutes * 60 * 1000,
      });
      res.json({
        availability: {
          startAt,
          endAt,
          requestedQuantity: result.requestedQuantity,
          availableQuantity: result.availableQuantity,
          available: result.available,
        },
      });
    },
  );

  // Batch A: calendars are public and cheap but not free — bounded per IP and to the
  // months a booking can actually use (this month … 12 months ahead).
  const calendarLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 60,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) =>
      next(
        new ApiError(429, 'RATE_LIMITED', 'Too many availability requests. Please wait a moment.'),
      ),
  });

  router.get(
    '/equipment/:slug/calendar',
    calendarLimiter,
    validate({ params: equipmentSlugParams, query: calendarQuery }),
    async (req, res) => {
      const { month, quantity } = req.validated.query;
      assertCalendarMonth(month);
      const equipment = await bookableEquipmentBySlug(req.validated.params.slug);
      const days = await reservations.customerCalendar(
        { demand: [{ equipment: equipment._id, perSet: 1 }], bookable: true },
        month,
        { quantity },
      );
      res.json({
        equipment: { slug: equipment.slug, name: equipment.name },
        month,
        quantity,
        timeZone: BUSINESS_TIME_ZONE,
        days: days.map(({ date, status, availableSets }) => ({
          date,
          status,
          availableUnits: availableSets,
        })),
      });
    },
  );

  router.get(
    '/packages/:slug/calendar',
    calendarLimiter,
    validate({ params: equipmentSlugParams, query: calendarQuery }),
    async (req, res) => {
      const { month, quantity } = req.validated.query;
      assertCalendarMonth(month);
      const pkg = await packagesService.getPublic(req.validated.params.slug);
      const days = await reservations.customerCalendar(
        {
          demand: pkg.components.map((c) => ({ equipment: c.equipment._id, perSet: c.quantity })),
          bookable: true,
        },
        month,
        { quantity },
      );
      res.json({
        package: { slug: pkg.slug, name: pkg.name },
        month,
        quantity,
        timeZone: BUSINESS_TIME_ZONE,
        days: days.map(({ date, status, availableSets }) => ({
          date,
          status,
          availablePackages: availableSets,
        })),
      });
    },
  );

  return router;
}

/** Signed-in customer's own reservations: `/api/v1/customer/reservations`. */
export function createCustomerReservationRoutes({ reservations, checkout = null }) {
  const router = Router();
  // Uploads are heavy: a few per minute per account is plenty for a real customer.
  const receiptUploadLimiter = rateLimit({
    windowMs: 60_000,
    limit: 6,
    // Mounted behind the customer role guard: there is always a signed-in user.
    keyGenerator: (req) => String(req.user._id),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) =>
      next(new ApiError(429, 'RATE_LIMITED', 'Too many uploads. Please wait a minute.')),
  });
  const json = (doc) => ({ reservation: customerReservation(doc) });

  router.get('/reservations', validate({ query: customerListQuery }), async (req, res) => {
    const { items, pagination } = await reservations.listForCustomer(req.user, req.validated.query);
    const now = new Date();
    res.json({ items: items.map((doc) => customerReservation(doc, now)), pagination });
  });

  router.post('/reservations', validate({ body: createReservationSchema }), async (req, res) => {
    const key = idempotencyKeySchema.safeParse(req.get('idempotency-key') ?? undefined);
    if (!key.success) {
      throw ApiError.validation([
        { location: 'headers', path: 'Idempotency-Key', message: key.error.issues[0].message },
      ]);
    }
    const { reservation, replayed } = await reservations.create(req.user, req.body, {
      idempotencyKey: key.data,
    });
    res.status(replayed ? 200 : 201).json({ ...json(reservation), replayed });
  });

  router.get(
    '/reservations/:reference',
    validate({ params: referenceParams }),
    async (req, res) => {
      res.json(json(await reservations.getForCustomer(req.user, req.validated.params.reference)));
    },
  );

  // Prepaid checkout: server-authoritative payment state of the customer's OWN booking.
  // There is deliberately no endpoint that marks a payment as paid or confirmed.
  if (checkout) {
    router.get(
      '/reservations/:reference/payment',
      validate({ params: referenceParams }),
      async (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json({ payment: await checkout.view(req.user, req.validated.params.reference) });
      },
    );
    router.get(
      '/reservations/:reference/payment/status',
      validate({ params: referenceParams }),
      async (req, res) => {
        res.set('Cache-Control', 'no-store');
        res.json({ status: await checkout.status(req.user, req.validated.params.reference) });
      },
    );
    const receiptParams = referenceParams.extend({
      receiptId: z.string().regex(/^[a-f0-9]{24}$/i, 'Unknown receipt'),
    });
    // Receipts are customer evidence only: uploading one never confirms anything.
    router.post(
      '/reservations/:reference/payment/receipts',
      receiptUploadLimiter,
      validate({ params: referenceParams }),
      receiptUpload,
      async (req, res) => {
        const { view, replayed } = await checkout.uploadReceipt(
          req.user,
          req.validated.params.reference,
          req.file,
        );
        res.status(replayed ? 200 : 201).json({ payment: view, replayed });
      },
    );
    router.post(
      '/reservations/:reference/payment/receipts/:receiptId/extract',
      validate({ params: receiptParams }),
      async (req, res) => {
        const { reference, receiptId } = req.validated.params;
        const { view } = await checkout.retryExtraction(req.user, reference, receiptId);
        res.status(202).json({ payment: view });
      },
    );
    router.patch(
      '/reservations/:reference/payment/receipts/:receiptId/details',
      validate({ params: receiptParams, body: receiptCorrectionsSchema }),
      async (req, res) => {
        const { reference, receiptId } = req.validated.params;
        res.json({
          payment: await checkout.correctReceipt(req.user, reference, receiptId, req.body),
        });
      },
    );
    router.get(
      '/reservations/:reference/payment/receipts/:receiptId/file',
      validate({ params: receiptParams }),
      async (req, res) => {
        const { reference, receiptId } = req.validated.params;
        const file = await checkout.receiptFile(req.user, reference, receiptId);
        res.set('Cache-Control', 'private, no-store');
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Cross-Origin-Resource-Policy', 'same-site');
        // PDFs download instead of rendering inline in the app's origin.
        res.set(
          'Content-Disposition',
          file.contentType === 'application/pdf' ? 'attachment; filename="receipt.pdf"' : 'inline',
        );
        res.type(file.contentType);
        res.sendFile(file.path, (error) => {
          if (error && !res.headersSent)
            res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Receipt not found' } });
        });
      },
    );

    router.post(
      '/reservations/:reference/payment/cancel',
      validate({ params: referenceParams, body: customerCancelSchema }),
      async (req, res) => {
        res.json({
          payment: await checkout.cancel(req.user, req.validated.params.reference, req.body),
        });
      },
    );
  }

  router.post(
    '/reservations/:reference/cancel',
    validate({ params: referenceParams, body: customerCancelSchema }),
    async (req, res) => {
      const doc = await reservations.cancelByCustomer(
        req.user,
        req.validated.params.reference,
        req.body,
      );
      res.json(json(doc));
    },
  );

  return router;
}

/** Vendor reservation management: `/api/v1/vendor/...`. */
export function createVendorReservationRoutes({ reservations }) {
  const router = Router();
  const json = (doc) => ({ reservation: vendorReservation(doc) });
  const byId = validate({ params: idParams });

  router.get('/reservations/summary', async (req, res) => {
    res.json(await reservations.vendorSummary());
  });

  router.get('/reservations', validate({ query: vendorListQuery }), async (req, res) => {
    const { items, pagination } = await reservations.listForVendor(req.validated.query);
    const now = new Date();
    res.json({ items: items.map((doc) => vendorReservation(doc, now)), pagination });
  });

  router.get('/reservations/:id', byId, async (req, res) => {
    res.json(json(await reservations.getForVendor(req.validated.params.id)));
  });

  router.post(
    '/reservations/:id/confirm',
    validate({ params: idParams, body: confirmSchema }),
    async (req, res) => {
      res.json(json(await reservations.confirm(req.validated.params.id, req.user, req.body)));
    },
  );

  router.post(
    '/reservations/:id/reject',
    validate({ params: idParams, body: reasonSchema }),
    async (req, res) => {
      res.json(json(await reservations.reject(req.validated.params.id, req.user, req.body)));
    },
  );

  router.post(
    '/reservations/:id/cancel',
    validate({ params: idParams, body: reasonSchema }),
    async (req, res) => {
      res.json(
        json(await reservations.cancelByVendor(req.validated.params.id, req.user, req.body)),
      );
    },
  );

  router.patch(
    '/reservations/:id/notes',
    validate({ params: idParams, body: vendorNotesSchema }),
    async (req, res) => {
      res.json(
        json(await reservations.updateVendorNotes(req.validated.params.id, req.body.vendorNotes)),
      );
    },
  );

  router.get('/calendar', validate({ query: vendorCalendarQuery }), async (req, res) => {
    const { equipment, rangeStart, rangeEnd, units, bookings } = await reservations.vendorCalendar(
      req.validated.query,
    );
    res.json({
      equipment: { id: String(equipment._id), name: equipment.name, slug: equipment.slug },
      timeZone: BUSINESS_TIME_ZONE,
      rangeStart,
      rangeEnd,
      units: units.map((unit) => ({
        id: String(unit._id),
        assetCode: unit.assetCode,
        status: unit.status,
        bookings: bookings
          .filter((b) => b.allocatedUnits.some((u) => String(u) === String(unit._id)))
          .map((b) => ({
            reservationId: String(b._id),
            reference: b.reference,
            status: b.status,
            customerName: b.customerSnapshot.fullName,
            startAt: b.startAt,
            endAt: b.endAt,
            holdExpiresAt: b.status === 'pending_confirmation' ? b.holdExpiresAt : null,
          })),
      })),
    });
  });

  return router;
}
