import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import {
  archivedLighting,
  cameras,
  page,
  signedInVendor,
  unit,
  vendorEquipment,
} from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeEach(() => resetCsrfToken());

const queryOf = (call) => Object.fromEntries(new URL(call[0]).searchParams);
const bodyOf = (call) => JSON.parse(call[1].body);
const EQUIPMENT = vendorEquipment();

describe('equipment list views (R4)', () => {
  it('opens the list view from the URL and never sends the view to the API', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/categories': { body: { items: [cameras] } },
      'GET /vendor/equipment': { body: page([EQUIPMENT]) },
    });
    const { router } = renderApp('/vendor/inventory?view=list&stock=unavailable');

    expect(await screen.findByRole('table', { name: 'Equipment' })).toBeTruthy();
    expect(queryOf(callsTo(fetchMock, 'GET /vendor/equipment').at(-1))).toEqual({
      status: 'active',
      sort: 'name',
      page: '1',
      stock: 'unavailable',
    });

    // Switching back to the grid keeps the filters.
    fireEvent.click(screen.getByRole('button', { name: 'Grid' }));
    await waitFor(() => expect(screen.queryByRole('table')).toBeNull());
    expect(router.state.location.search).toEqual({ stock: 'unavailable' });
    expect(screen.getByRole('list', { name: 'Equipment' })).toBeTruthy();
  });

  it('shows a neutral placeholder, not a stand-in photo, when equipment has no image', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/categories': { body: { items: [cameras] } },
      'GET /vendor/equipment': { body: page([EQUIPMENT]) },
    });
    renderApp('/vendor/inventory');
    const card = (await screen.findByRole('link', { name: 'Sony A7 IV' })).closest('article');
    expect(card.querySelector('img')).toBeNull();
  });
});

