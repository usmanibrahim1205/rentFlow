import { api } from '../../lib/api/client.js';
import { cleanQuery } from '../inventory/inventory.api.js';

/** Vendor reservation, calendar and package endpoints (`/api/v1/vendor/...`). */
export const vendorReservationsApi = {
  summary: (options) => api.get('/vendor/reservations/summary', options),
  list: (query, options) =>
    api.get('/vendor/reservations', { ...options, query: cleanQuery(query) }),
  get: (id, options) => api.get(`/vendor/reservations/${id}`, options),
  confirm: (id, note = '', advance) =>
    api.post(`/vendor/reservations/${id}/confirm`, { note, ...(advance && { advance }) }),
  reject: (id, reason) => api.post(`/vendor/reservations/${id}/reject`, { reason }),
  cancel: (id, reason) => api.post(`/vendor/reservations/${id}/cancel`, { reason }),
  updateNotes: (id, vendorNotes) => api.patch(`/vendor/reservations/${id}/notes`, { vendorNotes }),
  calendar: (query, options) => api.get('/vendor/calendar', { ...options, query }),

  packages: (status = 'all', options) =>
    api.get('/vendor/packages', { ...options, query: { status } }),
  createPackage: (data) => api.post('/vendor/packages', data),
  updatePackage: (id, data) => api.patch(`/vendor/packages/${id}`, data),
  archivePackage: (id) => api.post(`/vendor/packages/${id}/archive`),
  restorePackage: (id) => api.post(`/vendor/packages/${id}/restore`),
};
