import { z } from 'zod';
import { op } from '../../../utils/query.js';
import { getOperationalSettings } from '../../operations/settings.model.js';
import { populateComponents } from '../../packages/packages.js';
import { RentalPackage } from '../../packages/package.model.js';
import { freeUnits, isBookable } from '../../reservations/availability.js';
import { Reservation } from '../../reservations/reservation.model.js';
import { compareValues, link, metric, VENDOR_ROUTES } from '../blocks.js';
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
  resolvePackage,
  toolError,
} from '../common.js';
import { PERIOD_PARAM, periodView } from '../periods.js';
import { revenueByGroup } from './finance.js';

/**
 * Batch AI-2 — rental packages (read-only; no AI package creation). Pricing follows the
 * existing package logic: a package costs exactly its components (daily rate × quantity, deposit
 * × quantity); reservations snapshot the lines, so revenue comes from those lines.
 *
 *   Requests      rental requests created in the period that include the package (rejected,
 *                 cancelled and expired ones are reported separately)
 *   Rentals       rentals whose rent was posted in the period (checked out) with the package
 *   Never rented  no rental with the package was ever checked out
 */

const NOT_RENTED = ['rejected', 'cancelled', 'expired'];

const priceOf = (pkg) =>
  pkg.components.reduce(
    (s, c) => ({
      daily: s.daily + (c.equipment?.pricing?.dailyRate ?? 0) * c.quantity,
      deposit: s.deposit + (c.equipment?.pricing?.securityDeposit ?? 0) * c.quantity,
    }),
    { daily: 0, deposit: 0 },
  );

