import { config } from '../config.js';

const DEFAULT_TIMEOUT_MS = 15_000;

/** Error thrown for any failed API call; mirrors the backend error envelope. */
export class ApiError extends Error {
  constructor(message, { status = 0, code = 'UNKNOWN_ERROR', details, requestId } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

function buildUrl(baseUrl, path, query) {
  const url = new URL(`${baseUrl}/${String(path).replace(/^\/+/, '')}`);
  if (query) {
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function parseBody(response) {
  if (response.status === 204) return null;
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) return response.json();
  const text = await response.text();
  return text || null;
}

// ---- CSRF ------------------------------------------------------------------
// State-changing requests must carry the token from GET /auth/csrf in the
// X-CSRF-Token header. The token is kept in memory only (never in storage);
// the session itself lives in an HTTP-only cookie this code cannot read.

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
let csrfToken = null;
let csrfRequest = null;

/** Forget the cached token. The server rotates it on sign-in and sign-out. */
export function resetCsrfToken() {
  csrfToken = null;
  csrfRequest = null;
}

async function getCsrfToken(baseUrl) {
  if (csrfToken) return csrfToken;
  csrfRequest ??= send('/auth/csrf', { baseUrl })
    .then((payload) => {
      csrfToken = payload?.csrfToken ?? null;
      return csrfToken;
    })
    .finally(() => {
      csrfRequest = null;
    });
  return csrfRequest;
}

/**
 * Sends a request to the RentFlow API.
 * Resolves with the parsed response body, or rejects with an ApiError.
 * Aborts made through the caller's `signal` are re-thrown unchanged.
 */
export async function apiRequest(path, options = {}) {
  const baseUrl = options.baseUrl ?? config.apiBaseUrl;
  const method = (options.method ?? 'GET').toUpperCase();
  if (!UNSAFE_METHODS.has(method)) return send(path, { ...options, baseUrl, method });

  const withToken = async () =>
    send(path, {
      ...options,
      baseUrl,
      method,
      headers: { ...options.headers, 'X-CSRF-Token': await getCsrfToken(baseUrl) },
    });

  try {
    return await withToken();
  } catch (error) {
    // The token may be stale (rotated or its cookie expired): fetch a new one and retry once.
    if (error instanceof ApiError && error.code === 'CSRF_INVALID') {
      resetCsrfToken();
      return withToken();
    }
    throw error;
  }
}

async function send(
  path,
  {
    method = 'GET',
    body,
    query,
    headers,
    signal,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    baseUrl = config.apiBaseUrl,
  } = {},
) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  // FormData (file uploads) is sent as multipart; the browser sets the boundary header.
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData;
  const isJson = body !== undefined && !isForm;

  let response;
  try {
    response = await fetch(buildUrl(baseUrl, path, query), {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(isJson && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: isJson ? JSON.stringify(body) : body,
      signal: combinedSignal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (timeoutSignal.aborted) {
      throw new ApiError('The server took too long to respond.', { code: 'TIMEOUT' });
    }
    throw new ApiError('Unable to reach the RentFlow server.', { code: 'NETWORK_ERROR' });
  }

  const payload = await parseBody(response).catch(() => null);

  if (!response.ok) {
    const envelope = payload && typeof payload === 'object' ? payload.error : undefined;
    throw new ApiError(envelope?.message ?? `Request failed with status ${response.status}`, {
      status: response.status,
      code: envelope?.code ?? 'HTTP_ERROR',
      details: envelope?.details,
      requestId: payload?.requestId ?? response.headers.get('x-request-id') ?? undefined,
    });
  }

  return payload;
}

export const api = {
  get: (path, options) => apiRequest(path, { ...options, method: 'GET' }),
  post: (path, body, options) => apiRequest(path, { ...options, method: 'POST', body }),
  put: (path, body, options) => apiRequest(path, { ...options, method: 'PUT', body }),
  patch: (path, body, options) => apiRequest(path, { ...options, method: 'PATCH', body }),
  delete: (path, options) => apiRequest(path, { ...options, method: 'DELETE' }),
  /** Multipart upload of a single file under `field`. */
  upload: (path, file, { field = 'file', ...options } = {}) => {
    const form = new FormData();
    form.append(field, file);
    return apiRequest(path, { timeoutMs: 60_000, ...options, method: 'POST', body: form });
  },
};
