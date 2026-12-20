import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op } from '../../utils/query.js';
import { reservationEvent } from '../automation/events.js';
import { blockingFilter, overlapFilter } from '../reservations/availability.js';
import { Reservation } from '../reservations/reservation.model.js';
import { loadReservation, persist, toId } from './common.js';
import {
  applyExtensionInTx,
  checkRequest,
  extensionQuote,
  VENDOR_EXTENDABLE,
} from './extension.service.js';
import { ExtensionRequest, OPEN_EXTENSION_REQUEST_STATUSES } from './extensionRequest.model.js';
import { effectiveStatus, ensureAllocations } from './lifecycle.js';
import { getOperationalSettings } from './settings.model.js';
import { releaseAutomation } from '../autopilot/extensionHold.js';
import { extensionQuoteView } from './serializers.js';

/**
 * Batch B extension requests. The customer asks; the shop decides. Every
 * money-moving step reuses `applyExtensionInTx` (the same engine as a vendor
 * extension): price from each line's original snapshot, overdue policy,
 * availability with the turnaround buffer, unit revision bumps, ledger entries
 * with deterministic keys and the `rental.extended` event.
 *
 * Every request operation saves the reservation with a forced version
 * increment, so a request, an approval, a withdrawal and any other lifecycle
 * write on the same rental always serialise (one retries on fresh data).
 */

const isOpen = (request) => OPEN_EXTENSION_REQUEST_STATUSES.includes(request.status);

export function snapshot(quote, now) {
  return {
    fromEndAt: quote.fromEndAt,
    toEndAt: quote.toEndAt,
    additionalHours: quote.additionalHours,
    overdue: quote.overdue,
    rentFrom: quote.rentFrom,
    lines: quote.lines.map(({ itemIndex, equipmentName, quantity, unitCharge, charge }) => ({
      itemIndex,
      equipmentName,
      quantity,
      unitCharge,
      charge,
    })),
    totalCharge: quote.totalCharge,
    lateFees: quote.lateFees,
    totalDue: quote.totalDue,
    quoteVersion: quote.quoteVersion,
    quotedAt: now,
  };
}

export function setRequestStatus(request, status, { at, actorType, actor = null, note = '' }) {
  request.status = status;
  request.open = OPEN_EXTENSION_REQUEST_STATUSES.includes(status);
  request.history.push({ status, at, actorType, actor, note });
}

/** Blocking reservations of the outstanding units that overlap [from, to) ± buffer. */
async function conflictsFor(doc, { from, to, units, bufferMs, now, session = null }) {
  if (units.length === 0) return [];
  const rows = await Reservation.find(
    {
      _id: op({ $ne: doc._id }),
      allocatedUnits: op({ $in: units.map(toId) }),
      ...overlapFilter(from, to, bufferMs),
      ...blockingFilter(now),
    },
    { reference: 1, startAt: 1, endAt: 1, status: 1, customerSnapshot: 1, allocatedUnits: 1 },
  )
    .session(session)
    .sort({ startAt: 1 })
    .lean();
  const wanted = new Set(units.map(String));
  return rows.map((row) => ({
    id: String(row._id),
    reference: row.reference,
    status: row.status,
    startAt: row.startAt,
    endAt: row.endAt,
    customerName: row.customerSnapshot?.fullName ?? '',
    units: row.allocatedUnits.filter((u) => wanted.has(String(u))).length,
  }));
}

export async function quoteNow(doc, endAt, { session = null, now }) {
  const settings = await getOperationalSettings(session);
  const lateFeePolicy = doc.policy?.lateFee ?? settings.lateFee;
  const quote = extensionQuote(doc, endAt, { now, lateFeePolicy });
  const conflicts = await conflictsFor(doc, {
    from: quote.rentFrom,
    to: endAt,
    units: quote.units,
    bufferMs: settings.turnaroundMinutes * 60_000,
    now,
    session,
  });
  return { quote: { ...quote, available: conflicts.length === 0 }, conflicts };
}

/**
 * Phase 5: the latest return time before the first conflicting booking (turnaround kept),
 * rounded down to the hour, when it still extends the rental by at least an hour. Only a
 * suggestion: the customer requests (and is quoted) it like any other time.
 */
