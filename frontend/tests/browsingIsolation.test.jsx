import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { readGuestRecent, addGuestRecent } from '../src/features/browsing/browsingStorage.js';
import { callsTo, customerUser, mockApi, UNAUTHENTICATED } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

/**
 * Batch A close-out: wishlist and recently viewed never cross accounts on one device —
 * not through the query cache on an account switch, and not through the guest history.
 */

const alice = { ...customerUser, id: '64b0000000000000000000a1', fullName: 'Alice Account' };
const bob = { ...customerUser, id: '64b0000000000000000000b2', fullName: 'Bob Account' };

const savedBy = (name) => ({
  items: [
    {
      id: `w-${name}`,
      kind: 'equipment',
      state: 'unavailable',
      name,
      savedAt: '2026-12-01T10:00:00Z',
    },
  ],
  limit: 100,
});

afterEach(() => localStorage.clear());

describe('browsing data across account switches', () => {
  it('shows only the signed-in account’s wishlist after signing out and in as someone else', async () => {
    let current = alice;
    mockApi({
      'GET /auth/me': () => (current ? { body: { user: current } } : UNAUTHENTICATED),
      'POST /auth/logout': () => {
        current = null;
        return { status: 204 };
      },
      'POST /auth/login': () => {
        current = bob;
        return { body: { user: bob } };
      },
      'GET /customer/wishlist': () =>
        current === alice
          ? { body: savedBy('Alice private drill') }
          : current === bob
            ? { body: savedBy('Bob tripod') }
            : UNAUTHENTICATED,
      'GET /customer/recently-viewed': { body: { items: [], limit: 20, retentionDays: 90 } },
    });
    const { router } = renderApp('/account/wishlist');
    expect(await screen.findByText('Alice private drill')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Alice Account/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    // Signed out: the profile button no longer names the account.
    await within(screen.getByRole('banner')).findByRole('button', { name: 'Profile' });

    await router.navigate({ to: '/login' });
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'bob@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Password'), {
      target: { value: 'correct horse battery' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('button', { name: /Bob Account/ });

    await router.navigate({ to: '/account/wishlist' });
    expect(await screen.findByText('Bob tripod')).toBeTruthy();
    expect(screen.queryByText('Alice private drill')).toBeNull();
  });

  it('moves guest history into the account that signs in and deletes it from the device, even if the merge fails', async () => {
    addGuestRecent('equipment', 'guest-viewed-drill');
    const fetchMock = mockApi({
      'GET /auth/me': { body: { user: alice } },
      'POST /customer/recently-viewed/merge': new Error('network down'),
      'GET /customer/recently-viewed': { body: { items: [], limit: 20, retentionDays: 90 } },
      'GET /customer/wishlist': { body: { items: [], limit: 100 } },
    });
    renderApp('/account/wishlist');
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /customer/recently-viewed/merge')).toHaveLength(1),
    );
    const [, init] = callsTo(fetchMock, 'POST /customer/recently-viewed/merge')[0];
    expect(JSON.parse(init.body).items).toEqual([
      expect.objectContaining({ kind: 'equipment', slug: 'guest-viewed-drill' }),
    ]);
    // Gone from this browser regardless of the failed request: a later account on this
    // device can never receive it.
    expect(readGuestRecent()).toEqual([]);
  });

  it('a signed-in customer’s views go to their account, never to the device', async () => {
    const detail = {
      slug: 'some-drill',
      name: 'Some Drill',
      brand: 'Bosch',
      model: 'GSB',
      category: { name: 'Tools', slug: 'tools' },
      pricing: { currency: 'PKR', dailyRate: 1500, hourlyRate: null, securityDeposit: 5000 },
      primaryImage: null,
      availability: { inStock: true, availableUnits: 1 },
      description: '',
      specifications: [],
      includedAccessories: [],
      images: [],
    };
    const fetchMock = mockApi({
      'GET /auth/me': { body: { user: alice } },
      'GET /catalog/equipment/some-drill': { body: { equipment: detail } },
      'POST /customer/recently-viewed': { status: 204 },
      'GET /customer/recently-viewed': { body: { items: [], limit: 20, retentionDays: 90 } },
      'GET /customer/wishlist': { body: { items: [], limit: 100 } },
    });
    renderApp('/equipment/some-drill');
    await screen.findByRole('heading', { level: 1, name: 'Some Drill' });
    await waitFor(() =>
      expect(callsTo(fetchMock, 'POST /customer/recently-viewed')).toHaveLength(1),
    );
    expect(readGuestRecent()).toEqual([]);
  });
});
