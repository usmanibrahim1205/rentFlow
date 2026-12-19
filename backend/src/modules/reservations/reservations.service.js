import { createHash, randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { containsAny, op, paginate } from '../../utils/query.js';
import '../inventory/category.model.js'; // registers Category for populate()
import { Equipment } from '../inventory/equipment.model.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { RentalPackage } from '../packages/package.model.js';
import {
  blockingFilter,
  dailyAvailability,
  freeUnits,
  isBookable,
  overlapFilter,
} from './availability.js';
import { billableHours, MAX_RENTAL_HOURS, priceLine, quoteVersion, totals } from './pricing.js';
import { Reservation, RESERVATION_TRANSITIONS } from './reservation.model.js';
import { getOperationalSettings, policySnapshot } from '../operations/settings.model.js';
import { effectiveStatus } from '../operations/lifecycle.js';
import { queueFilter, queueSort } from '../operations/queues.js';
import { reservationEvent } from '../automation/events.js';
import { fulfillMatchingWaitlist } from '../automation/waitlistFulfillment.js';
import { publicQuote } from './serializers.js';
import { closeIntentForBooking, createPaymentIntent } from '../payments/intents.service.js';
import { persist, postEntry } from '../operations/common.js';
import { approvalFilter, paymentStageFilter } from './paymentStage.js';
import { advanceTerms } from '../payments/payment.config.js';
import { businessMidnight, daysOfMonth, nextDay } from './time.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ADVANCE_DAYS = 365;
const REFERENCE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O/1/I/L

const toId = (value) => new mongoose.Types.ObjectId(String(value));
const byIdString = (a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

function newReference() {
  let code = '';
  for (let i = 0; i < 6; i += 1) code += REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)];
  return `RF-${code}`;
}

/** A synthetic write conflict: makes runTransaction retry with a fresh snapshot. */
function writeConflict(message) {
  const error = new Error(message);
  error.code = 112;
  return error;
}

class QuoteChanged extends Error {}
class Replay extends Error {
  constructor(reservation) {
    super('replay');
    this.reservation = reservation;
  }
}

const periodProblem = (path, message, location = 'body') =>
  ApiError.validation([{ location, path, message }]);

/** Validates a requested rental period for a new booking; returns billable hours. */
export function validatePeriod({ startAt, endAt }, now, location = 'body') {
  if (startAt.getTime() <= now.getTime()) {
    throw periodProblem('startAt', 'Start time must be in the future', location);
  }
  if (endAt.getTime() <= startAt.getTime()) {
    throw periodProblem('endAt', 'End time must be after the start time', location);
  }
  if (startAt.getTime() - now.getTime() > MAX_ADVANCE_DAYS * DAY_MS) {
    throw periodProblem('startAt', 'Reservations can be made up to one year ahead', location);
  }
  const hours = billableHours(startAt, endAt);
  if (hours > MAX_RENTAL_HOURS)
    throw periodProblem('endAt', 'Rentals can last at most 90 days', location);
  return hours;
}

/**
 * Turns the customer's selection (equipment slugs + package slugs) into
 * equipment line items. Packages expand into one line per component.
 */
export async function resolveSelection({ items, packages }, session) {
  const problems = [];
  const packageDocs = packages.length
    ? await RentalPackage.find({
        slug: op({ $in: packages.map((p) => p.package) }),
        status: 'active',
      })
        .session(session ?? null)
        .lean()
    : [];
  const packagesBySlug = new Map(packageDocs.map((doc) => [doc.slug, doc]));

  const componentIds = packageDocs.flatMap((doc) => doc.components.map((c) => c.equipment));
  const slugs = items.map((item) => item.equipment);
  const equipmentDocs = await Equipment.find({
    $or: [{ slug: op({ $in: slugs }) }, { _id: op({ $in: componentIds }) }],
  })
    .populate('category', 'name slug status')
    .session(session ?? null);
  const bySlug = new Map(equipmentDocs.map((doc) => [doc.slug, doc]));
  const byId = new Map(equipmentDocs.map((doc) => [String(doc._id), doc]));

  const lines = [];
  items.forEach((item, index) => {
    const equipment = bySlug.get(item.equipment);
    if (!isBookable(equipment)) {
      problems.push({
        path: `items.${index}.equipment`,
        message: equipment
          ? `${equipment.name} is no longer available for booking`
          : 'Equipment not found',
      });
      return;
    }
    lines.push({ equipment, quantity: item.quantity, package: null });
  });

  packages.forEach((selection, index) => {
    const pkg = packagesBySlug.get(selection.package);
    if (!pkg) {
      problems.push({ path: `packages.${index}.package`, message: 'Package not found' });
      return;
    }
    const snapshot = {
      package: pkg._id,
      name: pkg.name,
      slug: pkg.slug,
      quantity: selection.quantity,
    };
    for (const component of pkg.components) {
      const equipment = byId.get(String(component.equipment));
      if (!isBookable(equipment)) {
        problems.push({
          path: `packages.${index}.package`,
          message: `${pkg.name} includes equipment that is no longer available`,
        });
        return;
      }
      lines.push({
        equipment,
        quantity: component.quantity * selection.quantity,
        package: snapshot,
      });
    }
  });

  if (problems.length > 0) {
    throw new ApiError(
      409,
      'ITEMS_UNAVAILABLE',
      'Some selected items cannot be booked',
      problems.map((problem) => ({ location: 'body', ...problem })),
    );
  }
  return lines;
}

