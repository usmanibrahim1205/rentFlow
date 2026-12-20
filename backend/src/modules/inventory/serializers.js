/**
 * Explicit response shapes. Public (catalogue) serializers are allowlists:
 * a field reaches customers only if it is named here, so adding an internal
 * field to a model can never leak it by accident.
 */

import { UNIT_STATUS_TRANSITIONS } from './unit.model.js';

const id = (value) => value?.toString();

function images(doc, storage) {
  return (doc.images ?? []).map((image, index) => ({
    id: id(image._id),
    url: storage.urlFor(image.key),
    isPrimary: index === 0,
  }));
}

function pricing(doc) {
  return {
    currency: 'PKR',
    dailyRate: doc.pricing.dailyRate,
    hourlyRate: doc.pricing.hourlyRate ?? null,
    securityDeposit: doc.pricing.securityDeposit,
  };
}

function categorySummary(category) {
  if (!category || !category.name) return { id: id(category?._id ?? category) };
  return {
    id: id(category._id),
    name: category.name,
    slug: category.slug,
    status: category.status,
  };
}

// ---- vendor ----------------------------------------------------------------

export function vendorCategory(doc, { equipmentCount } = {}) {
  return {
    id: id(doc._id),
    name: doc.name,
    slug: doc.slug,
    description: doc.description,
    status: doc.status,
    archivedAt: doc.archivedAt,
    ...(equipmentCount !== undefined && { equipmentCount }),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function vendorEquipment(doc, storage) {
  return {
    id: id(doc._id),
    name: doc.name,
    slug: doc.slug,
    category: categorySummary(doc.category),
    brand: doc.brand,
    model: doc.model,
    description: doc.description,
    specifications: doc.specifications.map(({ key, value }) => ({ key, value })),
    includedAccessories: [...doc.includedAccessories],
    accessoryReplacementPrices: (doc.accessoryReplacementPrices ?? []).map(({ name, price }) => ({
      name,
      price,
    })),
    pricing: pricing(doc),
    images: images(doc, storage),
    unitCounts: {
      available: doc.unitCounts?.available ?? 0,
      maintenance: doc.unitCounts?.maintenance ?? 0,
      retired: doc.unitCounts?.retired ?? 0,
      lost: doc.unitCounts?.lost ?? 0,
    },
    status: doc.status,
    archivedAt: doc.archivedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

export function vendorUnit(doc) {
  return {
    id: id(doc._id),
    equipment: id(doc.equipment?._id ?? doc.equipment),
    assetCode: doc.assetCode,
    serialNumber: doc.serialNumber,
    status: doc.status,
    allowedTransitions: [...(UNIT_STATUS_TRANSITIONS[doc.status] ?? [])],
    conditionGrade: doc.conditionGrade,
    conditionNotes: doc.conditionNotes,
    acquiredOn: doc.acquiredOn ? doc.acquiredOn.toISOString().slice(0, 10) : null,
    internalNotes: doc.internalNotes,
    statusChangedAt: doc.statusChangedAt,
    retiredAt: doc.retiredAt,
    physicalState: doc.physicalState ?? 'in_stock',
    custodyReservation: id(doc.custodyReservation),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

// ---- public catalogue ------------------------------------------------------

/** Public cover image of a category ({ url, width, height, thumbUrl, thumbWidth }) or null. */
function categoryCoverImage(doc, storage) {
  const cover = doc.coverImage;
  if (!storage || !cover?.key) return null;
  return {
    url: storage.urlFor(cover.key),
    width: cover.width,
    height: cover.height,
    thumbUrl: cover.thumbKey ? storage.urlFor(cover.thumbKey) : null,
    thumbWidth: cover.thumbKey ? cover.thumbWidth : null,
  };
}

export function publicCategory(doc, { equipmentCount } = {}, storage = null) {
  return {
    name: doc.name,
    slug: doc.slug,
    description: doc.description,
    coverImage: categoryCoverImage(doc, storage),
    ...(equipmentCount !== undefined && { equipmentCount }),
  };
}

/** Operational stock only — no maintenance/retired counts or unit details. */
function availability(doc) {
  const availableUnits = doc.unitCounts?.available ?? 0;
  return { inStock: availableUnits > 0, availableUnits };
}

export function publicEquipmentSummary(doc, storage) {
  const primary = doc.images?.[0];
  return {
    slug: doc.slug,
    name: doc.name,
    brand: doc.brand,
    model: doc.model,
    category: { name: doc.category.name, slug: doc.category.slug },
    pricing: pricing(doc),
    primaryImage: primary ? { url: storage.urlFor(primary.key) } : null,
    availability: availability(doc),
  };
}

export function publicEquipmentDetail(doc, storage) {
  return {
    ...publicEquipmentSummary(doc, storage),
    description: doc.description,
    specifications: doc.specifications.map(({ key, value }) => ({ key, value })),
    includedAccessories: [...doc.includedAccessories],
    images: images(doc, storage).map(({ url, isPrimary }) => ({ url, isPrimary })),
  };
}
