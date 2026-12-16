import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { categoryCover, packageCover } from '../src/components/storefront/assets.js';
import { customerUser, mockApi, vendorUser } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

/** Phase C1: Forest Editorial storefront foundation and homepage. */

const asCustomer = { 'GET /auth/me': { body: { user: customerUser } } };
const asVendor = { 'GET /auth/me': { body: { user: vendorUser } } };
const list = (items) => ({
  body: { items, pagination: { page: 1, limit: 8, total: items.length, totalPages: 1 } },
});
const drone = {
  slug: 'dji-mavic-3-pro',
  name: 'DJI Mavic 3 Pro',
  brand: 'DJI',
  category: { name: 'Drones', slug: 'drones' },
  pricing: { currency: 'PKR', dailyRate: 12000, hourlyRate: 2500, securityDeposit: 150000 },
  primaryImage: { url: '/uploads/equipment/drone.jpg' },
  availability: { inStock: true, availableUnits: 1 },
};
const tripod = {
  slug: 'manfrotto-504x',
  name: 'Manfrotto 504X video tripod',
  brand: 'Manfrotto',
  category: { name: 'Camera support', slug: 'camera-support' },
  pricing: { currency: 'PKR', dailyRate: 1500, hourlyRate: null, securityDeposit: 10000 },
  primaryImage: null,
  availability: { inStock: false, availableUnits: 0 },
};
const component = (slug, name, quantity, photo = null) => ({
  equipment: { slug, name, primaryImage: photo ? { url: photo } : null },
  quantity,
});
const eventKit = {
  slug: 'event-lighting-kit',
  name: 'Event lighting kit',
  description: 'Four RGB tubes for stage accents, plus a daylight key.',
  components: [
    component('nanlite-pavotube', 'Nanlite PavoTube II 30X kit', 4),
    component('aputure-600d', 'Aputure LS 600d Pro', 1),
  ],
  pricing: { currency: 'PKR', dailyRateTotal: 16000, securityDepositTotal: 100000 },
};
const vlogKit = {
  slug: 'travel-vlog-kit',
  name: 'Travel vlog kit',
  description: '',
  components: [component('sony-fx3', 'Sony FX3', 1, '/uploads/equipment/fx3.jpg')],
  pricing: { currency: 'PKR', dailyRateTotal: 9000, securityDepositTotal: 60000 },
};
const homeApi = (extra = {}) => ({
  'GET /catalog/categories': {
    body: {
      items: [
        { name: 'Drones', slug: 'drones', description: 'Aerial cameras.', equipmentCount: 1 },
        { name: 'Camera support', slug: 'camera-support', description: '', equipmentCount: 3 },
      ],
    },
  },
  'GET /catalog/equipment': list([drone, tripod]),
  'GET /catalog/packages': { body: { items: [eventKit, vlogKit] } },
  ...extra,
});

describe('editorial imagery mapping', () => {
  it('matches the approved covers to categories and packages, never to support gear', () => {
    for (const slug of ['cinema-cameras', 'lenses', 'lighting', 'audio', 'drones']) {
      expect(categoryCover({ slug, name: slug })?.src).toBeTruthy();
    }
    expect(categoryCover({ slug: 'camera-support', name: 'Camera support' })).toBeNull();
    expect(categoryCover({ slug: 'media-and-power', name: 'Media and power' })).toBeNull();
    expect(categoryCover({ slug: 'gimbals', name: 'Gimbals' })).toBeNull();
    expect(packageCover({ slug: 'interview-kit', name: 'Interview kit' })?.src).toBeTruthy();
    expect(
      packageCover({ slug: 'event-lighting-kit', name: 'Event lighting kit' })?.src,
    ).toBeTruthy();
    expect(packageCover({ slug: 'travel-vlog-kit', name: 'Travel vlog kit' })).toBeNull();
  });
});

