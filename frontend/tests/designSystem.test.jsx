import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { Settings } from 'lucide-react';
import CheckboxField from '../src/components/form/CheckboxField.jsx';
import RadioGroup from '../src/components/form/RadioGroup.jsx';
import SearchField from '../src/components/form/SearchField.jsx';
import TextField from '../src/components/form/TextField.jsx';
import Button from '../src/components/ui/Button.jsx';
import ConfirmDialog from '../src/components/ui/ConfirmDialog.jsx';
import DataTable from '../src/components/ui/DataTable.jsx';
import Dialog from '../src/components/ui/Dialog.jsx';
import DropdownMenu from '../src/components/ui/DropdownMenu.jsx';
import IconButton from '../src/components/ui/IconButton.jsx';
import Metric from '../src/components/ui/Metric.jsx';
import StatusBadge from '../src/components/ui/StatusBadge.jsx';
import { Tabs } from '../src/components/ui/Tabs.jsx';
import { useToast } from '../src/components/ui/toast.js';
import ToastProvider from '../src/components/ui/ToastProvider.jsx';
import Tooltip from '../src/components/ui/Tooltip.jsx';
import { routes } from '../src/app/routes.jsx';

describe('design system primitives (Phase 9A)', () => {
  it('Button: loading disables, sets aria-busy and can swap the label', () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Save</Button>);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button onClick={onClick} loading loadingLabel="Saving…">
        Save
      </Button>,
    );
    const busy = screen.getByRole('button', { name: 'Saving…' });
    expect(busy.disabled).toBe(true);
    expect(busy.getAttribute('aria-busy')).toBe('true');
    expect(busy.getAttribute('type')).toBe('button');
  });

  it('IconButton is named by its label', () => {
    render(<IconButton icon={Settings} label="Settings" />);
    const button = screen.getByRole('button', { name: 'Settings' });
    expect(button.getAttribute('title')).toBe('Settings');
    expect(button.querySelector('svg').getAttribute('aria-hidden')).toBe('true');
  });

  it('TextField links label, hint and error to the input', () => {
    const { rerender } = render(<TextField label="Email" hint="We never share it." />);
    const input = screen.getByLabelText('Email');
    expect(document.getElementById(input.getAttribute('aria-describedby')).textContent).toBe(
      'We never share it.',
    );
    expect(input.getAttribute('aria-invalid')).toBeNull();

    rerender(<TextField label="Email" hint="We never share it." error="Enter a valid email." />);
    const invalid = screen.getByLabelText('Email');
    expect(invalid.getAttribute('aria-invalid')).toBe('true');
    const described = invalid
      .getAttribute('aria-describedby')
      .split(' ')
      .map((id) => document.getElementById(id).textContent);
    expect(described).toEqual(['Error: Enter a valid email.']);
  });

  it('CheckboxField and RadioGroup use native, labelled controls', () => {
    const onChange = vi.fn();
    function Radios() {
      const [value, setValue] = useState('cash');
      return (
        <RadioGroup
          legend="Payment method"
          value={value}
          onChange={(v) => {
            setValue(v);
            onChange(v);
          }}
          options={[
            { value: 'cash', label: 'Cash' },
            { value: 'bank', label: 'Bank transfer' },
          ]}
        />
      );
    }
    render(
      <>
        <CheckboxField label="Send reminder" description="Only if opted in." />
        <Radios />
      </>,
    );
    const box = screen.getByRole('checkbox', { name: 'Send reminder' });
    expect(box.getAttribute('aria-describedby')).toBeTruthy();
    fireEvent.click(screen.getByText('Send reminder'));
    expect(box.checked).toBe(true);

    const group = screen.getByRole('group', { name: 'Payment method' });
    fireEvent.click(within(group).getByRole('radio', { name: 'Bank transfer' }));
    expect(onChange).toHaveBeenCalledWith('bank');
    expect(within(group).getByRole('radio', { name: 'Bank transfer' }).checked).toBe(true);
  });

  it('SearchField has a label and a clear button only when filled', () => {
    const onClear = vi.fn();
    const { rerender } = render(
      <SearchField label="Search reservations" value="" onChange={() => {}} onClear={onClear} />,
    );
    expect(screen.getByRole('searchbox', { name: 'Search reservations' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear search reservations' })).toBeNull();
    rerender(
      <SearchField
        label="Search reservations"
        value="RF-1"
        onChange={() => {}}
        onClear={onClear}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Clear search reservations' }));
    expect(onClear).toHaveBeenCalled();
  });

  it('StatusBadge always shows text and accepts semantic aliases', () => {
    render(
      <>
        <StatusBadge tone="danger">Overdue</StatusBadge>
        <StatusBadge status="maintenance" />
        <StatusBadge tone="nonsense">Odd</StatusBadge>
      </>,
    );
    expect(screen.getByText('Overdue').getAttribute('data-tone')).toBe('negative');
    expect(screen.getByText('maintenance').getAttribute('data-tone')).toBe('warning');
    expect(screen.getByText('Odd').className).toContain('bg-sunken');
  });

  it('Tabs follow the WAI-ARIA pattern with roving focus', () => {
    function Harness() {
      const [value, setValue] = useState('a');
      return (
        <Tabs
          label="Views"
          value={value}
          onChange={setValue}
          items={[
            { id: 'a', label: 'Records' },
            { id: 'b', label: 'Health', count: 2 },
            { id: 'c', label: 'History' },
          ]}
        />
      );
    }
    render(<Harness />);
    const [first, second, third] = screen.getAllByRole('tab');
    expect(screen.getByRole('tablist', { name: 'Views' })).toBeTruthy();
    expect(first.getAttribute('aria-selected')).toBe('true');
    expect(second.tabIndex).toBe(-1);

    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(second.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'End' });
    expect(third.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(third, { key: 'ArrowRight' });
    expect(first.getAttribute('aria-selected')).toBe('true');
    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(third.getAttribute('aria-selected')).toBe('true');
  });

  it('Dialog is labelled, closes on Escape and returns focus to the trigger', () => {
    const onClose = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Record payment
          </button>
          <Dialog
            open={open}
            onClose={() => {
              onClose();
              setOpen(false);
            }}
            title="Record payment"
            description="Balance due Rs 18,000"
          >
            <input aria-label="Amount" data-autofocus />
          </Dialog>
        </>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Record payment' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Record payment' });
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Amount'));

    fireEvent.keyDown(screen.getByLabelText('Amount'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(document.activeElement).toBe(trigger);
  });

  it('ConfirmDialog starts on Cancel, shows progress, and keeps failures inside', async () => {
    let fail = true;
    const onConfirm = vi.fn(() =>
      fail ? Promise.reject(new Error('Server said no')) : Promise.resolve(),
    );
    const onClose = vi.fn();
    render(
      <ConfirmDialog
        open
        onClose={onClose}
        onConfirm={onConfirm}
        title="Cancel reservation?"
        confirmLabel="Cancel reservation"
        tone="danger"
      >
        This cannot be undone.
      </ConfirmDialog>,
    );
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel reservation' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Server said no');
    expect(onClose).not.toHaveBeenCalled();

    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Cancel reservation' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });

  it('DataTable has a caption, column headers, numeric alignment and an empty row', () => {
    const columns = [
      { key: 'ref', header: 'Reference' },
      { key: 'total', header: 'Total', numeric: true },
    ];
    const { rerender } = render(
      <DataTable
        caption="Reservations"
        columns={columns}
        rows={[{ id: 1, ref: 'RF-1', total: 500 }]}
      />,
    );
    const table = screen.getByRole('table', { name: 'Reservations' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Reference', 'Total']);
    expect(within(table).getByText('500').className).toContain('text-right');
    expect(screen.getByRole('region', { name: 'Reservations' }).tabIndex).toBe(0);

    rerender(
      <DataTable caption="Reservations" columns={columns} rows={[]} empty="No reservations." />,
    );
    expect(screen.getByText('No reservations.')).toBeTruthy();
  });

  it('DropdownMenu supports keyboard use and returns focus on Escape', () => {
    const onArchive = vi.fn();
    render(
      <MemoryRouter>
        <DropdownMenu
          label="Row actions"
          items={[
            { label: 'Open', to: '/x' },
            { label: 'Archive', onSelect: onArchive },
          ]}
        />
      </MemoryRouter>,
    );
    const button = screen.getByRole('button', { name: 'Row actions' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    const menu = screen.getByRole('menu', { name: 'Row actions' });
    const [open, archive] = within(menu).getAllByRole('menuitem');
    expect(document.activeElement).toBe(open);
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(archive);
    fireEvent.keyDown(menu, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
    expect(onArchive).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Tooltip appears on focus, describes its trigger and hides on Escape', () => {
    render(
      <Tooltip content="Pakistan time">
        <button type="button">Pickup time</button>
      </Tooltip>,
    );
    const button = screen.getByRole('button', { name: 'Pickup time' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.focus(button);
    const tip = screen.getByRole('tooltip');
    expect(button.getAttribute('aria-describedby')).toBe(tip.id);
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('Toasts announce, auto-dismiss success and keep errors until dismissed', () => {
    vi.useFakeTimers();
    function Trigger() {
      const toast = useToast();
      return (
        <>
          <button type="button" onClick={() => toast.show({ title: 'Saved' })}>
            ok
          </button>
          <button type="button" onClick={() => toast.show({ tone: 'error', title: 'Failed' })}>
            fail
          </button>
        </>
      );
    }
    try {
      render(
        <ToastProvider>
          <Trigger />
        </ToastProvider>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'ok' }));
      fireEvent.click(screen.getByRole('button', { name: 'fail' }));
      expect(screen.getByText('Saved').closest('[aria-live]').getAttribute('aria-live')).toBe(
        'polite',
      );
      expect(screen.getByText('Failed').closest('[aria-live]').getAttribute('aria-live')).toBe(
        'assertive',
      );
      act(() => vi.advanceTimersByTime(6500));
      expect(screen.queryByText('Saved')).toBeNull();
      expect(screen.getByText('Failed')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
      expect(screen.queryByText('Failed')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('useToast is a safe no-op outside a provider', () => {
    function Lonely() {
      const toast = useToast();
      return (
        <button type="button" onClick={() => toast.show({ title: 'x' })}>
          go
        </button>
      );
    }
    render(<Lonely />);
    expect(() => fireEvent.click(screen.getByRole('button', { name: 'go' }))).not.toThrow();
  });

  it('Metric renders a term/definition pair and an optional link', () => {
    render(
      <MemoryRouter>
        <dl>
          <Metric label="Overdue" value="2" to="/vendor/reservations" tone="danger" />
        </dl>
      </MemoryRouter>,
    );
    expect(screen.getByText('Overdue').tagName).toBe('DT');
    expect(screen.getByRole('link', { name: 'Overdue: 2' }).getAttribute('href')).toBe(
      '/vendor/reservations',
    );
  });

  it('the design preview route exists in development and renders real components', async () => {
    const router = createMemoryRouter(routes, { initialEntries: ['/dev/design'] });
    render(<RouterProvider router={router} />);
    expect(
      // The preview lazy-loads Recharts; allow for a slow first import under load.
      await screen.findByRole(
        'heading',
        { level: 1, name: /Industrial minimalism/ },
        { timeout: 5000 },
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('tablist', { name: 'Reservation views' })).toBeTruthy();
  });
});
