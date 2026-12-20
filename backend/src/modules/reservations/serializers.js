import { effectiveStatus } from '../operations/lifecycle.js';
import { approvalAllowed, paymentStage } from './paymentStage.js';

/**
 * Explicit response shapes for reservations. Customer-facing shapes never
 * include unit ids, asset codes, vendor notes, actor ids or other customers'
 * data; vendor shapes add those.
 */

const id = (value) => (value ? String(value._id ?? value) : null);

const effective = (doc, now) => effectiveStatus(doc, now);
const PRE_CHECKOUT = new Set([
  'pending_confirmation',
  'confirmed',
  'preparing',
  'ready_for_pickup',
]);

function linePricing(pricing) {
  return {
    dailyRate: pricing.dailyRate,
    hourlyRate: pricing.hourlyRate ?? null,
    securityDeposit: pricing.securityDeposit,
    billableHours: pricing.billableHours,
    days: pricing.days,
    hours: pricing.hours,
    unitCharge: pricing.unitCharge,
    rentalCharge: pricing.rentalCharge,
    deposit: pricing.deposit,
  };
}

function totals(pricing) {
  return {
    currency: 'PKR',
    billableHours: pricing.billableHours,
    rentalSubtotal: pricing.rentalSubtotal,
    depositTotal: pricing.depositTotal,
    totalPayable: pricing.totalPayable,
  };
}

const packageSummary = (pkg) =>
  pkg ? { name: pkg.name, slug: pkg.slug, quantity: pkg.quantity } : null;

// ---- Phase 5 lifecycle views ---------------------------------------------------

export const evidenceUrl = (key) => `/api/v1/vendor/evidence/${key}`;

/**
 * Allocation records; Phase 4 reservations (never touched by a lifecycle
 * operation yet) get a read-only view derived from their items.
 */
function allocationViews(doc) {
  if (doc.allocations?.length) return doc.allocations;
  return doc.items.flatMap((item, itemIndex) =>
    item.units.map((unit, index) => ({
      _id: null,
      unit,
      equipment: item.equipment,
      itemIndex,
      assetCode: item.unitAssetCodes?.[index] ?? '',
      state: 'allocated',
      evidence: [],
    })),
  );
}

const condition = (c) =>
  c
    ? { grade: c.grade ?? null, notes: c.notes ?? '', accessories: [...(c.accessories ?? [])] }
    : null;

function vendorAllocation(a) {
  return {
    id: id(a._id),
    unit: { id: id(a.unit), assetCode: a.assetCode },
    equipment: id(a.equipment),
    itemIndex: a.itemIndex,
    state: a.state,
    preparedAt: a.preparedAt ?? null,
    preparationNotes: a.preparationNotes ?? '',
    accessoriesVerified: [...(a.accessoriesVerified ?? [])],
    checkedOutAt: a.checkedOutAt ?? null,
    outgoingCondition: condition(a.outgoingCondition),
    returnedAt: a.returnedAt ?? null,
    returnedAccessories: [...(a.returnedAccessories ?? [])],
    missingAccessories: [...(a.missingAccessories ?? [])],
    customerReportedIssues: a.customerReportedIssues ?? '',
    returnNotes: a.returnNotes ?? '',
    overdueSince: a.overdueSince ?? null,
    lateFee: a.lateFee?.finalizedAt
      ? {
          overdueMinutes: a.lateFee.overdueMinutes,
          billableHours: a.lateFee.billableHours,
          amount: a.lateFee.amount,
          finalizedAt: a.lateFee.finalizedAt,
        }
      : null,
    inspection: a.inspection ? { id: id(a.inspection), result: a.inspectionResult } : null,
    // Phase 1: staff-declared loss / theft / non-return (never a return).
    loss: a.loss?.declaredAt
      ? {
          kind: a.loss.kind,
          declaredAt: a.loss.declaredAt,
          declaredBy: id(a.loss.declaredBy),
          summary: a.loss.summary,
          contactAttempts: a.loss.contactAttempts ?? '',
          policeReportReference: a.loss.policeReportReference ?? '',
          customerStatement: a.loss.customerStatement ?? '',
          lateFeeCharged: a.loss.lateFeeCharged ?? 0,
          chargeAmount: a.loss.chargeAmount ?? 0,
          chargeReason: a.loss.chargeReason ?? '',
          recoveredAt: a.loss.recoveredAt ?? null,
          recoveryNote: a.loss.recoveryNote ?? '',
        }
      : null,
    evidence: (a.evidence ?? []).map((e) => ({
      key: e.key,
      stage: e.stage,
      url: evidenceUrl(e.key),
      at: e.at,
    })),
  };
}

