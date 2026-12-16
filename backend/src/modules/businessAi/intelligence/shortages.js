import { op } from '../../../utils/query.js';
import { Equipment } from '../../inventory/equipment.model.js';
import { EquipmentUnit } from '../../inventory/unit.model.js';
import { getOperationalSettings } from '../../operations/settings.model.js';
import { Reservation } from '../../reservations/reservation.model.js';
import { pkt, toId } from '../common.js';

/**
 * Batch AI-4 — deterministic upcoming-capacity checks shared by the daily briefing and the
 * inventory insights. CURRENT inventory status only (no history, no forecasting):
 *
 *  - in-service units  = units that are not retired and not in maintenance, now;
 *  - committed demand  = quantities of confirmed / preparing / ready / out rentals;
 *  - requested demand  = committed + pending requests (if all were approved);
 *  - peak              = highest concurrent quantity over the window, intervals widened by
 *                        the configured turnaround buffer (same rule as bookings).
 *
 * A shortage is committed peak > in-service units (bookings already promised exceed stock);
 * a potential shortage is requested peak > in-service units. Maintenance conflicts are
 * upcoming bookings holding a unit that is in maintenance now.
 */

const COMMITTED = [
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
];
const UPCOMING = ['confirmed', 'preparing', 'ready_for_pickup'];
const DAY = 86_400_000;

function peakOf(intervals) {
  const points = intervals.flatMap(([s, e, q]) => [
    [s, q],
    [e, -q],
  ]);
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let level = 0;
  let peak = 0;
  let at = null;
  for (const [t, q] of points) {
    level += q;
    if (level > peak) {
      peak = level;
      at = t;
    }
  }
  return { peak, at };
}

export async function capacityOutlook({ now = new Date(), days = 7 } = {}) {
  const horizon = new Date(now.getTime() + days * DAY);
  const { turnaroundMinutes = 0 } = await getOperationalSettings().catch(() => ({}));
  const buffer = turnaroundMinutes * 60_000;
  const rentals = await Reservation.find(
    {
      status: op({ $in: [...COMMITTED, 'pending_confirmation'] }),
      startAt: op({ $lt: horizon }),
      endAt: op({ $gt: now }),
    },
    { reference: 1, status: 1, startAt: 1, endAt: 1, items: 1, holdExpiresAt: 1 },
  ).lean();
  const live = rentals.filter(
    (r) => r.status !== 'pending_confirmation' || !r.holdExpiresAt || r.holdExpiresAt > now,
  );
  const byEquipment = new Map();
  for (const r of live) {
    for (const item of r.items ?? []) {
      const key = String(item.equipment);
      const entry = byEquipment.get(key) ?? { committed: [], requested: [], refs: new Set() };
      const interval = [
        Math.max(r.startAt.getTime(), now.getTime()),
        r.endAt.getTime() + buffer,
        item.quantity,
      ];
      if (r.status !== 'pending_confirmation') entry.committed.push(interval);
      entry.requested.push(interval);
      entry.refs.add(r.reference);
      byEquipment.set(key, entry);
    }
  }
  const ids = [...byEquipment.keys()];
  const [equipment, units] = await Promise.all([
    Equipment.find({ _id: op({ $in: ids }) }, { name: 1, status: 1 }).lean(),
    EquipmentUnit.aggregate([
      { $match: { equipment: { $in: ids.map(toId) } } },
      {
        $group: {
          _id: '$equipment',
          inService: {
            $sum: { $cond: [{ $in: ['$status', ['retired', 'maintenance']] }, 0, 1] },
          },
          maintenance: { $sum: { $cond: [{ $eq: ['$status', 'maintenance'] }, 1, 0] } },
        },
      },
    ]),
  ]);
  const unitsBy = new Map(units.map((u) => [String(u._id), u]));
  const rows = [];
  for (const e of equipment) {
    const entry = byEquipment.get(String(e._id));
    const u = unitsBy.get(String(e._id)) ?? { inService: 0, maintenance: 0 };
    const committed = peakOf(entry.committed);
    const requested = peakOf(entry.requested);
    let level = null;
    if (committed.peak > u.inService) level = 'shortage';
    else if (requested.peak > u.inService) level = 'potential_shortage';
    else if (requested.peak === u.inService && u.inService > 0) level = 'fully_booked';
    if (!level) continue;
    rows.push({
      equipmentId: String(e._id),
      equipment: e.name,
      level,
      inServiceUnits: u.inService,
      unitsInMaintenance: u.maintenance,
      committedPeak: committed.peak,
      requestedPeak: requested.peak,
      shortfall: Math.max(
        0,
        (level === 'shortage' ? committed.peak : requested.peak) - u.inService,
      ),
      peakAt: pkt(new Date((level === 'shortage' ? committed.at : requested.at) ?? now)),
      rentals: [...entry.refs].slice(0, 6),
    });
  }
  const order = { shortage: 0, potential_shortage: 1, fully_booked: 2 };
  rows.sort((a, b) => order[a.level] - order[b.level] || b.shortfall - a.shortfall);
  return { days, rows };
}

/** Upcoming bookings (within `days`) holding a unit that is in maintenance right now. */
export async function maintenanceConflicts({ now = new Date(), days = 14 } = {}) {
  const horizon = new Date(now.getTime() + days * DAY);
  const units = await EquipmentUnit.find({ status: 'maintenance' }, { assetCode: 1, equipment: 1 })
    .populate('equipment', 'name')
    .lean();
  if (!units.length) return { days, rows: [], unitsInMaintenance: 0 };
  const byId = new Map(units.map((u) => [String(u._id), u]));
  const rentals = await Reservation.find(
    {
      status: op({ $in: UPCOMING }),
      allocatedUnits: op({ $in: units.map((u) => u._id) }),
      startAt: op({ $lt: horizon }),
    },
    { reference: 1, startAt: 1, allocatedUnits: 1 },
  )
    .sort({ startAt: 1 })
    .limit(25)
    .lean();
  const rows = rentals.map((r) => {
    const held = r.allocatedUnits.map(String).filter((id) => byId.has(id));
    return {
      reservationId: String(r._id),
      reference: r.reference,
      pickup: pkt(r.startAt),
      units: held.map((id) => ({
        assetCode: byId.get(id).assetCode,
        equipment: byId.get(id).equipment?.name ?? null,
        equipmentId: byId.get(id).equipment?._id ? String(byId.get(id).equipment._id) : null,
      })),
    };
  });
  return { days, rows, unitsInMaintenance: units.length };
}
