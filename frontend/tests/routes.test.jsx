import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { callsTo, customerUser, mockApi, vendorUser } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

const signedInAs = (user) => ({ 'GET /auth/me': { body: { user } } });

describe('application routes', () => {
  it('renders the customer home page with catalogue categories at /', async () => {
    mockApi({
      'GET /catalog/categories': {
        body: {
          items: [{ name: 'Cameras', slug: 'cameras', description: '', equipmentCount: 4 }],
        },
      },
    });
    renderApp('/');

    expect((await screen.findByRole('heading', { level: 1 })).textContent).toMatch(
      /Big moments\.\s*Less ownership\./,
    );
    expect(screen.getByRole('link', { name: 'Browse all equipment' }).getAttribute('href')).toBe(
      '/equipment',
    );
    const category = await screen.findByRole('link', { name: /Cameras/ });
    expect(category.getAttribute('href')).toBe('/equipment?category=cameras');
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeTruthy();
  });

  it('renders the not-found page inside the shell for unknown paths', async () => {
    mockApi();
    renderApp('/no/such/page');

    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    expect(screen.getByText('/no/such/page')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to RentFlow' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'rentflow home' })).toBeTruthy();
  });

  it('keeps the API/database indicator out of the storefront', async () => {
    const fetchMock = mockApi();
    renderApp('/');

    expect(await screen.findByRole('heading', { name: 'Find the right kit.' })).toBeTruthy();
    expect(screen.getByRole('contentinfo').textContent).toMatch(/Pakistan Standard Time \(PKT\)/);
    expect(screen.queryByTestId('api-status')).toBeNull();
    expect(callsTo(fetchMock, 'GET /health')).toHaveLength(0);
  });

  it('still reports backend connectivity in the vendor portal', async () => {
    const fetchMock = mockApi(signedInAs(vendorUser));
    renderApp('/vendor');

    expect(await screen.findByText('API online')).toBeTruthy();
    expect(callsTo(fetchMock, 'GET /health')).toHaveLength(1);
  });

  it('reports an unreachable backend in the vendor portal', async () => {
    mockApi({ ...signedInAs(vendorUser), 'GET /health': new TypeError('Failed to fetch') });
    renderApp('/vendor');

    expect(await screen.findByText('API unreachable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});

describe('protected routes', () => {
  it('sends signed-out visitors of the vendor portal to the staff sign-in page', async () => {
    mockApi();
    const { router } = renderApp('/vendor');

    expect(await screen.findByRole('heading', { name: 'Staff sign in' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/vendor/login');
    expect(router.state.location.state.from.pathname).toBe('/vendor');
    expect(screen.queryByText('Today’s operations')).toBeNull();
  });

  it('sends signed-out visitors of the customer account to customer sign-in', async () => {
    mockApi();
    const { router } = renderApp('/account');

    expect(await screen.findByRole('heading', { name: 'Welcome back' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/login');
  });

  it('shows the vendor portal placeholder to vendors', async () => {
    mockApi(signedInAs(vendorUser));
    renderApp('/vendor');

    expect(await screen.findByRole('heading', { name: 'Today’s operations' })).toBeTruthy();
    expect(screen.getByText('Vendor portal', { selector: 'p' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'RentFlow vendor portal' })).toBeTruthy();
  });

  it('denies customers access to the vendor portal', async () => {
    mockApi(signedInAs(customerUser));
    renderApp('/vendor');

    expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeTruthy();
    expect(screen.queryByText('Today’s operations')).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to your account' }).getAttribute('href')).toBe(
      '/account',
    );
  });

  it('denies vendors access to customer-only pages', async () => {
    mockApi(signedInAs(vendorUser));
    renderApp('/account');

    expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeTruthy();
  });

  it('shows a loading state while the session is being restored', async () => {
    let release;
    mockApi({
      'GET /auth/me': () =>
        new Promise((resolve) => {
          release = () => resolve({ body: { user: customerUser } });
        }),
    });
    renderApp('/account');

    expect(await screen.findByText(/Checking your session/)).toBeTruthy();
    release();
    expect(await screen.findByRole('heading', { name: 'Your profile' })).toBeTruthy();
  });
});
