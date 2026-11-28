import { useState } from 'react';
import { Link } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import { RECORD_STATUS_LABELS } from '../../lib/format.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { useResource } from '../../lib/useResource.js';
import { inventoryApi } from '../inventory/inventory.api.js';
import { vendorReservationsApi } from './vendorReservations.api.js';

let rowSeq = 0;
const newRow = (equipment = '', quantity = 1) => ({ rowId: ++rowSeq, equipment, quantity });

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

function PackageForm({ pkg, equipmentOptions, onSubmit, onCancel }) {
  const [name, setName] = useState(pkg?.name ?? '');
  const [description, setDescription] = useState(pkg?.description ?? '');
  const [rows, setRows] = useState(() =>
    pkg ? pkg.components.map((c) => newRow(c.equipment.id, c.quantity)) : [newRow()],
  );
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(false);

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
    <form noValidate onSubmit={handleSubmit} className="space-y-5">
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
      <fieldset>
        <legend className="text-sm font-medium">Included equipment</legend>
        <p className="text-xs text-muted">
          Price is the sum of these items for the customer’s dates.
        </p>
        <FormMessage>{errors.components}</FormMessage>
        <ul className="mt-3 space-y-3">
          {rows.map((row, index) => (
            <li key={row.rowId} className="grid grid-cols-[1fr_5rem_auto] items-start gap-2">
              <div>
                <select
                  aria-label={`Item ${index + 1}`}
                  className={`${filterSelectStyles} w-full sm:w-full`}
                  value={row.equipment}
                  onChange={(e) => setRow(row.rowId, { equipment: e.target.value })}
                >
                  <option value="">Choose equipment</option>
                  {equipmentOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
                </select>
                {errors[`row:${row.rowId}`] && (
                  <p className="mt-1 text-xs text-danger-ink">{errors[`row:${row.rowId}`]}</p>
                )}
              </div>
              <input
                type="number"
                min={1}
                max={20}
                aria-label={`Quantity of item ${index + 1}`}
                className={`${filterSelectStyles} w-full sm:w-full`}
                value={row.quantity}
                onChange={(e) => setRow(row.rowId, { quantity: e.target.value })}
              />
              <button
                type="button"
                className={`${buttonStyles.ghost} mt-1`}
                aria-label={`Remove item ${index + 1}`}
                onClick={() => setRows((list) => list.filter((r) => r.rowId !== row.rowId))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          className={`${buttonStyles.small} mt-3`}
          onClick={() => setRows((l) => [...l, newRow()])}
        >
          Add item
        </button>
      </fieldset>
      <div className="flex gap-3">
        <button type="submit" className={buttonStyles.primary} disabled={pending}>
          {pending ? 'Saving…' : pkg ? 'Save package' : 'Create package'}
        </button>
        <button type="button" className={buttonStyles.secondary} onClick={onCancel}>
          Cancel
        </button>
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

  return (
    <div className="pb-12">
      <PageHeader
        title="Rental packages"
        meta={<span>Bundles of existing equipment, booked from real stock.</span>}
        actions={
          !editing && (
            <button
              type="button"
              className={buttonStyles.primary}
              onClick={() => setEditing('new')}
            >
              New package
            </button>
          )
        }
      />

      {editing && (
        <section className="mb-8 border border-line bg-surface p-5">
          <h2 className="mb-4 text-base font-semibold">
            {editing === 'new' ? 'New package' : `Edit ${editingPackage?.name ?? ''}`}
          </h2>
          {!equipment.data ? (
            <LoadingState label="Loading equipment" />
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
          )}
        </section>
      )}

      <div className="mb-4">
        <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
      </div>

      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="packages" />
      ) : !list.data ? (
        <LoadingState label="Loading packages" />
      ) : list.data.length === 0 ? (
        <EmptyState title="No packages yet">
          Create a bundle such as “Wedding photography kit”.
        </EmptyState>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {list.data.map((pkg) => (
            <li key={pkg.id} className="flex flex-wrap items-start justify-between gap-4 py-4">
              <div className="min-w-0 max-w-2xl">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-medium">{pkg.name}</p>
                  <StatusBadge status={pkg.status}>{RECORD_STATUS_LABELS[pkg.status]}</StatusBadge>
                  {!pkg.bookable && pkg.status === 'active' && (
                    <StatusBadge tone="warning">Hidden: an item is archived</StatusBadge>
                  )}
                </div>
                <p className="mt-1 text-sm text-ink-soft">
                  {pkg.components
                    .map((c) => `${c.quantity} × ${c.equipment.name ?? 'Missing item'}`)
                    .join(' · ')}
                </p>
                {pkg.status === 'active' && pkg.bookable && (
                  <Link
                    to={`/packages/${pkg.slug}`}
                    className="text-xs text-ink underline underline-offset-2 underline-offset-4 hover:underline"
                  >
                    View in catalogue
                  </Link>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={buttonStyles.small}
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
                      act(
                        () => vendorReservationsApi.archivePackage(pkg.id),
                        `“${pkg.name}” archived.`,
                      )
                    }
                  >
                    Archive
                  </ConfirmButton>
                ) : (
                  <button
                    type="button"
                    className={buttonStyles.small}
                    onClick={() =>
                      act(
                        () => vendorReservationsApi.restorePackage(pkg.id),
                        `“${pkg.name}” restored.`,
                      )
                    }
                  >
                    Restore
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
