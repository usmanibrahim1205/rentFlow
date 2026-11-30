// Development talks to the API on its own port; a production build defaults to the
// same origin as the page (Phase 10D same-origin deployment: Express serves both).
const DEFAULT_API_BASE_URL = import.meta.env.PROD ? '/api/v1' : 'http://localhost:5000/api/v1';

/**
 * Resolves the configured base (absolute, or relative such as `/api/v1`)
 * against the page's origin, so every caller keeps working with absolute URLs.
 */
export function resolveApiBaseUrl(raw, pageOrigin = globalThis.location?.origin) {
  const base = new URL(raw || DEFAULT_API_BASE_URL, pageOrigin || 'http://localhost');
  return base.toString().replace(/\/+$/, '');
}

const apiBaseUrl = resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL);

export const config = Object.freeze({
  apiBaseUrl,
  // Origin that serves uploaded files (e.g. /uploads/equipment/...).
  apiOrigin: new URL(apiBaseUrl).origin,
});

/** Turns a server-relative asset path into an absolute URL on the API origin. */
export function assetUrl(path) {
  return path ? new URL(path, config.apiOrigin).toString() : null;
}
