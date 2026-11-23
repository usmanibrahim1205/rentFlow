import { describe, expect, it, vi } from 'vitest';
import { api, ApiError, apiRequest } from '../src/lib/api/client.js';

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
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    const data = await api.post('things', { name: 'Tripod' }, { baseUrl: BASE });

    expect(data).toBeNull();
    const [, init] = fetchMock.mock.calls[0];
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
