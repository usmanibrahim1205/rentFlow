import { api } from '../../lib/api/client.js';
import { localInputToIso, toLocalInput } from '../../lib/time.js';

/** Customer AI assistant (`/api/v1/customer/ai/...`). Credentials never reach the browser. */
export const aiApi = {
  status: (options) => api.get('/customer/ai/status', options),
  list: (query, options) => api.get('/customer/ai/conversations', { ...options, query }),
  create: (body = {}) => api.post('/customer/ai/conversations', body),
  get: (id, options) => api.get(`/customer/ai/conversations/${id}`, options),
  remove: (id) => api.delete(`/customer/ai/conversations/${id}`),
  // An AI answer can take several tool rounds: allow longer than ordinary requests.
  send: (id, body, options) =>
    api.post(`/customer/ai/conversations/${id}/messages`, body, { timeoutMs: 120_000, ...options }),
};

/**
 * Rental proposals prepared in Ask RentFlow. Confirming is the customer's own
 * explicit action: the server checks ownership (session), the quoted terms
 * (`quoteVersion`), availability and price again, then uses the normal
 * reservation service. The AI model cannot call these.
 */
export const proposalApi = {
  get: (id, options) => api.get(`/customer/ai/proposals/${id}`, options),
  confirm: (id, quoteVersion) => api.post(`/customer/ai/proposals/${id}/confirm`, { quoteVersion }),
  revise: (id, body) => api.post(`/customer/ai/proposals/${id}/revise`, body),
  cancel: (id) => api.post(`/customer/ai/proposals/${id}/cancel`, {}),
};

/**
 * Batch AI-1: rental actions Flo prepared (cancel, extension request, revised extension
 * terms). Executed only by the customer's click: the server checks ownership, expiry, the
 * echoed `version` and every business rule again, through the normal lifecycle services.
 */
export const actionApi = {
  get: (id, options) => api.get(`/customer/ai/actions/${id}`, options),
  confirm: (id, version) => api.post(`/customer/ai/actions/${id}/confirm`, { version }),
  dismiss: (id) => api.post(`/customer/ai/actions/${id}/dismiss`, {}),
};

/**
 * Event plans (Batch D). A plan is an estimate priced by the server; every change
 * (revise) is re-priced and returns a new plan that supersedes the old one, bound
 * by `planVersion`. Propose turns the current plan into an ordinary rental
 * proposal, which the customer still confirms on the proposal card.
 */
export const eventPlanApi = {
  get: (id, options) => api.get(`/customer/ai/event-plans/${id}`, options),
  revise: (id, body) => api.post(`/customer/ai/event-plans/${id}/revise`, body),
  propose: (id, planVersion) => api.post(`/customer/ai/event-plans/${id}/propose`, { planVersion }),
};

export const supportApi = {
  create: (body) => api.post('/customer/support/issues', body),
  list: (query, options) => api.get('/customer/support/issues', { ...options, query }),
  get: (reference, options) =>
    api.get(`/customer/support/issues/${encodeURIComponent(reference)}`, options),
};

export const vendorSupportApi = {
  list: (query, options) => api.get('/vendor/support/issues', { ...options, query }),
  get: (reference, options) =>
    api.get(`/vendor/support/issues/${encodeURIComponent(reference)}`, options),
  respond: (reference, body) =>
    api.post(`/vendor/support/issues/${encodeURIComponent(reference)}/respond`, body),
  setStatus: (reference, body) =>
    api.post(`/vendor/support/issues/${encodeURIComponent(reference)}/status`, body),
  aiStatus: (options) => api.get('/vendor/ai/status', options),
  aiUsage: (options) => api.get('/vendor/ai/usage', options),
};

export const SUPPORT_CATEGORY_LABELS = {
  reservation: 'Reservation',
  pickup: 'Pickup',
  return: 'Return',
  extension: 'Extension',
  payment: 'Payment',
  deposit: 'Deposit',
  damage: 'Damage',
  waitlist: 'Waitlist',
  account: 'Account',
  other: 'Other',
};

export const SUPPORT_STATUS_LABELS = {
  open: 'Open',
  in_progress: 'In progress',
  resolved: 'Resolved',
};
export const SUPPORT_STATUS_TONES = {
  open: 'warning',
  in_progress: 'warning',
  resolved: 'positive',
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVATION = /^RF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

/**
 * Internal route for an allowlisted assistant action. The browser builds the
 * route itself from validated parameters — it never follows a model-supplied
 * URL. Unknown types or invalid parameters give null (not rendered).
 */
export function actionHref(action) {
  const p = action?.params ?? {};
  const slugOk = (v) => typeof v === 'string' && SLUG.test(v);
  const refOk = (v) => typeof v === 'string' && RESERVATION.test(v);
  switch (action?.type) {
    case 'view_equipment':
      return slugOk(p.equipment) ? `/equipment/${p.equipment}` : null;
    case 'view_package':
      return slugOk(p.package) ? `/packages/${p.package}` : null;
    case 'view_reservation':
      return refOk(p.reference) ? `/account/reservations/${p.reference}` : null;
    case 'request_extension':
      return refOk(p.reference) ? `/account/reservations/${p.reference}#extend` : null;
    case 'view_settlement':
      return refOk(p.reference) ? `/account/reservations/${p.reference}#charges` : null;
    case 'view_reservations':
      return '/account/reservations';
    case 'view_waitlist':
      return '/account/waitlist';
    case 'open_cart':
      return '/rental';
    case 'browse_catalog':
      return '/equipment';
    case 'view_packages':
      return '/packages';
    case 'view_support_issues':
      return '/account/support';
    default:
      return null;
  }
}

/** Router state for opening the assistant from another page (prefilled, never auto-sent). */
export function assistantState(prompt, context) {
  return { assistant: { prompt, context: context ?? null } };
}

/** Cart → assistant context (slugs, quantities, period). Prices never travel. */
export function cartContext(cart) {
  const startAt = localInputToIso(cart.period?.start);
  const endAt = localInputToIso(cart.period?.end);
  return {
    items: cart.items.slice(0, 10).map((x) => ({ equipment: x.slug, quantity: x.quantity })),
    ...(startAt && endAt && { startAt, endAt }),
  };
}

/** ISO period → the cart's datetime-local values. */
export const toCartPeriod = (startAt, endAt) => ({
  start: toLocalInput(new Date(startAt)),
  end: toLocalInput(new Date(endAt)),
});

export const SOURCE_LABELS = {
  gemini: 'AI answer (Google Gemini)',
  mock: 'Test assistant — deterministic mock, not real AI',
};
