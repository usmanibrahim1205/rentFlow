import { api } from '../../lib/api/client.js';

/** In-app notifications (own only), preferences and the customer waitlist. */
export const notificationsApi = {
  list: (query, options) => api.get('/notifications', { ...options, query }),
  unreadCount: (options) => api.get('/notifications/unread-count', options),
  markRead: (id) => api.post(`/notifications/${id}/read`, {}),
  markAllRead: () => api.post('/notifications/read-all', {}),

  preferences: (options) => api.get('/users/me/preferences', options),
  savePreferences: (body) => api.put('/users/me/preferences', body),
  // Milestone C: confirm the mobile number with a WhatsApp code; consent history.
  requestPhoneCode: () => api.post('/users/me/phone/verification'),
  verifyPhone: (code) => api.post('/users/me/phone/verify', { code }),
  consents: (options) => api.get('/users/me/consents', options),
};

export const waitlistApi = {
  join: (selection) => api.post('/customer/waitlist', selection),
  list: (query, options) => api.get('/customer/waitlist', { ...options, query }),
  cancel: (id) => api.post(`/customer/waitlist/${id}/cancel`, {}),
};

/** Vendor automation area. */
export const automationApi = {
  status: (options) => api.get('/vendor/automation/status', options),
  jobs: (query, options) => api.get('/vendor/automation/jobs', { ...options, query }),
  retry: (id, confirmPossibleDuplicate = false) =>
    api.post(
      `/vendor/automation/jobs/${id}/retry`,
      confirmPossibleDuplicate ? { confirmPossibleDuplicate: true } : {},
    ),
  captured: (query, options) => api.get('/vendor/automation/captured', { ...options, query }),
  settings: (options) => api.get('/vendor/automation/settings', options),
  saveSettings: (body) => api.put('/vendor/automation/settings', body),
  waitlist: (query, options) => api.get('/vendor/automation/waitlist', { ...options, query }),
  evaluateWaitlist: () => api.post('/vendor/automation/waitlist/evaluate', {}),
  missedPickups: (options) => api.get('/vendor/automation/missed-pickups', options),
  // Milestone E: health, emergency brake, suppression list, audit trail, manual resolution.
  health: (options) => api.get('/vendor/automation/health', options),
  pause: (body) => api.post('/vendor/automation/control/pause', body),
  suppressions: (query, options) =>
    api.get('/vendor/automation/suppressions', { ...options, query }),
  audit: (query, options) => api.get('/vendor/automation/audit', { ...options, query }),
  resolve: (id, resolution) => api.post(`/vendor/automation/jobs/${id}/resolve`, { resolution }),
};

/** Tell the bell to refresh now (e.g. after marking notifications read). */
export const NOTIFICATIONS_CHANGED = 'rentflow:notifications-changed';
export const notifyNotificationsChanged = () =>
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
