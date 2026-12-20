import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import {
  archivedLighting,
  cameras,
  page,
  signedInVendor,
  unit,
  validation,
  vendorEquipment,
} from './inventoryFixtures.js';
import { callsTo, customerUser, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

beforeEach(() => resetCsrfToken());

const type = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const bodyOf = (call) => JSON.parse(call[1].body);
const queryOf = (call) => Object.fromEntries(new URL(call[0]).searchParams);
const EQUIPMENT = vendorEquipment();
const categoriesResponse = { body: { items: [cameras, archivedLighting] } };

describe('inventory list', () => {
  it('lists equipment with category, rate, units and status', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/categories': categoriesResponse,
      'GET /vendor/equipment': { body: page([EQUIPMENT]) },
    });
    renderApp('/vendor/inventory');

    // Grid is the default view: one product card per model.
    const card = (await screen.findByRole('link', { name: 'Sony A7 IV' })).closest('article');
    const inCard = within(card);
    expect(inCard.getByText('Cameras')).toBeTruthy();
    expect(inCard.getByText(/6,500/)).toBeTruthy();
    expect(inCard.getByText('Units in service').nextSibling.textContent).toBe('2');
    expect(inCard.getByText('Maintenance').nextSibling.textContent).toBe('1');
    expect(inCard.getByText('Active')).toBeTruthy();
    expect(inCard.getByRole('link', { name: 'Edit Sony A7 IV' }).getAttribute('href')).toBe(
      `/vendor/inventory/${EQUIPMENT.id}/edit`,
    );
    expect(inCard.getByRole('link', { name: 'Add unit to Sony A7 IV' })).toBeTruthy();
    expect(screen.getByText('Showing 1–1 of 1 items')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();

    // The list view shows the same page as a table, without refetching.
    const calls = callsTo(fetchMock, 'GET /vendor/equipment').length;
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    const row = (await screen.findByRole('link', { name: 'Sony A7 IV' })).closest('tr');
    const cells = within(row);
    expect(cells.getByText('Cameras')).toBeTruthy();
    expect(cells.getByText(/6,500/)).toBeTruthy();
    expect(cells.getByText('2 in service')).toBeTruthy();
    expect(cells.getByText(/1 in maintenance/)).toBeTruthy();
    expect(cells.getByText('Active')).toBeTruthy();
    expect(cells.getByRole('link', { name: 'Add unit to Sony A7 IV' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'List' }).getAttribute('aria-pressed')).toBe('true');
    expect(callsTo(fetchMock, 'GET /vendor/equipment')).toHaveLength(calls);
  });

  it('sends search, filters and paging to the server', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/categories': categoriesResponse,
      'GET /vendor/equipment': {
        body: page([EQUIPMENT], { total: 45, totalPages: 3 }),
      },
    });
    renderApp('/vendor/inventory');
    await screen.findByRole('link', { name: 'Sony A7 IV' });

    const last = () => queryOf(callsTo(fetchMock, 'GET /vendor/equipment').at(-1));
    expect(last()).toEqual({ status: 'active', sort: 'name', page: '1' });

    type('Search equipment', 'sony');
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(last().search).toBe('sony'));

    await waitFor(() => expect(screen.getByRole('option', { name: 'Cameras' })).toBeTruthy());
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: cameras.id } });
    await waitFor(() => expect(last()).toMatchObject({ search: 'sony', category: cameras.id }));

    fireEvent.change(screen.getByLabelText('Stock'), { target: { value: 'unavailable' } });
    await waitFor(() => expect(last().stock).toBe('unavailable'));

    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    await waitFor(() => expect(last().page).toBe('2'));

    // Changing a filter returns to the first page.
    fireEvent.change(screen.getByLabelText('Sort'), { target: { value: 'price-desc' } });
    await waitFor(() => expect(last()).toMatchObject({ sort: 'price-desc', page: '1' }));
  });

  it('shows an empty state and a load error with retry', async () => {
    let fail = true;
    mockApi({
      ...signedInVendor,
      'GET /vendor/categories': categoriesResponse,
      'GET /vendor/equipment': () =>
        fail
          ? { status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'Boom' } } }
          : { body: page([]) },
    });
    renderApp('/vendor/inventory');

    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not load the inventory/);
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No equipment yet')).toBeTruthy();
  });

  it('is not available to customers', async () => {
    const fetchMock = mockApi({ 'GET /auth/me': { body: { user: customerUser } } });
    renderApp('/vendor/inventory');

    expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeTruthy();
    expect(callsTo(fetchMock, 'GET /vendor/equipment')).toHaveLength(0);
  });
});

