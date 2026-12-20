import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, onTestFinished } from 'vitest';
import { callsTo, customerUser, mockApi, vendorUser } from './mockApi.js';
import { renderApp } from './renderApp.jsx';
import { CART_ITEM, customerReservation, makeQuote, PERIOD, seedCart } from './rentalFixtures.js';

/** Phase 9B: customer storefront shell, homepage, catalogue, packages and cart. */

const asCustomer = { 'GET /auth/me': { body: { user: customerUser } } };
const asVendor = { 'GET /auth/me': { body: { user: vendorUser } } };
const bodyOf = (call) => JSON.parse(call[1].body);

const equipmentSummary = (overrides = {}) => ({
  slug: 'sony-a7-iv',
  name: 'Sony A7 IV',
  brand: 'Sony',
  model: 'ILCE-7M4',
  category: { name: 'Cameras', slug: 'cameras' },
  pricing: { currency: 'PKR', dailyRate: 6500, hourlyRate: 1200, securityDeposit: 50000 },
  primaryImage: { url: '/uploads/equipment/a.png' },
  availability: { inStock: true, availableUnits: 2 },
  ...overrides,
});
const list = (items) => ({
  body: {
    items,
    pagination: { page: 1, limit: 12, total: items.length, totalPages: 1 },
    category: null,
  },
});
const interviewKit = {
  slug: 'interview-kit',
  name: 'Interview kit',
  description: 'Camera, light and microphones.',
  components: [
    {
      equipment: {
        slug: 'sony-a7-iv',
        name: 'Sony A7 IV',
        brand: 'Sony',
        model: 'ILCE-7M4',
        primaryImage: { url: '/uploads/equipment/a.png' },
      },
      quantity: 1,
    },
    {
      equipment: { slug: 'aputure-600d', name: 'Aputure 600d', primaryImage: null },
      quantity: 2,
    },
  ],
  pricing: { currency: 'PKR', dailyRateTotal: 18500, securityDepositTotal: 90000 },
};

