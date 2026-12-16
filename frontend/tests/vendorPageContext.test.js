import { describe, expect, it } from 'vitest';
import { resolveVendorPageContext } from '../src/features/business-assistant/vendorPageContext.js';

const rental = 'ab1234567890cd1234567890';
const equipment = 'ba1234567890cd1234567890';

describe('vendor Flo page context', () => {
  it('resolves records and task-specific tabs with allowlisted filters', () => {
    expect(
      resolveVendorPageContext(`/vendor/reservations/${rental}`, '?tab=operations&q=private'),
    ).toMatchObject({
      label: 'Rental operations',
      context: {
        page: 'preparation',
        route: `/vendor/reservations/${rental}`,
        record: { kind: 'rental', id: rental },
        filters: { tab: 'operations' },
      },
    });
    expect(
      resolveVendorPageContext(`/vendor/reservations/${rental}`, '?tab=charges').context.page,
    ).toBe('payments');
    expect(
      resolveVendorPageContext(`/vendor/inventory/${equipment}/edit`, '?tab=units').context,
    ).toEqual({
      page: 'equipment',
      route: `/vendor/inventory/${equipment}/edit`,
      record: { kind: 'equipment', id: equipment },
      filters: { tab: 'units' },
    });
    expect(
      resolveVendorPageContext(
        '/vendor/reservations',
        '?status=active&from=2026-11-01&to=2026-11-20&search=customer+email',
      ).context.filters,
    ).toEqual({
      status: 'active',
      from: '2026-11-01',
      to: '2026-11-20',
    });
  });

  it('limits selected list records to their corresponding vendor pages', () => {
    const review = { kind: 'review', id: rental, label: 'Review by Ayesha' };
    expect(resolveVendorPageContext('/vendor/reviews', '', review).context.record).toEqual({
      kind: 'review',
      id: rental,
    });
    expect(resolveVendorPageContext('/vendor/packages', '', review).context.record).toBeUndefined();
    expect(
      resolveVendorPageContext('/vendor/reservations', '?from=2026-02-31&token=secret').context
        .filters,
    ).toBeUndefined();
    expect(resolveVendorPageContext('/assistant', '', review)).toBeNull();
    expect(resolveVendorPageContext('/vendor/flo')).toBeNull();
  });
});
