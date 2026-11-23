import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, apiRequest, resetCsrfToken } from '../src/lib/api/client.js';

beforeEach(() => resetCsrfToken());

const BASE = 'http://api.test/api/v1';

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

describe('apiRequest', () => {
  it('builds the URL, sends credentials and parses JSON', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: 'ok' }));
    vi.stubGlobal('fetch', fetchMock);

    const data = await apiRequest('/health', { baseUrl: BASE, query: { a: 1, skip: undefined } });

    expect(data).toEqual({ status: 'ok' });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`${BASE}/health?a=1`);
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('include');
    expect(init.body).toBeUndefined();
  });

  it('serialises JSON request bodies', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ csrfToken: 'tok' })) // CSRF token fetch
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    const data = await api.post('things', { name: 'Tripod' }, { baseUrl: BASE });

    expect(data).toBeNull();
    const [, init] = fetchMock.mock.calls[1];
    expect(init.method).toBe('POST');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.body).toBe('{"name":"Tripod"}');
  });

  it('turns the backend error envelope into an ApiError', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse(
          {
            error: { code: 'VALIDATION_ERROR', message: 'Request validation failed', details: [] },
            requestId: 'req-1',
          },
          422,
        ),
      ),
    );

    const error = await apiRequest('/x', { baseUrl: BASE }).catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 422,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      details: [],
      requestId: 'req-1',
    });
  });

  it('reports non-JSON failures with a generic message', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Bad gateway', { status: 502 })));

    const error = await apiRequest('/x', { baseUrl: BASE }).catch((e) => e);

    expect(error).toMatchObject({ status: 502, code: 'HTTP_ERROR' });
    expect(error.message).toMatch(/502/);
  });

  it('wraps network failures', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    const error = await apiRequest('/x', { baseUrl: BASE }).catch((e) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, code: 'NETWORK_ERROR' });
  });

  it('re-throws caller aborts unchanged', async () => {
    const abortError = new DOMException('Aborted', 'AbortError');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(abortError));
    const controller = new AbortController();
    controller.abort();

    await expect(apiRequest('/x', { baseUrl: BASE, signal: controller.signal })).rejects.toBe(
      abortError,
    );
  });
});

describe('CSRF handling', () => {
  const csrf = (token) => jsonResponse({ csrfToken: token });

  it('fetches a token once and sends it on state-changing requests only', async () => {
    const fetchMock = vi.fn(async (url) =>
      url.endsWith('/auth/csrf') ? csrf('tok-1') : new Response(null, { status: 204 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await api.get('/things', { baseUrl: BASE });
    await api.post('/things', {}, { baseUrl: BASE });
    await api.patch('/things/1', {}, { baseUrl: BASE });
    await api.delete('/things/1', { baseUrl: BASE });

    const urls = fetchMock.mock.calls.map(([url]) => url.replace(BASE, ''));
    expect(urls).toEqual(['/things', '/auth/csrf', '/things', '/things/1', '/things/1']);
    expect(fetchMock.mock.calls[0][1].headers['X-CSRF-Token']).toBeUndefined();
    for (const call of fetchMock.mock.calls.slice(2)) {
      expect(call[1].headers['X-CSRF-Token']).toBe('tok-1');
    }
  });

  it('refreshes the token and retries once after CSRF_INVALID', async () => {
    let tokens = 0;
    let posts = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        if (url.endsWith('/auth/csrf')) return csrf(`tok-${++tokens}`);
        posts += 1;
        return init.headers['X-CSRF-Token'] === 'tok-2'
          ? jsonResponse({ ok: true })
          : jsonResponse({ error: { code: 'CSRF_INVALID', message: 'Invalid' } }, 403);
      }),
    );

    await expect(api.post('/things', {}, { baseUrl: BASE })).resolves.toEqual({ ok: true });
    expect(posts).toBe(2);
  });

  it('does not retry other 403 errors', async () => {
    const fetchMock = vi.fn(async (url) =>
      url.endsWith('/auth/csrf')
        ? csrf('tok')
        : jsonResponse({ error: { code: 'FORBIDDEN', message: 'No' } }, 403),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(api.post('/things', {}, { baseUrl: BASE })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
