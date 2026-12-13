import { randomInt } from 'node:crypto';
import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { runTransaction } from '../../config/transactions.js';
import { validate } from '../../middleware/validate.js';
import { ApiError } from '../../utils/ApiError.js';
import { op, paginate } from '../../utils/query.js';
import { recordEvent } from '../automation/events.js';
import { Reservation } from '../reservations/reservation.model.js';
import { SUPPORT_CATEGORIES } from '../ai/responses.js';

/**
 * Built-in support requests (Phase 7). A request is created ONLY when the
 * customer reviews and submits it — the assistant may prepare a suggested
 * summary, but never creates one by itself, and no AI transcript is copied.
 * Vendors respond and move it open → in_progress → resolved; every change is
 * recorded and notified through the Phase 6 event / in-app infrastructure.
 */

export const SUPPORT_STATUSES = Object.freeze(['open', 'in_progress', 'resolved']);
const TRANSITIONS = {
  open: ['in_progress', 'resolved'],
  in_progress: ['resolved', 'open'],
  resolved: ['open'],
};
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const { ObjectId } = mongoose.Schema.Types;

const issueSchema = new mongoose.Schema(
  {
    reference: { type: String, required: true },
    customer: { type: ObjectId, ref: 'User', required: true },
    customerName: { type: String, default: '' },
    reservation: { type: ObjectId, ref: 'Reservation', default: null },
    reservationReference: { type: String, default: null },
    category: { type: String, enum: SUPPORT_CATEGORIES, required: true },
    // Exactly what the customer approved; no conversation transcript.
    description: { type: String, required: true, maxlength: 3000 },
    aiSummary: { type: String, maxlength: 1000, default: '' },
    status: { type: String, enum: SUPPORT_STATUSES, default: 'open' },
    responses: [
      {
        _id: false,
        by: { type: ObjectId, ref: 'User', required: true },
        byName: { type: String, default: '' },
        message: { type: String, required: true, maxlength: 3000 },
        at: { type: Date, required: true },
      },
    ],
    statusHistory: [
      {
        _id: false,
        from: { type: String, default: null },
        to: { type: String, required: true },
        by: { type: ObjectId, ref: 'User', default: null },
        actorType: { type: String, enum: ['customer', 'vendor'], required: true },
        note: { type: String, default: '' },
        at: { type: Date, required: true },
      },
    ],
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true, optimisticConcurrency: true },
);
issueSchema.index({ reference: 1 }, { unique: true });
issueSchema.index({ customer: 1, createdAt: -1 });
issueSchema.index({ status: 1, updatedAt: -1 });

export const SupportIssue =
  mongoose.models.SupportIssue ?? mongoose.model('SupportIssue', issueSchema);

function newReference() {
  let code = '';
  for (let i = 0; i < 6; i += 1) code += ALPHABET[randomInt(ALPHABET.length)];
  return `SUP-${code}`;
}

// ---- schemas -------------------------------------------------------------------------------

