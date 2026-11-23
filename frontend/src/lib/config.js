const DEFAULT_API_BASE_URL = 'http://localhost:5000/api/v1';

const apiBaseUrl = (import.meta.env.VITE_API_BASE_URL || DEFAULT_API_BASE_URL).replace(/\/+$/, '');

export const config = Object.freeze({
  apiBaseUrl,
  // Origin that serves uploaded files (e.g. /uploads/equipment/...).
  apiOrigin: new URL(apiBaseUrl).origin,
});

/** Turns a server-relative asset path into an absolute URL on the API origin. */
export function assetUrl(path) {
  return path ? new URL(path, config.apiOrigin).toString() : null;
}
