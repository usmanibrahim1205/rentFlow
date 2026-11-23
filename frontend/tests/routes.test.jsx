import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/routes.jsx';

function renderAt(path) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  return render(<RouterProvider router={router} />);
}

function stubHealth(response) {
  const fetchMock = vi.fn().mockImplementation(async () =>
    response instanceof Error
      ? Promise.reject(response)
      : new Response(JSON.stringify(response), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const HEALTHY = { status: 'ok', database: { state: 'connected', connected: true } };

describe('application routes', () => {
  it('renders the customer portal placeholder at /', async () => {
    stubHealth(HEALTHY);
    renderAt('/');

    expect(await screen.findByText('Customer portal')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/equipment rentals/i);
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeTruthy();
  });

  it('renders the vendor portal placeholder at /vendor', async () => {
    stubHealth(HEALTHY);
    renderAt('/vendor');

    expect(await screen.findByText('Vendor portal', { selector: 'p' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Business overview' })).toBeTruthy();
  });

  it('renders the not-found page inside the shell for unknown paths', async () => {
    stubHealth(HEALTHY);
    renderAt('/no/such/page');

    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(screen.getByText('/no/such/page')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'RentFlow' })).toBeTruthy();
  });

  it('shows backend connectivity in the footer', async () => {
    const fetchMock = stubHealth(HEALTHY);
    renderAt('/');

    expect((await screen.findByText(/API online/)).textContent).toBe(
      'API online · Database connected',
    );
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/v1\/health$/);
  });

  it('reports an unreachable backend', async () => {
    stubHealth(new TypeError('Failed to fetch'));
    renderAt('/');

    expect(await screen.findByText('API unreachable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
