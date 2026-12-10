import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { runTransaction } from '../../config/transactions.js';
import { ApiError } from '../../utils/ApiError.js';
import { op, paginate } from '../../utils/query.js';
import '../inventory/category.model.js';
import { Equipment } from '../inventory/equipment.model.js';
import { RentalPackage } from '../packages/package.model.js';
import { freeUnits, isBookable } from '../reservations/availability.js';
import {
  demandByEquipment,
  resolveSelection,
  validatePeriod,
} from '../reservations/reservations.service.js';
import { getOperationalSettings } from '../operations/settings.model.js';
import { ACTIVE_WAITLIST, WaitlistEntry } from './automation.models.js';
import { recordEvent } from './events.js';
import { getAutomationSettings } from './settings.js';

/** An entry is notified at most this many times (cooldown between). */
export const MAX_NOTIFICATIONS_PER_ENTRY = 3;
/** Active alerts one customer may keep at a time (Batch A; bounds evaluation work). */
export const MAX_ACTIVE_ALERTS = 20;
const HOUR = 60 * 60 * 1000;
const toId = (value) => new mongoose.Types.ObjectId(String(value));

async function bufferMs() {
  const { turnaroundMinutes } = await getOperationalSettings();
  return turnaroundMinutes * 60_000;
}

function selectionKeyOf(startAt, endAt, demand) {
  const parts = demand.map((d) => `${d.equipment}:${d.quantity}`).sort();
  return createHash('sha256')
    .update(JSON.stringify([startAt.toISOString(), endAt.toISOString(), parts]))
    .digest('hex');
}

/**
 * Registers interest in a selection that is NOT fully available. Nothing is
 * held: a waitlist entry reserves no units and takes no payment.
 */
