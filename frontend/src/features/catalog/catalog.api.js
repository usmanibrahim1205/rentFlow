import { api } from '../../lib/api/client.js';
import { cleanQuery } from '../inventory/inventory.api.js';

/** Public catalogue endpoints (`/api/v1/catalog/...`); no sign-in required. */
export const catalogApi = {
  categories: (options) => api.get('/catalog/categories', options),
  equipmentList: (query, options) =>
    api.get('/catalog/equipment', { ...options, query: cleanQuery(query) }),
  equipment: (slug, options) => api.get(`/catalog/equipment/${encodeURIComponent(slug)}`, options),
};
