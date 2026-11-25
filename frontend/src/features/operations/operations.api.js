import { api } from '../../lib/api/client.js';
import { cleanQuery } from '../inventory/inventory.api.js';

const withKey = (key) => ({ headers: { 'Idempotency-Key': key } });
const r = (id) => `/vendor/reservations/${id}`;

/**
 * Vendor rental-lifecycle endpoints. Operations that move units or money take
 * an idempotency key the caller keeps for the lifetime of one form, so a
 * retried submission is replayed instead of applied twice.
 */
export const operationsApi = {
  dashboard: (options) => api.get('/vendor/dashboard', options),

  startPreparation: (id) => api.post(`${r(id)}/preparation/start`, {}),
  prepareUnit: (id, unitId, body) => api.post(`${r(id)}/units/${unitId}/prepare`, body),
  markReady: (id) => api.post(`${r(id)}/preparation/ready`, {}),
  checkout: (id, body, key) => api.post(`${r(id)}/checkout`, body, withKey(key)),
  recordReturn: (id, body, key) => api.post(`${r(id)}/returns`, body, withKey(key)),
  inspect: (id, unitId, body) => api.post(`${r(id)}/units/${unitId}/inspection`, body),
  decideCharges: (id, inspectionId, body) =>
    api.post(`${r(id)}/inspections/${inspectionId}/charges`, body),
  complete: (id, body) => api.post(`${r(id)}/complete`, body),
  extensionQuote: (id, endAt) => api.post(`${r(id)}/extension-quote`, { endAt }),
  extend: (id, body, key) => api.post(`${r(id)}/extend`, body, withKey(key)),
  replacements: (id, unitId, options) => api.get(`${r(id)}/units/${unitId}/replacements`, options),
  reassign: (id, unitId, body) => api.post(`${r(id)}/units/${unitId}/reassign`, body),
  finance: (id, options) => api.get(`${r(id)}/finance`, options),
  recordEntry: (id, body, key) => api.post(`${r(id)}/ledger`, body, withKey(key)),
  uploadEvidence: (id, unitId, stage, file) =>
    api.upload(`${r(id)}/units/${unitId}/evidence`, file, { field: 'image', query: { stage } }),

  maintenance: (query, options) =>
    api.get('/vendor/maintenance', { ...options, query: cleanQuery(query) }),
  openMaintenance: (body) => api.post('/vendor/maintenance', body),
  startMaintenance: (id) => api.post(`/vendor/maintenance/${id}/start`, {}),
  addMaintenanceNote: (id, body) => api.post(`/vendor/maintenance/${id}/notes`, body),
  completeMaintenance: (id, body) => api.post(`/vendor/maintenance/${id}/complete`, body),

  settings: (options) => api.get('/vendor/settings/operations', options),
  saveSettings: (body) => api.put('/vendor/settings/operations', body),
};

/** Customer lifecycle endpoints (own reservations only). */
export const customerOperationsApi = {
  charges: (reference, options) =>
    api.get(`/customer/reservations/${encodeURIComponent(reference)}/charges`, options),
  extensionQuote: (reference, endAt) =>
    api.post(`/customer/reservations/${encodeURIComponent(reference)}/extension-quote`, { endAt }),
  extend: (reference, body, key) =>
    api.post(`/customer/reservations/${encodeURIComponent(reference)}/extend`, body, withKey(key)),
};

export const newKey = () => crypto.randomUUID();
