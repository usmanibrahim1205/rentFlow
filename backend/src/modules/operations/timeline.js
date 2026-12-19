import { ApiError } from '../../utils/ApiError.js';
import { FinancialDocument } from '../billing/document.model.js';
import { Reservation } from '../reservations/reservation.model.js';
import { ledgerFor, toId } from './common.js';
import { ExtensionRequest } from './extensionRequest.model.js';
import { HandoverCredential } from './handover.model.js';
import { Inspection } from './inspection.model.js';
import { effectiveStatus } from './lifecycle.js';

/**
 * Batch B rental timeline: a read-only projection over the records that
 * already are the source of truth — status history, checkout and per-unit
 * return records, extensions and extension requests, the append-only ledger,
 * handover credentials, issued documents, inspections and completion.
 *
 * - No second event store: nothing here can drift from the rental itself, and
 *   because every item's id derives from its source record, retries can never
 *   duplicate an item.
 * - Nothing is reconstructed: a legacy rental shows exactly what was recorded
 *   (`historyIncomplete` tells the reader that earlier steps were not recorded).
 * - Order: time, then a fixed per-source rank, then the item id (deterministic).
 * - `upcoming` lists scheduled / expected steps separately; they are never
 *   presented as recorded events.
 * - The customer projection has no staff identities, unit ids, asset codes,
 *   internal notes, inspection details or vendor-only reasons.
 */

const STATUS_ITEMS = {
  pending_confirmation: { kind: 'request_submitted', title: 'Rental request submitted' },
  confirmed: { kind: 'approved', title: 'Approved by the rental team' },
  rejected: { kind: 'rejected', title: 'Request not accepted' },
  cancelled: { kind: 'cancelled', title: 'Rental cancelled' },
  expired: { kind: 'expired', title: 'Request expired before approval' },
  preparing: { kind: 'preparation_started', title: 'Preparation started' },
  ready_for_pickup: { kind: 'ready_for_pickup', title: 'Ready for pickup' },
  overdue: { kind: 'overdue', title: 'Return overdue' },
  completed: { kind: 'completed', title: 'Rental completed' },
};
// Reasons that are written for the customer (rejection, cancellation, expiry).
const CUSTOMER_REASON = new Set(['rejected', 'cancelled', 'expired']);

const LEDGER_ITEMS = {
  rental_payment: { kind: 'payment_recorded', title: 'Payment recorded' },
  deposit_collected: { kind: 'deposit_received', title: 'Security deposit received' },
  deposit_deduction: { kind: 'deposit_applied', title: 'Deposit applied to charges' },
  deposit_refund: { kind: 'deposit_refunded', title: 'Security deposit refunded' },
  refund: { kind: 'refund_recorded', title: 'Refund recorded' },
  late_fee: { kind: 'charge_added', title: 'Late fee' },
  damage_charge: { kind: 'charge_added', title: 'Damage charge' },
  missing_accessory_charge: { kind: 'charge_added', title: 'Missing accessory charge' },
  adjustment_charge: { kind: 'charge_added', title: 'Adjustment charge' },
  adjustment_credit: { kind: 'credit_added', title: 'Adjustment credit' },
};
const METHOD = {
  cash: 'cash',
  bank_transfer: 'bank transfer',
  card_terminal: 'card terminal',
  mobile_wallet: 'mobile wallet',
  nayapay: 'NayaPay',
  other: 'other method',
};
const DOCUMENT_TITLES = {
  invoice: 'Invoice issued',
  extension_invoice: 'Supplementary invoice issued',
  billing_adjustment: 'Billing adjustment issued',
  receipt: 'Receipt issued',
  deposit_refund_receipt: 'Deposit refund receipt issued',
};
const REQUEST_ITEMS = {
  awaiting_customer: {
    kind: 'extension_terms_changed',
    title: 'Extension approved with new terms',
  },
  rejected: { kind: 'extension_rejected', title: 'Extension request rejected' },
  withdrawn: { kind: 'extension_withdrawn', title: 'Extension request withdrawn' },
  expired: { kind: 'extension_expired', title: 'Extension request closed' },
};
// Tie-break for items recorded at the same instant: the order things happen in.
const RANK = {
  status: 1,
  request: 2,
  extension: 3,
  checkout: 4,
  return: 5,
  inspection: 6,
  ledger: 7,
  document: 8,
  completion: 9,
};