function priceSelection(lines, { startAt, endAt }, hours) {
  const priced = lines.map((line) => ({
    ...line,
    pricing: priceLine(line.equipment.pricing, hours, line.quantity),
  }));
  const pricing = totals(
    priced.map((line) => line.pricing),
    hours,
  );
  return { priced, pricing, version: quoteVersion({ startAt, endAt, lines: priced, pricing }) };
}

/** Total requested quantity per equipment item, in deterministic (id) order. */
export function demandByEquipment(lines) {
  const demand = new Map();
  for (const line of lines) {
    const key = String(line.equipment._id);
    const entry = demand.get(key) ?? { equipment: line.equipment, needed: 0 };
    entry.needed += line.quantity;
    demand.set(key, entry);
  }
  return [...demand.entries()].sort(([a], [b]) => byIdString(a, b)).map(([, entry]) => entry);
}

function shortageDetail(equipment, needed, available) {
  return {
    location: 'body',
    path: 'items',
    equipment: equipment.slug,
    name: equipment.name,
    requested: needed,
    available,
    message:
      available === 0
        ? `${equipment.name} is fully booked for these dates`
        : `Only ${available} × ${equipment.name} available for these dates (you asked for ${needed})`,
  };
}

/** UTC [start, end) for local business days [from, from + days). */
function businessRange(from, days) {
  let to = from;
  for (let i = 0; i < days; i += 1) to = nextDay(to);
  return { rangeStart: businessMidnight(from), rangeEnd: businessMidnight(to) };
}

// Status as of now (pending holds expire, rentals become overdue) — see operations/lifecycle.js.
export { effectiveStatus };

/**
 * Applies one status change inside the CALLER's transaction. The reservation
 * update is conditional on its current status (and, for confirmation, on the
 * hold still being valid), and every allocated unit is touched so the change
 * serialises against concurrent allocations of the same units. Throws a write
 * conflict when the reservation changed concurrently, so the caller's
 * runTransaction retries the whole unit of work — this is what lets a later
 * phase confirm a booking atomically with its payment records.
 */
export async function transitionInSession(
  session,
  filter,
  { to, actorType, actor = null, reason = '', guard, now = new Date(), set = {}, eventData = {} },
) {
  const current = await Reservation.findOne(filter).session(session);
  if (!current) throw ApiError.notFound('Reservation not found');

  const holdExpired = current.status === 'pending_confirmation' && current.holdExpiresAt <= now;
  if (holdExpired) {
    throw new ApiError(409, 'HOLD_EXPIRED', 'This reservation hold has expired');
  }
  if (!RESERVATION_TRANSITIONS[current.status]?.includes(to)) {
    throw new ApiError(
      409,
      'INVALID_STATUS_TRANSITION',
      `A ${current.status.replace('_', ' ')} reservation cannot be ${to}`,
    );
  }
  guard?.(current, now);

  if (to === 'confirmed') {
    // Revalidate: allocated units still in service and not double-booked.
    const units = await EquipmentUnit.countDocuments({
      _id: op({ $in: current.allocatedUnits }),
      status: 'available',
    }).session(session);
    const clash = await Reservation.exists({
      _id: op({ $ne: current._id }),
      allocatedUnits: op({ $in: current.allocatedUnits }),
      ...overlapFilter(current.startAt, current.endAt),
      ...blockingFilter(now),
    }).session(session);
    if (units !== current.allocatedUnits.length || clash) {
      throw new ApiError(
        409,
        'ALLOCATION_INVALID',
        'The allocated equipment is no longer available for this period',
      );
    }
  }

  const updated = await Reservation.findOneAndUpdate(
    {
      _id: current._id,
      status: current.status,
      ...(current.status === 'pending_confirmation' && { holdExpiresAt: op({ $gt: now }) }),
    },
    {
      $set: {
        ...set,
        status: to,
        statusReason: reason,
        ...(to === 'confirmed' && {
          holdExpiresAt: null,
          // Late-fee / turnaround policy in force when the booking was agreed.
          policy: policySnapshot(await getOperationalSettings(session), now),
        }),
      },
      $push: {
        statusHistory: { from: current.status, to, at: now, actorType, actor, reason },
      },
    },
    { session, returnDocument: 'after' },
  );
  if (!updated) throw writeConflict('Reservation changed');
  // A prepaid booking that ends unconfirmed closes its open payment intent.
  if (['rejected', 'cancelled', 'expired'].includes(to) && updated.payment?.intent) {
    await closeIntentForBooking(session, updated, to, { actorType, actor, now });
  }
  await reservationEvent(session, `reservation.${to}`, updated, {
    actorType,
    actor,
    // Rejection / cancellation reasons are written for the customer.
    data: { ...(['rejected', 'cancelled'].includes(to) ? { reason } : {}), ...eventData },
  });

  await EquipmentUnit.updateMany(
    { _id: op({ $in: [...current.allocatedUnits].sort(byIdString) }) },
    { $inc: { allocationRevision: 1 } },
    { session },
  );
  return updated;
}