async function latestFreeEnd(doc, conflicts, { session = null } = {}) {
  const settings = await getOperationalSettings(session);
  const first = Math.min(...conflicts.map((c) => new Date(c.startAt).getTime()));
  const HOUR = 3_600_000;
  const latest = Math.floor((first - settings.turnaroundMinutes * 60_000) / HOUR) * HOUR;
  if (latest - doc.endAt.getTime() < HOUR) return null;
  return { endAt: new Date(latest), additionalHours: Math.floor((latest - doc.endAt) / HOUR) };
}

/** Why an open request can no longer be applied, or null. */
export function inapplicable(doc, request, now) {
  const status = effectiveStatus(doc, now);
  if (!VENDOR_EXTENDABLE.includes(status)) {
    return `The rental is ${status.replaceAll('_', ' ')}, so it can no longer be extended`;
  }
  if (request.requestedEndAt <= doc.endAt) {
    return 'The rental already ends at or after the requested time';
  }
  if (request.requestedEndAt <= now) return 'The requested return time has passed';
  return null;
}

export function createExtensionRequestService() {
  async function loadOwnRequest(user, reference, requestId, session) {
    const request = await ExtensionRequest.findOne({
      _id: toId(requestId),
      customer: user._id,
      reference,
    }).session(session ?? null);
    if (!request) throw ApiError.notFound('Extension request not found');
    return request;
  }

  async function loadRequest(requestId, session) {
    const request = await ExtensionRequest.findById(toId(requestId)).session(session ?? null);
    if (!request) throw ApiError.notFound('Extension request not found');
    return request;
  }

  /** Customer: submit a request for exactly the quoted terms. */
  async function submit(user, reference, input, { idempotencyKey }) {
    try {
      return await submitTx(user, reference, input, { idempotencyKey });
    } catch (error) {
      // A concurrent submission committed first (unique indexes): report it cleanly.
      if (error?.code === 11000 && error.keyPattern?.idempotencyKey) {
        return submitTx(user, reference, input, { idempotencyKey });
      }
      if (error?.code === 11000) {
        throw new ApiError(
          409,
          'EXTENSION_REQUEST_OPEN',
          'This rental already has an extension request waiting for a decision',
        );
      }
      throw error;
    }
  }

  function submitTx(user, reference, { endAt, quoteVersion, note = '' }, { idempotencyKey }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const existing = await ExtensionRequest.findOne({
        customer: user._id,
        idempotencyKey,
      }).session(session);
      if (existing) {
        if (
          existing.reference !== reference ||
          existing.requestedEndAt.getTime() !== endAt.getTime()
        ) {
          throw new ApiError(
            422,
            'IDEMPOTENCY_KEY_REUSED',
            'This submission key was already used for a different request',
          );
        }
        return { request: existing, replayed: true };
      }
      const doc = await loadReservation({ customer: user._id, reference }, session);
      ensureAllocations(doc);
      checkRequest(doc, endAt, { actorType: 'customer', now });
      const open = await ExtensionRequest.findOne({ reservation: doc._id, open: true }).session(
        session,
      );
      if (open) {
        throw new ApiError(
          409,
          'EXTENSION_REQUEST_OPEN',
          'This rental already has an extension request waiting for a decision',
        );
      }
      const { quote, conflicts } = await quoteNow(doc, endAt, { session, now });
      if (quote.quoteVersion !== quoteVersion) {
        throw new ApiError(
          409,
          'QUOTE_CHANGED',
          'The extension price changed. Please review the updated quotation.',
          { quote: extensionQuoteView(quote) },
        );
      }
      if (conflicts.length > 0) {
        const alternative = await latestFreeEnd(doc, conflicts, { session });
        throw new ApiError(
          409,
          'EXTENSION_CONFLICT',
          alternative
            ? 'The equipment is booked by another customer for part of that time. A shorter extension is possible.'
            : 'The equipment is booked by another customer for part of that time. Choose an earlier return time.',
          { alternative },
        );
      }
      const [request] = await ExtensionRequest.create(
        [
          {
            reservation: doc._id,
            customer: user._id,
            reference: doc.reference,
            status: 'pending',
            open: true,
            requestedEndAt: endAt,
            quote: snapshot(quote, now),
            customerNote: note,
            idempotencyKey,
            history: [{ status: 'pending', at: now, actorType: 'customer', actor: user._id }],
          },
        ],
        { session },
      );
      await reservationEvent(session, 'extension.requested', doc, {
        actorType: 'customer',
        actor: user._id,
        data: {
          extensionRequest: String(request._id),
          requestedEndAt: endAt,
          charge: quote.totalCharge,
        },
      });
      await persist(doc, session);
      return { request, replayed: false };
    });
  }

  /** Customer: withdraw an open request. */
  function withdraw(user, reference, requestId) {
    return runTransaction(async (session) => {
      const now = new Date();
      const request = await loadOwnRequest(user, reference, requestId, session);
      if (request.status === 'withdrawn') return { request, replayed: true };
      if (!isOpen(request)) {
        throw new ApiError(
          409,
          'REQUEST_CLOSED',
          `This request is already ${request.status.replaceAll('_', ' ')}`,
        );
      }
      const doc = await loadReservation({ _id: request.reservation }, session);
      await releaseAutomation(session, request, { now, reason: 'Request withdrawn' });
      setRequestStatus(request, 'withdrawn', { at: now, actorType: 'customer', actor: user._id });
      await request.save({ session });
      await reservationEvent(session, 'extension.withdrawn', doc, {
        actorType: 'customer',
        actor: user._id,
        data: { extensionRequest: String(request._id) },
      });
      await persist(doc, session);
      return { request, replayed: false };
    });
  }

  /** Vendor: the request, a fresh quote at "now" and the conflicting bookings. */
  async function review(requestId, now = new Date()) {
    const request = await loadRequest(requestId);
    const doc = await loadReservation({ _id: request.reservation });
    ensureAllocations(doc);
    const reason = isOpen(request) ? inapplicable(doc, request, now) : null;
    let fresh = null;
    let conflicts = [];
    if (isOpen(request) && !reason) {
      ({ quote: fresh, conflicts } = await quoteNow(doc, request.requestedEndAt, { now }));
    }
    return {
      request,
      reservation: doc,
      fresh,
      conflicts,
      inapplicable: reason,
      termsChanged: fresh ? fresh.quoteVersion !== request.quote.quoteVersion : false,
    };
  }

  /**
   * Applies the request inside the transaction when `quoteVersion` still matches
   * the fresh terms. Returns 'applied', 'revised' (terms changed: stored for the
   * customer to accept) or 'expired' (no longer possible). Conflicts throw.
   */
  async function decideInTx(session, request, doc, expected, ctx) {
    const { now, actor, by } = ctx;
    await releaseAutomation(session, request, { now, reason: 'Decided by the shop' });
    const reason = inapplicable(doc, request, now);
    if (reason) {
      setRequestStatus(request, 'expired', { at: now, actorType: 'system', note: reason });
      request.reason = reason;
      await request.save({ session });
      await persist(doc, session);
      return { outcome: 'expired', reason };
    }
    const { quote, conflicts } = await quoteNow(doc, request.requestedEndAt, { session, now });
    if (conflicts.length > 0) {
      throw new ApiError(
        409,
        'EXTENSION_CONFLICT',
        'Another booking needs this equipment during the requested time, so it cannot be approved.',
        conflicts.map((c) => ({ reference: c.reference, startAt: c.startAt })),
      );
    }
    if (quote.quoteVersion !== expected) {
      request.revisedQuote = snapshot(quote, now);
      if (request.status !== 'awaiting_customer') {
        setRequestStatus(request, 'awaiting_customer', {
          at: now,
          actorType: by,
          actor,
          note: 'Approved with revised terms; waiting for the customer',
        });
      } else {
        request.history.push({
          status: 'awaiting_customer',
          at: now,
          actorType: 'system',
          note: 'Terms changed again; waiting for the customer',
        });
      }
      await request.save({ session });
      await reservationEvent(session, 'extension.revised', doc, {
        actorType: by,
        actor,
        data: {
          extensionRequest: String(request._id),
          requestedEndAt: request.requestedEndAt,
          charge: quote.totalDue,
        },
      });
      await persist(doc, session);
      return { outcome: 'revised', quote };
    }
    const extension = await applyExtensionInTx(
      session,
      doc,
      { endAt: request.requestedEndAt, quoteVersion: expected },
      {
        actorType: 'vendor',
        actor: request.decidedBy ?? actor,
        idempotencyKey: `request:${request._id}`,
        now,
        rules: 'vendor',
        request: request._id,
        reason: 'Extension request approved',
      },
    );
    request.extension = extension._id;
    request.appliedAt = now;
    setRequestStatus(request, 'approved', {
      at: now,
      actorType: by,
      actor,
      note: by === 'customer' ? 'Customer accepted the revised terms' : '',
    });
    await request.save({ session });
    await persist(doc, session);
    return { outcome: 'applied', extension };
  }

  /** Vendor: approve. Same terms → applied now; changed terms → the customer must accept. */
  function approve(requestId, vendor) {
    return runTransaction(async (session) => {
      const now = new Date();
      const request = await loadRequest(requestId, session);
      if (request.status === 'approved') {
        const doc = await loadReservation({ _id: request.reservation }, session);
        return { request, reservation: doc, outcome: 'applied', replayed: true };
      }
      if (request.status !== 'pending') {
        throw new ApiError(
          409,
          'REQUEST_NOT_PENDING',
          request.status === 'awaiting_customer'
            ? 'Already approved with revised terms; waiting for the customer to accept them'
            : `This request is ${request.status.replaceAll('_', ' ')}`,
        );
      }
      const doc = await loadReservation({ _id: request.reservation }, session);
      ensureAllocations(doc);
      request.decidedBy = vendor._id;
      request.decidedAt = now;
      const result = await decideInTx(session, request, doc, request.quote.quoteVersion, {
        now,
        actor: vendor._id,
        by: 'vendor',
      });
      return { request, reservation: doc, ...result, replayed: false };
    });
  }

  /** Customer: accept revised terms (the shop already approved). */
  function accept(user, reference, requestId, { quoteVersion }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const request = await loadOwnRequest(user, reference, requestId, session);
      if (request.status === 'approved') {
        const doc = await loadReservation({ _id: request.reservation }, session);
        return { request, reservation: doc, outcome: 'applied', replayed: true };
      }
      if (request.status !== 'awaiting_customer') {
        throw new ApiError(
          409,
          'REQUEST_NOT_AWAITING_CUSTOMER',
          request.status === 'pending'
            ? 'The shop has not decided on this request yet'
            : `This request is ${request.status.replaceAll('_', ' ')}`,
        );
      }
      if (quoteVersion !== request.revisedQuote?.quoteVersion) {
        throw new ApiError(
          409,
          'QUOTE_CHANGED',
          'These are not the latest terms. Please review the updated terms.',
          { quote: request.revisedQuote ? requestQuoteView(request.revisedQuote) : null },
        );
      }
      const doc = await loadReservation({ _id: request.reservation }, session);
      ensureAllocations(doc);
      request.acceptedAt = now;
      const result = await decideInTx(session, request, doc, quoteVersion, {
        now,
        actor: user._id,
        by: 'customer',
      });
      return { request, reservation: doc, ...result, replayed: false };
    });
  }

  /** Vendor: reject an open request with a customer-visible reason. */
  function reject(requestId, vendor, { reason }) {
    return runTransaction(async (session) => {
      const now = new Date();
      const request = await loadRequest(requestId, session);
      if (request.status === 'rejected') return { request, replayed: true };
      if (!isOpen(request)) {
        throw new ApiError(
          409,
          'REQUEST_CLOSED',
          `This request is already ${request.status.replaceAll('_', ' ')}`,
        );
      }
      const doc = await loadReservation({ _id: request.reservation }, session);
      await releaseAutomation(session, request, { now, reason: 'Request rejected' });
      request.reason = reason;
      request.decidedBy = vendor._id;
      request.decidedAt = now;
      setRequestStatus(request, 'rejected', {
        at: now,
        actorType: 'vendor',
        actor: vendor._id,
        note: reason,
      });
      await request.save({ session });
      await reservationEvent(session, 'extension.rejected', doc, {
        actorType: 'vendor',
        actor: vendor._id,
        data: { extensionRequest: String(request._id), reason },
      });
      await persist(doc, session);
      return { request, replayed: false };
    });
  }

  async function listForCustomer(user, reference) {
    const doc = await Reservation.findOne({ customer: user._id, reference }, { _id: 1 }).lean();
    if (!doc) throw ApiError.notFound('Reservation not found');
    return ExtensionRequest.find({ reservation: doc._id }).sort({ createdAt: -1 }).lean();
  }

  async function listForReservation(id) {
    if (!(await Reservation.exists({ _id: toId(id) }))) {
      throw ApiError.notFound('Reservation not found');
    }
    return ExtensionRequest.find({ reservation: toId(id) })
      .sort({ createdAt: -1 })
      .lean();
  }

  async function listForVendor({ status = 'open', limit = 50 } = {}) {
    const filter = status === 'open' ? { open: true } : status === 'all' ? {} : { status };
    return ExtensionRequest.find(filter)
      .sort(status === 'open' ? { createdAt: 1 } : { createdAt: -1 })
      .limit(limit)
      .populate('reservation', 'reference customerSnapshot startAt endAt status allocations')
      .lean();
  }

  return {
    submit,
    withdraw,
    review,
    approve,
    accept,
    reject,
    listForCustomer,
    listForReservation,
    listForVendor,
  };
}