function vendorActions(doc, status, now) {
  const allocations = allocationViews(doc);
  const out = ['active', 'overdue', 'partially_returned'].includes(status);
  return {
    // Approval is only for bookings the shop confirms itself (never prepaid ones).
    confirm: approvalAllowed(doc, status),
    reject: approvalAllowed(doc, status),
    // Small-deposit manual path: approval must record the advance received.
    confirmNeedsAdvance:
      approvalAllowed(doc, status) &&
      doc.payment?.mode === 'manual' &&
      (doc.payment.advanceRequired ?? 0) > 0,
    cancel: PRE_CHECKOUT.has(status) && doc.endAt > now,
    startPreparation: status === 'confirmed' && doc.endAt > now,
    prepare: status === 'preparing',
    markReady: status === 'preparing' && allocations.every((a) => a.state === 'prepared'),
    checkout: status === 'ready_for_pickup' && doc.endAt > now,
    recordReturn: out,
    extend: out,
    inspect: allocations.some((a) => a.state === 'returned'),
    // Phase 1: a unit still out can be declared lost / stolen / not returned (staff only).
    declareLoss: out && allocations.some((a) => a.state === 'checked_out'),
    reassign: ['confirmed', 'preparing', 'ready_for_pickup'].includes(status) && doc.endAt > now,
    complete:
      status === 'awaiting_inspection' &&
      allocations.every((a) => ['inspected', 'lost'].includes(a.state)),
    // Completed rentals stay payable (outstanding balance, refunds, credits).
    recordPayment: !['pending_confirmation', 'rejected', 'expired'].includes(status),
  };
}

/** Per-line counts of units handed over / returned — no unit identities. */
function customerLifecycle(doc) {
  const allocations = doc.allocations ?? [];
  return {
    checkedOutAt: doc.checkout?.at ?? null,
    lines: doc.items.map((item, itemIndex) => {
      const mine = allocations.filter((a) => a.itemIndex === itemIndex);
      return {
        equipment: { name: item.equipmentName, slug: item.equipmentSlug },
        quantity: item.quantity,
        withCustomer: mine.filter((a) => a.state === 'checked_out').length,
        returned: mine.filter((a) => ['returned', 'inspected'].includes(a.state)).length,
        lost: mine.filter((a) => a.state === 'lost').length,
        lastReturnedAt:
          mine
            .map((a) => a.returnedAt)
            .filter(Boolean)
            .sort((a, b) => b - a)[0] ?? null,
      };
    }),
  };
}

// ---- quotation (public) ------------------------------------------------------

export function publicQuote(quote) {
  const availabilityBySlug = new Map(
    quote.availability.map((entry) => [entry.equipment.slug, entry]),
  );
  return {
    startAt: quote.startAt,
    endAt: quote.endAt,
    billableHours: quote.billableHours,
    lines: quote.lines.map((line) => ({
      equipment: {
        slug: line.equipment.slug,
        name: line.equipment.name,
        brand: line.equipment.brand,
        model: line.equipment.model,
      },
      package: packageSummary(line.package),
      quantity: line.quantity,
      pricing: linePricing(line.pricing),
      available: availabilityBySlug.get(line.equipment.slug)?.available ?? false,
    })),
    availability: quote.availability.map((entry) => ({
      equipment: { slug: entry.equipment.slug, name: entry.equipment.name },
      requestedQuantity: entry.requestedQuantity,
      availableQuantity: entry.availableQuantity,
      available: entry.available,
    })),
    pricing: totals(quote.pricing),
    payment: quote.payment ?? { mode: 'manual' },
    available: quote.available,
    quoteVersion: quote.quoteVersion,
  };
}

// ---- customer ------------------------------------------------------------------

/** Booking-level payment facts for the customer (null = shop-confirmed booking). */
/**
 * Where the customer's advance payment stands, in one word every customer surface uses
 * (booking page, account list, checkout, Flo): awaiting_payment · verifying · in_review ·
 * shop_verifies (small deposit, the shop checks the money) · paid · not_needed · recorded.
 * Null for legacy bookings without payment terms and for closed holds.
 */
