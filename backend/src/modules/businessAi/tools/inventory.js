import { z } from 'zod';
import { op } from '../../../utils/query.js';
import { utilizationAnalytics } from '../../analytics/analytics.service.js';
import { Category } from '../../inventory/category.model.js';
import { Equipment } from '../../inventory/equipment.model.js';
import { EquipmentUnit } from '../../inventory/unit.model.js';
import { ACTIVE_MAINTENANCE, MaintenanceRecord } from '../../operations/maintenance.model.js';
import { getOperationalSettings } from '../../operations/settings.model.js';
import { freeUnits, isBookable } from '../../reservations/availability.js';
import { Reservation } from '../../reservations/reservation.model.js';
import { link, metric, reservationLink, VENDOR_ROUTES } from '../blocks.js';
import {
  clarification,
  dataText,
  ISO_DATETIME,
  LIMIT,
  NAME_QUERY,
  notFound,
  periodFrom,
  periodSchema,
  pkt,
  resolveCategory,
  resolveEquipment,
  STATUS_LABELS,
  toolError,
} from '../common.js';
import { PERIOD_PARAM, periodView } from '../periods.js';
import { revenueByGroup } from './finance.js';

/**
 * Batch AI-2 — equipment and inventory. Current unit states (mutually exclusive):
 *   retired · in maintenance · with a customer (checked out) · returned, awaiting inspection ·
 *   on the shelf (available): reserved = held for a booking that starts within 24 hours,
 *   free = everything else on the shelf.
 * Current state is a snapshot; historical utilization comes only from utilizationAnalytics.
 */

const UPCOMING = ['confirmed', 'preparing', 'ready_for_pickup'];
const DAY = 86_400_000;

async function unitStates(equipmentIds, now) {
  const units = await EquipmentUnit.find(
    { equipment: op({ $in: equipmentIds }) },
    { equipment: 1, status: 1, physicalState: 1, assetCode: 1, conditionGrade: 1 },
  ).lean();
  const soon = await Reservation.find(
    {
      status: op({ $in: UPCOMING }),
      allocatedUnits: op({ $in: units.map((u) => u._id) }),
      startAt: op({ $lt: new Date(now.getTime() + DAY) }),
    },
    { allocatedUnits: 1 },
  ).lean();
  const reserved = new Set(soon.flatMap((r) => r.allocatedUnits.map(String)));
  const stateOf = (u) => {
    if (u.status === 'retired') return 'retired';
    if (u.status === 'maintenance') return 'maintenance';
    if (u.physicalState === 'checked_out') return 'rented';
    if (u.physicalState === 'awaiting_inspection') return 'awaitingInspection';
    return reserved.has(String(u._id)) ? 'reserved' : 'free';
  };
  return units.map((u) => ({ ...u, state: stateOf(u) }));
}

const EMPTY = () => ({
  free: 0,
  reserved: 0,
  rented: 0,
  awaitingInspection: 0,
  maintenance: 0,
  retired: 0,
});
const STATE_LABELS = {
  free: 'Free on shelf',
  reserved: 'Reserved (pickup within 24 h)',
  rented: 'With customers',
  awaitingInspection: 'Awaiting inspection',
  maintenance: 'In maintenance',
};