/**
 * Confirms a prepaid booking from a verified payment (or a zero-deposit prepaid
 * booking), inside the caller's transaction. Runs every check the vendor
 * confirmation runs (live hold, units in service, no clash) and records how it
 * was confirmed. `intentId` must be the booking's own payment intent.
 */
export function confirmBookingInSession(
  session,
  reservationId,
  {
    via,
    intentId = null,
    now = new Date(),
    reason = '',
    actorType = 'system',
    actor = null,
    eventData = {},
  },
) {
  if (!['payment', 'zero_deposit'].includes(via)) {
    throw new Error(`Unsupported confirmation source: ${via}`);
  }
  return transitionInSession(
    session,
    { _id: toId(reservationId) },
    {
      to: 'confirmed',
      actorType,
      actor,
      reason: reason || (via === 'payment' ? 'Advance payment verified' : 'No advance required'),
      now,
      guard(current) {
        if (current.payment?.mode !== 'prepaid') {
          throw new ApiError(409, 'NOT_PREPAID', 'This booking is confirmed by the shop');
        }
        if (via === 'payment') {
          if (!intentId || String(current.payment.intent) !== String(intentId)) {
            throw new ApiError(409, 'PAYMENT_MISMATCH', 'This payment belongs to another booking');
          }
        } else if (current.pricing.depositTotal !== 0) {
          throw new ApiError(409, 'ADVANCE_REQUIRED', 'This booking needs an advance payment');
        }
      },
      set: {
        'payment.confirmedVia': via,
        'payment.confirmedAt': now,
        ...(actorType === 'vendor' && { 'payment.confirmedBy': actor }),
      },
      eventData,
      // Zero deposit: the "request received" message already says the booking is confirmed,
      // so this confirmation is recorded (audit) without a second customer message.
      ...(via === 'zero_deposit' && { eventData: { notifyCustomer: false } }),
    },
  );
}

/** Small-deposit bookings the shop confirms by hand still need their advance first. */
export const manualAdvanceDue = (doc) =>
  doc.payment?.mode === 'manual' && (doc.payment.advanceRequired ?? 0) > 0;

const MANUAL_ADVANCE_METHODS = ['cash', 'bank_transfer', 'card_terminal', 'mobile_wallet', 'other'];

function assertManualAdvance(doc, advance) {
  const fail = (path, message) =>
    ApiError.validation([{ location: 'body', path: `advance.${path}`, message }]);
  if (!advance) {
    throw new ApiError(
      409,
      'ADVANCE_REQUIRED',
      `Record the advance of at least Rs ${doc.payment.advanceRequired} you received before confirming`,
    );
  }
  if (!Number.isSafeInteger(advance.amount) || advance.amount < doc.payment.advanceRequired) {
    throw fail('amount', `At least Rs ${doc.payment.advanceRequired} is required`);
  }
  if (advance.amount > doc.payment.depositRequired) {
    throw fail('amount', `More than the refundable deposit of Rs ${doc.payment.depositRequired}`);
  }
  if (!MANUAL_ADVANCE_METHODS.includes(advance.method)) {
    // NayaPay money is matched to its verified email in Payments, never typed in.
    throw fail('method', 'Choose how the advance was received');
  }
  if (advance.method !== 'cash' && String(advance.reference ?? '').trim().length < 3) {
    throw fail('reference', 'Enter the transaction reference you checked');
  }
}

/** Configured turnaround buffer in milliseconds. */
async function bufferMsFor(session) {
  const settings = await getOperationalSettings(session);
  return settings.turnaroundMinutes * 60 * 1000;
}