export function customerPaymentStage(payment, status) {
  if (!payment) return null;
  if (status === 'pending_confirmation') {
    if (payment.mode === 'manual') return 'shop_verifies';
    if (payment.status === 'verifying') return 'verifying';
    if (payment.status === 'needs_review') return 'in_review';
    return 'awaiting_payment';
  }
  if (payment.confirmedVia === 'zero_deposit') return 'not_needed';
  if (payment.confirmedVia === 'payment') return 'paid';
  if (payment.confirmedVia === 'vendor') return 'recorded';
  return null;
}

function customerPaymentMeta(payment, status) {
  if (!payment) return null;
  return {
    mode: payment.mode,
    stage: customerPaymentStage(payment, status),
    depositRequired: payment.depositRequired,
    advanceRequired: payment.advanceRequired,
    confirmedVia: payment.confirmedVia ?? null,
  };
}

export function customerReservation(doc, now = new Date()) {
  const status = effective(doc, now);
  return {
    reference: doc.reference,
    status,
    startAt: doc.startAt,
    endAt: doc.endAt,
    holdExpiresAt: status === 'pending_confirmation' ? doc.holdExpiresAt : null,
    items: doc.items.map((item) => ({
      equipment: {
        name: item.equipmentName,
        slug: item.equipmentSlug,
        brand: item.brand,
        model: item.model,
      },
      quantity: item.quantity,
      package: packageSummary(item.package),
      pricing: linePricing(item.pricing),
    })),
    packages: doc.packages.map(packageSummary),
    pricing: totals(doc.pricing),
    payment: customerPaymentMeta(doc.payment, status),
    customerNotes: doc.customerNotes,
    statusReason: doc.statusReason,
    statusHistory: doc.statusHistory.map((entry) => ({
      from: entry.from,
      to: entry.to,
      at: entry.at,
      by: entry.actorType,
      reason: entry.reason,
    })),
    canCancel: PRE_CHECKOUT.has(status) && doc.startAt > now,
    // Phase 5 lifecycle (no unit ids, asset codes, internal notes or staff ids).
    originalEndAt: doc.originalEndAt ?? doc.endAt,
    lifecycle: customerLifecycle(doc),
    extensions: (doc.extensions ?? []).map((e) => ({
      fromEndAt: e.fromEndAt,
      toEndAt: e.toEndAt,
      charge: e.totalCharge,
      by: e.actorType,
      at: e.at,
    })),
    canExtend: ['active', 'partially_returned'].includes(status),
    completion: doc.completion?.at
      ? {
          at: doc.completion.at,
          financialStatus: doc.completion.financialStatus,
          settledAt: doc.completion.settledAt ?? null,
        }
      : null,
    // Phase 2/4: what can be paid online now, and the digital pickup acknowledgement.
    canPayOnline: [
      'confirmed',
      'preparing',
      'ready_for_pickup',
      'active',
      'overdue',
      'partially_returned',
      'awaiting_inspection',
      'completed',
    ].includes(status),
    canAcknowledgeHandover: status === 'ready_for_pickup',
    createdAt: doc.createdAt,
  };
}

// ---- vendor ----------------------------------------------------------------------

/** Payment terms and stage for the vendor (null stage = legacy, shop-approved booking). */
function vendorPaymentMeta(doc, status) {
  const payment = doc.payment;
  return {
    stage: paymentStage(doc, status),
    mode: payment?.mode ?? null,
    status: payment?.status ?? null,
    depositRequired: payment?.depositRequired ?? null,
    advanceRequired: payment?.advanceRequired ?? null,
    confirmedVia: payment?.confirmedVia ?? null,
    confirmedAt: payment?.confirmedAt ?? null,
    graceGrantedAt: payment?.graceGrantedAt ?? null,
    replacementOf: id(payment?.replacementOf),
  };
}

