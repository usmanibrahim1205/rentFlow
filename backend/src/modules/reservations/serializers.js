/**
 * Explicit response shapes for reservations. Customer-facing shapes never
 * include unit ids, asset codes, vendor notes, actor ids or other customers'
 * data; vendor shapes add those.
 */

const id = (value) => (value ? String(value._id ?? value) : null);

function effective(doc, now) {
  return doc.status === 'pending_confirmation' && doc.holdExpiresAt && doc.holdExpiresAt <= now
    ? 'expired'
    : doc.status;
}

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
    available: quote.available,
    quoteVersion: quote.quoteVersion,
  };
}

// ---- customer ------------------------------------------------------------------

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
    customerNotes: doc.customerNotes,
    statusReason: doc.statusReason,
    statusHistory: doc.statusHistory.map((entry) => ({
      from: entry.from,
      to: entry.to,
      at: entry.at,
      by: entry.actorType,
      reason: entry.reason,
    })),
    canCancel: (status === 'pending_confirmation' || status === 'confirmed') && doc.startAt > now,
    createdAt: doc.createdAt,
  };
}

// ---- vendor ----------------------------------------------------------------------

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
    allowedActions: {
      confirm: status === 'pending_confirmation',
      reject: status === 'pending_confirmation',
      cancel: (status === 'pending_confirmation' || status === 'confirmed') && doc.endAt > now,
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
