import { api } from '../../lib/api/client.js';

const path = (kind, slug) => `${encodeURIComponent(kind)}/${encodeURIComponent(slug)}`;

/** Signed-in customer's wishlist (Batch A). `kind` is 'equipment' or 'package'. */
export const wishlistApi = {
  list: (options) => api.get('/customer/wishlist', options),
  save: (kind, slug) => api.put(`/customer/wishlist/${path(kind, slug)}`),
  remove: (kind, slug) => api.delete(`/customer/wishlist/${path(kind, slug)}`),
  removeEntry: (id) => api.delete(`/customer/wishlist/entries/${encodeURIComponent(id)}`),
  importItems: (items) => api.post('/customer/wishlist/import', { items }),
};

/** Signed-in customer's recently viewed listings (Batch A). */
export const recentApi = {
  list: (options) => api.get('/customer/recently-viewed', options),
  record: (kind, slug) => api.post('/customer/recently-viewed', { kind, slug }),
  merge: (items) => api.post('/customer/recently-viewed/merge', { items }),
  clear: () => api.delete('/customer/recently-viewed'),
};
