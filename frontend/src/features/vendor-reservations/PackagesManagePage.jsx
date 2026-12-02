import { Plus, X } from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass, controlStyles } from '../../components/ui/styles.js';
import { formatPKR, RECORD_STATUS_LABELS } from '../../lib/format.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { useResource } from '../../lib/useResource.js';
import { inventoryApi } from '../inventory/inventory.api.js';
import { vendorReservationsApi } from './vendorReservations.api.js';

let rowSeq = 0;
const newRow = (equipment = '', quantity = 1) => ({ rowId: ++rowSeq, equipment, quantity });
const control = `block min-h-10 w-full ${controlStyles}`;

function validatePackageForm({ name, components }) {
  const errors = {};
  if (name.trim().length < 2) errors.name = 'Name must be at least 2 characters';
  const chosen = components.filter((c) => c.equipment);
  if (chosen.length === 0) errors.components = 'Add at least one item';
  const seen = new Set();
  for (const c of chosen) {
    if (seen.has(c.equipment))
      errors[`row:${c.rowId}`] = 'Already in this package — change its quantity instead';
    seen.add(c.equipment);
  }
  return errors;
}

/** What the package will contain, before saving — listed rates only, never a quote. */
function Composition({ rows, options }) {
  const chosen = rows
    .filter((r) => r.equipment)
    .map((r) => ({ ...r, item: options.find((o) => o.id === r.equipment) }));
  if (!chosen.length) return null;
  const listed = chosen.every((c) => c.item?.pricing?.dailyRate !== undefined);
  const total = chosen.reduce(
    (s, c) => s + (c.item?.pricing?.dailyRate ?? 0) * (Number(c.quantity) || 0),
    0,
  );
  return (
    <section
      aria-label="Package contents"
      className="border-l-2 border-line-strong bg-sunken px-4 py-3"
    >
      <p className="type-label text-ink">This package will contain</p>
      <ul className="mt-2 space-y-1 text-sm">
        {chosen.map((c) => (
          <li key={c.rowId} className="flex justify-between gap-4">
            <span className="min-w-0 break-words">
              {Number(c.quantity) || 0} × {c.item?.name ?? 'Unknown item'}
            </span>
            {c.item?.pricing && (
              <span className="shrink-0 text-ink-soft tabular-nums">
                {formatPKR(c.item.pricing.dailyRate)}/day each
              </span>
            )}
          </li>
        ))}
      </ul>
      {listed && (
        <p className="mt-2 type-caption text-ink-soft">
          Listed daily rates add up to {formatPKR(total)} per day. Customers are quoted the sum of
          these items for their exact dates, with availability checked for the whole package.
        </p>
      )}
    </section>
  );
}