/**
 * Applies prepaid terms to a booking just created in `session` (prepaid mode):
 * - zero deposit → confirmed at once (all confirmation checks still run);
 * - deposit too small for a unique amount → `manual` payment verification by the shop;
 * - otherwise → a payment intent with a unique amount; the hold becomes the 40 min window.
 * Any failure (e.g. every unique amount in use) aborts the whole transaction, so no
 * reservation is left behind without its payment terms.
 */
async function applyPrepaidTerms(session, created, { payments, user, now }) {
  const terms = advanceTerms(created.pricing.depositTotal, payments);
  if (!terms.advanceRequired) {
    await Reservation.updateOne(
      { _id: created._id },
      { $set: { payment: { mode: 'prepaid', depositRequired: 0, advanceRequired: 0 } } },
      { session },
    );
    return confirmBookingInSession(session, created._id, { via: 'zero_deposit', now });
  }
  if (terms.capacity === 0) {
    return Reservation.findOneAndUpdate(
      { _id: created._id },
      {
        $set: {
          payment: {
            mode: 'manual',
            depositRequired: terms.depositRequired,
            advanceRequired: terms.baseAdvance,
          },
        },
      },
      { session, returnDocument: 'after' },
    );
  }
  const { reservation } = await createPaymentIntent(session, created._id, {
    settings: payments,
    actorType: 'customer',
    actor: user._id,
    now,
  });
  return reservation;
}

/** What a quotation tells the customer about paying (prepaid mode only). */
export function paymentPreview(pricing, payments) {
  if (payments?.mode !== 'prepaid') return { mode: 'manual' };
  const terms = advanceTerms(pricing.depositTotal, payments);
  return {
    mode: 'prepaid',
    verification: !terms.advanceRequired ? 'none' : terms.capacity === 0 ? 'manual' : 'automatic',
    advancePercent: payments.advancePercent,
    depositRequired: terms.depositRequired,
    minimumAdvance: terms.baseAdvance,
    maxTopUp: terms.topUpMax,
    holdMinutes: payments.holdMinutes,
  };
}