const referenceParam = z.strictObject({
  reference: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^SUP-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/, 'Invalid support reference'),
});
const createSchema = z.strictObject({
  category: z.enum(SUPPORT_CATEGORIES),
  description: z
    .string()
    .trim()
    .min(10, 'Please describe the problem (at least 10 characters)')
    .max(3000),
  aiSummary: z.string().trim().max(1000).optional().default(''),
  reservation: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^RF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/, 'Invalid reservation reference')
    .optional(),
});
const listQuery = z.object({
  status: z.enum([...SUPPORT_STATUSES, 'all', 'active']).default('all'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
const respondSchema = z.strictObject({
  message: z.string().trim().min(1).max(3000),
  status: z.enum(['in_progress', 'resolved']).optional(),
});
const statusSchema = z.strictObject({
  status: z.enum(SUPPORT_STATUSES),
  note: z.string().trim().max(500).optional().default(''),
});

// ---- serializers --------------------------------------------------------------------------

export function customerIssueView(doc) {
  return {
    reference: doc.reference,
    category: doc.category,
    status: doc.status,
    description: doc.description,
    aiSummary: doc.aiSummary || null,
    reservation: doc.reservationReference,
    responses: doc.responses.map((r) => ({ message: r.message, at: r.at, by: 'RentFlow team' })),
    statusHistory: doc.statusHistory.map((h) => ({
      from: h.from,
      to: h.to,
      at: h.at,
      by: h.actorType,
    })),
    resolvedAt: doc.resolvedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function vendorIssueView(doc) {
  return {
    ...customerIssueView(doc),
    id: String(doc._id),
    customer: { id: String(doc.customer), name: doc.customerName },
    reservationId: doc.reservation ? String(doc.reservation) : null,
    responses: doc.responses.map((r) => ({
      message: r.message,
      at: r.at,
      by: r.byName || 'Staff',
    })),
    statusHistory: doc.statusHistory.map((h) => ({
      from: h.from,
      to: h.to,
      at: h.at,
      by: h.actorType,
      note: h.note,
    })),
  };
}

// ---- service --------------------------------------------------------------------------------

const event = (session, type, doc, actorType, actor) =>
  recordEvent(session, {
    type,
    customer: doc.customer,
    entity: { kind: 'support', id: doc._id },
    actorType,
    actor,
    data: {
      reference: doc.reference,
      category: doc.category,
      status: doc.status,
      reservationReference: doc.reservationReference,
    },
  });

export const supportService = {
  async create(user, input) {
    let reservation = null;
    if (input.reservation) {
      // Only the customer's own reservation can be attached (same 404 otherwise).
      reservation = await Reservation.findOne(
        { customer: user._id, reference: input.reservation },
        { _id: 1, reference: 1 },
      ).lean();
      if (!reservation) {
        throw ApiError.validation([
          { location: 'body', path: 'reservation', message: 'Reservation not found' },
        ]);
      }
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        return await runTransaction(async (session) => {
          const now = new Date();
          const [doc] = await SupportIssue.create(
            [
              {
                reference: newReference(),
                customer: user._id,
                customerName: user.fullName,
                reservation: reservation?._id ?? null,
                reservationReference: reservation?.reference ?? null,
                category: input.category,
                description: input.description,
                aiSummary: input.aiSummary ?? '',
                statusHistory: [
                  { from: null, to: 'open', by: user._id, actorType: 'customer', at: now },
                ],
              },
            ],
            { session },
          );
          await event(session, 'support.issue_created', doc, 'customer', user._id);
          return doc;
        });
      } catch (error) {
        if (error?.code === 11000 && /reference/.test(String(error.message))) continue;
        throw error;
      }
    }
    throw new ApiError(503, 'REFERENCE_UNAVAILABLE', 'Please try again');
  },

  listForCustomer(user, { status, page, limit }) {
    const filter = { customer: user._id, ...statusFilter(status) };
    return paginate(
      SupportIssue.find(filter).sort({ createdAt: -1, _id: -1 }),
      SupportIssue.countDocuments(filter),
      {
        page,
        limit,
      },
    );
  },

  async getForCustomer(user, reference) {
    const doc = await SupportIssue.findOne({ customer: user._id, reference });
    if (!doc) throw ApiError.notFound('Support request not found');
    return doc;
  },

  listForVendor({ status, page, limit }) {
    const filter = statusFilter(status);
    return paginate(
      SupportIssue.find(filter).sort({ status: 1, updatedAt: -1, _id: -1 }),
      SupportIssue.countDocuments(filter),
      { page, limit },
    );
  },

  async getForVendor(reference) {
    const doc = await SupportIssue.findOne({ reference });
    if (!doc) throw ApiError.notFound('Support request not found');
    return doc;
  },

  respond(vendor, reference, { message, status }) {
    return runTransaction(async (session) => {
      const doc = await SupportIssue.findOne({ reference }).session(session);
      if (!doc) throw ApiError.notFound('Support request not found');
      const now = new Date();
      doc.responses.push({ by: vendor._id, byName: vendor.fullName, message, at: now });
      const target = status ?? (doc.status === 'open' ? 'in_progress' : doc.status);
      if (target !== doc.status) {
        if (!TRANSITIONS[doc.status].includes(target)) {
          throw new ApiError(
            409,
            'INVALID_TRANSITION',
            `Cannot move a ${doc.status} request to ${target}`,
          );
        }
        doc.statusHistory.push({
          from: doc.status,
          to: target,
          by: vendor._id,
          actorType: 'vendor',
          at: now,
        });
        doc.status = target;
        doc.resolvedAt = target === 'resolved' ? now : null;
      }
      await doc.save({ session });
      await event(session, 'support.issue_responded', doc, 'vendor', vendor._id);
      return doc;
    });
  },

  setStatus(vendor, reference, { status, note }) {
    return runTransaction(async (session) => {
      const doc = await SupportIssue.findOne({ reference }).session(session);
      if (!doc) throw ApiError.notFound('Support request not found');
      if (doc.status === status)
        throw new ApiError(409, 'INVALID_TRANSITION', `The request is already ${status}`);
      if (!TRANSITIONS[doc.status].includes(status)) {
        throw new ApiError(
          409,
          'INVALID_TRANSITION',
          `Cannot move a ${doc.status} request to ${status}`,
        );
      }
      const now = new Date();
      doc.statusHistory.push({
        from: doc.status,
        to: status,
        by: vendor._id,
        actorType: 'vendor',
        note,
        at: now,
      });
      doc.status = status;
      doc.resolvedAt = status === 'resolved' ? now : null;
      await doc.save({ session });
      await event(session, 'support.issue_status_changed', doc, 'vendor', vendor._id);
      return doc;
    });
  },

  countOpen() {
    return SupportIssue.countDocuments({ status: op({ $in: ['open', 'in_progress'] }) });
  },
};

function statusFilter(status) {
  if (status === 'active') return { status: op({ $in: ['open', 'in_progress'] }) };
  if (status && status !== 'all') return { status };
  return {};
}

// ---- routes -----------------------------------------------------------------------------------

export function createCustomerSupportRoutes({ desk = null } = {}) {
  const router = Router();
  router.post('/support/issues', validate({ body: createSchema }), async (req, res) => {
    const doc = await supportService.create(req.user, req.body);
    await desk?.mirrorIssue(doc, 'created').catch(() => null);
    res.status(201).json({ issue: customerIssueView(doc) });
  });
  router.get('/support/issues', validate({ query: listQuery }), async (req, res) => {
    const { items, pagination } = await supportService.listForCustomer(
      req.user,
      req.validated.query,
    );
    res.json({ items: items.map(customerIssueView), pagination });
  });
  router.get(
    '/support/issues/:reference',
    validate({ params: referenceParam }),
    async (req, res) => {
      const doc = await supportService.getForCustomer(req.user, req.validated.params.reference);
      res.json({ issue: customerIssueView(doc) });
    },
  );
  return router;
}

export function createVendorSupportRoutes({ desk = null } = {}) {
  const router = Router();
  router.get('/support/issues', validate({ query: listQuery }), async (req, res) => {
    const { items, pagination } = await supportService.listForVendor(req.validated.query);
    res.json({ items: items.map(vendorIssueView), pagination });
  });
  router.get(
    '/support/issues/:reference',
    validate({ params: referenceParam }),
    async (req, res) => {
      res.json({
        issue: vendorIssueView(await supportService.getForVendor(req.validated.params.reference)),
      });
    },
  );
  router.post(
    '/support/issues/:reference/respond',
    validate({ params: referenceParam, body: respondSchema }),
    async (req, res) => {
      const doc = await supportService.respond(req.user, req.validated.params.reference, req.body);
      await desk?.mirrorIssue(doc, 'responded').catch(() => null);
      res.json({ issue: vendorIssueView(doc) });
    },
  );
  router.post(
    '/support/issues/:reference/status',
    validate({ params: referenceParam, body: statusSchema }),
    async (req, res) => {
      const doc = await supportService.setStatus(
        req.user,
        req.validated.params.reference,
        req.body,
      );
      await desk?.mirrorIssue(doc, 'status').catch(() => null);
      res.json({ issue: vendorIssueView(doc) });
    },
  );
  return router;
}