/** Customer-safe view of a stored quote (no unit ids, no item indexes). */
export function requestQuoteView(q) {
  return {
    fromEndAt: q.fromEndAt,
    toEndAt: q.toEndAt,
    additionalHours: q.additionalHours,
    overdue: Boolean(q.overdue),
    rentFrom: q.rentFrom ?? q.fromEndAt,
    lines: (q.lines ?? []).map((l) => ({
      equipment: { name: l.equipmentName },
      quantity: l.quantity,
      unitCharge: l.unitCharge,
      charge: l.charge,
    })),
    totalCharge: q.totalCharge,
    lateFees: q.lateFees ?? null,
    totalDue: q.totalDue,
    // Extensions never change the refundable deposit (existing rule).
    depositAdjustment: 0,
    quoteVersion: q.quoteVersion,
    quotedAt: q.quotedAt,
  };
}

const id = (value) => (value ? String(value._id ?? value) : null);

export function customerExtensionRequest(r) {
  return {
    id: id(r._id),
    reference: r.reference,
    status: r.status,
    requestedEndAt: r.requestedEndAt,
    quote: requestQuoteView(r.quote),
    revisedQuote: r.revisedQuote ? requestQuoteView(r.revisedQuote) : null,
    note: r.customerNote ?? '',
    reason: r.reason ?? '',
    canWithdraw: OPEN_EXTENSION_REQUEST_STATUSES.includes(r.status),
    canAccept: r.status === 'awaiting_customer',
    decidedAt: r.decidedAt ?? null,
    appliedAt: r.appliedAt ?? null,
    createdAt: r.createdAt,
    // Phase 5: approved automatically once this online payment is verified.
    payment:
      r.payment?.intent && OPEN_EXTENSION_REQUEST_STATUSES.includes(r.status)
        ? { amount: r.payment.amount, dueAt: r.payment.dueAt, holdUntil: r.hold?.until ?? null }
        : null,
    automatic: r.history?.some((h) => h.actorType === 'system' && h.status === 'approved') ?? false,
    history: (r.history ?? []).map((h) => ({
      status: h.status,
      at: h.at,
      by: h.actorType,
      note:
        h.actorType === 'customer' ||
        h.actorType === 'system' ||
        h.status === 'rejected' ||
        h.status === 'expired'
          ? h.note
          : '',
    })),
  };
}

export function vendorExtensionRequest(r) {
  const reservation = r.reservation && r.reservation.reference ? r.reservation : null;
  return {
    ...customerExtensionRequest(r),
    reservation: reservation
      ? {
          id: id(reservation._id),
          reference: reservation.reference,
          customerName: reservation.customerSnapshot?.fullName ?? '',
          startAt: reservation.startAt,
          endAt: reservation.endAt,
          status: effectiveStatus(reservation),
        }
      : { id: id(r.reservation) },
    decidedBy: id(r.decidedBy),
    extension: id(r.extension),
    history: (r.history ?? []).map((h) => ({
      status: h.status,
      at: h.at,
      by: h.actorType,
      actor: id(h.actor),
      note: h.note,
    })),
  };
}