describe('equipment form', () => {
  function renderNewForm(extra = {}) {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/categories': categoriesResponse,
      ...extra,
    });
    renderApp('/vendor/inventory/new');
    return fetchMock;
  }

  it('offers only active categories', async () => {
    renderNewForm();
    await screen.findByRole('heading', { name: 'Add equipment' });
    const options = within(screen.getByLabelText('Category'))
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual(['Choose a category', 'Cameras']);
  });

  it('validates before sending', async () => {
    const fetchMock = renderNewForm();
    await screen.findByRole('heading', { name: 'Add equipment' });

    type('Daily rate (PKR)', '12.5');
    type('Security deposit (PKR)', '-4');
    type('Specification 1 name', 'Mount');
    fireEvent.click(screen.getByRole('button', { name: 'Add specification' }));
    type('Specification 2 name', 'mount');
    type('Specification 2 value', 'E');
    fireEvent.click(screen.getByRole('button', { name: 'Create equipment' }));

    expect(await screen.findByText('Name must be at least 2 characters')).toBeTruthy();
    expect(screen.getByText('Choose a category', { selector: 'p' })).toBeTruthy();
    expect(screen.getByText('Daily rate must be a whole number of rupees')).toBeTruthy();
    expect(screen.getByText('Security deposit must be a whole number of rupees')).toBeTruthy();
    expect(screen.getByText('Value is required')).toBeTruthy();
    expect(screen.getByText('Specification names must be unique')).toBeTruthy();
    expect(callsTo(fetchMock, 'POST /vendor/equipment')).toHaveLength(0);
  });

  it('submits a clean payload and opens the new equipment', async () => {
    const fetchMock = renderNewForm({
      'POST /vendor/equipment': { status: 201, body: { equipment: EQUIPMENT } },
      [`GET /vendor/equipment/${EQUIPMENT.id}`]: { body: { equipment: EQUIPMENT } },
      [`GET /vendor/equipment/${EQUIPMENT.id}/units`]: { body: { items: [] } },
    });
    await screen.findByRole('heading', { name: 'Add equipment' });

    type('Name', '  Sony A7 IV ');
    type('Category', cameras.id);
    type('Brand (optional)', 'Sony');
    type('Daily rate (PKR)', '6,500');
    type('Security deposit (PKR)', '50000');
    type('Specification 1 name', 'Sensor');
    type('Specification 1 value', '33 MP');
    fireEvent.click(screen.getByRole('button', { name: 'Add specification' })); // left blank
    fireEvent.click(screen.getByRole('button', { name: 'Add accessory' }));
    type('Accessory 1', 'Battery');
    fireEvent.click(screen.getByRole('button', { name: 'Create equipment' }));

    expect(await screen.findByRole('heading', { name: 'Sony A7 IV' })).toBeTruthy();
    const [call] = callsTo(fetchMock, 'POST /vendor/equipment');
    expect(bodyOf(call)).toEqual({
      name: 'Sony A7 IV',
      category: cameras.id,
      brand: 'Sony',
      model: '',
      description: '',
      specifications: [{ key: 'Sensor', value: '33 MP' }],
      includedAccessories: ['Battery'],
      accessoryReplacementPrices: [],
      pricing: { dailyRate: 6500, hourlyRate: null, securityDeposit: 50000 },
    });
    expect(call[1].headers['X-CSRF-Token']).toBe('test-csrf-token');
  });

  it('shows server validation errors next to the right fields', async () => {
    renderNewForm({
      'POST /vendor/equipment': validation([
        { location: 'body', path: 'pricing.dailyRate', message: 'Daily rate is too high' },
        {
          location: 'body',
          path: 'specifications.0.value',
          message: 'Value has invalid characters',
        },
      ]),
    });
    await screen.findByRole('heading', { name: 'Add equipment' });

    type('Name', 'Sony A7 IV');
    type('Category', cameras.id);
    type('Daily rate (PKR)', '9999999');
    type('Security deposit (PKR)', '0');
    type('Specification 1 name', 'Sensor');
    type('Specification 1 value', 'x');
    fireEvent.click(screen.getByRole('button', { name: 'Create equipment' }));

    expect(await screen.findByText('Daily rate is too high')).toBeTruthy();
    expect(screen.getByText('Value has invalid characters')).toBeTruthy();
    expect(screen.getByLabelText('Daily rate (PKR)').getAttribute('aria-invalid')).toBe('true');
  });

  it('edits existing equipment with a PATCH and keeps its archived category selectable', async () => {
    const inArchived = vendorEquipment({
      category: { id: archivedLighting.id, name: 'Lighting', slug: 'lighting', status: 'archived' },
    });
    let stored = inArchived;
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/categories': categoriesResponse,
      [`GET /vendor/equipment/${EQUIPMENT.id}`]: () => ({ body: { equipment: stored } }),
      [`GET /vendor/equipment/${EQUIPMENT.id}/units`]: { body: { items: [] } },
      [`PATCH /vendor/equipment/${EQUIPMENT.id}`]: (init) => {
        stored = { ...stored, name: JSON.parse(init.body).name };
        return { body: { equipment: stored } };
      },
    });
    renderApp(`/vendor/inventory/${EQUIPMENT.id}/edit`);

    expect(await screen.findByDisplayValue('Sony A7 IV')).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Lighting (archived)' })).toBeTruthy();
    expect(screen.getByLabelText('Daily rate (PKR)').value).toBe('6500');
    type('Name', 'Sony A7 IV Kit');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('heading', { name: 'Sony A7 IV Kit' })).toBeTruthy();
    const body = bodyOf(callsTo(fetchMock, `PATCH /vendor/equipment/${EQUIPMENT.id}`)[0]);
    expect(body).toMatchObject({ name: 'Sony A7 IV Kit', category: archivedLighting.id });
  });
});

