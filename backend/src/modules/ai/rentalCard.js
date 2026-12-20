import { Equipment } from '../inventory/equipment.model.js';
import { customerExtensionRequest } from '../operations/extensionRequest.service.js';
import { handoverPurposeFor } from '../operations/handover.service.js';
import { customerTimeline } from '../operations/timeline.js';
import { documentSummary } from '../billing/documents.service.js';
import { op } from '../../utils/query.js';
import { durationLabel } from './proposals.js';

/**
 * Batch AI-1 — the rental management card Flo shows for ONE of the customer's own
 * rentals. Built only from the existing customer-scoped services (the same data as the
 * reservation page); the caller has already loaded the reservation for the session
 * customer. No QR secrets, no document contents: the card fetches those from the existing
 * customer endpoints when the customer asks (and the server enforces ownership there).
 */

const PKT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Karachi',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const pkt = (value) => (value ? `${PKT.format(new Date(value))} PKT` : null);
const text = (value, max = 120) => String(value ?? '').slice(0, max);

const REPEATABLE = new Set([
  'completed',
  'awaiting_inspection',
  'cancelled',
  'rejected',
  'expired',
]);

export function createRentalCardBuilder({ extensionRequests, documents, storage }) {
  return async function rentalCard(user, r, summary, now = new Date()) {
    const [timeline, requests, docs, equipment] = await Promise.all([
      customerTimeline(user, r.reference, now).catch(() => null),
      extensionRequests.listForCustomer(user, r.reference).catch(() => []),
      documents ? documents.forCustomer(user, r.reference).catch(() => []) : [],
      Equipment.find(
        { slug: op({ $in: r.items.map((i) => i.equipment.slug) }) },
        { slug: 1, images: 1 },
      ).lean(),
    ]);
    const images = new Map(
      equipment.map((e) => [e.slug, e.images?.[0]?.key ? storage?.urlFor(e.images[0].key) : null]),
    );
    const handover = handoverPurposeFor(r.status);
    const charges = summary.charges.total + summary.expectedBalance - summary.balance;
    const extension = requests.slice(0, 3).map((raw) => {
      const e = customerExtensionRequest(raw);
      return {
        id: e.id,
        status: e.status,
        newReturnTime: pkt(e.requestedEndAt),
        charge: e.quote.totalCharge,
        revisedCharge: e.revisedQuote?.totalCharge ?? null,
        reason: e.status === 'rejected' || e.status === 'expired' ? text(e.reason, 200) : '',
      };
    });
    return {
      reference: r.reference,
      status: r.status,
      pickupTime: pkt(r.startAt),
      returnTime: pkt(r.endAt),
      originalReturnTime:
        r.originalEndAt && +new Date(r.originalEndAt) !== +new Date(r.endAt)
          ? pkt(r.originalEndAt)
          : null,
      holdExpiresTime: r.status === 'pending_confirmation' ? pkt(r.holdExpiresAt) : null,
      // Where the advance payment stands (prepaid bookings), same stage as the booking page.
      paymentStage: r.payment?.stage ?? null,
      duration: durationLabel(r.pricing.billableHours ?? 0),
      items: r.items.map((i) => ({
        equipment: i.equipment.slug,
        name: text(i.equipment.name, 80),
        quantity: i.quantity,
        image: images.get(i.equipment.slug) ?? null,
        package: i.package?.name ? text(i.package.name, 80) : null,
      })),
      money: {
        rentalCharge: r.pricing.rentalSubtotal,
        refundableDeposit: r.pricing.depositTotal,
        totalPayable: r.pricing.totalPayable,
        charges,
        paid: summary.paid,
        balance: summary.expectedBalance,
        // 'none': nothing charged or paid yet (e.g. a request the shop has not approved).
        paymentStatus:
          !charges && !summary.paid
            ? 'none'
            : summary.expectedBalance > 0
              ? 'balance_due'
              : summary.expectedBalance < 0
                ? 'credit'
                : 'settled',
        deposit: summary.deposit ?? null,
      },
      timeline: timeline
        ? {
            events: timeline.events.slice(-8).map((e) => ({
              title: text(e.title, 80),
              time: pkt(e.at),
            })),
            upcoming: timeline.upcoming.slice(0, 3).map((e) => ({
              title: text(e.title, 80),
              time: pkt(e.at),
            })),
          }
        : null,
      extensionRequests: extension,
      documents: docs.slice(0, 8).map((d) => {
        const s = documentSummary(d);
        return {
          number: s.number,
          type: s.type,
          title: text(s.title, 80),
          issuedAt: pkt(s.issuedAt),
          total: s.total,
        };
      }),
      handover: handover ?? null,
      reason: ['rejected', 'cancelled'].includes(r.status) ? text(r.statusReason, 200) : '',
      permitted: {
        cancel: Boolean(r.canCancel),
        requestExtension:
          Boolean(r.canExtend) &&
          !extension.some((e) => ['pending', 'awaiting_customer'].includes(e.status)),
        acceptRevisedExtension: extension.some((e) => e.status === 'awaiting_customer'),
        repeat: REPEATABLE.has(r.status),
      },
    };
  };
}
