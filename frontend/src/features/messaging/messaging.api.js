import { api } from '../../lib/api/client.js';
import { config } from '../../lib/config.js';

/**
 * Batch C: customer ↔ shop messages. `portal` is 'customer' or 'vendor'; the server scopes
 * every request to the signed-in account, so nothing here chooses whose data is returned.
 */
export function messagingApi(portal) {
  const base = `/${portal}`;
  return {
    list: (query, options) => api.get(`${base}/conversations`, { ...options, query }),
    get: (id, options) => api.get(`${base}/conversations/${id}`, options),
    messages: (id, query, options) =>
      api.get(`${base}/conversations/${id}/messages`, { ...options, query }),
    send: (id, message) => api.post(`${base}/conversations/${id}/messages`, message),
    start: (body, options) => api.post(`${base}/conversations`, body, options),
    read: (id, upToSeq) => api.post(`${base}/conversations/${id}/read`, { upToSeq }),
    report: (id, body) => api.post(`${base}/conversations/${id}/report`, body),
    unread: (options) => api.get(`${base}/messages/unread`, options),
    streamUrl: () => `${config.apiBaseUrl}${base}/messages/stream`,
  };
}

export const MESSAGE_REPORT_REASONS = {
  harassment: 'Harassment or abuse',
  spam: 'Spam',
  scam: 'Scam or fraud attempt',
  personal_information: 'Shares personal information',
  inappropriate: 'Inappropriate content',
  other: 'Something else',
};

/** A random id for one send; retries reuse it so the server stores the message once. */
export function newClientId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** Tell unread badges to refresh now (after reading or sending). */
export const MESSAGES_CHANGED = 'rentflow:messages-changed';
export const notifyMessagesChanged = () => window.dispatchEvent(new Event(MESSAGES_CHANGED));