describe('equipment detail', () => {
  const routes = (extra = {}) => ({
    ...signedInVendor,
    [`GET /vendor/equipment/${EQUIPMENT.id}`]: { body: { equipment: EQUIPMENT } },
    [`GET /vendor/equipment/${EQUIPMENT.id}/units`]: { body: { items: [unit()] } },
    ...extra,
  });

  it('shows pricing, units, specifications and accessories', async () => {
    mockApi(routes());
    renderApp(`/vendor/inventory/${EQUIPMENT.id}`);

    expect(await screen.findByRole('heading', { name: 'Sony A7 IV' })).toBeTruthy();
    // Overview tab: pricing summary, specifications and accessories.
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.getByText('Not offered')).toBeTruthy(); // no hourly rate
    expect(screen.getByText('33 MP')).toBeTruthy();
    expect(screen.getByText('Battery')).toBeTruthy();
    // Physical units tab.
    fireEvent.click(await screen.findByRole('tab', { name: /Physical units/ }));
    expect(await screen.findByRole('link', { name: 'CAM-A7IV-001' })).toBeTruthy();
  });

  it('archives after confirmation', async () => {
    const fetchMock = mockApi(
      routes({
        [`POST /vendor/equipment/${EQUIPMENT.id}/archive`]: {
          body: { equipment: { ...EQUIPMENT, status: 'archived' } },
        },
      }),
    );
    renderApp(`/vendor/inventory/${EQUIPMENT.id}`);

    fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    expect(callsTo(fetchMock, `POST /vendor/equipment/${EQUIPMENT.id}/archive`)).toHaveLength(0);
    expect(screen.getByText('Hide from the catalogue?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));

    expect(await screen.findByRole('button', { name: 'Restore' })).toBeTruthy();
    expect(callsTo(fetchMock, `POST /vendor/equipment/${EQUIPMENT.id}/archive`)).toHaveLength(1);
  });

  it('reports a failed action', async () => {
    mockApi(
      routes({
        [`POST /vendor/equipment/${EQUIPMENT.id}/archive`]: {
          status: 409,
          body: { error: { code: 'INVALID_STATE', message: 'Equipment is already archived' } },
        },
      }),
    );
    renderApp(`/vendor/inventory/${EQUIPMENT.id}`);
    fireEvent.click(await screen.findByRole('button', { name: 'Archive' }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Equipment is already archived');
  });

  it('checks image files before uploading and uploads valid ones as multipart', async () => {
    const withImage = vendorEquipment({
      images: [{ id: 'i1', url: '/uploads/equipment/a.png', isPrimary: true }],
    });
    const fetchMock = mockApi(
      routes({
        [`POST /vendor/equipment/${EQUIPMENT.id}/images`]: {
          status: 201,
          body: { equipment: withImage },
        },
      }),
    );
    renderApp(`/vendor/inventory/${EQUIPMENT.id}`);
    const input = (await screen.findByText('Upload photos')).querySelector('input');

    const text = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [text] } });
    expect(await screen.findByText('notes.txt: use a JPEG, PNG or WebP image')).toBeTruthy();
    expect(callsTo(fetchMock, `POST /vendor/equipment/${EQUIPMENT.id}/images`)).toHaveLength(0);

    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'shot.png', {
      type: 'image/png',
    });
    fireEvent.change(input, { target: { files: [png] } });
    expect(await screen.findByAltText('Sony A7 IV photo 1')).toBeTruthy();

    const [call] = callsTo(fetchMock, `POST /vendor/equipment/${EQUIPMENT.id}/images`);
    expect(call[1].body).toBeInstanceOf(FormData);
    expect(call[1].body.get('image').name).toBe('shot.png');
    expect(call[1].headers['Content-Type']).toBeUndefined(); // browser sets the boundary
    expect(call[1].headers['X-CSRF-Token']).toBe('test-csrf-token');
  });
});