describe('storefront homepage (Phase C1)', () => {
  it('scopes the storefront design to the customer shell only', async () => {
    mockApi(homeApi());
    const { container, unmount } = renderApp('/');
    await screen.findByRole('heading', { level: 1 });
    expect(container.querySelector('[data-portal="customer"]')).toBeTruthy();
    unmount();

    mockApi(asVendor);
    const vendor = renderApp('/vendor');
    await screen.findByRole('navigation', { name: 'Vendor portal' });
    expect(vendor.container.querySelector('[data-portal="customer"]')).toBeNull();
    expect(vendor.container.querySelector('[data-portal="vendor"]')).toBeTruthy();
  });

  it('renders the hero as real text with its actions and rental benefits', async () => {
    mockApi(homeApi());
    renderApp('/');

    const hero = (await screen.findByRole('heading', { level: 1 })).closest('section');
    expect(within(hero).getByRole('link', { name: 'Explore equipment' }).getAttribute('href')).toBe(
      '/equipment',
    );
    expect(within(hero).getByRole('link', { name: 'Browse packages' }).getAttribute('href')).toBe(
      '/packages',
    );
    const benefits = within(hero).getByRole('list', { name: 'Renting with RentFlow' });
    expect(within(benefits).getByText('Refundable deposits')).toBeTruthy();
    expect(within(benefits).getByText('Transparent pricing')).toBeTruthy();
  });

  it('shows real product data with rate periods and stock that is not date availability', async () => {
    mockApi(homeApi());
    renderApp('/');

    const showcase = (
      await screen.findByRole('heading', { name: 'Your next creative setup.' })
    ).closest('section');
    const card = (await within(showcase).findByRole('link', { name: 'DJI Mavic 3 Pro' })).closest(
      'li',
    );
    expect(card.textContent).toContain('DJI · Drones');
    expect(card.textContent).toMatch(/Rs\s?12,000 \/ day/);
    expect(card.textContent).toMatch(/Rs\s?2,500 \/ hour/);
    expect(within(card).getByText('In stock · 1 unit')).toBeTruthy();
    expect(within(card).getByRole('img', { name: 'DJI Mavic 3 Pro' })).toBeTruthy();

    const tripodCard = within(showcase)
      .getByRole('link', { name: 'Manfrotto 504X video tripod' })
      .closest('li');
    expect(within(tripodCard).getByText('Photo coming soon')).toBeTruthy();
    expect(within(tripodCard).getByText('Currently unavailable')).toBeTruthy();
    expect(tripodCard.textContent).not.toMatch(/\/ hour/);
    expect(within(showcase).getByText(/Availability for your exact dates is checked/)).toBeTruthy();
  });

  it('uses editorial covers where they match and real photos or a fallback otherwise', async () => {
    mockApi(homeApi());
    const { container } = renderApp('/');

    const drones = await screen.findByRole('link', { name: /Drones/ });
    expect(drones.getAttribute('href')).toBe('/equipment?category=drones');
    expect(drones.querySelector('picture source[type="image/webp"]')).toBeTruthy();
    expect(drones.textContent).toContain('1 item');
    const support = screen.getByRole('link', { name: /Camera support/ });
    expect(support.querySelector('picture')).toBeNull();
    expect(support.textContent).toContain('3 items');
    expect(container.querySelector('img[src*="unsplash"]')).toBeNull();
  });

  it('presents packages with their composition, rate and refundable deposit', async () => {
    mockApi(homeApi());
    renderApp('/');

    const section = (
      await screen.findByRole('heading', { name: 'Kits that work together.' })
    ).closest('section');
    const event = (
      await within(section).findByRole('link', { name: 'Event lighting kit' })
    ).closest('li');
    expect(event.textContent).toMatch(/4×\s*Nanlite PavoTube II 30X kit/);
    expect(event.textContent).toMatch(/Rs\s?16,000/);
    expect(event.textContent).toMatch(/\+ Rs\s?100,000 refundable deposit/);
    expect(event.querySelector('picture')).toBeTruthy();
    const vlog = within(section).getByRole('link', { name: 'Travel vlog kit' }).closest('li');
    expect(vlog.querySelector('picture')).toBeNull();
    expect(vlog.querySelector('img[src$="/uploads/equipment/fx3.jpg"]')).toBeTruthy();
    expect(within(section).getByText(/Photography is illustrative/)).toBeTruthy();
    expect(
      within(section).getByRole('link', { name: 'View all packages' }).getAttribute('href'),
    ).toBe('/packages');
  });

  it('offers the three real assistant entry points without a simulated chat', async () => {
    mockApi({ ...homeApi(), ...asCustomer });
    renderApp('/');

    const band = (
      await screen.findByRole('heading', { name: /Meet Flo, your event rental assistant/ })
    ).closest('section');
    const entries = ['Help me choose equipment', 'Build a rental package', 'Get rental support'];
    for (const name of entries) {
      expect((await within(band).findByRole('link', { name })).getAttribute('href')).toBe(
        '/assistant',
      );
    }
    expect(within(band).getByRole('link', { name: 'Ask Flo' }).getAttribute('href')).toBe(
      '/assistant',
    );
    expect(within(band).queryByRole('textbox')).toBeNull();
    expect(
      within(band)
        .getByRole('img', { name: /Flo with a laptop/ })
        .getAttribute('src'),
    ).toMatch(/meet-flo/);
  });

  it('groups footer destinations by visitor state, with PKT and staff sign-in', async () => {
    mockApi(homeApi());
    const { unmount } = renderApp('/');
    let footer = await screen.findByRole('contentinfo');
    expect(await within(footer).findByRole('link', { name: 'Staff sign in' })).toHaveProperty(
      'href',
      expect.stringMatching(/\/vendor\/login$/),
    );
    expect(within(footer).getByRole('link', { name: 'Create account' })).toBeTruthy();
    expect(within(footer).queryByRole('link', { name: 'My reservations' })).toBeNull();
    expect(footer.textContent).toMatch(/Pakistan Standard Time \(PKT\)/);
    unmount();

    mockApi({ ...homeApi(), ...asCustomer });
    renderApp('/');
    footer = await screen.findByRole('contentinfo');
    expect(
      (await within(footer).findByRole('link', { name: 'My reservations' })).getAttribute('href'),
    ).toBe('/account/reservations');
    expect(within(footer).queryByRole('link', { name: 'Staff sign in' })).toBeNull();
    expect(within(footer).queryByRole('link', { name: 'Sign in' })).toBeNull();
  });
});
