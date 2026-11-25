import { createHash, randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { containsAny, op, paginate } from '../../utils/query.js';
import '../inventory/category.model.js'; // registers Category for populate()
import { Equipment } from '../inventory/equipment.model.js';
import { EquipmentUnit } from '../inventory/unit.model.js';
import { RentalPackage } from '../packages/package.model.js';
import { blockingFilter, freeUnits, isBookable, overlapFilter } from './availability.js';
import { billableHours, MAX_RENTAL_HOURS, priceLine, quoteVersion, totals } from './pricing.js';
import { Reservation, RESERVATION_TRANSITIONS } from './reservation.model.js';
import { getOperationalSettings, policySnapshot } from '../operations/settings.model.js';
import { effectiveStatus } from '../operations/lifecycle.js';
import { queueFilter, queueSort } from '../operations/queues.js';
import { reservationEvent } from '../automation/events.js';
import { fulfillMatchingWaitlist } from '../automation/waitlistFulfillment.js';
import { publicQuote } from './serializers.js';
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

/** Configured turnaround buffer in milliseconds. */
async function bufferMsFor(session) {
  const settings = await getOperationalSettings(session);
  return settings.turnaroundMinutes * 60 * 1000;
}

export function createReservationService({ holdMinutes = 30 } = {}) {
  const holdMs = holdMinutes * 60 * 1000;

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

  // ---- status transitions ---------------------------------------------------

  /**
   * Applies one status change atomically. The reservation update is
   * conditional on its current status (and, for confirmation, on the hold
   * still being valid), and every allocated unit is touched so the change
   * serialises against concurrent allocations of the same units.
   */
  async function transition(filter, { to, actorType, actor, reason = '', guard }) {
    return runTransaction(async (session) => {
      const now = new Date();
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
      await reservationEvent(session, `reservation.${to}`, updated, {
        actorType,
        actor,
        // Rejection / cancellation reasons are written for the customer.
        data: ['rejected', 'cancelled'].includes(to) ? { reason } : {},
      });

      await EquipmentUnit.updateMany(
        { _id: op({ $in: [...current.allocatedUnits].sort(byIdString) }) },
        { $inc: { allocationRevision: 1 } },
        { session },
      );
      return updated;
    });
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

  /** Availability of every unit of one equipment item, per business day (aggregate). */
  async function customerCalendar(equipment, month, now = new Date()) {
    const days = daysOfMonth(month);
    const rangeStart = businessMidnight(days[0]);
    const rangeEnd = businessMidnight(nextDay(days.at(-1)));
    const units = isBookable(equipment)
      ? await EquipmentUnit.find(
          { equipment: equipment._id, status: 'available' },
          { _id: 1 },
        ).lean()
      : [];
    const bookings = units.length
      ? await Reservation.find(
          {
            allocatedUnits: op({ $in: units.map((u) => u._id) }),
            ...overlapFilter(rangeStart, rangeEnd),
            ...blockingFilter(now),
          },
          { allocatedUnits: 1, startAt: 1, endAt: 1 },
        ).lean()
      : [];

    const busyByUnit = new Map(units.map((u) => [String(u._id), []]));
    for (const booking of bookings) {
      for (const unit of booking.allocatedUnits) {
        busyByUnit.get(String(unit))?.push([booking.startAt.getTime(), booking.endAt.getTime()]);
      }
    }

    return days.map((date) => {
      const dayStart = businessMidnight(date).getTime();
      const dayEnd = businessMidnight(nextDay(date)).getTime();
      let freeAllDay = 0;
      let freeSomeOfDay = 0;
      for (const intervals of busyByUnit.values()) {
        const overlapping = intervals
          .filter(([s, e]) => s < dayEnd && e > dayStart)
          .map(([s, e]) => [Math.max(s, dayStart), Math.min(e, dayEnd)])
          .sort((a, b) => a[0] - b[0]);
        if (overlapping.length === 0) {
          freeAllDay += 1;
          continue;
        }
        let cursor = dayStart;
        let gap = false;
        for (const [s, e] of overlapping) {
          if (s > cursor) gap = true;
          cursor = Math.max(cursor, e);
        }
        if (gap || cursor < dayEnd) freeSomeOfDay += 1;
      }
      const past = dayEnd <= now.getTime();
      return {
        date,
        availableUnits: freeAllDay,
        status: past
          ? 'past'
          : freeAllDay > 0
            ? 'available'
            : freeSomeOfDay > 0
              ? 'partial'
              : 'unavailable',
      };
    });
  }

  return {
    quote,
    create,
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

    async listForVendor({ status, queue, search, from, to, sort, page, limit }) {
      const now = new Date();
      const clauses = [statusFilter(status, now)];
      if (queue) clauses.push(queueFilter(queue, now));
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

    confirm(id, vendor, { note }) {
      return transition(
        { _id: toId(id) },
        {
          to: 'confirmed',
          actorType: 'vendor',
          actor: vendor._id,
          reason: note,
        },
      );
    },

    reject(id, vendor, { reason }) {
      return transition(
        { _id: toId(id) },
        {
          to: 'rejected',
          actorType: 'vendor',
          actor: vendor._id,
          reason,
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
        Reservation.countDocuments({
          status: 'pending_confirmation',
          holdExpiresAt: op({ $gt: now }),
        }),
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