describe('customer shell', () => {
  it('shows the shared navigation and ordered account controls on customer pages', async () => {
    mockApi({ 'GET /catalog/equipment': list([]) });
    renderApp('/equipment');

    // The shell header is the first banner (page headers inside <main> are not landmarks in browsers).
    const header = (await screen.findAllByRole('banner'))[0];
    const controls = within(header);
    const nav = within(controls.getByRole('navigation', { name: 'Primary' }));
    const links = nav.getAllByRole('link');
    expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['Home', '/'],
      ['Equipments', '/equipment'],
      ['Packages', '/packages'],
      ['Contact Us', '/contact'],
    ]);
    expect(nav.getByRole('link', { name: 'Equipments' }).getAttribute('aria-current')).toBe('page');
    const bell = controls.getByRole('link', { name: 'Notifications' });
    const bag = controls.getByRole('link', { name: 'Rental cart' });
    const profile = controls.getByRole('button', { name: 'Profile' });
    expect(bell.compareDocumentPosition(bag) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bag.compareDocumentPosition(profile) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(profile);
    expect(controls.getByRole('menuitem', { name: 'Sign in' }).getAttribute('href')).toBe('/login');
    expect(controls.getByRole('link', { name: 'rentflow home' }).getAttribute('href')).toBe('/');
    expect(screen.getByRole('link', { name: 'Skip to content' }).getAttribute('href')).toBe(
      '#main',
    );
    fireEvent.click(nav.getByRole('link', { name: 'Contact Us' }));
    await waitFor(() =>
      expect(nav.getByRole('link', { name: 'Contact Us' }).getAttribute('aria-current')).toBe(
        'page',
      ),
    );
  });

  it('shows the actual cart count (equipment + packages)', async () => {
    seedCart({
      items: [CART_ITEM],
      packages: [{ slug: 'interview-kit', name: 'Interview kit', quantity: 1 }],
    });
    mockApi({ 'GET /catalog/equipment': list([]) });
    renderApp('/equipment');

    const cart = await screen.findByRole('link', { name: 'Rental cart, 3 items' });
    expect(cart.getAttribute('href')).toBe('/rental');
    expect(within(cart).getByTestId('cart-count').textContent).toBe('3');
  });

  it('opens the mobile navigation drawer and closes it after navigating', async () => {
    mockApi({
      'GET /catalog/equipment': list([]),
      'GET /catalog/packages': { body: { items: [] } },
    });
    const { router } = renderApp('/equipment');

    fireEvent.click(await screen.findByRole('button', { name: 'Open menu' }));
    const drawer = screen.getByRole('dialog', { name: 'Menu' });
    const mobileNav = within(drawer).getByRole('navigation', { name: 'Mobile' });
    expect(
      within(mobileNav)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toEqual(['Home', 'Equipments', 'Packages', 'Contact Us']);

    fireEvent.click(within(mobileNav).getByRole('link', { name: 'Packages' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/packages'));
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Mobile' })).toBeNull());
  });

  it('gives signed-in customers an account menu with their existing account pages', async () => {
    mockApi({ ...asCustomer, 'GET /catalog/equipment': list([]) });
    renderApp('/equipment');

    fireEvent.click(await screen.findByRole('button', { name: /Casey Customer/ }));
    const menu = screen.getByRole('menu', { name: 'Profile for Casey Customer' });
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'My reservations',
      'Wishlist',
      'Notifications',
      'Availability alerts',
      'Support',
      'Profile',
      'Sign out',
    ]);
    expect(items[0].getAttribute('href')).toBe('/account/reservations');

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    const accountActions = within(screen.getByRole('dialog', { name: 'Menu' })).getByRole(
      'navigation',
      { name: 'Account actions' },
    );
    expect(
      within(accountActions).getByRole('link', { name: 'Messages' }).getAttribute('href'),
    ).toBe('/account/messages');
    expect(within(accountActions).queryByRole('link', { name: 'Notifications' })).toBeNull();
  });

  it('keeps the customer header out of the vendor portal', async () => {
    mockApi(asVendor);
    renderApp('/vendor');

    expect(await screen.findByRole('heading', { name: 'Today’s operations' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Vendor portal' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Ask RentFlow' })).toBeNull();
    expect(screen.queryByRole('link', { name: /^Rental cart/ })).toBeNull();
  });
});

describe('homepage', () => {
  it('builds every section from real catalogue data', async () => {
    mockApi({
      'GET /catalog/categories': {
        body: { items: [{ name: 'Cameras', slug: 'cameras', description: '', equipmentCount: 1 }] },
      },
      'GET /catalog/equipment': list([equipmentSummary()]),
      'GET /catalog/packages': { body: { items: [interviewKit] } },
    });
    renderApp('/');

    expect(await screen.findByRole('link', { name: /Cameras/ })).toHaveProperty(
      'href',
      expect.stringMatching(/\/equipment\?category=cameras$/),
    );
    expect(screen.getByRole('link', { name: 'Explore equipment' }).getAttribute('href')).toBe(
      '/equipment',
    );
    expect(screen.getByRole('link', { name: 'Browse packages' }).getAttribute('href')).toBe(
      '/packages',
    );
    const selection = screen
      .getByRole('heading', { name: 'Your next creative setup.' })
      .closest('section');
    expect(
      (await within(selection).findByRole('link', { name: 'Sony A7 IV' })).getAttribute('href'),
    ).toBe('/equipment/sony-a7-iv');
    expect((await screen.findByRole('link', { name: 'Interview kit' })).getAttribute('href')).toBe(
      '/packages/interview-kit',
    );
    const steps = screen.getByRole('heading', { name: 'From idea to reality.' }).closest('section');
    expect(within(steps).getByText(/You are told the moment it is confirmed/)).toBeTruthy();
    expect(within(steps).getByText(/no card payment is taken online/)).toBeTruthy();
    expect(within(steps).getByText(/deposit is settled after the return inspection/)).toBeTruthy();
  });

  it('does not offer the assistant when AI is disabled for a signed-in customer', async () => {
    mockApi({
      ...asCustomer,
      'GET /catalog/equipment': list([]),
      'GET /catalog/packages': { body: { items: [] } },
      'GET /customer/ai/status': { body: { status: { enabled: false } } },
    });
    renderApp('/');

    expect(await screen.findByText(/The assistant is unavailable right now/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Help me choose equipment' })).toBeNull();
  });

  it('tells signed-out visitors the assistant needs a customer account', async () => {
    mockApi({
      'GET /catalog/equipment': list([]),
      'GET /catalog/packages': { body: { items: [] } },
    });
    renderApp('/');

    expect(await screen.findByText('Sign in with a customer account to use it.')).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Help me choose equipment' }).getAttribute('href'),
    ).toBe('/assistant');
  });
});

describe('catalogue', () => {
  it('falls back to a placeholder when a product photo fails to load', async () => {
    mockApi({ 'GET /catalog/equipment': list([equipmentSummary()]) });
    renderApp('/equipment');

    const tile = (await screen.findByRole('heading', { name: 'Sony A7 IV' })).closest('li');
    fireEvent.error(within(tile).getByRole('img', { name: 'Sony A7 IV' }));
    expect(within(tile).getByText('No photo')).toBeTruthy();
  });

  it('shows the actual result count and filters by category from the phone drawer', async () => {
    const fetchMock = mockApi({
      'GET /catalog/categories': {
        body: {
          items: [{ name: 'Lighting', slug: 'lighting', description: '', equipmentCount: 4 }],
        },
      },
      'GET /catalog/equipment': list([equipmentSummary()]),
    });
    // The filter drawer only opens on phone and tablet widths.
    const desktopMatchMedia = window.matchMedia;
    window.matchMedia = (query) => ({
      matches: query.includes('max-width'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    });
    onTestFinished(() => {
      window.matchMedia = desktopMatchMedia;
    });
    const { router } = renderApp('/equipment');

    expect(await screen.findByText('1 item found')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Filters/ }));
    const drawer = screen.getByRole('dialog', { name: 'Filters' });
    fireEvent.click(await within(drawer).findByRole('checkbox', { name: /^Lighting/ }));
    await waitFor(() => expect(router.state.location.searchStr).toBe('?category=lighting'));
    const last = callsTo(fetchMock, 'GET /catalog/equipment').at(-1)[0];
    expect(String(last)).toMatch(/category=lighting/);
  });
});

describe('equipment details', () => {
  it('distinguishes stock from date availability and offers the waitlist when booked', async () => {
    seedCart({ period: PERIOD });
    mockApi({
      ...asCustomer,
      'GET /catalog/equipment/sony-a7-iv': {
        body: {
          equipment: {
            ...equipmentSummary(),
            description: '',
            specifications: [],
            includedAccessories: [],
            images: [],
          },
        },
      },
      'GET /catalog/equipment/sony-a7-iv/calendar': {
        body: { equipment: {}, month: '2099-01', timeZone: 'Asia/Karachi', days: [] },
      },
      'GET /catalog/equipment': list([]),
      'POST /catalog/quotes': {
        body: {
          quote: makeQuote({
            available: false,
            availability: [
              {
                equipment: { slug: 'sony-a7-iv', name: 'Sony A7 IV' },
                requestedQuantity: 1,
                availableQuantity: 0,
                available: false,
              },
            ],
          }),
        },
      },
    });
    renderApp('/equipment/sony-a7-iv');

    expect(await screen.findByText('In stock · 2 units')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check availability' }));
    const status = (await screen.findByText('Fully booked for these dates')).closest(
      '[role="status"]',
    );
    expect(within(status).getByText('Rental charges')).toBeTruthy();
    expect(within(status).getByText('Refundable deposit')).toBeTruthy();
    expect(within(status).getByText('Total payable')).toBeTruthy();
    expect(within(status).getByRole('button', { name: 'Notify me when available' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add to rental' }).disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'Find alternatives' }).getAttribute('href')).toBe(
      '/assistant',
    );
  });
});

describe('package catalogue', () => {
  it('keeps the package cards and filters real packages by category, price and search', async () => {
    const lightingKit = {
      ...interviewKit,
      name: 'Lighting kit',
      slug: 'lighting-kit',
      components: [
        {
          equipment: {
            ...interviewKit.components[1].equipment,
            category: { name: 'Lighting', slug: 'lighting' },
          },
          quantity: 2,
        },
      ],
      pricing: { ...interviewKit.pricing, dailyRateTotal: 8500 },
    };
    const cameraKit = {
      ...interviewKit,
      components: [
        {
          equipment: {
            ...interviewKit.components[0].equipment,
            category: { name: 'Cameras', slug: 'cameras' },
          },
          quantity: 1,
        },
      ],
    };
    mockApi({ 'GET /catalog/packages': { body: { items: [cameraKit, lightingKit] } } });
    renderApp('/packages');

    expect(await screen.findByText('2 packages found')).toBeTruthy();
    const results = within(screen.getByRole('region', { name: 'Package results' }));
    const card = results.getByRole('heading', { name: 'Interview kit' }).closest('li');
    expect(within(card).getByRole('link', { name: 'Interview kit' }).getAttribute('href')).toBe(
      '/packages/interview-kit',
    );
    expect(within(card).getByText(/90,000 refundable deposit/)).toBeTruthy();
    expect(
      within(card).getByRole('button', { name: 'Save Interview kit to your wishlist' }),
    ).toBeTruthy();
    const nav = within(screen.getByRole('navigation', { name: 'Primary' }));
    expect(nav.getByRole('link', { name: 'Packages' }).getAttribute('aria-current')).toBe('page');

    fireEvent.change(results.getByLabelText('Sort by'), { target: { value: 'price-asc' } });
    await waitFor(() =>
      expect(results.getAllByRole('heading', { name: /kit$/ })[0].textContent).toBe('Lighting kit'),
    );

    const filters = within(screen.getByRole('complementary', { name: 'Filters' }));
    fireEvent.click(filters.getByRole('radio', { name: 'Cameras (1)' }));
    await waitFor(() => expect(results.queryByRole('link', { name: 'Lighting kit' })).toBeNull());

    fireEvent.click(filters.getByRole('button', { name: 'Clear all' }));
    await results.findByText('2 packages found');
    const maxPrice = filters.getByLabelText('Maximum rental price');
    fireEvent.change(maxPrice, { target: { value: '10000' } });
    fireEvent.blur(maxPrice);
    await waitFor(() => expect(results.queryByRole('link', { name: 'Interview kit' })).toBeNull());

    fireEvent.change(results.getByLabelText('Search packages'), { target: { value: 'unmatched' } });
    expect(await results.findByText('No packages match your filters')).toBeTruthy();
  });
});

describe('package details', () => {
  const packageRoutes = (quote) => ({
    'GET /catalog/packages/interview-kit': { body: { package: interviewKit } },
    'POST /catalog/quotes': { body: { quote } },
  });

  it('explains when one unavailable item blocks the complete package', async () => {
    seedCart({ period: PERIOD });
    const fetchMock = mockApi(
      packageRoutes(
        makeQuote({
          available: false,
          availability: [
            {
              equipment: { slug: 'sony-a7-iv', name: 'Sony A7 IV' },
              requestedQuantity: 1,
              availableQuantity: 1,
              available: true,
            },
            {
              equipment: { slug: 'aputure-600d', name: 'Aputure 600d' },
              requestedQuantity: 2,
              availableQuantity: 1,
              available: false,
            },
          ],
        }),
      ),
    );
    renderApp('/packages/interview-kit');

    fireEvent.click(await screen.findByRole('button', { name: 'Check availability' }));
    expect(await screen.findByText(/complete package can’t be reserved/)).toBeTruthy();
    expect(screen.getByText('Only 1 available for these dates')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Sign in to get an availability alert' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add package to rental' }).disabled).toBe(true);
    expect(bodyOf(callsTo(fetchMock, 'POST /catalog/quotes')[0])).toMatchObject({
      items: [],
      packages: [{ package: 'interview-kit', quantity: 1 }],
    });
  });

  it('adds an available package to the rental and updates the cart count', async () => {
    seedCart({ period: PERIOD });
    mockApi(packageRoutes(makeQuote()));
    renderApp('/packages/interview-kit');

    expect(await screen.findByRole('heading', { level: 1, name: 'Interview kit' })).toBeTruthy();
    expect(screen.getByText('× 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Check availability' }));
    expect(
      await screen.findByText('Every item in this package is available for these dates'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add package to rental' }));
    expect(
      await screen.findByRole('link', { name: /Added — choose dates and review \(1\)/ }),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Rental cart, 1 item' })).toBeTruthy();
  });
});

describe('rental cart and submission', () => {
  it('flags conflicts on the row and in the quote, with waitlist and alternatives', async () => {
    seedCart({ items: [CART_ITEM] });
    mockApi({
      ...asCustomer,
      'POST /catalog/quotes': { body: { quote: makeQuote({ available: false }) } },
    });
    renderApp('/rental');

    expect(await screen.findByText(/Not everything is available for these dates/)).toBeTruthy();
    expect(screen.getByText('Not available in this quantity for your dates')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Notify me when available' })).toBeTruthy();
    expect(
      screen.getByRole('link', { name: 'Find alternatives to Sony A7 IV' }).getAttribute('href'),
    ).toBe('/assistant');
    expect(screen.getByRole('button', { name: 'Submit reservation request' }).disabled).toBe(true);
    expect(screen.getByRole('link', { name: 'Check missing essentials' })).toBeTruthy();
  });

  it('reports a pending (not confirmed) reservation with its reference after submitting', async () => {
    seedCart({ items: [CART_ITEM] });
    mockApi({
      ...asCustomer,
      'POST /catalog/quotes': { body: { quote: makeQuote() } },
      'POST /customer/reservations': {
        status: 201,
        body: { reservation: customerReservation() },
      },
      'GET /customer/reservations/RF-ABC234': {
        body: { reservation: customerReservation() },
      },
    });
    renderApp('/rental');

    // Submitting is only possible once the authoritative quote has loaded.
    await screen.findByTestId('total-payable');
    fireEvent.click(screen.getByRole('button', { name: 'Submit reservation request' }));
    const banner = (await screen.findByText('Reservation request received')).closest(
      '[role="status"]',
    );
    expect(within(banner).getByText('RF-ABC234')).toBeTruthy();
    expect(within(banner).getByText('Awaiting confirmation')).toBeTruthy();
    expect(within(banner).getByText(/It is not confirmed yet/)).toBeTruthy();
    expect(within(banner).queryByText(/^Confirmed$/)).toBeNull();
    expect(screen.queryByRole('link', { name: /^Rental cart, / })).toBeNull();
  });
});
