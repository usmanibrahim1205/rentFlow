import { api } from '../../lib/api/client.js';

/** Batch C: verified reviews (public, customer, shop staff, moderation). */
export const reviewsApi = {
  // public
  forEquipment: (slug, query, options) =>
    api.get(`/catalog/equipment/${encodeURIComponent(slug)}/reviews`, { ...options, query }),
  forPackage: (slug, query, options) =>
    api.get(`/catalog/packages/${encodeURIComponent(slug)}/reviews`, { ...options, query }),
  forShop: (query, options) => api.get('/catalog/shop/reviews', { ...options, query }),
  shop: (options) => api.get('/catalog/shop', options),
  // customer
  eligible: (options) => api.get('/customer/reviews/eligible', options),
  mine: (query, options) => api.get('/customer/reviews', { ...options, query }),
  create: (body) => api.post('/customer/reviews', body),
  update: (id, body) => api.patch(`/customer/reviews/${id}`, body),
  remove: (id) => api.delete(`/customer/reviews/${id}`),
  report: (id, body) => api.post(`/customer/reviews/${id}/report`, body),
  // shop staff
  vendorList: (query, options) => api.get('/vendor/reviews', { ...options, query }),
  respond: (id, body) => api.put(`/vendor/reviews/${id}/response`, { body }),
  removeResponse: (id) => api.delete(`/vendor/reviews/${id}/response`),
  vendorReport: (id, body) => api.post(`/vendor/reviews/${id}/report`, body),
};

export const moderationApi = {
  access: (options) => api.get('/moderation/access', options),
  reports: (query, options) => api.get('/moderation/reports', { ...options, query }),
  dismiss: (id, note) => api.post(`/moderation/reports/${id}/dismiss`, { note }),
  review: (id, options) => api.get(`/moderation/reviews/${id}`, options),
  hideReview: (id, body) => api.post(`/moderation/reviews/${id}/hide`, body),
  restoreReview: (id, note) => api.post(`/moderation/reviews/${id}/restore`, { note }),
  conversation: (id, query, options) =>
    api.get(`/moderation/conversations/${id}`, { ...options, query }),
  lock: (id, reason) => api.post(`/moderation/conversations/${id}/lock`, { reason }),
  unlock: (id, reason) => api.post(`/moderation/conversations/${id}/unlock`, { reason }),
  hideMessage: (id, reason) => api.post(`/moderation/messages/${id}/hide`, { reason }),
};

export const REVIEW_REPORT_REASONS = {
  offensive: 'Offensive or abusive',
  spam: 'Spam or advertising',
  personal_information: 'Contains personal information',
  off_topic: 'Not about this rental',
  not_genuine: 'Not a genuine experience',
  other: 'Something else',
};

export const TARGET_LABELS = { equipment: 'Equipment', package: 'Package', shop: 'Shop service' };