export function vendorReservation(doc, now = new Date()) {
  const status = effective(doc, now);
  return {
    id: id(doc._id),
    reference: doc.reference,
    status,
    storedStatus: doc.status,
    customer: {
      id: id(doc.customer),
      fullName: doc.customerSnapshot.fullName,
      email: doc.customerSnapshot.email,
    },
    startAt: doc.startAt,
    endAt: doc.endAt,
    holdExpiresAt: doc.holdExpiresAt,
    items: doc.items.map((item) => ({
      equipment: {
        id: id(item.equipment),
        name: item.equipmentName,
        slug: item.equipmentSlug,
        brand: item.brand,
        model: item.model,
      },
      quantity: item.quantity,
      package: packageSummary(item.package),
      units: item.units.map((unit, index) => ({
        id: id(unit),
        assetCode: item.unitAssetCodes[index] ?? null,
      })),
      pricing: linePricing(item.pricing),
    })),
    packages: doc.packages.map(packageSummary),
    pricing: totals(doc.pricing),
    payment: vendorPaymentMeta(doc, status),
    customerNotes: doc.customerNotes,
    vendorNotes: doc.vendorNotes,
    statusReason: doc.statusReason,
    statusHistory: doc.statusHistory.map((entry) => ({
      from: entry.from,
      to: entry.to,
      at: entry.at,
      actorType: entry.actorType,
      actor: id(entry.actor),
      reason: entry.reason,
    })),
    allowedActions: vendorActions(doc, status, now),
    originalEndAt: doc.originalEndAt ?? doc.endAt,
    bufferMinutes: doc.bufferMinutes ?? 0,
    policy: doc.policy
      ? {
          version: doc.policy.version,
          turnaroundMinutes: doc.policy.turnaroundMinutes,
          lateFee: {
            graceMinutes: doc.policy.lateFee.graceMinutes,
            hourlyFeePerUnit: doc.policy.lateFee.hourlyFeePerUnit,
          },
          snapshotAt: doc.policy.snapshotAt,
        }
      : null,
    preparation: {
      startedAt: doc.preparation?.startedAt ?? null,
      readyAt: doc.preparation?.readyAt ?? null,
    },
    checkout: doc.checkout?.at
      ? {
          at: doc.checkout.at,
          by: id(doc.checkout.by),
          customerAcknowledged: doc.checkout.customerAcknowledged,
          acknowledgement: doc.checkout.acknowledgement?.method
            ? {
                method: doc.checkout.acknowledgement.method,
                version: doc.checkout.acknowledgement.version ?? null,
              }
            : null,
          exception: doc.checkout.exception ?? null,
          notes: doc.checkout.notes,
        }
      : null,
    allocations: allocationViews(doc).map(vendorAllocation),
    extensions: (doc.extensions ?? []).map((e) => ({
      id: id(e._id),
      fromEndAt: e.fromEndAt,
      toEndAt: e.toEndAt,
      lines: e.lines.map((l) => ({
        itemIndex: l.itemIndex,
        quantity: l.quantity,
        unitCharge: l.unitCharge,
        charge: l.charge,
      })),
      totalCharge: e.totalCharge,
      lateFeesPosted: e.lateFeesPosted ?? 0,
      rentFrom: e.rentFrom ?? e.fromEndAt,
      actorType: e.actorType,
      actor: id(e.actor),
      at: e.at,
    })),
    attention: (doc.attention ?? []).map((flag) => ({
      id: id(flag._id),
      type: flag.type,
      unit: id(flag.unit),
      maintenance: id(flag.maintenance),
      sourceReservation: id(flag.sourceReservation),
      message: flag.message,
      detectedAt: flag.detectedAt,
      resolvedAt: flag.resolvedAt,
      resolution: flag.resolution,
    })),
    allocationHistory: (doc.allocationHistory ?? []).map((h) => ({
      fromUnit: id(h.fromUnit),
      fromAssetCode: h.fromAssetCode,
      toUnit: id(h.toUnit),
      toAssetCode: h.toAssetCode,
      reason: h.reason,
      by: id(h.by),
      at: h.at,
    })),
    completion: doc.completion?.at
      ? {
          at: doc.completion.at,
          by: id(doc.completion.by),
          financialStatus: doc.completion.financialStatus,
          note: doc.completion.note,
          settledAt: doc.completion.settledAt ?? null,
          actorType: doc.completion.actorType ?? (doc.completion.by ? 'vendor' : null),
        }
      : null,
    acknowledgements: (doc.acknowledgements ?? []).map((a) => ({
      stage: a.stage,
      version: a.version,
      termsVersion: a.termsVersion,
      at: a.at,
      channel: a.channel,
      usedAt: a.usedAt,
    })),
    automation: {
      preparationStartedBy: doc.automation?.preparationStartedBy ?? null,
      readyBy: doc.automation?.readyBy ?? null,
      noShowCancelledAt: doc.automation?.noShowCancelledAt ?? null,
    },
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** Compact reference used in 409 responses that block inventory changes. */
export function affectedReservation(doc, now = new Date()) {
  return {
    id: id(doc._id),
    reference: doc.reference,
    status: effective(doc, now),
    startAt: doc.startAt,
    endAt: doc.endAt,
  };
}
