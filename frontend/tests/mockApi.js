import { vi } from 'vitest';

export function jsonResponse(body, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: body === null ? {} : { 'Content-Type': 'application/json' },
  });
}

export const UNAUTHENTICATED = {
  status: 401,
  body: { error: { code: 'UNAUTHENTICATED', message: 'Authentication required' } },
};

export const customerUser = {
  id: '64b000000000000000000001',
  email: 'casey@example.test',
  fullName: 'Casey Customer',
  role: 'customer',
  status: 'active',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-01T10:00:00.000Z',
};

export const vendorUser = {
  ...customerUser,
  id: '64b000000000000000000002',
  email: 'val@example.test',
  fullName: 'Val Vendor',
  role: 'vendor',
};

/**
 * Stubs global fetch with a tiny route table keyed by "METHOD /path" (path
 * relative to /api/v1). A handler is a `{ status, body }` object, an Error to
 * simulate a network failure, or a function `(init) => { status, body }`.
 * Unlisted routes answer 404. Defaults: signed out, healthy API, a CSRF token.
 */
export function mockApi(handlers = {}) {
  const table = {
    'GET /health': { body: { status: 'ok', database: { state: 'connected', connected: true } } },
    'GET /auth/csrf': { body: { csrfToken: 'test-csrf-token' } },
    'GET /auth/me': UNAUTHENTICATED,
    'GET /catalog/categories': { body: { items: [] } },
    'GET /vendor/inventory/summary': {
      body: {
        categories: { active: 0, archived: 0 },
        equipment: { active: 0, archived: 0, activeWithoutAvailableUnits: 0 },
        units: { available: 0, maintenance: 0, retired: 0 },
      },
    },
    ...handlers,
  };

  const fetchMock = vi.fn(async (url, init = {}) => {
    const path = new URL(url).pathname.replace(/^\/api\/v1/, '');
    const handler = table[`${init.method ?? 'GET'} ${path}`];
    if (!handler) return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not mocked' } }, 404);
    if (handler instanceof Error) throw handler;

    const { status = 200, body = null } =
      typeof handler === 'function' ? await handler(init) : handler;
    return jsonResponse(body, status);
  });

  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Calls made to a given "METHOD /path". */
export function callsTo(fetchMock, key) {
  return fetchMock.mock.calls.filter(([url, init = {}]) => {
    const path = new URL(url).pathname.replace(/^\/api\/v1/, '');
    return `${init.method ?? 'GET'} ${path}` === key;
  });
}
