import { api } from '../../lib/api/client.js';

/** Drops empty values so they are not sent as `?key=`. */
export function cleanQuery(query) {
  return Object.fromEntries(
    Object.entries(query).filter(
      ([, value]) => value !== undefined && value !== null && value !== '',
    ),
  );
}

/** Vendor inventory endpoints (`/api/v1/vendor/...`). */
export const inventoryApi = {
  summary: (options) => api.get('/vendor/inventory/summary', options),

  categories: (status = 'all', options) =>
    api.get('/vendor/categories', { ...options, query: { status } }),
  createCategory: (data) => api.post('/vendor/categories', data),
  updateCategory: (id, data) => api.patch(`/vendor/categories/${id}`, data),
  archiveCategory: (id) => api.post(`/vendor/categories/${id}/archive`),
  restoreCategory: (id) => api.post(`/vendor/categories/${id}/restore`),

  equipmentList: (query, options) =>
    api.get('/vendor/equipment', { ...options, query: cleanQuery(query) }),
  equipment: (id, options) => api.get(`/vendor/equipment/${id}`, options),
  createEquipment: (data) => api.post('/vendor/equipment', data),
  updateEquipment: (id, data) => api.patch(`/vendor/equipment/${id}`, data),
  archiveEquipment: (id) => api.post(`/vendor/equipment/${id}/archive`),
  restoreEquipment: (id) => api.post(`/vendor/equipment/${id}/restore`),

  uploadImage: (id, file) => api.upload(`/vendor/equipment/${id}/images`, file, { field: 'image' }),
  removeImage: (id, imageId) => api.delete(`/vendor/equipment/${id}/images/${imageId}`),
  makePrimaryImage: (id, imageId) => api.post(`/vendor/equipment/${id}/images/${imageId}/primary`),

  units: (equipmentId, options) => api.get(`/vendor/equipment/${equipmentId}/units`, options),
  createUnit: (equipmentId, data) => api.post(`/vendor/equipment/${equipmentId}/units`, data),
  unit: (id, options) => api.get(`/vendor/units/${id}`, options),
  updateUnit: (id, data) => api.patch(`/vendor/units/${id}`, data),
  changeUnitStatus: (id, status) => api.post(`/vendor/units/${id}/status`, { status }),
};
