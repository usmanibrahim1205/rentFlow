import { api } from '../../lib/api/client.js';
import { config } from '../../lib/config.js';
import { cleanQuery } from '../inventory/inventory.api.js';

const withKey = (key) => ({ headers: { 'Idempotency-Key': key } });
const r = (id) => `/vendor/reservations/${id}`;
const c = (reference) => `/customer/reservations/${encodeURIComponent(reference)}`;
/** Absolute URL for a plain link (PDF downloads use the session cookie, like any page). */
const apiUrl = (path) => `${config.apiBaseUrl}${path}`;

/**
 * Vendor rental-lifecycle endpoints. Operations that move units or money take
 * an idempotency key the caller keeps for the lifetime of one form, so a
 * retried submission is replayed instead of applied twice.
 */
export const operationsApi = {
  dashboard: (options) => api.get('/vendor/dashboard', options),

  startPreparation: (id) => api.post(`${r(id)}/preparation/start`, {}),
  prepareUnit: (id, unitId, body) => api.post(`${r(id)}/units/${unitId}/prepare`, body),
  /** One atomic operation: every eligible assigned unit → prepared (already prepared unchanged). */
  prepareAll: (id) => api.post(`${r(id)}/preparation/prepare-all`, {}),
  markReady: (id) => api.post(`${r(id)}/preparation/ready`, {}),
  checkout: (id, body, key) => api.post(`${r(id)}/checkout`, body, withKey(key)),
  checkoutDraft: (id, options) => api.get(`${r(id)}/checkout-draft`, options),
  inspectionDraft: (id, unitId, options) =>
    api.get(`${r(id)}/units/${unitId}/inspection-draft`, options),
  inspectUnchanged: (id, body) => api.post(`${r(id)}/inspections/unchanged`, body),
  declareLoss: (id, unitId, body, key) => api.post(`${r(id)}/units/${unitId}/loss`, body, withKey(key)),
  recoverLoss: (id, unitId, body) => api.post(`${r(id)}/units/${unitId}/loss/recover`, body),
  exceptions: (options) => api.get('/vendor/exceptions', options),
  refunds: (status, options) => api.get('/vendor/refunds', { ...options, query: { status } }),
  refund: (id, options) => api.get(`/vendor/refunds/${id}`, options),
  recordRefundTransfer: (id, body) => api.post(`/vendor/refunds/${id}/transfer`, body),
  lifecyclePolicy: (options) => api.get('/vendor/automation/lifecycle-policy', options),
  updateLifecyclePolicy: (body) => api.put('/vendor/automation/lifecycle-policy', body),
  runLifecycle: () => api.post('/vendor/automation/lifecycle/run', {}),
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

  // Batch B: timeline, extension requests, QR / code handover verification, documents.
  timeline: (id, options) => api.get(`${r(id)}/timeline`, options),
  extensionRequests: (id, options) => api.get(`${r(id)}/extension-requests`, options),
  extensionRequestQueue: (query, options) =>
    api.get('/vendor/extension-requests', { ...options, query: cleanQuery(query) }),
  reviewExtensionRequest: (requestId, options) =>
    api.get(`/vendor/extension-requests/${requestId}`, options),
  approveExtensionRequest: (requestId) =>
    api.post(`/vendor/extension-requests/${requestId}/approve`, {}),
  rejectExtensionRequest: (requestId, reason) =>
    api.post(`/vendor/extension-requests/${requestId}/reject`, { reason }),
  verifyHandover: (body) => api.post('/vendor/handover/verify', body),
  documents: (id, options) => api.get(`${r(id)}/documents`, options),
  documentUrl: (number) => apiUrl(`/vendor/documents/${encodeURIComponent(number)}/pdf`),

  settings: (options) => api.get('/vendor/settings/operations', options),
  saveSettings: (body) => api.put('/vendor/settings/operations', body),
};

/** Customer lifecycle endpoints (own reservations only). */
export const customerOperationsApi = {
  charges: (reference, options) =>
    api.get(`/customer/reservations/${encodeURIComponent(reference)}/charges`, options),
  extensionQuote: (reference, endAt) =>
    api.post(`/customer/reservations/${encodeURIComponent(reference)}/extension-quote`, { endAt }),
  // Batch B: customers request an extension; the rental team decides.
  extensionRequests: (reference, options) => api.get(`${c(reference)}/extension-requests`, options),
  requestExtension: (reference, body, key) =>
    api.post(`${c(reference)}/extension-requests`, body, withKey(key)),
  withdrawExtensionRequest: (reference, requestId) =>
    api.post(`${c(reference)}/extension-requests/${requestId}/withdraw`, {}),
  acceptRevisedExtension: (reference, requestId, quoteVersion) =>
    api.post(`${c(reference)}/extension-requests/${requestId}/accept`, { quoteVersion }),
  timeline: (reference, options) => api.get(`${c(reference)}/timeline`, options),
  handoverStatus: (reference, options) => api.get(`${c(reference)}/handover-credentials`, options),
  issueHandover: (reference) => api.post(`${c(reference)}/handover-credentials`, {}),
  documents: (reference, options) => api.get(`${c(reference)}/documents`, options),
  documentUrl: (reference, number) =>
    apiUrl(`${c(reference)}/documents/${encodeURIComponent(number)}/pdf`),
  // Phase 2: online payment of what is still owed (deposit, charges, extension, balance).
  payments: (reference, options) => api.get(`${c(reference)}/payments`, options),
  startPayment: (reference, include) =>
    api.post(`${c(reference)}/payments`, include ? { include } : {}),
  cancelPayment: (reference) => api.post(`${c(reference)}/payments/cancel`, {}),
  uploadPaymentReceipt: (reference, file, { onProgress, signal } = {}) =>
    api.uploadWithProgress(`${c(reference)}/payments/receipts`, file, {
      field: 'receipt',
      onProgress,
      signal,
    }),
  // Phase 4: digital pickup acknowledgement.
  handoverReview: (reference, options) => api.get(`${c(reference)}/handover-review`, options),
  acknowledgeHandover: (reference, snapshotHash) =>
    api.post(`${c(reference)}/handover-review/acknowledge`, { snapshotHash, accept: true }),
};

export const newKey = () => crypto.randomUUID();
