import { api } from '../../lib/api/client.js';

/**
 * Flo for Business (`/api/v1/vendor/business-ai/...`). Vendor session + CSRF; every
 * conversation belongs to the signed-in staff member. Answers are read-only; changes
 * happen only through confirmation cards the staff member confirms.
 */
export const businessAiApi = {
  status: (options) => api.get('/vendor/business-ai/status', options),
  list: (query, options) => api.get('/vendor/business-ai/conversations', { ...options, query }),
  create: (body = {}) => api.post('/vendor/business-ai/conversations', body),
  get: (id, options) => api.get(`/vendor/business-ai/conversations/${id}`, options),
  remove: (id) => api.delete(`/vendor/business-ai/conversations/${id}`),
  // An answer can take several tool rounds: allow longer than ordinary requests.
  send: (id, body, options) =>
    api.post(`/vendor/business-ai/conversations/${id}/messages`, body, {
      timeoutMs: 120_000,
      ...options,
    }),
  // Batch AI-3 confirmation cards: nothing changes until confirmAction is called.
  action: (id, options) => api.get(`/vendor/business-ai/actions/${id}`, options),
  confirmAction: (id, version) =>
    api.post(`/vendor/business-ai/actions/${id}/confirm`, { version }, { timeoutMs: 60_000 }),
  dismissAction: (id) => api.post(`/vendor/business-ai/actions/${id}/dismiss`, {}),
  refreshAction: (id) => api.post(`/vendor/business-ai/actions/${id}/refresh`, {}),
  // Batch AI-4: cached daily briefing and inventory insights (refresh recomputes).
  briefing: (options) => api.get('/vendor/business-ai/briefing', { timeoutMs: 60_000, ...options }),
  refreshBriefing: () =>
    api.post('/vendor/business-ai/briefing/refresh', {}, { timeoutMs: 60_000 }),
  briefingDelivery: (options) => api.get('/vendor/business-ai/briefing/delivery', options),
  updateBriefingDelivery: (body) => api.put('/vendor/business-ai/briefing/delivery', body),
  inventoryInsights: (period, options) =>
    api.get('/vendor/business-ai/inventory-insights', {
      timeoutMs: 60_000,
      ...options,
      query: { period },
    }),
  refreshInventoryInsights: (period) =>
    api.post('/vendor/business-ai/inventory-insights/refresh', { period }, { timeoutMs: 60_000 }),
};

/** Query keys (useResource prefixes them with "resource"). */
export const BUSINESS_KEYS = {
  status: ['business-ai', 'status'],
  list: (q) => ['business-ai', 'conversations', q ?? ''],
  conversation: (id) => ['business-ai', 'conversation', id ?? 'new'],
};
