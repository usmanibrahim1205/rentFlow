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

/**
 * Sends a request to the RentFlow API.
 * Resolves with the parsed response body, or rejects with an ApiError.
 * Aborts made through the caller's `signal` are re-thrown unchanged.
 */
export async function apiRequest(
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

  let response;
  try {
    response = await fetch(buildUrl(baseUrl, path, query), {
      method,
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        ...(body !== undefined && { 'Content-Type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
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
};
