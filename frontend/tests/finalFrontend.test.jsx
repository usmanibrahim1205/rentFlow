import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetCsrfToken } from '../src/lib/api/client.js';
import { cameras, page, signedInVendor, unit, vendorEquipment } from './inventoryFixtures.js';
import { callsTo, mockApi } from './mockApi.js';
import { renderApp } from './renderApp.jsx';

/** Phase 9F: restructured inventory, package composition, token cleanup, accessible names. */

beforeEach(() => resetCsrfToken());

const EQUIPMENT = vendorEquipment();

describe('equipment form (9F structure)', () => {
  it('groups fields into labelled sections and keeps the deposit apart from rental pricing', async () => {
    mockApi({
      ...signedInVendor,
      'GET /vendor/categories': { body: { items: [cameras] } },
    });
    renderApp('/vendor/inventory/new');
    const form = await screen.findByRole('form', { name: 'Equipment details' });
    const sections = within(form)
      .getAllByRole('group')
      .map((g) => g.querySelector('legend')?.textContent);
    expect(sections).toEqual([
      'Basic information',
      'Category and identification',
      'Description',
      'Specifications',
      'Included accessories',
      'Rental pricing',
      'Security deposit',
      'Equipment images',
    ]);
    const deposit = within(form)
      .getAllByRole('group')
      .find((g) => g.querySelector('legend').textContent === 'Security deposit');
    expect(within(deposit).getByLabelText('Security deposit (PKR)')).toBeTruthy();
    expect(deposit.textContent).toMatch(/never counted as revenue/);
    // Optional fields say so in their accessible name, with a space.
    expect(screen.getByLabelText('Brand (optional)')).toBeTruthy();
    // New equipment: images are added after creation, not uploaded from here.
    expect(screen.getByText(/added on the equipment page after it is created/)).toBeTruthy();
  });

  it('removes a specification row with a labelled icon button', async () => {
    mockApi({ ...signedInVendor, 'GET /vendor/categories': { body: { items: [cameras] } } });
    renderApp('/vendor/inventory/new');
    fireEvent.click(await screen.findByRole('button', { name: 'Add specification' }));
    expect(screen.getByLabelText('Specification 2 name')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove specification 2' }));
    expect(screen.queryByLabelText('Specification 2 name')).toBeNull();
  });
});

describe('equipment detail and units (9F structure)', () => {
  it('separates pricing, deposit and operational stock from date-specific availability', async () => {
    mockApi({
      ...signedInVendor,
      [`GET /vendor/equipment/${EQUIPMENT.id}`]: { body: { equipment: EQUIPMENT } },
      [`GET /vendor/equipment/${EQUIPMENT.id}/units`]: {
        body: { items: [unit({ physicalState: 'checked_out' })] },
      },
    });
    renderApp(`/vendor/inventory/${EQUIPMENT.id}`);
    const aside = await screen.findByRole('complementary', { name: 'Pricing and stock' });
    expect(within(aside).getByRole('heading', { name: 'Rental pricing' })).toBeTruthy();
    expect(within(aside).getByRole('heading', { name: 'Security deposit' })).toBeTruthy();
    expect(aside.textContent).toMatch(/not availability for particular dates/);
    // Custody comes from the unit records: in service, but with a customer.
    expect(await within(aside).findByText('1 with customers')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /Physical units/ }));
    const table = await screen.findByRole('table', { name: 'Physical units' });
    expect(within(table).getByText('In service')).toBeTruthy();
    expect(within(table).getByText('With a customer')).toBeTruthy();
  });

  it('shows status, custody and recorded history on the unit page, with the fault action', async () => {
    const current = unit({ physicalState: 'awaiting_inspection' });
    mockApi({
      ...signedInVendor,
      [`GET /vendor/units/${current.id}`]: { body: { unit: current } },
      [`GET /vendor/equipment/${EQUIPMENT.id}`]: { body: { equipment: EQUIPMENT } },
      [`GET /vendor/maintenance/intelligence/${current.id}`]: {
        body: {
          unit: {
            history: {
              inspections: [
                { id: 'i1', at: '2026-11-20T05:00:00Z', result: 'fail', fault: 'Shutter sticks' },
              ],
              maintenance: [
                {
                  id: 'm1',
                  openedAt: '2026-11-20T06:00:00Z',
                  status: 'completed',
                  fault: 'Shutter sticks',
                },
              ],
            },
          },
          analyses: [],
        },
      },
    });
    renderApp(`/vendor/units/${current.id}`);
    expect(await screen.findByText('Returned — awaiting inspection')).toBeTruthy();
    expect(screen.getByText(/Three separate things/)).toBeTruthy();
    expect(await screen.findByText('Inspection failed: Shutter sticks')).toBeTruthy();
    expect(screen.getByText(/Maintenance \(Completed\): Shutter sticks/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Report a fault' }).getAttribute('href')).toBe(
      `/vendor/maintenance?unit=${current.id}`,
    );
  });
});

