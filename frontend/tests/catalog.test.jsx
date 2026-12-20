import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

const queryOf = (call) => Object.fromEntries(new URL(call[0]).searchParams);

const summary = (overrides = {}) => ({
  slug: 'sony-a7-iv',
  name: 'Sony A7 IV',
  brand: 'Sony',
  model: 'ILCE-7M4',
  category: { name: 'Cameras', slug: 'cameras' },
  pricing: { currency: 'PKR', dailyRate: 6500, hourlyRate: 1200, securityDeposit: 50000 },
  primaryImage: { url: '/uploads/equipment/a.png' },
  availability: { inStock: true, availableUnits: 2 },
  rating: { average: 4.8, count: 12 },
  ...overrides,
});

const listResponse = (items, extra = {}) => ({
  body: {
    items,
    pagination: { page: 1, limit: 12, total: items.length, totalPages: 1 },
    category: null,
    ...extra,
  },
});

const categories = {
  body: {
    items: [
      { name: 'Cameras', slug: 'cameras', description: '', equipmentCount: 2 },
      { name: 'Lighting', slug: 'lighting', description: '', equipmentCount: 1 },
    ],
    facets: {
      minPrice: 3500,
      maxPrice: 9000,
      availableCount: 2,
      brands: [{ name: 'Sony', count: 2 }],
    },
  },
};