export const catalogTools = [
  {
    name: 'packagePerformance',
    domain: 'packages',
    description:
      'All rental packages for a period: requests, rentals checked out, rental revenue of package lines, price per day and deposit, and packages never rented. Compared with the previous period.',
    parameters: {
      type: 'object',
      properties: { period: PERIOD_PARAM, limit: { type: 'integer' } },
    },
    schema: z.strictObject({ period: periodSchema.optional(), limit: LIMIT(20, 10) }),
    async run(args, ctx) {
      const a = periodFrom(args.period, 'this_month', ctx.now);
      if (a.error) return a.error;
      const p = a.period;
      const [packages, revenue, prevRevenue, requests, everRented] = await Promise.all([
        RentalPackage.find({}).populate(populateComponents).lean(),
        revenueByGroup(p, 'package'),
        revenueByGroup({ start: p.previous.start, end: p.previous.end }, 'package'),
        Reservation.aggregate([
          { $match: { createdAt: { $gte: p.start, $lt: p.end }, 'packages.0': { $exists: true } } },
          { $unwind: '$packages' },
          {
            $group: {
              _id: { pkg: '$packages.package', lost: { $in: ['$status', NOT_RENTED] } },
              requests: { $sum: 1 },
            },
          },
        ]),
        Reservation.distinct('packages.package', { 'checkout.at': op({ $ne: null }) }),
      ]);
      const ever = new Set(everRented.map(String));
      const rows = packages
        .map((pkg) => {
          const id = String(pkg._id);
          const rev = revenue.rows.find((r) => r.key === id);
          const prev = prevRevenue.rows.find((r) => r.key === id);
          const req = requests.filter((r) => String(r._id.pkg) === id);
          const price = priceOf(pkg);
          return {
            id,
            name: pkg.name,
            status: pkg.status,
            bookable: pkg.components.every((c) => isBookable(c.equipment)),
            components: pkg.components.length,
            pricePerDay: price.daily,
            deposit: price.deposit,
            requests: req.filter((r) => !r._id.lost).reduce((s, r) => s + r.requests, 0),
            requestsNotRented: req.filter((r) => r._id.lost).reduce((s, r) => s + r.requests, 0),
            rentals: rev?.rentals ?? 0,
            revenue: rev?.revenue ?? 0,
            previousRevenue: prev?.revenue ?? 0,
            everRented: ever.has(id),
          };
        })
        .sort(
          (x, y) =>
            y.revenue - x.revenue || y.requests - x.requests || x.name.localeCompare(y.name),
        );
      ctx.remember({ topic: 'package performance', period: p });
      const individual = revenue.rows.find((r) => r.individual)?.revenue ?? 0;
      const packaged = rows.reduce((s, r) => s + r.revenue, 0);
      ctx.blocks.add({
        type: 'metrics',
        title: 'Packages',
        period: periodView(p),
        items: [
          metric(
            'packages',
            'Packages',
            rows.filter((r) => r.status === 'active').length,
            'count',
            { hint: `${rows.length} including archived` },
          ),
          metric('packageRevenue', 'Rental revenue from packages', packaged, 'pkr', {
            comparison: compareValues(
              packaged,
              rows.reduce((s, r) => s + r.previousRevenue, 0),
              'up',
            ),
          }),
          metric('individualRevenue', 'Rental revenue from single items', individual, 'pkr'),
          metric(
            'neverRented',
            'Never rented',
            rows.filter((r) => !r.everRented && r.status === 'active').length,
            'count',
          ),
        ],
        links: [link('Packages', VENDOR_ROUTES.packages())],
      });
      if (rows.length) {
        ctx.blocks.add({
          type: 'table',
          title: 'Package performance',
          period: periodView(p),
          columns: [
            { key: 'name', label: 'Package' },
            { key: 'requests', label: 'Requests', format: 'count', align: 'end' },
            { key: 'rentals', label: 'Rentals', format: 'count', align: 'end' },
            { key: 'revenue', label: 'Rental revenue', format: 'pkr', align: 'end' },
            { key: 'price', label: 'Per day', format: 'pkr', align: 'end' },
            { key: 'state', label: 'Status' },
          ],
          rows: rows.slice(0, args.limit).map((r) => ({
            cells: {
              name: r.name,
              requests: r.requests,
              rentals: r.rentals,
              revenue: r.revenue,
              price: r.pricePerDay,
              state:
                r.status === 'archived'
                  ? 'Archived'
                  : !r.bookable
                    ? 'Not bookable'
                    : r.everRented
                      ? 'Active'
                      : 'Never rented',
            },
            link: link('Packages', VENDOR_ROUTES.packages()),
          })),
          truncated: rows.length > args.limit ? { shown: args.limit, total: rows.length } : null,
        });
      }
      return {
        ok: true,
        data: {
          period: periodView(p),
          packages: rows.slice(0, args.limit).map(({ id: _id, previousRevenue, ...r }) => ({
            ...r,
            name: dataText(r.name, 80),
            revenueChange: compareValues(r.revenue, previousRevenue),
          })),
          neverRented: rows.filter((r) => !r.everRented).map((r) => dataText(r.name, 80)),
          packageLineRevenue: packaged,
          singleItemRevenue: individual,
          note: 'Package revenue is the rent of package lines; it is part of total rental revenue, not extra.',
        },
      };
    },
  },
  {
    name: 'packageDetails',
    domain: 'packages',
    description:
      'One package: contents and quantities, price per day and deposit, bookable state, and (with startAt/endAt) how many complete sets are free.',
    parameters: {
      type: 'object',
      properties: {
        package: { type: 'string' },
        startAt: { type: 'string' },
        endAt: { type: 'string' },
      },
      required: ['package'],
    },
    schema: z.strictObject({
      package: NAME_QUERY,
      startAt: ISO_DATETIME.optional(),
      endAt: ISO_DATETIME.optional(),
    }),
    async run(args, ctx) {
      const found = await resolvePackage(args.package);
      if (found.matches) return clarification('package', found.matches);
      if (!found.match) return notFound('package', args.package);
      const pkg = found.match;
      const price = priceOf(pkg);
      let sets = null;
      if (args.startAt || args.endAt) {
        if (!args.startAt || !args.endAt)
          return toolError('INVALID_RANGE', 'Give both startAt and endAt');
        const startAt = new Date(args.startAt);
        const endAt = new Date(args.endAt);
        if (!(endAt > startAt)) return toolError('INVALID_RANGE', 'endAt must be after startAt');
        const settings = await getOperationalSettings();
        const free = await Promise.all(
          pkg.components.map((c) =>
            freeUnits({
              equipmentId: c.equipment._id,
              startAt,
              endAt,
              now: ctx.now,
              bufferMs: settings.turnaroundMinutes * 60_000,
            }),
          ),
        );
        sets = Math.min(
          ...pkg.components.map((c, i) =>
            isBookable(c.equipment) ? Math.floor(free[i].length / c.quantity) : 0,
          ),
        );
      }
      ctx.remember({ topic: 'package details', filters: { package: pkg.name } });
      ctx.blocks.add({
        type: 'table',
        title: `${pkg.name} — contents`,
        columns: [
          { key: 'item', label: 'Equipment' },
          { key: 'quantity', label: 'Qty', format: 'count', align: 'end' },
          { key: 'rate', label: 'Daily rate', format: 'pkr', align: 'end' },
          { key: 'deposit', label: 'Deposit', format: 'pkr', align: 'end' },
        ],
        rows: pkg.components.map((c) => ({
          cells: {
            item: c.equipment?.name ?? 'Missing equipment',
            quantity: c.quantity,
            rate: (c.equipment?.pricing?.dailyRate ?? 0) * c.quantity,
            deposit: (c.equipment?.pricing?.securityDeposit ?? 0) * c.quantity,
          },
          link: c.equipment?._id
            ? link(c.equipment.name, VENDOR_ROUTES.equipment(String(c.equipment._id)))
            : null,
        })),
        links: [link('Packages', VENDOR_ROUTES.packages())],
      });
      return {
        ok: true,
        data: {
          name: pkg.name,
          status: pkg.status,
          bookable: pkg.components.every((c) => isBookable(c.equipment)),
          contents: pkg.components.map((c) => ({
            equipment: dataText(c.equipment?.name, 80),
            quantity: c.quantity,
            bookable: isBookable(c.equipment),
          })),
          pricePerDay: price.daily,
          depositTotal: price.deposit,
          pricing:
            'A package costs exactly its components; the period quote prices the real dates.',
          ...(sets !== null && {
            from: pkt(new Date(args.startAt)),
            to: pkt(new Date(args.endAt)),
            completeSetsFree: sets,
          }),
        },
      };
    },
  },
];