const rs = (n) => `Rs ${new Intl.NumberFormat('en-PK').format(n)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sid = (v) => (v ? String(v._id ?? v) : null);

export async function loadTimelineSources(doc) {
  const [entries, requests, credentials, documents, inspections] = await Promise.all([
    ledgerFor(doc._id),
    ExtensionRequest.find({ reservation: doc._id }).sort({ createdAt: 1 }).lean(),
    HandoverCredential.find(
      { reservation: doc._id, status: 'used' },
      { secretHash: 0, codeHash: 0 },
    )
      .sort({ usedAt: 1 })
      .lean(),
    FinancialDocument.find({ reservation: doc._id }, { snapshot: 0 }).sort({ issuedAt: 1 }).lean(),
    Inspection.find({ reservation: doc._id }, { result: 1, createdAt: 1, unit: 1, inspector: 1 })
      .sort({ createdAt: 1 })
      .lean(),
  ]);
  return { entries, requests, credentials, documents, inspections };
}

/** Builds the timeline for `audience` ('customer' | 'vendor'). Pure: no database access. */
export function buildTimeline(doc, sources, { audience, now = new Date() }) {
  const vendor = audience === 'vendor';
  const items = [];
  const add = (source, item) => {
    if (!item.at) return;
    const entry = {
      id: `${source}:${item.key}`,
      kind: item.kind,
      at: new Date(item.at),
      title: item.title,
      detail: item.detail ?? '',
      rank: RANK[source],
    };
    if (vendor) {
      entry.actor = item.actorType ? { type: item.actorType, id: sid(item.actor) } : null;
      if (item.internal) entry.internal = item.internal;
    }
    items.push(entry);
  };

  const totalUnits =
    (doc.allocations?.length ?? 0) || doc.items.reduce((n, i) => n + i.quantity, 0);
  const credentialFor = (purpose, at) =>
    sources.credentials.find(
      (c) => c.purpose === purpose && Math.abs(new Date(c.usedAt) - new Date(at)) < 60_000,
    );

  // ---- status history ------------------------------------------------------------
  (doc.statusHistory ?? []).forEach((h, index) => {
    const meta = STATUS_ITEMS[h.to];
    if (!meta) return; // active / partially_returned / awaiting_inspection: covered below
    if (h.to === 'pending_confirmation' && h.from) return;
    // A unit replacement re-opens preparation; customers only see the outcome.
    if (h.to === 'preparing' && h.from === 'ready_for_pickup' && !vendor) return;
    const showReason = vendor || CUSTOMER_REASON.has(h.to);
    add('status', {
      key: index,
      kind:
        h.to === 'preparing' && h.from === 'ready_for_pickup' ? 'preparation_restarted' : meta.kind,
      title:
        h.to === 'preparing' && h.from === 'ready_for_pickup'
          ? 'Preparation restarted (unit replaced)'
          : h.to === 'completed' && doc.completion?.financialStatus === 'outstanding'
            ? 'Rental completed with a balance outstanding'
            : (paymentTitle(doc, h) ?? meta.title),
      at: h.at,
      detail: showReason ? (h.reason ?? '') : '',
      actorType: h.actorType,
      actor: h.actor,
    });
  });

  // ---- pickup ----------------------------------------------------------------------
  if (doc.checkout?.at) {
    const credential = credentialFor('pickup', doc.checkout.at);
    add('checkout', {
      key: 'pickup',
      kind: 'picked_up',
      title: 'Equipment collected',
      at: doc.checkout.at,
      detail: [
        plural(totalUnits, 'item'),
        credential
          ? `verified with ${credential.usedWith === 'qr' ? 'QR code' : 'handover code'}`
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
      actorType: 'vendor',
      actor: doc.checkout.by,
      internal: vendor ? { notes: doc.checkout.notes ?? '' } : undefined,
    });
  }

  // ---- returns (one item per return operation) ------------------------------------------
  const returns = new Map();
  for (const a of doc.allocations ?? []) {
    if (!a.returnedAt) continue;
    const key = a.returnKey ?? new Date(a.returnedAt).toISOString();
    if (!returns.has(key)) returns.set(key, { at: a.returnedAt, by: a.returnedBy, units: [] });
    returns.get(key).units.push(a);
  }
  let returnedSoFar = 0;
  [...returns.entries()]
    .sort((a, b) => new Date(a[1].at) - new Date(b[1].at))
    .forEach(([key, group], index) => {
      returnedSoFar += group.units.length;
      const all = returnedSoFar === totalUnits;
      const credential = credentialFor('return', group.at);
      add('return', {
        key: index,
        kind: all ? 'returned' : 'partially_returned',
        title: all ? 'Equipment returned' : 'Part of the equipment returned',
        at: group.at,
        detail: [
          `${returnedSoFar} of ${plural(totalUnits, 'item')} back`,
          credential
            ? `verified with ${credential.usedWith === 'qr' ? 'QR code' : 'handover code'}`
            : '',
        ]
          .filter(Boolean)
          .join(' · '),
        actorType: 'vendor',
        actor: group.by,
        internal: vendor
          ? {
              returnKey: key,
              units: group.units.map((u) => ({ unit: sid(u.unit), assetCode: u.assetCode })),
            }
          : undefined,
      });
    });

  // ---- inspections (vendor only: internal records) ----------------------------------------
  if (vendor) {
    sources.inspections.forEach((i) =>
      add('inspection', {
        key: sid(i._id),
        kind: 'inspected',
        title: i.result === 'fail' ? 'Inspection failed' : 'Inspection passed',
        at: i.createdAt,
        actorType: 'vendor',
        actor: i.inspector,
        internal: { unit: sid(i.unit) },
      }),
    );
  }

  // ---- extension requests and extensions ------------------------------------------------------
  for (const r of sources.requests) {
    add('request', {
      key: `${sid(r._id)}:requested`,
      kind: 'extension_requested',
      title: 'Extension requested',
      at: r.createdAt,
      detail: `New return time requested; additional ${rs(r.quote.totalDue)}`,
      actorType: 'customer',
      actor: r.customer,
    });
    (r.history ?? []).forEach((h, index) => {
      const meta = REQUEST_ITEMS[h.status];
      if (!meta) return;
      add('request', {
        key: `${sid(r._id)}:${index}`,
        kind: meta.kind,
        title: meta.title,
        at: h.at,
        detail:
          h.status === 'awaiting_customer'
            ? `New total ${rs(r.revisedQuote?.totalDue ?? 0)}; waiting for your acceptance`
            : h.status === 'rejected' || h.status === 'expired'
              ? (h.note ?? '')
              : '',
        actorType: h.actorType,
        actor: h.actor,
      });
    });
  }
  (doc.extensions ?? []).forEach((e, index) => {
    add('extension', {
      key: sid(e._id) ?? index,
      kind: 'extension_approved',
      title: e.request ? 'Extension approved' : 'Rental extended by the rental team',
      at: e.at,
      detail: `Return moved to the new time; additional ${rs(e.totalCharge)}${
        e.lateFeesPosted > 0 ? ` plus ${rs(e.lateFeesPosted)} late fees` : ''
      }`,
      actorType: e.actorType,
      actor: e.actor,
      internal: vendor ? { fromEndAt: e.fromEndAt, toEndAt: e.toEndAt } : undefined,
    });
  });

  // ---- money ---------------------------------------------------------------------------------
  for (const e of sources.entries) {
    const meta = LEDGER_ITEMS[e.type];
    if (!meta) continue; // rental and extension charges are part of pickup / extension items
    add('ledger', {
      key: sid(e._id),
      kind: meta.kind,
      title: meta.title,
      at: e.createdAt,
      detail: [rs(e.amount), e.method ? `by ${METHOD[e.method] ?? e.method}` : '', e.reason]
        .filter(Boolean)
        .join(' · '),
      actorType: e.actorType,
      actor: e.actor,
      internal: vendor ? { reference: e.reference ?? '' } : undefined,
    });
  }
  for (const d of sources.documents) {
    add('document', {
      key: d.number,
      kind: 'document_issued',
      title: DOCUMENT_TITLES[d.type] ?? 'Document issued',
      at: d.issuedAt,
      detail: d.number,
      actorType: 'system',
    });
  }

  items.sort((a, b) => a.at - b.at || a.rank - b.rank || (a.id < b.id ? -1 : 1));
  const status = effectiveStatus(doc, now);
  return {
    reference: doc.reference,
    status,
    historyIncomplete: !(doc.statusHistory ?? []).some(
      (h) => h.to === 'pending_confirmation' && !h.from,
    ),
    events: items.map(({ rank: _rank, ...item }) => ({ ...item, recorded: true })),
    upcoming: upcoming(doc, status, sources),
  };
}

/** Prepaid bookings are confirmed by their payment, not approved (Phase 6 wording). */
function paymentTitle(doc, h) {
  const payment = doc.payment;
  if (!payment || payment.mode !== 'prepaid') return null;
  if (h.to === 'confirmed') {
    if (payment.confirmedVia === 'zero_deposit') return 'Confirmed (no advance payment needed)';
    return h.actorType === 'vendor'
      ? 'Confirmed: advance payment verified by the rental team'
      : 'Confirmed: advance payment verified';
  }
  if (h.to === 'expired') return 'Hold ended before the advance payment was verified';
  return null;
}

const PAYMENT_WAIT = {
  awaiting_payment: ['awaiting_payment', 'Waiting for the advance payment'],
  verifying: ['payment_verifying', 'Advance payment being verified'],
  needs_review: ['payment_review', 'Advance payment being checked by the rental team'],
};

/** Scheduled or expected next steps (never recorded events). */
function upcoming(doc, status, sources) {
  const next = [];
  const open = sources.requests.find((r) => ['pending', 'awaiting_customer'].includes(r.status));
  if (status === 'pending_confirmation' && doc.payment?.mode === 'prepaid') {
    const [kind, title] = PAYMENT_WAIT[doc.payment.status] ?? PAYMENT_WAIT.awaiting_payment;
    next.push({
      kind,
      title,
      at: doc.holdExpiresAt ?? null,
      detail: doc.holdExpiresAt ? 'The equipment is held until this time' : '',
    });
  } else if (status === 'pending_confirmation') {
    next.push({
      kind: 'awaiting_approval',
      title: 'Waiting for the rental team’s decision',
      at: doc.holdExpiresAt ?? null,
      detail: doc.holdExpiresAt ? 'The equipment is held until this time' : '',
    });
  }
  if (['pending_confirmation', 'confirmed', 'preparing', 'ready_for_pickup'].includes(status)) {
    next.push({ kind: 'pickup_scheduled', title: 'Pickup', at: doc.startAt, detail: '' });
  }
  if (open) {
    next.push({
      kind: open.status === 'pending' ? 'extension_decision' : 'extension_acceptance',
      title:
        open.status === 'pending'
          ? 'Extension request awaiting a decision'
          : 'Revised extension terms awaiting the customer',
      at: null,
      detail: '',
    });
  }
  if (
    [
      'pending_confirmation',
      'confirmed',
      'preparing',
      'ready_for_pickup',
      'active',
      'partially_returned',
      'overdue',
    ].includes(status)
  ) {
    next.push({
      kind: status === 'overdue' ? 'return_overdue' : 'return_due',
      title: status === 'overdue' ? 'Return overdue — please return the equipment' : 'Return due',
      at: doc.endAt,
      detail: '',
    });
  }
  if (['active', 'partially_returned', 'overdue', 'awaiting_inspection'].includes(status)) {
    next.push({
      kind: 'settlement',
      title: 'Inspection, deposit settlement and completion',
      at: null,
      detail: 'After everything is returned',
    });
  }
  return next.map((item) => ({ ...item, scheduled: true, recorded: false }));
}

export async function customerTimeline(user, reference, now = new Date()) {
  const doc = await Reservation.findOne({ customer: user._id, reference }).lean();
  if (!doc) throw ApiError.notFound('Reservation not found');
  return buildTimeline(doc, await loadTimelineSources(doc), { audience: 'customer', now });
}

export async function vendorTimeline(id, now = new Date()) {
  const doc = await Reservation.findById(toId(id)).lean();
  if (!doc) throw ApiError.notFound('Reservation not found');
  return buildTimeline(doc, await loadTimelineSources(doc), { audience: 'vendor', now });
}