export function createReservationService({ holdMinutes = 30, payments = null } = {}) {
  const holdMs = holdMinutes * 60 * 1000;
  const prepaid = payments?.mode === 'prepaid';

  // ---- quotation (read-only, no allocation) -------------------------------

  async function quote(input, now = new Date()) {
    const hours = validatePeriod(input, now);
    const lines = await resolveSelection(input);
    const { priced, pricing, version } = priceSelection(lines, input, hours);
    const bufferMs = await bufferMsFor();

    const availability = [];
    for (const { equipment, needed } of demandByEquipment(priced)) {
      const free = await freeUnits({
        equipmentId: equipment._id,
        startAt: input.startAt,
        endAt: input.endAt,
        now,
        bufferMs,
      });
      availability.push({
        equipment,
        requestedQuantity: needed,
        availableQuantity: free.length,
        available: free.length >= needed,
      });
    }

    return {
      startAt: input.startAt,
      endAt: input.endAt,
      billableHours: hours,
      lines: priced,
      pricing,
      availability,
      available: availability.every((entry) => entry.available),
      quoteVersion: version,
      payment: paymentPreview(pricing, payments),
    };
  }

  // ---- creation: atomic allocation ----------------------------------------

  function requestHashOf(input) {
    return createHash('sha256')
      .update(
        JSON.stringify({
          startAt: input.startAt.toISOString(),
          endAt: input.endAt.toISOString(),
          items: input.items,
          packages: input.packages,
          quoteVersion: input.quoteVersion,
          customerNotes: input.customerNotes,
        }),
      )
      .digest('hex');
  }

  function replayOrReject(existing, requestHash) {
    if (existing.requestHash !== requestHash) {
      throw new ApiError(
        422,
        'IDEMPOTENCY_KEY_REUSED',
        'This submission key was already used for a different reservation request',
      );
    }
    return { reservation: existing, replayed: true };
  }

  /**
   * Allocates units for every line inside `session`. All-or-nothing: if any
   * equipment item lacks capacity, nothing is written.
   */
  async function allocate(lines, { startAt, endAt, now, session, bufferMs }) {
    const shortages = [];
    const pools = new Map();
    for (const { equipment, needed } of demandByEquipment(lines)) {
      const free = await freeUnits({
        equipmentId: equipment._id,
        startAt,
        endAt,
        now,
        session,
        bufferMs,
      });
      if (free.length < needed) shortages.push(shortageDetail(equipment, needed, free.length));
      else pools.set(String(equipment._id), free.slice(0, needed));
    }
    if (shortages.length > 0) {
      throw new ApiError(
        409,
        'INSUFFICIENT_AVAILABILITY',
        'Not enough equipment is available for the selected period',
        shortages,
      );
    }
    // Hand out units to lines in order (several lines may share an equipment item).
    return lines.map((line) => pools.get(String(line.equipment._id)).splice(0, line.quantity));
  }

  /**
   * The conflicting write. Bumping allocationRevision on every chosen unit and
   * equipment document (in ascending id order) means any other transaction
   * that allocates, confirms, re-statuses or archives the same records writes
   * the same documents — MongoDB then aborts one of them with a WriteConflict
   * and it retries against a snapshot that includes the winner's booking.
   */
  async function touchAllocationRecords({ unitIds, equipmentIds, session }) {
    const units = [...unitIds].sort(byIdString);
    if (units.length > 0) {
      const result = await EquipmentUnit.updateMany(
        { _id: op({ $in: units.map(toId) }), status: 'available' },
        { $inc: { allocationRevision: 1 } },
        { session },
      );
      if (result.matchedCount !== units.length) throw writeConflict('A unit changed status');
    }
    const equipment = [...equipmentIds].sort(byIdString);
    if (equipment.length > 0) {
      const result = await Equipment.updateMany(
        { _id: op({ $in: equipment.map(toId) }), status: 'active' },
        { $inc: { allocationRevision: 1 } },
        { session },
      );
      if (result.matchedCount !== equipment.length) throw writeConflict('Equipment changed');
    }
  }

  async function create(user, input, { idempotencyKey }) {
    const requestHash = requestHashOf(input);
    const existing = await Reservation.findOne({ customer: user._id, idempotencyKey });
    if (existing) return replayOrReject(existing, requestHash);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const reservation = await runTransaction(async (session) => {
          const now = new Date();
          // A concurrent duplicate may have committed since the check above.
          const duplicate = await Reservation.findOne({
            customer: user._id,
            idempotencyKey,
          }).session(session);
          if (duplicate) throw new Replay(duplicate);

          const hours = validatePeriod(input, now);
          const lines = await resolveSelection(input, session);
          const { priced, pricing, version } = priceSelection(lines, input, hours);
          if (version !== input.quoteVersion) throw new QuoteChanged();

          const settings = await getOperationalSettings(session);
          const unitsPerLine = await allocate(priced, {
            startAt: input.startAt,
            endAt: input.endAt,
            now,
            session,
            bufferMs: settings.turnaroundMinutes * 60 * 1000,
          });
          const allocatedUnits = unitsPerLine.flat().map((unit) => unit._id);
          await touchAllocationRecords({
            unitIds: allocatedUnits,
            equipmentIds: new Set(priced.map((line) => String(line.equipment._id))),
            session,
          });

          const packages = [];
          for (const line of priced) {
            if (line.package && !packages.some((p) => p.slug === line.package.slug)) {
              packages.push(line.package);
            }
          }

          const [created] = await Reservation.create(
            [
              {
                reference: newReference(),
                customer: user._id,
                customerSnapshot: { fullName: user.fullName, email: user.email },
                startAt: input.startAt,
                endAt: input.endAt,
                status: 'pending_confirmation',
                items: priced.map((line, index) => ({
                  equipment: line.equipment._id,
                  equipmentName: line.equipment.name,
                  equipmentSlug: line.equipment.slug,
                  brand: line.equipment.brand,
                  model: line.equipment.model,
                  quantity: line.quantity,
                  units: unitsPerLine[index].map((unit) => unit._id),
                  unitAssetCodes: unitsPerLine[index].map((unit) => unit.assetCode),
                  pricing: line.pricing,
                  package: line.package,
                })),
                packages,
                allocatedUnits,
                pricing,
                holdExpiresAt: new Date(now.getTime() + holdMs),
                customerNotes: input.customerNotes,
                originalEndAt: input.endAt,
                bufferMinutes: settings.turnaroundMinutes,
                allocations: unitsPerLine.flatMap((units, itemIndex) =>
                  units.map((unit) => ({
                    unit: unit._id,
                    equipment: priced[itemIndex].equipment._id,
                    itemIndex,
                    assetCode: unit.assetCode,
                    state: 'allocated',
                  })),
                ),
                statusHistory: [
                  {
                    from: null,
                    to: 'pending_confirmation',
                    at: now,
                    actorType: 'customer',
                    actor: user._id,
                  },
                ],
                idempotencyKey,
                requestHash,
              },
            ],
            { session },
          );
          // Phase 6: the automation event commits with the reservation, and a
          // matching waitlist entry of this customer becomes fulfilled.
          await reservationEvent(session, 'reservation.created', created, {
            actorType: 'customer',
            actor: user._id,
          });
          await fulfillMatchingWaitlist(session, created, now);
          if (prepaid) return applyPrepaidTerms(session, created, { payments, user, now });
          return created;
        });
        return { reservation, replayed: false };
      } catch (error) {
        if (error instanceof Replay) return replayOrReject(error.reservation, requestHash);
        if (error instanceof QuoteChanged) {
          const fresh = await quote(input);
          throw new ApiError(
            409,
            'QUOTE_CHANGED',
            'Prices changed since your quotation. Please review the updated quotation.',
            { quote: publicQuote(fresh) },
          );
        }
        if (error?.code === 11000 && error.keyPattern?.idempotencyKey) {
          const dup = await Reservation.findOne({ customer: user._id, idempotencyKey });
          if (dup) return replayOrReject(dup, requestHash);
        }
        if (error?.code === 11000 && error.keyPattern?.reference) continue; // new reference
        throw error;
      }
    }
    throw new ApiError(503, 'TRY_AGAIN', 'Could not create the reservation. Please try again.');
  }

  /**
   * A replacement for a booking that expired or was cancelled while its payment was
   * late, created by the shop inside the CALLER's transaction (Phase 6 reconciliation).
   * The same equipment and packages at current prices, for `startAt`/`endAt` (default:
   * the original period), with a FRESH availability check and allocation exactly as a
   * customer booking. The original stays closed. Returns the new pending reservation;
   * the caller attaches the payment and confirms it in the same transaction.
   */
  async function createReplacementInSession(session, original, { startAt, endAt, actor, now }) {
    if (!['expired', 'cancelled'].includes(original.status)) {
      throw new ApiError(
        409,
        'BOOKING_NOT_CLOSED',
        'Only an expired or cancelled booking can be replaced',
      );
    }
    const input = {
      startAt: startAt ?? original.startAt,
      endAt: endAt ?? original.endAt,
      items: original.items
        .filter((item) => !item.package)
        .map((item) => ({ equipment: item.equipmentSlug, quantity: item.quantity })),
      packages: original.packages.map((p) => ({ package: p.slug, quantity: p.quantity })),
    };
    const hours = validatePeriod(input, now);
    const lines = await resolveSelection(input, session);
    const { priced, pricing } = priceSelection(lines, input, hours);
    const settings = await getOperationalSettings(session);
    const unitsPerLine = await allocate(priced, {
      startAt: input.startAt,
      endAt: input.endAt,
      now,
      session,
      bufferMs: settings.turnaroundMinutes * 60 * 1000,
    });
    const allocatedUnits = unitsPerLine.flat().map((unit) => unit._id);
    await touchAllocationRecords({
      unitIds: allocatedUnits,
      equipmentIds: new Set(priced.map((line) => String(line.equipment._id))),
      session,
    });
    const packages = [];
    for (const line of priced) {
      if (line.package && !packages.some((p) => p.slug === line.package.slug)) {
        packages.push(line.package);
      }
    }
    const [created] = await Reservation.create(
      [
        {
          reference: newReference(),
          customer: original.customer,
          customerSnapshot: original.customerSnapshot,
          startAt: input.startAt,
          endAt: input.endAt,
          status: 'pending_confirmation',
          items: priced.map((line, index) => ({
            equipment: line.equipment._id,
            equipmentName: line.equipment.name,
            equipmentSlug: line.equipment.slug,
            brand: line.equipment.brand,
            model: line.equipment.model,
            quantity: line.quantity,
            units: unitsPerLine[index].map((unit) => unit._id),
            unitAssetCodes: unitsPerLine[index].map((unit) => unit.assetCode),
            pricing: line.pricing,
            package: line.package,
          })),
          packages,
          allocatedUnits,
          pricing,
          // Confirmed in the same transaction; the hold only has to outlive it.
          holdExpiresAt: new Date(now.getTime() + holdMs),
          customerNotes: original.customerNotes ?? '',
          vendorNotes: `Replacement for ${original.reference} (late payment).`,
          originalEndAt: input.endAt,
          bufferMinutes: settings.turnaroundMinutes,
          allocations: unitsPerLine.flatMap((units, itemIndex) =>
            units.map((unit) => ({
              unit: unit._id,
              equipment: priced[itemIndex].equipment._id,
              itemIndex,
              assetCode: unit.assetCode,
              state: 'allocated',
            })),
          ),
          statusHistory: [
            {
              from: null,
              to: 'pending_confirmation',
              at: now,
              actorType: 'vendor',
              actor,
              reason: `Replacement for ${original.reference}`,
            },
          ],
          idempotencyKey: `replacement:${original._id}`,
          requestHash: `replacement:${original._id}`,
        },
      ],
      { session },
    );
    // Audit only: the customer hears about it once, from the confirmation.
    await reservationEvent(session, 'reservation.created', created, {
      actorType: 'vendor',
      actor,
      data: { notifyCustomer: false, replacementOf: original.reference },
    });
    return created;
  }

  // ---- status transitions ---------------------------------------------------

  /** Applies one status change in its own transaction (see transitionInSession). */
  function transition(filter, options) {
    return runTransaction((session) => transitionInSession(session, filter, options));
  }

  const customerFilter = (user, reference) => ({ customer: user._id, reference });

  // ---- listings -------------------------------------------------------------

  function statusFilter(status, now) {
    if (status === 'all') return {};
    // Every reservation currently holding units (pending with a live hold … rentals out).
    if (status === 'open') return blockingFilter(now);
    // Rental statuses are time-dependent: show what is true now, even if the
    // overdue sweep has not run yet.
    if (status === 'overdue') {
      return {
        $or: [
          { status: 'overdue' },
          { status: op({ $in: ['active', 'partially_returned'] }), endAt: op({ $lte: now }) },
        ],
      };
    }
    if (status === 'active' || status === 'partially_returned') {
      return { status, endAt: op({ $gt: now }) };
    }
    if (status === 'pending_confirmation') {
      return { status: 'pending_confirmation', holdExpiresAt: op({ $gt: now }) };
    }
    if (status === 'expired') {
      return {
        $or: [
          { status: 'expired' },
          { status: 'pending_confirmation', holdExpiresAt: op({ $lte: now }) },
        ],
      };
    }
    return { status };
  }

  /**
   * Customer calendar for one month (Batch A): equipment (`perSet` 1) or a package (its
   * components), for `quantity` sets. Delegates to the availability engine's
   * `dailyAvailability`, with the configured turnaround buffer — the same rules a
   * booking is checked against. Unbookable listings show every day as unavailable.
   */
  async function customerCalendar(
    { demand, bookable },
    month,
    { quantity = 1, now = new Date() } = {},
  ) {
    const days = daysOfMonth(month);
    const dayBounds = (date) => [
      businessMidnight(date).getTime(),
      businessMidnight(nextDay(date)).getTime(),
    ];
    return dailyAvailability({
      demand: bookable ? demand : [],
      days,
      dayBounds,
      quantity,
      now,
      bufferMs: await bufferMsFor(),
    }).then((rows) =>
      bookable
        ? rows
        : rows.map((row) => ({
            ...row,
            status: row.status === 'past' ? 'past' : 'unavailable',
            availableSets: 0,
          })),
    );
  }

  return {
    quote,
    create,
    createReplacementInSession,
    effectiveStatus,

    async listForCustomer(user, { status, page, limit }) {
      const now = new Date();
      const filter = { customer: user._id, ...statusFilter(status, now) };
      return paginate(
        Reservation.find(filter).sort({ createdAt: -1, _id: -1 }),
        Reservation.countDocuments(filter),
        { page, limit },
      );
    },

    async getForCustomer(user, reference) {
      const reservation = await Reservation.findOne(customerFilter(user, reference));
      // Same 404 whether the reference does not exist or belongs to someone else.
      if (!reservation) throw ApiError.notFound('Reservation not found');
      return reservation;
    },

    cancelByCustomer(user, reference, { reason }) {
      return transition(customerFilter(user, reference), {
        to: 'cancelled',
        actorType: 'customer',
        actor: user._id,
        reason,
        guard(current, now) {
          if (current.startAt <= now) {
            throw new ApiError(
              409,
              'CANCELLATION_WINDOW_CLOSED',
              'Reservations can only be cancelled online before the rental starts',
            );
          }
        },
      });
    },

    async listForVendor({ status, queue, payment, search, from, to, sort, page, limit }) {
      const now = new Date();
      const clauses = [statusFilter(status, now)];
      if (queue) clauses.push(queueFilter(queue, now));
      if (payment) clauses.push(paymentStageFilter(payment, now));
      if (search) {
        clauses.push({
          $or: containsAny(
            ['reference', 'customerSnapshot.fullName', 'customerSnapshot.email'],
            search,
          ),
        });
      }
      if (from || to) {
        const start = from ? businessMidnight(from) : new Date(0);
        const end = to ? businessMidnight(nextDay(to)) : new Date(8.64e15);
        clauses.push(overlapFilter(start, end));
      }
      const filter = { $and: clauses.filter((c) => Object.keys(c).length > 0) };
      if (filter.$and.length === 0) delete filter.$and;
      const order =
        sort === 'newest'
          ? { createdAt: -1, _id: -1 }
          : queue
            ? queueSort(queue)
            : { startAt: 1, _id: 1 };
      return paginate(Reservation.find(filter).sort(order), Reservation.countDocuments(filter), {
        page,
        limit,
      });
    },

    async getForVendor(id) {
      const reservation = await Reservation.findById(id);
      if (!reservation) throw ApiError.notFound('Reservation not found');
      return reservation;
    },

    /**
     * Shop approval, for bookings it confirms itself: legacy bookings (no payment terms)
     * and the small-deposit `manual` path. The latter must record the advance the shop
     * actually received IN THE SAME transaction, so the requirement cannot be skipped.
     * Prepaid bookings are confirmed only by verified money (automatic or reconciliation).
     */
    confirm(id, vendor, { note, advance = null }) {
      return runTransaction(async (session) => {
        const now = new Date();
        const confirmed = await transitionInSession(
          session,
          { _id: toId(id) },
          {
            to: 'confirmed',
            actorType: 'vendor',
            actor: vendor._id,
            reason: note,
            now,
            guard(current) {
              if (current.payment?.mode === 'prepaid') {
                throw new ApiError(
                  409,
                  'PAYMENT_REQUIRED',
                  'This booking is confirmed automatically once its advance payment is verified. Use Payments to reconcile it.',
                );
              }
              if (manualAdvanceDue(current)) assertManualAdvance(current, advance);
            },
          },
        );
        if (manualAdvanceDue(confirmed)) {
          await postEntry(session, confirmed, {
            type: 'deposit_collected',
            amount: advance.amount,
            method: advance.method,
            reference: advance.reference,
            reason: 'Advance security deposit (refundable), checked by the shop',
            actorType: 'vendor',
            actor: vendor._id,
            idempotencyKey: `advance:${confirmed._id}`,
          });
          await Reservation.updateOne(
            { _id: confirmed._id },
            {
              $set: {
                'payment.confirmedVia': 'vendor',
                'payment.confirmedAt': now,
                'payment.confirmedBy': vendor._id,
              },
            },
            { session },
          );
          await persist(confirmed, session);
        }
        return Reservation.findById(confirmed._id).session(session);
      });
    },

    reject(id, vendor, { reason }) {
      return transition(
        { _id: toId(id) },
        {
          to: 'rejected',
          actorType: 'vendor',
          actor: vendor._id,
          reason,
          // A prepaid booking is decided by its payment; the shop may still cancel it.
          guard(current) {
            if (current.payment?.mode === 'prepaid') {
              throw new ApiError(
                409,
                'PAYMENT_BOOKING',
                'Prepaid bookings are not approved or rejected. Cancel it instead if needed.',
              );
            }
          },
        },
      );
    },

    cancelByVendor(id, vendor, { reason }) {
      return transition(
        { _id: toId(id) },
        {
          to: 'cancelled',
          actorType: 'vendor',
          actor: vendor._id,
          reason,
          guard(current, now) {
            if (current.endAt <= now) {
              throw new ApiError(409, 'RESERVATION_ENDED', 'This rental period has already ended');
            }
          },
        },
      );
    },

    async updateVendorNotes(id, vendorNotes) {
      const updated = await Reservation.findByIdAndUpdate(
        id,
        { $set: { vendorNotes } },
        { returnDocument: 'after' },
      );
      if (!updated) throw ApiError.notFound('Reservation not found');
      return updated;
    },

    async vendorSummary(now = new Date()) {
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(now);
      const [pending, upcoming, startingToday] = await Promise.all([
        // Only bookings the shop approves itself; prepaid ones wait for their payment.
        Reservation.countDocuments(approvalFilter(now)),
        Reservation.countDocuments({ status: 'confirmed', endAt: op({ $gt: now }) }),
        Reservation.countDocuments({
          ...blockingFilter(now),
          startAt: op({ $gte: businessMidnight(today), $lt: businessMidnight(nextDay(today)) }),
        }),
      ]);
      return { pending, upcomingConfirmed: upcoming, startingToday };
    },

    /** Vendor schedule: every unit of one equipment item with its bookings in range. */
    async vendorCalendar({ equipment: equipmentId, from, days }, now = new Date()) {
      const equipment = await Equipment.findById(equipmentId, { name: 1, slug: 1 }).lean();
      if (!equipment) throw ApiError.notFound('Equipment not found');
      const { rangeStart, rangeEnd } = businessRange(from, days);
      const units = await EquipmentUnit.find(
        { equipment: equipment._id },
        { assetCode: 1, status: 1 },
      )
        .sort({ assetCode: 1 })
        .limit(200)
        .lean();
      const bookings = await Reservation.find(
        {
          allocatedUnits: op({ $in: units.map((u) => u._id) }),
          ...overlapFilter(rangeStart, rangeEnd),
          ...blockingFilter(now),
        },
        {
          reference: 1,
          status: 1,
          startAt: 1,
          endAt: 1,
          holdExpiresAt: 1,
          allocatedUnits: 1,
          'customerSnapshot.fullName': 1,
        },
      )
        .sort({ startAt: 1 })
        .limit(1000)
        .lean();
      return { equipment, rangeStart, rangeEnd, units, bookings };
    },

    customerCalendar,
  };
}
