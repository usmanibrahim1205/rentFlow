import { api } from '../../lib/api/client.js';

/**
 * System Settings → AI configuration (`/api/v1/vendor/settings/ai`). The key
 * travels to the server once, in a request body, and is never returned: the
 * API answers with masked status only ("••••wxyz"). Nothing here is stored in
 * the browser. Tests and saves call Google from the server, so they may take
 * a few seconds.
 */
const SLOW = { timeoutMs: 30_000 };

export const aiConfigApi = {
  get: (options) => api.get('/vendor/settings/ai', options),
  save: (body) => api.put('/vendor/settings/ai', body, SLOW),
  test: (body = {}) => api.post('/vendor/settings/ai/check', body, SLOW),
  remove: () => api.delete('/vendor/settings/ai'),
};

export const CONFIG_SOURCE_LABELS = {
  portal: 'Key saved in Settings',
  environment: 'Server environment key',
  mock: 'Mock / test mode — not real AI',
  none: 'Not configured',
};