describe('package management (9F)', () => {
  it('shows the composition before saving, from listed rates only', async () => {
    const camera = vendorEquipment();
    const light = vendorEquipment({ id: 'e00000000000000000000002', name: 'Godox SL60' });
    const fetchMock = mockApi({
      ...signedInVendor,
      'GET /vendor/packages': { body: { items: [] } },
      'GET /vendor/equipment': { body: page([camera, light]) },
    });
    renderApp('/vendor/packages');
    fireEvent.click(await screen.findByRole('button', { name: 'New package' }));
    const dialog = await screen.findByRole('dialog', { name: 'New package' });
    fireEvent.change(await within(dialog).findByLabelText('Item 1'), {
      target: { value: camera.id },
    });
    fireEvent.change(within(dialog).getByLabelText('Quantity of item 1'), {
      target: { value: '2' },
    });
    const summary = within(dialog).getByRole('region', { name: 'Package contents' });
    expect(summary.textContent).toMatch(/2 × Sony A7 IV/);
    expect(summary.textContent).toMatch(/quoted the sum of these items for their exact dates/);
    expect(callsTo(fetchMock, 'POST /vendor/packages')).toHaveLength(0);
  });
});

describe('design-system hygiene (9F)', () => {
  const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src');
  const files = (dir) =>
    readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? files(full) : [full];
    });

  it('has no legacy colour aliases, legacy button map or raw hover colours left', () => {
    const offenders = [];
    for (const file of files(SRC).filter((f) => /\.(jsx?|css)$/.test(f))) {
      const text = readFileSync(file, 'utf8');
      if (
        /\b(?:bg|text|border|ring|outline|from|to|fill|stroke)-(?:paper|accent|accent-strong)\b/.test(
          text,
        )
      )
        offenders.push(`${file}: legacy alias class`);
      if (/buttonStyles\s*[.[]|const buttonStyles|import[^;]*buttonStyles/.test(text))
        offenders.push(`${file}: buttonStyles`);
      if (/--color-(paper|accent)\b/.test(text)) offenders.push(`${file}: alias token`);
      if (/\[#[0-9a-fA-F]{3,6}\]/.test(text)) offenders.push(`${file}: arbitrary hex class`);
    }
    expect(offenders).toEqual([]);
  });
});

describe('page titles (9F, WCAG 2.4.2)', () => {
  it('names each page without putting record data in the title', async () => {
    const { titleFor } = await import('../src/lib/documentTitle.js');
    expect(titleFor('/equipment')).toBe('Equipment · RentFlow');
    expect(titleFor('/account/reservations/RF-ABC234')).toBe('Rental details · RentFlow');
    expect(titleFor('/vendor/units/u1/edit')).toBe('Edit unit · RentFlow vendor');
    expect(titleFor('/vendor/inventory/e1/')).toBe('Equipment details · RentFlow vendor');
    expect(titleFor('/checkout/RF-ABC234')).toBe('Pay your advance · RentFlow');
    expect(titleFor('/vendor/payments')).toBe('Payments · RentFlow vendor');
    expect(titleFor('/vendor/payments/abc123')).toBe('Payment case · RentFlow vendor');
    expect(titleFor('/nowhere')).toBe('Page not found · RentFlow');
    expect(titleFor('/account/reservations/RF-ABC234')).not.toMatch(/RF-/);
  });

  it('updates document.title when the route changes', async () => {
    mockApi({ ...signedInVendor, 'GET /vendor/categories': { body: { items: [cameras] } } });
    renderApp('/vendor/inventory/new');
    await screen.findByRole('form', { name: 'Equipment details' });
    expect(document.title).toBe('Add equipment · RentFlow vendor');
  });
});