function PackageForm({ pkg, equipmentOptions, onSubmit, onCancel }) {
  const [name, setName] = useState(pkg?.name ?? '');
  const [description, setDescription] = useState(pkg?.description ?? '');
  const [rows, setRows] = useState(() =>
    pkg ? pkg.components.map((c) => newRow(c.equipment.id, c.quantity)) : [newRow()],
  );
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);
  // Components that are no longer active stay selectable while editing (they are flagged).
  const options = [
    ...equipmentOptions,
    ...(pkg?.components ?? [])
      .filter((c) => !equipmentOptions.some((o) => o.id === c.equipment.id))
      .map((c) => ({
        id: c.equipment.id,
        name: `${c.equipment.name ?? 'Missing item'} (not active)`,
      })),
  ];

  const setRow = (rowId, patch) =>
    setRows((list) => list.map((r) => (r.rowId === rowId ? { ...r, ...patch } : r)));

  async function handleSubmit(event) {
    event.preventDefault();
    const clientErrors = validatePackageForm({ name, components: rows });
    setErrors(clientErrors);
    setMessage('');
    if (Object.keys(clientErrors).length) return;
    const chosen = rows.filter((r) => r.equipment);
    setPending(true);
    try {
      await onSubmit({
        name: name.trim(),
        description: description.trim(),
        components: chosen.map((r) => ({ equipment: r.equipment, quantity: Number(r.quantity) })),
      });
    } catch (error) {
      const result = formErrorsFrom(error);
      const mapped = {};
      for (const [path, msg] of Object.entries(result.fieldErrors)) {
        const match = path.match(/^components\.(\d+)/);
        if (match && chosen[match[1]]) mapped[`row:${chosen[match[1]].rowId}`] = msg;
        else mapped[path] = msg;
      }
      setErrors(mapped);
      setMessage(result.message);
      setPending(false);
    }
  }

  return (
    <form noValidate onSubmit={handleSubmit} aria-label="Package details" className="space-y-5">
      <FormMessage>{message}</FormMessage>
      <TextField
        label="Package name"
        name="name"
        value={name}
        onChange={(e) => setName(e.target.value)}
        error={errors.name}
        required
      />
      <TextAreaField
        label="Description"
        name="description"
        rows={2}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        error={errors.description}
      />
      <fieldset className="space-y-3">
        <legend className="type-label text-ink">Included equipment</legend>
        <p className="type-caption text-muted">
          One row per item; use the quantity for several units of the same item.
        </p>
        <FormMessage>{errors.components}</FormMessage>
        <ul className="space-y-3">
          {rows.map((row, index) => {
            const error = errors[`row:${row.rowId}`];
            return (
              <li
                key={row.rowId}
                className="grid grid-cols-[minmax(0,1fr)_5rem_2.5rem] items-start gap-2"
              >
                <div className="min-w-0">
                  <select
                    aria-label={`Item ${index + 1}`}
                    className={control}
                    value={row.equipment}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `pkg-row-${row.rowId}` : undefined}
                    onChange={(e) => setRow(row.rowId, { equipment: e.target.value })}
                  >
                    <option value="">Choose equipment</option>
                    {options.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.name}
                      </option>
                    ))}
                  </select>
                  {error && (
                    <p
                      id={`pkg-row-${row.rowId}`}
                      className="mt-1 type-caption font-medium text-danger-ink"
                    >
                      <span className="sr-only">Error: </span>
                      {error}
                    </p>
                  )}
                </div>
                <input
                  type="number"
                  min={1}
                  max={20}
                  aria-label={`Quantity of item ${index + 1}`}
                  className={control}
                  value={row.quantity}
                  onChange={(e) => setRow(row.rowId, { quantity: e.target.value })}
                />
                <IconButton
                  icon={X}
                  label={`Remove item ${index + 1}`}
                  onClick={() => setRows((list) => list.filter((r) => r.rowId !== row.rowId))}
                />
              </li>
            );
          })}
        </ul>
        <Button
          variant="secondary"
          size="sm"
          icon={Plus}
          onClick={() => setRows((l) => [...l, newRow()])}
        >
          Add item
        </Button>
      </fieldset>
      <Composition rows={rows} options={equipmentOptions} />
      <div className="flex flex-wrap gap-3 border-t border-line pt-4">
        <Button type="submit" loading={pending} loadingLabel="Saving…">
          {pkg ? 'Save package' : 'Create package'}
        </Button>
        <Button variant="secondary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** `/vendor/packages`: create, edit, archive and restore rental packages. */
