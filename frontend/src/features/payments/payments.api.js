import { api, apiUrl } from '../../lib/api/client.js';
import { cleanQuery } from '../inventory/inventory.api.js';

/** Vendor payment reconciliation (`/api/v1/vendor/payments/...`). */
export const paymentsApi = {
  summary: (options) => api.get('/vendor/payments/summary', options),
  list: (query, options) => api.get('/vendor/payments', { ...options, query: cleanQuery(query) }),
  get: (id, options) => api.get(`/vendor/payments/${id}`, options),
  candidates: (id, search, options, purpose = 'booking') =>
    api.get(`/vendor/payments/${id}/candidates`, {
      ...options,
      query: cleanQuery({ search, purpose: purpose === 'booking' ? undefined : purpose }),
    }),
  applyToBalance: (id, body) => api.post(`/vendor/payments/${id}/apply-to-balance`, body),
  confirm: (id, body) => api.post(`/vendor/payments/${id}/confirm`, body),
  replacement: (id, body) => api.post(`/vendor/payments/${id}/replacement`, body),
  requestCorrection: (id, body) => api.post(`/vendor/payments/${id}/correction-request`, body),
  markRefundDue: (id, body) => api.post(`/vendor/payments/${id}/refund-due`, body),
  recordRefund: (id, body) => api.post(`/vendor/payments/${id}/refund`, body),
  setAside: (id, body) => api.post(`/vendor/payments/${id}/set-aside`, body),
  reopen: (id, body) => api.post(`/vendor/payments/${id}/reopen`, body),
  attachRefundEvidence: (id, file, options) =>
    api.uploadWithProgress(`/vendor/payments/${id}/refund/evidence`, file, {
      field: 'receipt',
      ...options,
    }),
  // Private files: served to signed-in vendors only (no-store, nosniff).
  receiptFileUrl: (id, receiptId) => apiUrl(`/vendor/payments/${id}/receipts/${receiptId}/file`),
  refundEvidenceUrl: (id) => apiUrl(`/vendor/payments/${id}/refund/evidence`),
};