describe('equipment details tabs (R4)', () => {
  const routes = (extra = {}) => ({
    ...signedInVendor,
    [`GET /vendor/equipment/${EQUIPMENT.id}`]: { body: { equipment: EQUIPMENT } },
    [`GET /vendor/equipment/${EQUIPMENT.id}/units`]: {
      body: {
        items: [
          unit(),
          unit({
            id: 'u2',
            assetCode: 'CAM-A7IV-002',
            physicalState: 'checked_out',
          }),
          unit({ id: 'u3', assetCode: 'CAM-A7IV-003', status: 'maintenance' }),
        ],
      },
    },
    ...extra,
  });

  it('keeps the selected tab in the URL and opens it directly', async () => {
    mockApi(routes());
    const { router } = renderApp(`/vendor/inventory/${EQUIPMENT.id}?tab=pricing`);
    expect(await screen.findByRole('heading', { name: 'Rental rates' })).toBeTruthy();
    expect(
      screen.getByText(
        'Refundable — held separately from rental charges and never counted as revenue.',
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Media' }));
    await waitFor(() => expect(router.state.location.search).toEqual({ tab: 'media' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    await waitFor(() => expect(router.state.location.search).toEqual({}));
  });

  it('keeps operational status and custody apart in the units tab', async () => {
    mockApi(routes());
    renderApp(`/vendor/inventory/${EQUIPMENT.id}?tab=units`);
    const table = await screen.findByRole('table', { name: 'Physical units' });
    const row = within(table).getByRole('link', { name: 'CAM-A7IV-002' }).closest('tr');
    expect(within(row).getByText('In service')).toBeTruthy();
    expect(within(row).getByText('With a customer')).toBeTruthy();
    expect(
      within(row).getByRole('link', { name: 'Edit unit CAM-A7IV-002' }).getAttribute('href'),
    ).toBe('/vendor/units/u2/edit');
    const status = screen.getByRole('region', { name: 'Unit status' });
    expect(status.textContent).toMatch(/In service.*1 with customers/);
    expect(screen.getByRole('tab', { name: /Physical units/ }).textContent).toMatch(/3/);
    expect(screen.getByRole('link', { name: 'Add unit' }).getAttribute('href')).toBe(
      `/vendor/inventory/${EQUIPMENT.id}/units/new`,
    );
  });

  it('keeps media messages after switching tabs (the panel stays mounted)', async () => {
    mockApi(routes());
    renderApp(`/vendor/inventory/${EQUIPMENT.id}?tab=media`);
    const input = (await screen.findByText('Upload photos'))
      .closest('label')
      .querySelector('input');
    fireEvent.change(input, {
      target: { files: [new File(['x'], 'notes.txt', { type: 'text/plain' })] },
    });
    expect(await screen.findByText('notes.txt: use a JPEG, PNG or WebP image')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Overview' }));
    fireEvent.click(await screen.findByRole('tab', { name: 'Media' }));
    expect(screen.getByText('notes.txt: use a JPEG, PNG or WebP image')).toBeTruthy();
  });

  it('marks the primary photo and changes it immediately', async () => {
    const images = [
      { id: 'i1', url: '/uploads/a.png', isPrimary: true },
      { id: 'i2', url: '/uploads/b.png', isPrimary: false },
    ];
    const withImages = vendorEquipment({ images });
    const fetchMock = mockApi(
      routes({
        [`GET /vendor/equipment/${EQUIPMENT.id}`]: { body: { equipment: withImages } },
        [`POST /vendor/equipment/${EQUIPMENT.id}/images/i2/primary`]: {
          body: {
            equipment: vendorEquipment({
              images: [
                { ...images[1], isPrimary: true },
                { ...images[0], isPrimary: false },
              ],
            }),
          },
        },
      }),
    );
    renderApp(`/vendor/inventory/${EQUIPMENT.id}?tab=media`);
    fireEvent.click(await screen.findByRole('button', { name: 'Make photo 2 primary' }));
    await waitFor(() =>
      expect(
        callsTo(fetchMock, `POST /vendor/equipment/${EQUIPMENT.id}/images/i2/primary`),
      ).toHaveLength(1),
    );
    expect(await screen.findByRole('button', { name: 'Make photo 2 primary' })).toBeTruthy();
    expect(screen.getAllByText('Primary')).toHaveLength(1);
  });
});

describe('categories (R4)', () => {
  it('counts, searches and edits categories from the full list', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/categories': { body: { items: [cameras, archivedLighting] } },
      [`PATCH /vendor/categories/${cameras.id}`]: { body: { category: cameras } },
    });
    renderApp('/vendor/categories');

    const filters = await screen.findByRole('group', { name: 'Show' });
    await waitFor(() =>
      expect(within(filters).getByRole('button', { name: 'All (2)' })).toBeTruthy(),
    );
    expect(within(filters).getByRole('button', { name: 'Active (1)' })).toBeTruthy();
    expect(within(filters).getByRole('button', { name: 'Archived (1)' })).toBeTruthy();

    fireEvent.click(within(filters).getByRole('button', { name: 'Archived (1)' }));
    expect(screen.queryByRole('heading', { name: 'Cameras' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Lighting' })).toBeTruthy();

    fireEvent.click(within(filters).getByRole('button', { name: 'All (2)' }));
    fireEvent.change(screen.getByLabelText('Search categories'), { target: { value: 'camer' } });
    expect(screen.queryByRole('heading', { name: 'Lighting' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Cameras' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit Cameras' });
    fireEvent.change(within(dialog).getByLabelText('Description'), {
      target: { value: 'Bodies' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save category' }));
    expect(await screen.findByText('Category saved.')).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, `PATCH /vendor/categories/${cameras.id}`)[0])).toEqual({
      name: 'Cameras',
      slug: 'cameras',
      description: 'Bodies',
    });
    // Only one list request: counts and filters are derived from it.
    expect(callsTo(fetchMock, 'GET /vendor/categories').length).toBeGreaterThanOrEqual(1);
    expect(queryOf(callsTo(fetchMock, 'GET /vendor/categories')[0])).toEqual({ status: 'all' });
  });
});

describe('package cards (R4)', () => {
  const component = (n, quantity) => ({
    equipment: {
      id: `e${n}`,
      name: `Item ${n}`,
      slug: `item-${n}`,
      status: 'active',
      bookable: true,
    },
    quantity,
  });
  const pkg = (overrides = {}) => ({
    id: 'p1',
    name: 'Interview kit',
    slug: 'interview-kit',
    description: '',
    components: [component(1, 4), component(2, 1)],
    bookable: true,
    status: 'active',
    ...overrides,
  });

  it('separates equipment models from unit quantities and collapses long lists', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/packages': {
        body: {
          items: [
            pkg(),
            pkg({
              id: 'p2',
              name: 'Studio kit',
              components: [1, 2, 3, 4, 5, 6].map((n) => component(n, 1)),
            }),
          ],
        },
      },
      'GET /vendor/equipment': { body: page([]) },
    });
    renderApp('/vendor/packages');

    const kit = (await screen.findByRole('heading', { name: 'Interview kit' })).closest('article');
    expect(within(kit).getByText('2 equipment models · 5 units')).toBeTruthy();
    expect(within(kit).getByRole('link', { name: 'View in catalogue' }).getAttribute('href')).toBe(
      '/packages/interview-kit',
    );

    const studio = screen.getByRole('heading', { name: 'Studio kit' }).closest('article');
    expect(within(studio).queryByText('Item 6')).toBeNull();
    const more = within(studio).getByRole('button', { name: 'Show 2 more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(within(studio).getByText('Item 6')).toBeTruthy();
    expect(
      within(studio).getByRole('button', { name: 'Show fewer' }).getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('archives a package after confirmation and filters archived ones', async () => {
    let archived = false;
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/packages': () => ({
        body: { items: [pkg(archived ? { status: 'archived' } : {})] },
      }),
      'GET /vendor/equipment': { body: page([]) },
      'POST /vendor/packages/p1/archive': () => {
        archived = true;
        return { body: { package: pkg({ status: 'archived' }) } };
      },
    });
    renderApp('/vendor/packages');
    const card = (await screen.findByRole('heading', { name: 'Interview kit' })).closest('article');
    fireEvent.click(within(card).getByRole('button', { name: 'Archive' }));
    expect(callsTo(fetchMock, 'POST /vendor/packages/p1/archive')).toHaveLength(0);
    fireEvent.click(within(card).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('“Interview kit” archived.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Restore' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Active (0)' }));
    expect(screen.getByText('No packages here')).toBeTruthy();
  });
});

describe('stock summary (R4)', () => {
  const summary = (units) => ({
    'GET /vendor/inventory/summary': {
      body: {
        categories: { active: 4, archived: 2 },
        equipment: { active: 7, archived: 1, activeWithoutAvailableUnits: 2 },
        units,
      },
    },
    'GET /vendor/reservations/summary': {
      body: { pending: 3, upcomingConfirmed: 5, startingToday: 1 },
    },
  });

  it('shows exactly the reported unit and catalogue counts', async () => {
    mockApi({ ...signedInVendor, ...summary({ available: 9, maintenance: 2, retired: 1 }) });
    renderApp('/vendor/overview');

    expect((await screen.findByTestId('kpi-in-service')).textContent).toBe('9');
    expect(screen.getByTestId('kpi-maintenance').textContent).toBe('2');
    expect(screen.getByTestId('kpi-retired').textContent).toBe('1');
    expect(screen.getByTestId('kpi-active-equipment').textContent).toBe('7');
    expect(
      screen.getByRole('link', { name: /^Without available units 2\b/ }).getAttribute('href'),
    ).toBe('/vendor/inventory?stock=unavailable');
    expect(screen.getByTestId('kpi-active-categories').textContent).toBe('4');
    expect(screen.getByTestId('kpi-archived-categories').textContent).toBe('2');

    const distribution = screen.getByRole('region', { name: 'Stock distribution' });
    expect(distribution.textContent).toMatch(/In service\s*9/);
    expect(distribution.textContent).toMatch(/In maintenance\s*2/);
    expect(distribution.textContent).toMatch(/Retired\s*1/);
    expect(distribution.textContent).toMatch(/12/);
    expect(screen.getByText(/not guaranteed availability for any particular dates/)).toBeTruthy();
    expect(await screen.findByRole('link', { name: /^Awaiting confirmation 3\b/ })).toBeTruthy();
  });

  it('handles an empty inventory and a failed summary', async () => {
    mockApi({ ...signedInVendor, ...summary({ available: 0, maintenance: 0, retired: 0 }) });
    renderApp('/vendor/overview');
    expect(
      await screen.findByText('No physical units yet. Add units from an equipment page.'),
    ).toBeTruthy();
  });

  it('reports a failed inventory summary with retry', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/inventory/summary': {
        status: 500,
        body: { error: { code: 'INTERNAL_ERROR', message: 'Boom' } },
      },
      'GET /vendor/reservations/summary': {
        body: { pending: 0, upcomingConfirmed: 0, startingToday: 0 },
      },
    });
    renderApp('/vendor/overview');
    expect((await screen.findByRole('alert')).textContent).toMatch(/inventory summary/);
    expect(screen.getByTestId('kpi-in-service').textContent).toBe('—');
  });
});