describe('physical units', () => {
  it('validates and creates a unit', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      [`GET /vendor/equipment/${EQUIPMENT.id}`]: { body: { equipment: EQUIPMENT } },
      [`GET /vendor/equipment/${EQUIPMENT.id}/units`]: { body: { items: [unit()] } },
      [`POST /vendor/equipment/${EQUIPMENT.id}/units`]: { status: 201, body: { unit: unit() } },
    });
    renderApp(`/vendor/inventory/${EQUIPMENT.id}/units/new`);

    await screen.findByRole('heading', { name: 'Add a unit of Sony A7 IV' });
    type('Asset code', 'bad code!');
    fireEvent.click(screen.getByRole('button', { name: 'Add unit' }));
    expect(await screen.findByText(/Use 2–40 letters, numbers and hyphens/)).toBeTruthy();

    type('Asset code', 'cam-a7iv-001');
    type('Serial number (optional)', 'SN-1');
    type('Condition grade', 'excellent');
    fireEvent.click(screen.getByRole('button', { name: 'Add unit' }));

    expect(await screen.findByRole('heading', { name: 'Sony A7 IV' })).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, `POST /vendor/equipment/${EQUIPMENT.id}/units`)[0])).toEqual({
      assetCode: 'CAM-A7IV-001',
      serialNumber: 'SN-1',
      conditionGrade: 'excellent',
      conditionNotes: '',
      acquiredOn: null,
      internalNotes: '',
    });
  });

  it('shows a duplicate asset code error from the server', async () => {
    mockApi({
      ...signedInVendor,
      [`GET /vendor/equipment/${EQUIPMENT.id}`]: { body: { equipment: EQUIPMENT } },
      [`POST /vendor/equipment/${EQUIPMENT.id}/units`]: {
        status: 409,
        body: {
          error: {
            code: 'ASSET_CODE_IN_USE',
            message: 'Asset code CAM-1 is already in use',
            details: [
              {
                location: 'body',
                path: 'assetCode',
                message: 'Asset code CAM-1 is already in use',
              },
            ],
          },
        },
      },
    });
    renderApp(`/vendor/inventory/${EQUIPMENT.id}/units/new`);
    await screen.findByRole('heading', { name: 'Add a unit of Sony A7 IV' });
    type('Asset code', 'CAM-1');
    fireEvent.click(screen.getByRole('button', { name: 'Add unit' }));
    expect(await screen.findByText('Asset code CAM-1 is already in use')).toBeTruthy();
    expect(screen.getByLabelText('Asset code').getAttribute('aria-invalid')).toBe('true');
  });

  it('changes operational status and asks before retiring', async () => {
    let current = unit();
    const fetchMock = mockApi({
      ...signedInVendor,
      [`GET /vendor/units/${current.id}`]: () => ({ body: { unit: current } }),
      [`GET /vendor/equipment/${EQUIPMENT.id}`]: { body: { equipment: EQUIPMENT } },
      [`POST /vendor/units/${current.id}/status`]: (init) => {
        const { status } = JSON.parse(init.body);
        current = unit({
          status,
          allowedTransitions: status === 'retired' ? [] : ['available', 'retired'],
          retiredAt: status === 'retired' ? '2026-11-23T10:00:00.000Z' : null,
        });
        return { body: { unit: current } };
      },
    });
    renderApp(`/vendor/units/${current.id}`);

    fireEvent.click(await screen.findByRole('button', { name: 'Send to maintenance' }));
    expect(await screen.findByText('In maintenance')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Return to service' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retire unit' }));
    expect(screen.getByText('Retiring cannot be undone.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retire permanently' }));

    expect(await screen.findByText('Retired')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Return to service' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Edit notes' })).toBeTruthy();
    const statuses = callsTo(fetchMock, `POST /vendor/units/${current.id}/status`).map(
      (c) => bodyOf(c).status,
    );
    expect(statuses).toEqual(['maintenance', 'retired']);
  });
});