export const inventoryTools = [
  {
    name: 'inventoryStatus',
    domain: 'inventory',
    description:
      'Current equipment listings and physical unit counts (free, reserved, with customers, awaiting inspection, maintenance, retired), overall, by category, or for one category or equipment item. Snapshot of now — not history.',
    parameters: {
      type: 'object',
      properties: {
        groupBy: { type: 'string', enum: ['category', 'equipment'] },
        category: { type: 'string' },
        equipment: { type: 'string' },
        limit: { type: 'integer' },
      },
    },
    schema: z.strictObject({
      groupBy: z.enum(['category', 'equipment']).default('category'),
      category: NAME_QUERY.optional(),
      equipment: NAME_QUERY.optional(),
      limit: LIMIT(25, 15),
    }),
    async run(args, ctx) {
      const filter = {};
      const filters = {};
      if (args.category) {
        const c = await resolveCategory(args.category);
        if (c.matches) return clarification('category', c.matches);
        if (!c.match) return notFound('category', args.category);
        filter.category = c.match._id;
        filters.category = c.match.name;
      }
      if (args.equipment) {
        const e = await resolveEquipment(args.equipment);
        if (e.matches) return clarification('equipment', e.matches);
        if (!e.match) return notFound('equipment', args.equipment);
        filter._id = e.match._id;
        filters.equipment = e.match.name;
      }
      const equipment = await Equipment.find(filter, { name: 1, status: 1, category: 1 })
        .populate('category', 'name slug status')
        .lean();
      const units = await unitStates(
        equipment.map((e) => e._id),
        ctx.now,
      );
      const totals = EMPTY();
      const groups = new Map();
      for (const e of equipment) {
        const key =
          args.groupBy === 'equipment' ? String(e._id) : String(e.category?._id ?? 'none');
        if (!groups.has(key))
          groups.set(key, {
            name: args.groupBy === 'equipment' ? e.name : (e.category?.name ?? 'Uncategorised'),
            listings: 0,
            active: 0,
            id: String(e._id),
            ...EMPTY(),
          });
        const g = groups.get(key);
        g.listings += 1;
        if (e.status === 'active') g.active += 1;
      }
      const eqById = new Map(equipment.map((e) => [String(e._id), e]));
      for (const u of units) {
        totals[u.state] += 1;
        const e = eqById.get(String(u.equipment));
        const key =
          args.groupBy === 'equipment' ? String(u.equipment) : String(e?.category?._id ?? 'none');
        const g = groups.get(key);
        if (g) g[u.state] += 1;
      }
      const inService = (g) =>
        g.free + g.reserved + g.rented + g.awaitingInspection + g.maintenance;
      const rows = [...groups.values()].sort(
        (a, b) => inService(b) - inService(a) || a.name.localeCompare(b.name),
      );
      ctx.remember({ topic: 'inventory', filters });
      ctx.blocks.add({
        type: 'metrics',
        title: `Inventory now${filters.category ? ` · ${filters.category}` : ''}${filters.equipment ? ` · ${filters.equipment}` : ''}`,
        items: [
          metric('listings', 'Equipment listings', equipment.length, 'count', {
            hint: `${equipment.filter((e) => e.status === 'active').length} active`,
          }),
          metric('units', 'Units in fleet', inService(totals), 'count', {
            hint: 'Excludes retired',
          }),
          metric('free', 'Free on shelf', totals.free, 'count'),
          metric('rented', 'With customers', totals.rented, 'count'),
          metric('reserved', 'Reserved (next 24 h)', totals.reserved, 'count'),
          metric('maintenance', 'In maintenance', totals.maintenance, 'count'),
        ],
        links: [link('Equipment', VENDOR_ROUTES.inventory())],
      });
      if (inService(totals) > 0) {
        ctx.blocks.add({
          type: 'chart',
          title: 'Unit status distribution',
          chart: 'donut',
          allowed: ['donut', 'bar'],
          format: 'count',
          series: [{ key: 'units', label: 'Units' }],
          data: Object.entries(STATE_LABELS)
            .map(([k, label]) => ({ label, units: totals[k] }))
            .filter((d) => d.units > 0),
        });
      }
      if (rows.length > 1 || args.groupBy === 'equipment') {
        ctx.blocks.add({
          type: 'table',
          title: args.groupBy === 'equipment' ? 'Units by equipment' : 'Units by category',
          columns: [
            { key: 'name', label: args.groupBy === 'equipment' ? 'Equipment' : 'Category' },
            ...(args.groupBy === 'category'
              ? [{ key: 'listings', label: 'Listings', format: 'count', align: 'end' }]
              : []),
            { key: 'free', label: 'Free', format: 'count', align: 'end' },
            { key: 'reserved', label: 'Reserved', format: 'count', align: 'end' },
            { key: 'rented', label: 'Out', format: 'count', align: 'end' },
            { key: 'maintenance', label: 'Maint.', format: 'count', align: 'end' },
          ],
          rows: rows.slice(0, args.limit).map((g) => ({
            cells: {
              name: g.name,
              listings: g.listings,
              free: g.free,
              reserved: g.reserved,
              rented: g.rented + g.awaitingInspection,
              maintenance: g.maintenance,
            },
            link: args.groupBy === 'equipment' ? link(g.name, VENDOR_ROUTES.equipment(g.id)) : null,
          })),
          truncated: rows.length > args.limit ? { shown: args.limit, total: rows.length } : null,
        });
      }
      return {
        ok: true,
        data: {
          asOf: pkt(ctx.now),
          filters,
          listings: {
            total: equipment.length,
            active: equipment.filter((e) => e.status === 'active').length,
            archived: equipment.filter((e) => e.status === 'archived').length,
          },
          units: { inFleet: inService(totals), ...totals },
          definitions:
            'reserved = on the shelf but held for a booking starting within 24 hours; retired units are not in the fleet.',
          groups: rows.slice(0, args.limit).map((g) => ({
            name: dataText(g.name, 80),
            listings: g.listings,
            unitsInFleet: inService(g),
            free: g.free,
            reserved: g.reserved,
            withCustomers: g.rented,
            awaitingInspection: g.awaitingInspection,
            maintenance: g.maintenance,
          })),
        },
      };
    },
  },
  {
    name: 'equipmentAvailability',
    domain: 'inventory',
    description:
      'Whether an equipment item has enough free units for a date-time range (same rules as a booking: blocking bookings, turnaround buffer, units in service).',
    parameters: {
      type: 'object',
      properties: {
        equipment: { type: 'string' },
        startAt: { type: 'string' },
        endAt: { type: 'string' },
        quantity: { type: 'integer' },
      },
      required: ['equipment', 'startAt', 'endAt'],
    },
    schema: z.strictObject({
      equipment: NAME_QUERY,
      startAt: ISO_DATETIME,
      endAt: ISO_DATETIME,
      quantity: z.number().int().min(1).max(50).default(1),
    }),
    async run(args, ctx) {
      const e = await resolveEquipment(args.equipment);
      if (e.matches) return clarification('equipment', e.matches);
      if (!e.match) return notFound('equipment', args.equipment);
      const startAt = new Date(args.startAt);
      const endAt = new Date(args.endAt);
      if (!(endAt > startAt)) return toolError('INVALID_RANGE', 'endAt must be after startAt');
      if (endAt - startAt > 90 * DAY) return toolError('INVALID_RANGE', 'At most 90 days');
      const settings = await getOperationalSettings();
      const bufferMs = settings.turnaroundMinutes * 60_000;
      const [free, units] = await Promise.all([
        freeUnits({ equipmentId: e.match._id, startAt, endAt, now: ctx.now, bufferMs }),
        EquipmentUnit.find({ equipment: e.match._id }, { status: 1 }).lean(),
      ]);
      const inService = units.filter((u) => u.status === 'available').length;
      const bookable = isBookable(e.match);
      ctx.remember({ topic: 'availability', filters: { equipment: e.match.name } });
      ctx.blocks.add({
        type: 'metrics',
        title: `${e.match.name} · ${pkt(startAt)} → ${pkt(endAt)}`,
        items: [
          metric('free', 'Free units', bookable ? free.length : 0, 'count'),
          metric('requested', 'Requested', args.quantity, 'count'),
          metric('inService', 'Units in service', inService, 'count'),
          metric(
            'maintenance',
            'In maintenance',
            units.filter((u) => u.status === 'maintenance').length,
            'count',
          ),
        ],
        links: [
          link(e.match.name, VENDOR_ROUTES.equipment(String(e.match._id))),
          link('Calendar', VENDOR_ROUTES.calendar()),
        ],
      });
      return {
        ok: true,
        data: {
          equipment: e.match.name,
          from: pkt(startAt),
          to: pkt(endAt),
          bookable,
          ...(!bookable && { reason: 'The listing or its category is archived/inactive.' }),
          requestedQuantity: args.quantity,
          freeUnits: bookable ? free.length : 0,
          available: bookable && free.length >= args.quantity,
          unitsInService: inService,
          unitsInMaintenance: units.filter((u) => u.status === 'maintenance').length,
          turnaroundBufferMinutes: settings.turnaroundMinutes,
        },
      };
    },
  },
  {
    name: 'equipmentUtilization',
    domain: 'inventory',
    description:
      'Historical utilization for a period: checked-out hours ÷ in-service hours per equipment/category, most-rented (by checkouts) and underutilized (<10%). Optional category name or a specific equipment name/slug. Use the equipment selector for questions about one item, including whether it is underutilized.',
    parameters: {
      type: 'object',
      properties: {
        period: PERIOD_PARAM,
        view: { type: 'string', enum: ['top', 'underutilized', 'most_rented'] },
        equipment: { type: 'string' },
        category: { type: 'string' },
        limit: { type: 'integer' },
      },
    },
    schema: z.strictObject({
      period: periodSchema.optional(),
      view: z.enum(['top', 'underutilized', 'most_rented']).default('top'),
      equipment: NAME_QUERY.optional(),
      category: NAME_QUERY.optional(),
      limit: LIMIT(15, 8),
    }),
    async run(args, ctx) {
      const a = periodFrom(args.period, 'last_30_days', ctx.now);
      if (a.error) return a.error;
      const p = a.period;
      let category;
      if (args.category) {
        const c = await resolveCategory(args.category);
        if (c.matches) return clarification('category', c.matches);
        if (!c.match) return notFound('category', args.category);
        category = c.match;
      }
      let equipment;
      if (args.equipment) {
        const resolved = await resolveEquipment(args.equipment);
        if (resolved.matches) return clarification('equipment', resolved.matches);
        if (!resolved.match) return notFound('equipment', args.equipment);
        equipment = resolved.match;
      }
      const u = await utilizationAnalytics(
        p,
        { category: category?.slug, equipmentId: equipment?._id },
        ctx.now,
      );
      const list = equipment
        ? u.byEquipment
        : args.view === 'underutilized'
          ? u.underutilized
          : args.view === 'most_rented'
            ? [...u.byEquipment]
                .filter((r) => r.checkouts > 0)
                .sort((x, y) => y.checkouts - x.checkouts)
            : u.byEquipment.filter((r) => r.utilizationPercent !== null);
      const rows = list.slice(0, args.limit);
      ctx.remember({
        topic: `utilization (${args.view})`,
        period: p,
        filters: {
          ...(category && { category: category.name }),
          ...(equipment && { equipment: equipment.name }),
        },
      });
      ctx.blocks.add({
        type: 'metrics',
        title: equipment ? `Utilization · ${equipment.name}` : 'Equipment utilization',
        period: periodView(p),
        items: [
          metric(
            'utilization',
            equipment ? 'Utilization' : 'Fleet utilization',
            u.total.utilizationPercent,
            'percent',
            {
              hint: 'Out hours ÷ in-service hours',
            },
          ),
          metric('checkouts', 'Checkouts', u.total.checkouts, 'count'),
          metric('outHours', 'Hours with customers', u.total.checkedOutHours, 'hours'),
          metric('serviceHours', 'In-service hours', u.total.availableServiceHours, 'hours'),
        ],
        note: u.methodology,
        links: [link('Utilization analytics', VENDOR_ROUTES.analytics('utilization'))],
      });
      if (rows.length && !equipment) {
        const key = args.view === 'most_rented' ? 'checkouts' : 'utilizationPercent';
        ctx.blocks.add({
          type: 'chart',
          title:
            args.view === 'most_rented'
              ? 'Most rented equipment (checkouts)'
              : args.view === 'underutilized'
                ? 'Least used equipment'
                : 'Utilization by equipment',
          period: periodView(p),
          chart: 'hbar',
          allowed: ['hbar', 'bar'],
          format: args.view === 'most_rented' ? 'count' : 'percent',
          series: [
            { key: 'value', label: args.view === 'most_rented' ? 'Checkouts' : 'Utilization' },
          ],
          data: rows.map((r) => ({ label: r.equipment.name, value: r[key] ?? 0 })),
        });
      }
      const pick = (r) => ({
        name: dataText(r.equipment?.name, 80),
        category: r.category?.name ?? null,
        units: r.units,
        utilizationPercent: r.utilizationPercent,
        checkouts: r.checkouts,
        checkedOutHours: r.checkedOutHours,
        inServiceHours: r.availableServiceHours,
        maintenanceHours: r.maintenanceDowntimeHours,
      });
      return {
        ok: true,
        data: {
          period: periodView(p),
          ...(category && { category: category.name }),
          ...(equipment && {
            equipment: dataText(equipment.name, 80),
            underutilized:
              u.total.utilizationPercent === null ? null : u.total.utilizationPercent < 10,
          }),
          [equipment ? 'item' : 'fleet']: {
            utilizationPercent: u.total.utilizationPercent,
            checkouts: u.total.checkouts,
            checkedOutHours: u.total.checkedOutHours,
            inServiceHours: u.total.availableServiceHours,
            units: u.total.units,
          },
          view: args.view,
          rows: rows.map(pick),
          definition: u.methodology,
          limitation: u.capacityNote,
          ...(u.total.availableServiceHours === 0 && {
            insufficient: 'No in-service hours in this period: utilization cannot be calculated.',
          }),
        },
      };
    },
  },
  {
    name: 'equipmentDetails',
    domain: 'inventory',
    description:
      'One equipment item: pricing, units and their states, open maintenance, upcoming bookings, rental history and rental revenue for a period (default last 90 days).',
    parameters: {
      type: 'object',
      properties: { equipment: { type: 'string' }, period: PERIOD_PARAM },
      required: ['equipment'],
    },
    schema: z.strictObject({ equipment: NAME_QUERY, period: periodSchema.optional() }),
    async run(args, ctx) {
      const e = await resolveEquipment(args.equipment);
      if (e.matches) return clarification('equipment', e.matches);
      if (!e.match) return notFound('equipment', args.equipment);
      const a = periodFrom(args.period, 'last_90_days', ctx.now);
      if (a.error) return a.error;
      const p = a.period;
      const eq = e.match;
      const [units, upcoming, history, completedCount, maintenance, revenue] = await Promise.all([
        unitStates([eq._id], ctx.now),
        Reservation.find(
          { 'items.equipment': eq._id, status: op({ $in: UPCOMING }) },
          { reference: 1, startAt: 1, endAt: 1, status: 1, customerSnapshot: 1 },
        )
          .sort({ startAt: 1 })
          .limit(5)
          .lean(),
        Reservation.find(
          { 'items.equipment': eq._id },
          { reference: 1, startAt: 1, endAt: 1, status: 1, holdExpiresAt: 1, customerSnapshot: 1 },
        )
          .sort({ startAt: -1 })
          .limit(8)
          .lean(),
        Reservation.countDocuments({ 'items.equipment': eq._id, status: 'completed' }),
        MaintenanceRecord.countDocuments({
          equipment: eq._id,
          status: op({ $in: ACTIVE_MAINTENANCE }),
        }),
        revenueByGroup(p, 'equipment', {
          categoryIds: eq.category?._id ? [eq.category._id] : null,
        }),
      ]);
      const counts = EMPTY();
      for (const u of units) counts[u.state] += 1;
      const rev = revenue.rows.find((r) => r.key === String(eq._id));
      ctx.remember({ topic: 'equipment details', period: p, filters: { equipment: eq.name } });
      ctx.blocks.add({
        type: 'metrics',
        title: eq.name,
        period: periodView(p),
        items: [
          metric('revenue', 'Rental revenue', rev?.revenue ?? 0, 'pkr'),
          metric('rentals', 'Rentals charged', rev?.rentals ?? 0, 'count'),
          metric('dailyRate', 'Daily rate', eq.pricing?.dailyRate ?? null, 'pkr'),
          metric('deposit', 'Deposit per unit', eq.pricing?.securityDeposit ?? null, 'pkr'),
        ],
        links: [link(eq.name, VENDOR_ROUTES.equipment(String(eq._id)))],
      });
      if (units.length) {
        ctx.blocks.add({
          type: 'table',
          title: 'Units',
          columns: [
            { key: 'asset', label: 'Asset code' },
            { key: 'state', label: 'State' },
            { key: 'condition', label: 'Condition' },
          ],
          rows: units.slice(0, 25).map((u) => ({
            cells: {
              asset: u.assetCode,
              state: STATE_LABELS[u.state] ?? 'Retired',
              condition: u.conditionGrade ?? '—',
            },
            link: link(u.assetCode, VENDOR_ROUTES.unit(String(u._id))),
          })),
        });
      }
      return {
        ok: true,
        data: {
          name: eq.name,
          category: eq.category?.name ?? null,
          listingStatus: eq.status,
          bookable: isBookable(eq),
          pricing: {
            dailyRate: eq.pricing?.dailyRate ?? null,
            hourlyRate: eq.pricing?.hourlyRate ?? null,
            depositPerUnit: eq.pricing?.securityDeposit ?? null,
          },
          units: { total: units.length, ...counts },
          openMaintenanceRecords: maintenance,
          completedRentalsAllTime: completedCount,
          period: periodView(p),
          rentalRevenueInPeriod: rev?.revenue ?? 0,
          rentalsChargedInPeriod: rev?.rentals ?? 0,
          upcomingBookings: upcoming.map((r) => ({
            reference: r.reference,
            status: STATUS_LABELS[r.status],
            pickup: pkt(r.startAt),
            return: pkt(r.endAt),
          })),
          recentRentals: history.map((r) => ({
            reference: r.reference,
            status: STATUS_LABELS[r.status],
            pickup: pkt(r.startAt),
          })),
        },
      };
    },
  },
  {
    name: 'unitDetails',
    domain: 'inventory',
    description:
      'One physical inventory unit by asset code: status, custody, condition, open maintenance and upcoming bookings.',
    parameters: {
      type: 'object',
      properties: { assetCode: { type: 'string' } },
      required: ['assetCode'],
    },
    schema: z.strictObject({
      assetCode: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z0-9][A-Z0-9-]{0,39}$/),
    }),
    async run(args, ctx) {
      const unit = await EquipmentUnit.findOne({ assetCode: args.assetCode })
        .populate('equipment', 'name')
        .lean();
      if (!unit) return toolError('NOT_FOUND', `No unit with asset code ${args.assetCode}.`);
      const [custody, upcoming, maintenance] = await Promise.all([
        unit.custodyReservation
          ? Reservation.findById(unit.custodyReservation, {
              reference: 1,
              endAt: 1,
              status: 1,
            }).lean()
          : null,
        Reservation.find(
          { allocatedUnits: unit._id, status: op({ $in: UPCOMING }) },
          { reference: 1, startAt: 1, endAt: 1, status: 1 },
        )
          .sort({ startAt: 1 })
          .limit(5)
          .lean(),
        MaintenanceRecord.find(
          { unit: unit._id },
          { status: 1, openedAt: 1, completedAt: 1, fault: 1 },
        )
          .sort({ openedAt: -1 })
          .limit(3)
          .lean(),
      ]);
      ctx.remember({ topic: 'unit details', filters: { unit: unit.assetCode } });
      ctx.blocks.add({
        type: 'table',
        title: `Unit ${unit.assetCode} — upcoming bookings`,
        columns: [
          { key: 'reference', label: 'Rental' },
          { key: 'status', label: 'Status' },
          { key: 'pickup', label: 'Pickup', format: 'date' },
          { key: 'return', label: 'Return', format: 'date' },
        ],
        rows: upcoming.map((r) => ({
          cells: {
            reference: r.reference,
            status: STATUS_LABELS[r.status],
            pickup: pkt(r.startAt),
            return: pkt(r.endAt),
          },
          link: reservationLink(r),
        })),
        links: [link(`Unit ${unit.assetCode}`, VENDOR_ROUTES.unit(String(unit._id)))],
      });
      return {
        ok: true,
        data: {
          assetCode: unit.assetCode,
          equipment: unit.equipment?.name ?? null,
          status: unit.status,
          physicalState: unit.physicalState,
          condition: unit.conditionGrade,
          conditionNotes: dataText(unit.conditionNotes, 160) || null,
          withRental: custody
            ? {
                reference: custody.reference,
                status: STATUS_LABELS[custody.status],
                dueBack: pkt(custody.endAt),
              }
            : null,
          upcomingBookings: upcoming.map((r) => ({
            reference: r.reference,
            pickup: pkt(r.startAt),
            return: pkt(r.endAt),
          })),
          recentMaintenance: maintenance.map((m) => ({
            status: m.status,
            opened: pkt(m.openedAt),
            completed: pkt(m.completedAt),
            fault: dataText(m.fault, 120),
          })),
        },
      };
    },
  },
  {
    name: 'availabilityConflicts',
    domain: 'inventory',
    description:
      'Upcoming rentals affected by unavailable units (maintenance), turnaround or late-return risks, and units in maintenance with upcoming bookings.',
    parameters: { type: 'object', properties: { days: { type: 'integer' } } },
    schema: z.strictObject({ days: z.number().int().min(1).max(60).default(14) }),
    async run(args, ctx) {
      const horizon = new Date(ctx.now.getTime() + args.days * DAY);
      const flagged = await Reservation.find(
        {
          status: op({
            $in: [...UPCOMING, 'pending_confirmation', 'active', 'overdue', 'partially_returned'],
          }),
          attention: op({
            $elemMatch: {
              resolvedAt: null,
              type: { $in: ['unit_unavailable', 'turnaround_risk', 'late_return_risk'] },
            },
          }),
          startAt: op({ $lt: horizon }),
        },
        { reference: 1, startAt: 1, status: 1, customerSnapshot: 1, attention: 1 },
      )
        .sort({ startAt: 1 })
        .limit(25)
        .lean();
      const maintenanceUnits = await EquipmentUnit.find(
        { status: 'maintenance' },
        { assetCode: 1, equipment: 1 },
      )
        .populate('equipment', 'name')
        .lean();
      const affected = maintenanceUnits.length
        ? await Reservation.find(
            {
              status: op({ $in: UPCOMING }),
              allocatedUnits: op({ $in: maintenanceUnits.map((u) => u._id) }),
              startAt: op({ $lt: horizon }),
            },
            { reference: 1, startAt: 1, allocatedUnits: 1 },
          ).lean()
        : [];
      const TYPE = {
        unit_unavailable: 'Unit unavailable',
        turnaround_risk: 'Turnaround risk',
        late_return_risk: 'Late return risk',
      };
      ctx.remember({ topic: 'availability conflicts', filters: { days: args.days } });
      const rows = flagged.flatMap((r) =>
        r.attention
          .filter((a) => !a.resolvedAt && TYPE[a.type])
          .map((a) => ({
            cells: {
              reference: r.reference,
              pickup: pkt(r.startAt),
              issue: TYPE[a.type],
              detail: dataText(a.message, 120),
            },
            link: reservationLink(r),
          })),
      );
      if (rows.length) {
        ctx.blocks.add({
          type: 'table',
          title: `Booking conflicts · next ${args.days} days`,
          columns: [
            { key: 'reference', label: 'Rental' },
            { key: 'pickup', label: 'Pickup', format: 'date' },
            { key: 'issue', label: 'Issue' },
            { key: 'detail', label: 'Detail' },
          ],
          rows: rows.slice(0, 25),
        });
      }
      return {
        ok: true,
        data: {
          days: args.days,
          flaggedRentals: flagged.map((r) => ({
            reference: r.reference,
            status: STATUS_LABELS[r.status],
            pickup: pkt(r.startAt),
            issues: r.attention
              .filter((a) => !a.resolvedAt && TYPE[a.type])
              .map((a) => TYPE[a.type]),
          })),
          unitsInMaintenance: maintenanceUnits
            .map((u) => ({ assetCode: u.assetCode, equipment: u.equipment?.name ?? null }))
            .slice(0, 15),
          bookingsHoldingMaintenanceUnits: affected.map((r) => ({
            reference: r.reference,
            pickup: pkt(r.startAt),
          })),
        },
      };
    },
  },
  {
    name: 'categoryPerformance',
    domain: 'inventory',
    description:
      'Per category for a period: listings, units, rental revenue, rentals charged and utilization. Optional category names to compare (e.g. audio vs photography).',
    parameters: {
      type: 'object',
      properties: {
        period: PERIOD_PARAM,
        categories: { type: 'array', items: { type: 'string' } },
      },
    },
    schema: z.strictObject({
      period: periodSchema.optional(),
      categories: z.array(z.string().trim().min(2).max(60)).max(6).optional(),
    }),
    async run(args, ctx) {
      const a = periodFrom(args.period, 'this_month', ctx.now);
      if (a.error) return a.error;
      const p = a.period;
      let cats;
      if (args.categories?.length) {
        cats = [];
        for (const name of args.categories) {
          const c = await resolveCategory(name);
          if (c.matches) return clarification('category', c.matches);
          if (!c.match) return notFound('category', name);
          cats.push(c.match);
        }
      } else
        cats = await Category.find({}, { name: 1, slug: 1, status: 1 })
          .sort({ name: 1 })
          .limit(30)
          .lean();
      const ids = cats.map((c) => c._id);
      const [revenue, equipment, utilization] = await Promise.all([
        revenueByGroup(p, 'category', { categoryIds: ids }),
        Equipment.aggregate([
          { $match: { category: { $in: ids } } },
          { $group: { _id: '$category', listings: { $sum: 1 } } },
        ]),
        utilizationAnalytics(p, {}, ctx.now),
      ]);
      const listings = new Map(equipment.map((e) => [String(e._id), e.listings]));
      const util = new Map(utilization.byCategory.map((c) => [c.category.slug, c]));
      const rows = cats
        .map((c) => {
          const rev = revenue.rows.find((r) => r.key === String(c._id));
          const u = util.get(c.slug);
          return {
            name: c.name,
            listings: listings.get(String(c._id)) ?? 0,
            units: u?.units ?? 0,
            revenue: rev?.revenue ?? 0,
            rentals: rev?.rentals ?? 0,
            utilizationPercent: u?.utilizationPercent ?? null,
          };
        })
        .sort((x, y) => y.revenue - x.revenue || x.name.localeCompare(y.name));
      ctx.remember({
        topic: 'category performance',
        period: p,
        filters: args.categories?.length ? { categories: cats.map((c) => c.name) } : {},
      });
      if (rows.some((r) => r.revenue > 0)) {
        ctx.blocks.add({
          type: 'chart',
          title: 'Rental revenue by category',
          period: periodView(p),
          chart: rows.length <= 6 ? 'bar' : 'hbar',
          allowed: rows.length <= 6 ? ['bar', 'hbar', 'donut'] : ['hbar', 'bar'],
          format: 'pkr',
          series: [{ key: 'revenue', label: 'Rental revenue' }],
          data: rows.map((r) => ({ label: r.name, revenue: r.revenue })),
        });
      }
      ctx.blocks.add({
        type: 'table',
        title: 'Category performance',
        period: periodView(p),
        columns: [
          { key: 'name', label: 'Category' },
          { key: 'listings', label: 'Listings', format: 'count', align: 'end' },
          { key: 'units', label: 'Units', format: 'count', align: 'end' },
          { key: 'revenue', label: 'Rental revenue', format: 'pkr', align: 'end' },
          { key: 'rentals', label: 'Rentals', format: 'count', align: 'end' },
          { key: 'utilization', label: 'Utilization', format: 'percent', align: 'end' },
        ],
        rows: rows.slice(0, 25).map((r) => ({
          cells: {
            name: r.name,
            listings: r.listings,
            units: r.units,
            revenue: r.revenue,
            rentals: r.rentals,
            utilization: r.utilizationPercent,
          },
        })),
        links: [link('Categories', VENDOR_ROUTES.categories())],
      });
      return {
        ok: true,
        data: {
          period: periodView(p),
          categories: rows.map((r) => ({ ...r, name: dataText(r.name, 60) })),
          utilizationDefinition: utilization.methodology,
        },
      };
    },
  },
];
