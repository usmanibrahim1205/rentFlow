import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ExtensionForm } from '../src/features/operations/HandoverForms.jsx';

/**
 * Phase 10B: an overdue extension quotation shows the elapsed late fees and the
 * prospective rent separately; a normal quotation keeps its single charge line.
 */
const base = {
  fromEndAt: '2099-01-01T10:00:00.000Z',
  toEndAt: '2099-01-01T18:00:00.000Z',
  additionalHours: 6,
  lines: [{ equipment: { name: 'Sony A7 IV' }, quantity: 2, unitCharge: 4800, charge: 9600 }],
  totalCharge: 9600,
  available: true,
  quoteVersion: 'a'.repeat(64),
};

/** Text with every whitespace run (including the currency formatter's NBSP) as one space. */
const textOf = (element) => element.textContent.replace(/\s+/g, ' ');

async function showQuote(quote) {
  const requestQuote = vi.fn().mockResolvedValue({ quote });
  render(
    <ExtensionForm
      reservation={{ endAt: base.fromEndAt }}
      quote={requestQuote}
      extend={vi.fn()}
      onDone={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Check price' }));
  return screen.findByTestId('extension-quote');
}

describe('extension quotation display', () => {
  it('overdue: rent from approval time, late fees for the elapsed time, and the total', async () => {
    const panel = await showQuote({
      ...base,
      overdue: true,
      rentFrom: '2099-01-01T12:00:00.000Z',
      lateFees: { perUnit: 200, units: 2, total: 400, withinGrace: false },
      totalDue: 10_000,
    });
    expect(textOf(within(panel).getByText(/Extension rent from/))).toContain('Rs 9,600');
    expect(textOf(panel)).toContain('the overdue time is not rented again');
    expect(textOf(within(panel).getByText(/Late fees for the overdue time so far/))).toContain(
      '(2 units): Rs 400',
    );
    expect(textOf(within(panel).getByText(/Total added/))).toContain('Rs 10,000');
    expect(within(panel).queryByText(/Additional charge/)).toBeNull();
  });

  it('overdue within grace says so', async () => {
    const panel = await showQuote({
      ...base,
      overdue: true,
      rentFrom: '2099-01-01T10:20:00.000Z',
      lateFees: { perUnit: 0, units: 2, total: 0, withinGrace: true },
      totalDue: 9600,
    });
    expect(textOf(panel)).toContain('within the grace period');
  });

  it('before the deadline: unchanged single charge line', async () => {
    const panel = await showQuote({
      ...base,
      overdue: false,
      lateFees: { total: 0 },
      totalDue: 9600,
    });
    expect(textOf(within(panel).getByText(/Additional charge/))).toContain('Rs 9,600');
    expect(within(panel).queryByText(/Late fees/)).toBeNull();
  });
});
