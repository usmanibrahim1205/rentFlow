import { vendorUser } from './mockApi.js';

export const signedInVendor = { 'GET /auth/me': { body: { user: vendorUser } } };

export const cameras = {
  id: 'c00000000000000000000001',
  name: 'Cameras',
  slug: 'cameras',
  description: '',
  status: 'active',
  equipmentCount: 1,
};
export const archivedLighting = {
  id: 'c00000000000000000000002',
  name: 'Lighting',
  slug: 'lighting',
  description: '',
  status: 'archived',
  equipmentCount: 0,
};

export function vendorEquipment(overrides = {}) {
  return {
    id: 'e00000000000000000000001',
    name: 'Sony A7 IV',
    slug: 'sony-a7-iv',
    category: { id: cameras.id, name: 'Cameras', slug: 'cameras', status: 'active' },
    brand: 'Sony',
    model: 'ILCE-7M4',
    description: 'Full-frame camera',
    specifications: [{ key: 'Sensor', value: '33 MP' }],
    includedAccessories: ['Battery'],
    pricing: { currency: 'PKR', dailyRate: 6500, hourlyRate: null, securityDeposit: 50000 },
    images: [],
    unitCounts: { available: 2, maintenance: 1, retired: 0 },
    status: 'active',
    archivedAt: null,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-02T10:00:00.000Z',
    ...overrides,
  };
}

export function unit(overrides = {}) {
  return {
    id: 'u00000000000000000000001',
    equipment: 'e00000000000000000000001',
    assetCode: 'CAM-A7IV-001',
    serialNumber: 'SN-1',
    status: 'available',
    allowedTransitions: ['maintenance', 'retired'],
    conditionGrade: 'good',
    conditionNotes: '',
    acquiredOn: '2025-01-10',
    internalNotes: 'Internal only',
    statusChangedAt: '2026-11-01T10:00:00.000Z',
    retiredAt: null,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
    ...overrides,
  };
}

export const page = (items, overrides = {}) => ({
  items,
  pagination: { page: 1, limit: 20, total: items.length, totalPages: 1, ...overrides },
});

export const validation = (details) => ({
  status: 422,
  body: { error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', details } },
});