export default function PackagesManagePage() {
  const [editing, setEditing] = useState(null); // 'new' | package id | null
  const [notice, setNotice] = useState({ tone: 'success', text: '' });
  const list = useResource(
    (signal) => vendorReservationsApi.packages('all', { signal }).then((r) => r.items),
    'vendor-packages',
  );
  const equipment = useResource(
    (signal) =>
      inventoryApi
        .equipmentList({ status: 'active', limit: 100, sort: 'name' }, { signal })
        .then((r) => r.items),
    'package-equipment-options',
  );

  async function act(action, text) {
    setNotice({ tone: 'success', text: '' });
    try {
      await action();
      setNotice({ tone: 'success', text });
      list.reload();
    } catch (error) {
      setNotice({ tone: 'error', text: error.message });
    }
  }

  const editingPackage = list.data?.find((p) => p.id === editing);
  const columns = [
    {
      key: 'name',
      header: 'Package',
      width: '28%',
      render: (pkg) => (
        <div className="min-w-0">
          <p className="font-medium break-words text-ink">{pkg.name}</p>
          {pkg.status === 'active' && pkg.bookable && (
            <Link
              to={`/packages/${pkg.slug}`}
              className="type-caption underline underline-offset-4"
            >
              View in catalogue
            </Link>
          )}
        </div>
      ),
    },
    {
      key: 'contents',
      header: 'Contents',
      render: (pkg) => (
        <ul className="space-y-0.5">
          {pkg.components.map((c) => (
            <li key={c.equipment.id} className="break-words">
              {c.quantity} × {c.equipment.name ?? 'Missing item'}
              {c.equipment.name && !c.equipment.bookable && (
                <span className="text-warning-ink"> — not bookable</span>
              )}
            </li>
          ))}
        </ul>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (pkg) => (
        <div className="flex flex-wrap gap-1">
          <StatusBadge status={pkg.status}>{RECORD_STATUS_LABELS[pkg.status]}</StatusBadge>
          {!pkg.bookable && pkg.status === 'active' && (
            <StatusBadge tone="warning" wrap>
              Hidden: an item is archived
            </StatusBadge>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (pkg) => (
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={buttonClass('secondary', 'sm')}
            aria-label={`Edit ${pkg.name}`}
            onClick={() => setEditing(pkg.id)}
          >
            Edit
          </button>
          {pkg.status === 'active' ? (
            <ConfirmButton
              variant="small"
              confirmLabel="Archive"
              onConfirm={() =>
                act(() => vendorReservationsApi.archivePackage(pkg.id), `“${pkg.name}” archived.`)
              }
            >
              Archive
            </ConfirmButton>
          ) : (
            <button
              type="button"
              className={buttonClass('secondary', 'sm')}
              onClick={() =>
                act(() => vendorReservationsApi.restorePackage(pkg.id), `“${pkg.name}” restored.`)
              }
            >
              Restore
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="pb-12">
      <PageHeader
        title="Rental packages"
        meta={
          <span>
            Bundles of existing equipment, booked from real stock. Archiving hides a package from
            customers; existing reservations keep it.
          </span>
        }
        actions={
          <Button icon={Plus} onClick={() => setEditing('new')} aria-haspopup="dialog">
            New package
          </Button>
        }
      />

      <div className="mb-4 empty:hidden">
        <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
      </div>

      {list.status === 'error' && !list.data ? (
        <LoadError error={list.error} onRetry={list.reload} what="packages" />
      ) : !list.data ? (
        <LoadingState label="Loading packages" />
      ) : list.data.length === 0 ? (
        <EmptyState title="No packages yet">
          Create a bundle such as “Wedding photography kit”.
        </EmptyState>
      ) : (
        <DataTable caption="Packages" columns={columns} rows={list.data} minWidth="44rem" />
      )}

      <Dialog
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        size="lg"
        title={editing === 'new' ? 'New package' : `Edit ${editingPackage?.name ?? 'package'}`}
      >
        {editing &&
          (!equipment.data ? (
            equipment.status === 'error' ? (
              <LoadError error={equipment.error} onRetry={equipment.reload} what="equipment" />
            ) : (
              <LoadingState label="Loading equipment" />
            )
          ) : (
            <PackageForm
              key={editing}
              pkg={editing === 'new' ? null : editingPackage}
              equipmentOptions={equipment.data}
              onCancel={() => setEditing(null)}
              onSubmit={async (data) => {
                if (editing === 'new') await vendorReservationsApi.createPackage(data);
                else await vendorReservationsApi.updatePackage(editing, data);
                setNotice({ tone: 'success', text: `Package “${data.name}” saved.` });
                setEditing(null);
                list.reload();
              }}
            />
          ))}
      </Dialog>
    </div>
  );
}
