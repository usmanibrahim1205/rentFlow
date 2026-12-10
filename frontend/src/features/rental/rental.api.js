import { api } from '../../lib/api/client.js';

/** Public quotation/availability and the signed-in customer's reservations. */
export const rentalApi = {
  quote: (selection, options) => api.post('/catalog/quotes', selection, options),
  availability: (slug, { startAt, endAt, quantity }, options) =>
    api.get(`/catalog/equipment/${encodeURIComponent(slug)}/availability`, {
      ...options,
      query: { startAt, endAt, quantity },
    }),
  /** Batch A: `kind` is 'equipment' or 'package'; `quantity` units or complete sets. */
  calendar: (kind, slug, { month, quantity = 1 }, options) =>
    api.get(
      `/catalog/${kind === 'package' ? 'packages' : 'equipment'}/${encodeURIComponent(slug)}/calendar`,
      { ...options, query: { month, quantity } },
    ),
  packages: (options) => api.get('/catalog/packages', options),
  package: (slug, options) => api.get(`/catalog/packages/${encodeURIComponent(slug)}`, options),

  createReservation: (body, idempotencyKey) =>
    api.post('/customer/reservations', body, { headers: { 'Idempotency-Key': idempotencyKey } }),
  myReservations: (query, options) => api.get('/customer/reservations', { ...options, query }),
  myReservation: (reference, options) =>
    api.get(`/customer/reservations/${encodeURIComponent(reference)}`, options),
  cancelMyReservation: (reference, reason) =>
    api.post(`/customer/reservations/${encodeURIComponent(reference)}/cancel`, { reason }),
};