describe('categories', () => {
  it('creates a category and shows identifier conflicts', async () => {
    let attempt = 0;
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/categories': categoriesResponse,
      'POST /vendor/categories': () => {
        attempt += 1;
        return attempt === 1
          ? {
              status: 409,
              body: {
                error: {
                  code: 'SLUG_IN_USE',
                  message: 'The identifier "cameras" is already in use',
                  details: [
                    {
                      location: 'body',
                      path: 'slug',
                      message: 'The identifier "cameras" is already in use',
                    },
                  ],
                },
              },
            }
          : {
              status: 201,
              body: { category: { ...cameras, id: 'c3', name: 'Drones', slug: 'drones' } },
            };
      },
    });
    renderApp('/vendor/categories');

    fireEvent.click(await screen.findByRole('button', { name: 'New category' }));
    type('Identifier', 'Not Valid');
    fireEvent.click(screen.getByRole('button', { name: 'Create category' }));
    expect(await screen.findByText('Name must be at least 2 characters')).toBeTruthy();
    expect(screen.getByText('Use lowercase letters, numbers and single hyphens')).toBeTruthy();

    type('Name', 'Drones');
    type('Identifier', 'cameras');
    fireEvent.click(screen.getByRole('button', { name: 'Create category' }));
    expect(await screen.findByText('The identifier "cameras" is already in use')).toBeTruthy();

    type('Identifier', '');
    fireEvent.click(screen.getByRole('button', { name: 'Create category' }));
    expect(await screen.findByText('Category “Drones” created.')).toBeTruthy();
    expect(bodyOf(callsTo(fetchMock, 'POST /vendor/categories')[1])).toEqual({
      name: 'Drones',
      description: '',
    });
  });

  it('archives with confirmation and restores', async () => {
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/categories': categoriesResponse,
      [`POST /vendor/categories/${cameras.id}/archive`]: { body: { category: cameras } },
      [`POST /vendor/categories/${archivedLighting.id}/restore`]: {
        body: { category: archivedLighting },
      },
    });
    renderApp('/vendor/categories');

    const camerasRow = (await screen.findByText('cameras')).closest('li');
    fireEvent.click(within(camerasRow).getByRole('button', { name: 'Archive' }));
    expect(within(camerasRow).getByText('Hides 1 item(s) from customers.')).toBeTruthy();
    fireEvent.click(within(camerasRow).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText(/“Cameras” archived/)).toBeTruthy();

    const lightingRow = screen.getByText('lighting').closest('li');
    fireEvent.click(within(lightingRow).getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('“Lighting” restored.')).toBeTruthy();
    expect(callsTo(fetchMock, `POST /vendor/categories/${cameras.id}/archive`)).toHaveLength(1);
  });
});
