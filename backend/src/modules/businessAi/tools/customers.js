import { z } from 'zod';
import { op } from '../../../utils/query.js';
import { LedgerEntry } from '../../operations/ledger.model.js';
import { Reservation } from '../../reservations/reservation.model.js';
import { User } from '../../users/user.model.js';
import { compareValues, metric, reservationLink } from '../blocks.js';
import {
  dataText,
  escapeRegex,
  LIMIT,
  periodFrom,
  periodSchema,
  pkt,
  pktDate,
  STATUS_LABELS,
} from '../common.js';
import { PERIOD_PARAM, periodView } from '../periods.js';

/**
 * Batch AI-2 — customers. Aggregates by default; individual customer data only for a lookup
 * the vendor asked for. Contact details (email, phone) go into the staff card, NOT to the AI
 * provider. Spending is what the ledger records (charges posted, payments received).
 *
 *   Registered customers  accounts with role customer (any status)
 *   New customers         accounts created in the period
 *   Renting customers     customers with a rental request created in the period
 *   Returning customers   renting customers who had a rental request before the period
 *   Active customers      customers with a rental approved, being prepared, out or awaiting
 *                         inspection right now
 */

const IN_PROGRESS = [
  'confirmed',
  'preparing',
  'ready_for_pickup',
  'active',
  'overdue',
  'partially_returned',
  'awaiting_inspection',
];
const CHARGE = [
  'rental_charge',
  'extension_charge',
  'late_fee',
  'damage_charge',
  'missing_accessory_charge',
  'adjustment_charge',
];

async function customerCounts(period) {
  const range = { $gte: period.start, $lt: period.end };
  const [renters] = await Reservation.aggregate([
    { $match: { createdAt: range } },
    { $group: { _id: '$customer' } },
    {
      $lookup: {
        from: 'reservations',
        let: { c: '$_id' },
        pipeline: [
          {
            $match: {
              $expr: {
                $and: [{ $eq: ['$customer', '$$c'] }, { $lt: ['$createdAt', period.start] }],
              },
            },
          },
          { $limit: 1 },
          { $project: { _id: 1 } },
        ],
        as: 'before',
      },
    },
    {
      $group: {
        _id: null,
        renting: { $sum: 1 },
        returning: { $sum: { $cond: [{ $gt: [{ $size: '$before' }, 0] }, 1, 0] } },
      },
    },
  ]);
  const [newCustomers, completedCustomers] = await Promise.all([
    User.countDocuments({ role: 'customer', createdAt: op(range) }),
    Reservation.distinct('customer', { status: 'completed', 'completion.at': op(range) }),
  ]);
  return {
    newCustomers,
    rentingCustomers: renters?.renting ?? 0,
    returningCustomers: renters?.returning ?? 0,
    firstTimeRenters: (renters?.renting ?? 0) - (renters?.returning ?? 0),
    customersWithCompletedRentals: completedCustomers.length,
  };
}