describe('public catalogue', () => {
  it('lists equipment with price and stock, without signing in', async () => {
    mockApi({
      'GET /catalog/categories': categories,
      'GET /catalog/equipment': listResponse([
        summary(),
        summary({
          slug: 'godox-sl60',
          name: 'Godox SL60',
          primaryImage: null,
          availability: { inStock: false, availableUnits: 0 },
        }),
      ]),
    });
    renderApp('/equipment');

    const sony = (await screen.findByRole('heading', { name: 'Sony A7 IV' })).closest('li');
    expect(screen.queryByRole('navigation', { name: 'Category shortcuts' })).toBeNull();
    expect(screen.queryByLabelText('Search equipment')).toBeNull();
    expect(screen.getByLabelText('Filter equipment')).toBeTruthy();
    expect(
      within(sony).getByRole('link', { name: 'View Equipment: Sony A7 IV' }).getAttribute('href'),
    ).toBe('/equipment/sony-a7-iv');
    expect(within(sony).getByText(/6,500/)).toBeTruthy();
    expect(within(sony).getByText('Available')).toBeTruthy();
    expect(within(sony).getByText('4.8')).toBeTruthy();
    expect(within(sony).getByText('(12)')).toBeTruthy();
    expect(
      within(sony).getByRole('button', { name: 'Save Sony A7 IV to your wishlist' }),
    ).toBeTruthy();
    expect(within(sony).getByRole('img').getAttribute('src')).toMatch(
      /^http:\/\/localhost:5000\/uploads\/equipment\/a\.png$/,
    );

    const godox = screen.getByRole('heading', { name: 'Godox SL60' }).closest('li');
    expect(within(godox).getByText('Unavailable')).toBeTruthy();
    expect(within(godox).getByText('No photo')).toBeTruthy();
  });

  it('combines filters across the API and preserves the list view when cleared', async () => {
    const fetchMock = mockApi({
      'GET /catalog/categories': categories,
      'GET /catalog/equipment': listResponse([summary()]),
    });
    renderApp('/equipment');
    await screen.findByRole('heading', { name: 'Sony A7 IV' });
    const last = () => queryOf(callsTo(fetchMock, 'GET /catalog/equipment').at(-1));

    const filters = within(screen.getByRole('complementary', { name: 'Filters' }));
    fireEvent.click(await filters.findByRole('checkbox', { name: /^Lighting/ }));
    await waitFor(() => expect(last().category).toBe('lighting'));

    fireEvent.click(filters.getByRole('checkbox', { name: /^Cameras/ }));
    await waitFor(() => expect(last().category).toBe('lighting,cameras'));
    fireEvent.click(filters.getByRole('checkbox', { name: /^Available now/ }));
    await waitFor(() => expect(last().stock).toBe('available'));

    fireEvent.change(screen.getByLabelText('Filter equipment'), { target: { value: 'godox' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(last()).toMatchObject({
        category: 'lighting,cameras',
        stock: 'available',
        search: 'godox',
      }),
    );

    fireEvent.click(filters.getByText('Brand', { selector: 'summary span' }));
    fireEvent.change(filters.getByLabelText('Brand'), { target: { value: 'Sony' } });
    await waitFor(() => expect(last().brand).toBe('Sony'));
    const minPrice = filters.getByLabelText('Minimum rental price');
    fireEvent.change(minPrice, { target: { value: '4500' } });
    fireEvent.blur(minPrice);
    await waitFor(() => expect(last().minPrice).toBe('4500'));
    const [priceSlider] = filters.getAllByRole('slider');
    expect(filters.getAllByRole('slider')).toHaveLength(1);
    fireEvent.change(priceSlider, { target: { value: '7000' } });
    await waitFor(() => expect(last().maxPrice).toBe('7000'));

    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'price-asc' } });
    await waitFor(() => expect(last().sort).toBe('price-asc'));

    fireEvent.click(screen.getByRole('button', { name: 'List view' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'List view' }).getAttribute('aria-pressed')).toBe(
        'true',
      ),
    );
    fireEvent.click(filters.getByRole('button', { name: 'Clear all' }));
    await waitFor(() => expect(filters.getByLabelText('Brand').value).toBe(''));
    expect(screen.getByRole('button', { name: 'List view' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });

  it('shows the category name when browsing a category, and an empty state', async () => {
    mockApi({
      'GET /catalog/categories': categories,
      'GET /catalog/equipment': listResponse([], {
        category: { name: 'Lighting', slug: 'lighting', description: 'Lights and modifiers' },
      }),
    });
    renderApp('/equipment?category=lighting');

    expect(await screen.findByRole('heading', { level: 1, name: 'Lighting' })).toBeTruthy();
    expect(screen.getByText('Lights and modifiers')).toBeTruthy();
    expect(await screen.findByText('No equipment found')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeTruthy();
  });
});

describe('public equipment page', () => {
  const detail = {
    ...summary(),
    description: 'Hybrid full-frame camera.',
    specifications: [
      { key: 'Sensor', value: '33 MP' },
      { key: 'Mount', value: 'Sony E' },
    ],
    includedAccessories: ['Battery', 'Charger'],
    images: [
      { url: '/uploads/equipment/a.png', isPrimary: true },
      { url: '/uploads/equipment/b.png', isPrimary: false },
    ],
  };

  it('shows pricing, deposit, stock, gallery, specifications and accessories', async () => {
    mockApi({ 'GET /catalog/equipment/sony-a7-iv': { body: { equipment: detail } } });
    renderApp('/equipment/sony-a7-iv');

    expect(await screen.findByRole('heading', { level: 1, name: 'Sony A7 IV' })).toBeTruthy();
    expect(screen.getByText('Per day').nextSibling.textContent).toMatch(/6,500/);
    expect(screen.getByText('Per hour').nextSibling.textContent).toMatch(/1,200/);
    expect(screen.getByText('Refundable security deposit').nextSibling.textContent).toMatch(
      /50,000/,
    );
    expect(screen.getByText('In stock · 2 units')).toBeTruthy();
    expect(screen.getByText('Sony E')).toBeTruthy();
    expect(screen.getByText('Charger')).toBeTruthy();
    expect(screen.getByText('Hybrid full-frame camera.')).toBeTruthy();

    const main = screen.getByAltText('Sony A7 IV');
    expect(main.getAttribute('src')).toMatch(/a\.png$/);
    fireEvent.click(screen.getByRole('button', { name: 'Show photo 2' }));
    expect(screen.getByAltText('Sony A7 IV').getAttribute('src')).toMatch(/b\.png$/);
  });

  it('offers the real reservation flow instead of the old placeholder', async () => {
    mockApi({
      'GET /catalog/equipment/sony-a7-iv': { body: { equipment: detail } },
      'GET /catalog/equipment/sony-a7-iv/calendar': {
        body: {
          equipment: { slug: 'sony-a7-iv', name: 'Sony A7 IV' },
          month: '2099-01',
          timeZone: 'Asia/Karachi',
          days: [],
        },
      },
    });
    renderApp('/equipment/sony-a7-iv');

    expect(await screen.findByRole('heading', { name: 'Rent this equipment' })).toBeTruthy();
    expect(screen.getByLabelText('Pickup')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Check availability' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Availability' })).toBeTruthy();
    expect(screen.queryByText(/coming soon|Phase 4/)).toBeNull();
  });

  it('shows the not-found page for unknown or hidden equipment', async () => {
    mockApi({
      'GET /catalog/equipment/hidden-item': {
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'Equipment not found' } },
      },
    });
    renderApp('/equipment/hidden-item');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
  });
});