export async function joinWaitlist(user, input, now = new Date()) {
  validatePeriod(input, now);
  const active = await WaitlistEntry.countDocuments({
    customer: user._id,
    status: op({ $in: ACTIVE_WAITLIST }),
  });
  if (active >= MAX_ACTIVE_ALERTS) {
    throw new ApiError(
      409,
      'ALERT_LIMIT',
      `You can keep up to ${MAX_ACTIVE_ALERTS} availability alerts. Cancel one you no longer need first.`,
    );
  }
  const lines = await resolveSelection(input);
  const demand = demandByEquipment(lines);
  const buffer = await bufferMs();

  let shortage = false;
  for (const { equipment, needed } of demand) {
    const free = await freeUnits({
      equipmentId: equipment._id,
      startAt: input.startAt,
      endAt: input.endAt,
      now,
      bufferMs: buffer,
    });
    if (free.length < needed) shortage = true;
  }
  if (!shortage) {
    throw new ApiError(
      409,
      'ALREADY_AVAILABLE',
      'Everything you selected is available for these dates — you can reserve it now.',
    );
  }

  const demandDocs = demand.map(({ equipment, needed }) => ({
    equipment: equipment._id,
    name: equipment.name,
    slug: equipment.slug,
    quantity: needed,
  }));
  const packageSnapshots = [
    ...new Map(
      lines.filter((l) => l.package).map((l) => [String(l.package.package), l.package]),
    ).values(),
  ];
  try {
    return await WaitlistEntry.create({
      customer: user._id,
      startAt: input.startAt,
      endAt: input.endAt,
      selection: { items: input.items, packages: input.packages },
      packages: packageSnapshots,
      demand: demandDocs,
      selectionKey: selectionKeyOf(input.startAt, input.endAt, demandDocs),
      ...(input.channels && {
        channels: {
          email: input.channels.email !== false,
          whatsapp: input.channels.whatsapp === true,
        },
      }),
      // An alert is only useful before the rental would start.
      expiresAt: input.startAt,
      status: 'waiting',
      lastEvaluatedAt: now,
      history: [{ status: 'waiting', at: now, note: 'Availability alert created' }],
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw new ApiError(
        409,
        'WAITLIST_DUPLICATE',
        'You already have an availability alert for this selection and period.',
      );
    }
    throw error;
  }
}

const customerScope = (user, id) => ({ _id: id, customer: user._id });

export const waitlistService = {
  join: joinWaitlist,

  list(user, { status, page, limit }) {
    const filter = {
      customer: user._id,
      ...(status === 'active'
        ? { status: op({ $in: ACTIVE_WAITLIST }) }
        : status !== 'all' && { status }),
    };
    return paginate(
      WaitlistEntry.find(filter).sort({ createdAt: -1, _id: -1 }),
      WaitlistEntry.countDocuments(filter),
      { page, limit },
    );
  },

  async get(user, id) {
    const entry = await WaitlistEntry.findOne(customerScope(user, id));
    if (!entry) throw ApiError.notFound('Waitlist entry not found');
    return entry;
  },

  async cancel(user, id, now = new Date()) {
    const entry = await WaitlistEntry.findOneAndUpdate(
      { ...customerScope(user, id), status: op({ $in: ACTIVE_WAITLIST }) },
      {
        $set: { status: 'cancelled' },
        $push: { history: { status: 'cancelled', at: now, note: 'Cancelled by customer' } },
      },
      { returnDocument: 'after' },
    );
    if (entry) return entry;
    const existing = await WaitlistEntry.findOne(customerScope(user, id));
    if (!existing) throw ApiError.notFound('Waitlist entry not found');
    throw new ApiError(409, 'WAITLIST_CLOSED', `This entry is already ${existing.status}`);
  },

  listForVendor({ status, page, limit }) {
    const filter =
      status === 'active'
        ? { status: op({ $in: ACTIVE_WAITLIST }) }
        : status === 'all'
          ? {}
          : { status };
    return paginate(
      WaitlistEntry.find(filter).sort({ createdAt: 1, _id: 1 }).populate('customer', 'fullName'),
      WaitlistEntry.countDocuments(filter),
      { page, limit },
    );
  },
};

/** Entries whose requested start (or expiry) has passed are expired (idempotent). */
export async function expireWaitlist(now = new Date()) {
  const result = await WaitlistEntry.updateMany(
    {
      status: op({ $in: ACTIVE_WAITLIST }),
      $or: [{ startAt: op({ $lte: now }) }, { expiresAt: op({ $lte: now }) }],
    },
    {
      $set: { status: 'expired' },
      $push: { history: { status: 'expired', at: now, note: 'Requested start passed' } },
    },
  );
  return result.modifiedCount;
}

/**
 * Batch A: an alert never notifies about a listing the public catalogue does not show —
 * equipment archived (or in an archived category), or a package archived. Returns a
 * reason, or null when every listing of the entry is published. `cache` (a Map) avoids
 * re-reading the same listing within one evaluation run.
 */
export async function unpublishedReason(entry, cache = new Map()) {
  for (const d of entry.demand ?? []) {
    const key = `e:${d.equipment}`;
    if (!cache.has(key)) {
      const doc = await Equipment.findById(d.equipment, { status: 1, category: 1 })
        .populate('category', 'status')
        .lean();
      cache.set(key, isBookable(doc));
    }
    if (!cache.get(key)) return `${d.name} is no longer listed`;
  }
  for (const p of entry.packages ?? []) {
    if (!p.package) continue;
    const key = `p:${p.package}`;
    if (!cache.has(key)) {
      const doc = await RentalPackage.findById(p.package, { status: 1 }).lean();
      cache.set(key, doc?.status === 'active');
    }
    if (!cache.get(key)) return `${p.name} is no longer listed`;
  }
  return null;
}

const overlaps = (a, b, buffer) =>
  a.startAt.getTime() < b.endAt.getTime() + buffer &&
  a.endAt.getTime() + buffer > b.startAt.getTime();

/**
 * Checks active entries against the authoritative DATE-SPECIFIC availability
 * engine and notifies those whose COMPLETE selection is free for the whole
 * requested period (turnaround buffer included) — exactly what a booking
 * would see, so a unit out on an on-time rental can satisfy a later period.
 *
 * Stricter than booking (see waitlistRiskyUnitIds): units awaiting
 * inspection, units in overdue custody and units with unresolved attention
 * flags never trigger a notice; maintenance and retired units never count.
 *
 * Order and fairness (no starvation):
 *   1. entries notified within the cooldown keep their place: the capacity
 *      they were told about stays virtually claimed for them;
 *   2. then never-notified entries, oldest first;
 *   3. then entries whose cooldown passed without a booking, fewest notices
 *      first — they no longer block newer entries;
 *   entries that used all MAX_NOTIFICATIONS_PER_ENTRY notices claim nothing.
 * - Within one run, units found for an earlier entry are "virtually claimed",
 *   so one freed unit does not notify every customer waiting for it.
 * - Notifying is a conditional update in a transaction together with the
 *   `waitlist.available` event: concurrent evaluations notify an entry once.
 * - No hold is created; the notification says availability is not guaranteed.
 */
export async function evaluateWaitlist({ equipmentIds = null, now = new Date() } = {}) {
  await expireWaitlist(now);
  const settings = await getAutomationSettings();
  const cooldownMs = settings.waitlist.cooldownHours * HOUR;
  const buffer = await bufferMs();

  const filter = {
    $and: [
      // All active entries are loaded: notified ones keep their place in the
      // creation-time order (their capacity stays virtually claimed) even
      // while they are not due for another notification.
      { status: op({ $in: ACTIVE_WAITLIST }) },
      { startAt: op({ $gt: now }) },
      ...(equipmentIds?.length
        ? [{ 'demand.equipment': op({ $in: equipmentIds.map((id) => toId(id)) }) }]
        : []),
    ],
  };
  const loaded = await WaitlistEntry.find(filter).sort({ createdAt: 1, _id: 1 }).limit(500).lean();
  const inCooldown = (e) =>
    e.status === 'notified' && e.notifiedAt.getTime() > now.getTime() - cooldownMs;
  const rank = (e) => (inCooldown(e) ? 0 : e.status === 'waiting' ? 1 : 2);
  const entries = loaded
    .filter(
      (e) => inCooldown(e) || e.status === 'waiting' || e.notifyCount < MAX_NOTIFICATIONS_PER_ENTRY,
    )
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        (rank(a) === 2 ? a.notifyCount - b.notifyCount : 0) ||
        a.createdAt - b.createdAt ||
        String(a._id).localeCompare(String(b._id)),
    );

  const claims = []; // { equipment, startAt, endAt, units: Set }
  let notified = 0;
  const evaluated = [];
  const listings = new Map();
  for (const entry of entries) {
    if (notified >= settings.waitlist.maxNotificationsPerRun) break;
    evaluated.push(entry._id);
    // Unpublished listing: no notice, and it claims no capacity. The alert stays active
    // (it expires with its period) in case the listing is restored.
    if (await unpublishedReason(entry, listings)) continue;
    const chosen = [];
    let eligible = true;
    for (const d of entry.demand) {
      const free = await freeUnits({
        equipmentId: d.equipment,
        startAt: entry.startAt,
        endAt: entry.endAt,
        now,
        bufferMs: buffer,
        waitlistEligibility: true,
      });
      const taken = new Set(
        claims
          .filter((c) => String(c.equipment) === String(d.equipment) && overlaps(c, entry, buffer))
          .flatMap((c) => [...c.units]),
      );
      const usable = free.filter((u) => !taken.has(String(u._id)));
      if (usable.length < d.quantity) {
        eligible = false;
        break;
      }
      chosen.push({
        equipment: d.equipment,
        startAt: entry.startAt,
        endAt: entry.endAt,
        units: new Set(usable.slice(0, d.quantity).map((u) => String(u._id))),
      });
    }
    if (!eligible) continue;
    claims.push(...chosen);
    if (inCooldown(entry)) continue; // already told; holds its place until the cooldown ends

    const done = await runTransaction(async (session) => {
      const updated = await WaitlistEntry.findOneAndUpdate(
        { _id: entry._id, status: entry.status, notifyCount: entry.notifyCount },
        {
          $set: { status: 'notified', notifiedAt: now, lastEvaluatedAt: now },
          $inc: { notifyCount: 1 },
          $push: {
            history: { status: 'notified', at: now, note: 'Requested equipment became available' },
          },
        },
        { session, returnDocument: 'after' },
      );
      if (!updated) return false; // another evaluator (or the customer) got there first
      await recordEvent(session, {
        type: 'waitlist.available',
        customer: entry.customer,
        entity: { kind: 'waitlist', id: entry._id },
        actorType: 'system',
        data: {},
        dedupeKey: `waitlist:${entry._id}:${updated.notifyCount}`,
      });
      return true;
    });
    if (done) notified += 1;
  }
  if (evaluated.length) {
    await WaitlistEntry.updateMany(
      { _id: op({ $in: evaluated }) },
      { $set: { lastEvaluatedAt: now } },
    );
  }
  return { evaluated: evaluated.length, notified };
}