export const customerTools = [
  {
    name: 'customerStats',
    domain: 'customers',
    description:
      'Customer aggregates: registered, new in the period, renting, returning, active now, with completed rentals, top customers by payments, and registrations over time. No contact details.',
    parameters: { type: 'object', properties: { period: PERIOD_PARAM, top: { type: 'integer' } } },
    schema: z.strictObject({ period: periodSchema.optional(), top: LIMIT(10, 5) }),
    async run(args, ctx) {
      const a = periodFrom(args.period, 'last_30_days', ctx.now);
      if (a.error) return a.error;
      const p = a.period;
      const range = { $gte: p.start, $lt: p.end };
      const [total, cur, prev, active, everCompleted, trendRows, top] = await Promise.all([
        User.countDocuments({ role: 'customer' }),
        customerCounts(p),
        customerCounts(p.previous),
        Reservation.distinct('customer', { status: op({ $in: IN_PROGRESS }) }),
        Reservation.distinct('customer', { status: 'completed' }),
        User.aggregate([
          { $match: { role: 'customer', createdAt: range } },
          {
            $group: {
              _id: {
                $dateToString: {
                  date: '$createdAt',
                  format: p.days > 62 ? '%Y-%m' : '%Y-%m-%d',
                  timezone: 'Asia/Karachi',
                },
              },
              n: { $sum: 1 },
            },
          },
          { $sort: { _id: 1 } },
        ]),
        LedgerEntry.aggregate([
          { $match: { type: 'rental_payment', createdAt: range } },
          {
            $lookup: {
              from: 'reservations',
              localField: 'reservation',
              foreignField: '_id',
              as: 'r',
              pipeline: [{ $project: { customer: 1, customerSnapshot: 1 } }],
            },
          },
          { $unwind: '$r' },
          {
            $group: {
              _id: '$r.customer',
              name: { $last: '$r.customerSnapshot.fullName' },
              paid: { $sum: '$amount' },
              rentals: { $addToSet: '$reservation' },
            },
          },
          { $sort: { paid: -1, _id: 1 } },
          { $limit: args.top },
        ]),
      ]);
      ctx.remember({ topic: 'customers', period: p });
      ctx.blocks.add({
        type: 'metrics',
        title: 'Customers',
        period: periodView(p),
        items: [
          metric('registered', 'Registered customers', total, 'count'),
          metric('new', 'New customers', cur.newCustomers, 'count', {
            comparison: compareValues(cur.newCustomers, prev.newCustomers, 'none'),
          }),
          metric('renting', 'Customers who booked', cur.rentingCustomers, 'count', {
            comparison: compareValues(cur.rentingCustomers, prev.rentingCustomers, 'none'),
          }),
          metric('returning', 'Returning customers', cur.returningCustomers, 'count', {
            comparison: compareValues(cur.returningCustomers, prev.returningCustomers, 'none'),
          }),
          metric('active', 'Active now', active.length, 'count', {
            hint: 'With a rental in progress',
          }),
          metric('completed', 'Ever completed a rental', everCompleted.length, 'count'),
        ],
      });
      if (trendRows.length) {
        ctx.blocks.add({
          type: 'chart',
          title: 'New customer registrations',
          period: periodView(p),
          chart: 'bar',
          allowed: ['bar', 'line'],
          format: 'count',
          series: [{ key: 'registrations', label: 'Registrations' }],
          data: trendRows.map((r) => ({
            label: r._id.length === 7 ? r._id : pktDate(new Date(`${r._id}T07:00:00Z`)),
            registrations: r.n,
          })),
        });
      }
      if (top.length) {
        ctx.blocks.add({
          type: 'table',
          title: 'Top customers by payments',
          period: periodView(p),
          columns: [
            { key: 'customer', label: 'Customer' },
            { key: 'rentals', label: 'Rentals paid', format: 'count', align: 'end' },
            { key: 'paid', label: 'Paid', format: 'pkr', align: 'end' },
          ],
          rows: top.map((t) => ({
            cells: { customer: dataText(t.name, 60), rentals: t.rentals.length, paid: t.paid },
          })),
        });
      }
      return {
        ok: true,
        data: {
          period: periodView(p),
          registeredCustomers: total,
          current: cur,
          previous: prev,
          activeCustomersNow: active.length,
          customersWhoEverCompletedARental: everCompleted.length,
          registrationsByBucket: trendRows.map((r) => ({ bucket: r._id, registrations: r.n })),
          topCustomersByPayments: top.map((t) => ({
            name: dataText(t.name, 60),
            paid: t.paid,
            rentals: t.rentals.length,
          })),
          definitions:
            'renting = booked in the period; returning = booked in the period and also before it; active = rental in progress now.',
        },
      };
    },
  },
  {
    name: 'customerLookup',
    domain: 'customers',
    description:
      'Finds a customer by name, email, phone or rental reference. Several matches → asks for clarification. One match → rental history, spending (charges and payments), balance owed and deposits held. Contact details are shown to staff in the card only.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    schema: z.strictObject({ query: z.string().trim().min(2).max(80) }),
    async run(args, ctx) {
      const q = args.query;
      let users = [];
      if (/^RF-/i.test(q)) {
        const r = await Reservation.findOne({ reference: q.toUpperCase() }, { customer: 1 }).lean();
        if (r) users = await User.find({ _id: r.customer, role: 'customer' }).lean();
      } else {
        const rx = new RegExp(escapeRegex(q), 'i');
        const phone = q.replace(/[^\d+]/g, '');
        users = await User.find({
          role: 'customer',
          $or: [
            { fullName: rx },
            { email: rx },
            ...(phone.length >= 7 ? [{ phone: new RegExp(escapeRegex(phone)) }] : []),
          ],
        })
          .limit(8)
          .lean();
      }
      if (!users.length)
        return {
          ok: true,
          data: {
            found: 0,
            message: 'No customer matches. Ask the user to check the name, email or reference.',
          },
        };
      if (users.length > 1) {
        const counts = await Reservation.aggregate([
          { $match: { customer: { $in: users.map((u) => u._id) } } },
          { $group: { _id: '$customer', n: { $sum: 1 } } },
        ]);
        const byId = new Map(counts.map((c) => [String(c._id), c.n]));
        ctx.remember({ topic: 'customer lookup' });
        return {
          ok: true,
          data: {
            needsClarification: true,
            message:
              'Several customers match. Ask the user which one (e.g. by email or a rental reference); do not pick one.',
            matches: users.map((u) => ({
              name: dataText(u.fullName, 60),
              memberSince: pktDate(u.createdAt),
              rentals: byId.get(String(u._id)) ?? 0,
            })),
          },
        };
      }
      const u = users[0];
      const rentals = await Reservation.find(
        { customer: u._id },
        { reference: 1, status: 1, startAt: 1, endAt: 1, holdExpiresAt: 1, pricing: 1 },
      )
        .sort({ startAt: -1 })
        .lean();
      const ledger = await LedgerEntry.aggregate([
        { $match: { reservation: { $in: rentals.map((r) => r._id) } } },
        { $group: { _id: '$type', amount: { $sum: '$amount' } } },
      ]);
      const t = Object.fromEntries(ledger.map((x) => [x._id, x.amount]));
      const v = (k) => t[k] ?? 0;
      const charges = CHARGE.reduce((s, k) => s + v(k), 0) - v('adjustment_credit');
      const paid = v('rental_payment') + v('deposit_deduction') - v('refund');
      const byStatus = {};
      for (const r of rentals)
        byStatus[STATUS_LABELS[r.status]] = (byStatus[STATUS_LABELS[r.status]] ?? 0) + 1;
      ctx.remember({ topic: 'customer profile', filters: { customer: u.fullName } });
      ctx.blocks.add({
        type: 'metrics',
        title: u.fullName,
        items: [
          metric('rentals', 'Rental requests', rentals.length, 'count'),
          metric(
            'completed',
            'Completed rentals',
            rentals.filter((r) => r.status === 'completed').length,
            'count',
          ),
          metric('charges', 'Charges posted', charges, 'pkr'),
          metric('paid', 'Payments received', v('rental_payment'), 'pkr'),
          metric(
            'balance',
            charges - paid >= 0 ? 'Balance owed' : 'Credit due',
            Math.abs(charges - paid),
            'pkr',
          ),
          metric(
            'deposit',
            'Deposit held',
            v('deposit_collected') - v('deposit_deduction') - v('deposit_refund'),
            'pkr',
          ),
        ],
        contact: {
          email: u.email,
          phone: u.phone ?? null,
          memberSince: pktDate(u.createdAt),
          status: u.status,
        },
      });
      if (rentals.length) {
        ctx.blocks.add({
          type: 'table',
          title: `${u.fullName} — rentals`,
          columns: [
            { key: 'reference', label: 'Rental' },
            { key: 'status', label: 'Status' },
            { key: 'pickup', label: 'Pickup', format: 'date' },
            { key: 'rent', label: 'Agreed rent', format: 'pkr', align: 'end' },
          ],
          rows: rentals.slice(0, 10).map((r) => ({
            cells: {
              reference: r.reference,
              status: STATUS_LABELS[r.status],
              pickup: pkt(r.startAt),
              rent: r.pricing.rentalSubtotal,
            },
            link: reservationLink(r),
          })),
          truncated: rentals.length > 10 ? { shown: 10, total: rentals.length } : null,
        });
      }
      return {
        ok: true,
        data: {
          found: 1,
          name: dataText(u.fullName, 60),
          memberSince: pktDate(u.createdAt),
          accountStatus: u.status,
          contact: 'Email and phone are shown to staff in the card (not included here).',
          rentals: { total: rentals.length, byStatus },
          spending: {
            chargesPosted: charges,
            paymentsReceived: v('rental_payment'),
            paidFromDeposits: v('deposit_deduction'),
            refunds: v('refund'),
            balance: charges - paid,
          },
          depositHeld: v('deposit_collected') - v('deposit_deduction') - v('deposit_refund'),
          recentRentals: rentals.slice(0, 5).map((r) => ({
            reference: r.reference,
            status: STATUS_LABELS[r.status],
            pickup: pkt(r.startAt),
          })),
        },
      };
    },
  },
];
