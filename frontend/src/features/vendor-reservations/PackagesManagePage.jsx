import {
  ArchiveRestore,
  ChevronDown,
  ExternalLink,
  Package as PackageIcon,
  Pencil,
  Plus,
  X,
} from 'lucide-react';
import { useId, useState } from 'react';
import { useUrlSearchParams } from '../../lib/routing.js';
import { useVendorFloSelection } from '../business-assistant/vendorFloSelection.js';
import Link from '../../components/ui/Link.jsx';
import LoadingState, { Skeleton } from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import FilterTabs from '../../components/ui/FilterTabs.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import IconTile from '../../components/ui/IconTile.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass, controlStyles } from '../../components/ui/styles.js';
import { formatPKR, RECORD_STATUS_LABELS } from '../../lib/format.js';
import { formErrorsFrom } from '../../lib/forms.js';
import { useResource } from '../../lib/useResource.js';
import { inventoryApi } from '../inventory/inventory.api.js';
import { primaryImage } from '../inventory/images.js';
import { EquipmentImage, WorkspaceHeader } from '../inventory/ui.jsx';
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

/** "2 models · 5 units" — models and units are never conflated. */
function compositionLabel(components) {
  const models = components.length;
  const units = components.reduce((sum, c) => sum + (Number(c.quantity) || 0), 0);
  return `${models} equipment model${models === 1 ? '' : 's'} · ${units} unit${units === 1 ? '' : 's'}`;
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
    <section aria-label="Package contents" className="rounded-lg bg-sunken/60 px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-semibold text-ink">This package will contain</p>
        <p className="text-xs text-muted tabular-nums">{compositionLabel(chosen)}</p>
      </div>
      <ul className="mt-2 divide-y divide-line text-sm">
        {chosen.map((c) => (
          <li key={c.rowId} className="flex items-center justify-between gap-4 py-1.5">
            <span className="min-w-0 break-words">
              <span className="font-semibold tabular-nums">{Number(c.quantity) || 0} ×</span>{' '}
              {c.item?.name ?? 'Unknown item'}
            </span>
            {c.item?.pricing && (
              <span className="shrink-0 text-xs text-ink-soft tabular-nums">
                {formatPKR(c.item.pricing.dailyRate)}/day each
              </span>
            )}
          </li>
        ))}
      </ul>
      {listed && (
        <p className="mt-2 text-xs leading-5 text-ink-soft">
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
      <fieldset className="space-y-3 border-t border-line pt-4">
        <legend className="float-left text-sm font-semibold text-ink">Included equipment</legend>
        <p className="clear-left pt-0.5 text-xs text-muted">
          One row per equipment model; use the quantity for several units of the same model.
        </p>
        <div
          aria-hidden="true"
          className="hidden grid-cols-[2.5rem_minmax(0,1fr)_5rem_2.5rem] gap-2 text-xs text-muted sm:grid"
        >
          <span />
          <span>Equipment model</span>
          <span>Units</span>
        </div>
        <FormMessage>{errors.components}</FormMessage>
        <ul className="space-y-3">
          {rows.map((row, index) => {
            const error = errors[`row:${row.rowId}`];
            return (
              <li
                key={row.rowId}
                className="grid grid-cols-[2.5rem_minmax(0,1fr)_5rem_2.5rem] items-start gap-2"
              >
                <EquipmentImage
                  image={primaryImage(options.find((o) => o.id === row.equipment)?.images)}
                  className="size-10 rounded-md"
                  iconClassName="size-4"
                />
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

const VISIBLE_ROWS = 4;

/** One rental package: name, status, composition rows and its actions. */
function PackageCard({ pkg, imageFor, act, onEdit }) {
  const flo = useVendorFloSelection();
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const extra = pkg.components.length - VISIBLE_ROWS;
  const rows = expanded ? pkg.components : pkg.components.slice(0, VISIBLE_ROWS);
  const archived = pkg.status === 'archived';

  return (
    <article
      aria-labelledby={`package-${pkg.id}`}
      className={`flex h-full min-w-0 flex-col rounded-xl border border-line bg-surface p-4 shadow-card sm:p-5 ${
        archived ? 'bg-sunken/30' : ''
      }`}
    >
      <div className="flex items-start gap-3">
        <IconTile icon={PackageIcon} size="md" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <h3
              id={`package-${pkg.id}`}
              className="text-base leading-6 font-semibold tracking-[-0.01em] break-words text-ink"
            >
              {pkg.name}
            </h3>
            <StatusBadge status={pkg.status}>{RECORD_STATUS_LABELS[pkg.status]}</StatusBadge>
          </div>
          <p className="text-xs text-muted tabular-nums">{compositionLabel(pkg.components)}</p>
        </div>
      </div>
      {pkg.description && (
        <p className="mt-3 line-clamp-2 text-[0.8125rem] leading-5 break-words text-ink-soft">
          {pkg.description}
        </p>
      )}
      {!pkg.bookable && pkg.status === 'active' && (
        <p className="mt-3">
          <StatusBadge tone="warning" wrap>
            Hidden: an item is archived
          </StatusBadge>
        </p>
      )}

      <div className="mt-3 border-t border-line pt-2">
        <p className="sr-only">Included equipment</p>
        <ul id={listId} className="divide-y divide-line">
          {rows.map((c) => (
            <li key={c.equipment.id} className="flex items-center gap-3 py-2">
              <EquipmentImage
                image={imageFor(c.equipment.id)}
                className="size-9 shrink-0 rounded-md"
                iconClassName="size-3.5"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-ink" title={c.equipment.name ?? undefined}>
                  {c.equipment.name ?? 'Missing item'}
                </p>
                {c.equipment.name && !c.equipment.bookable && (
                  <p className="text-xs text-warning-ink">Not bookable</p>
                )}
              </div>
              <span className="shrink-0 rounded-md bg-sunken px-2 py-0.5 text-xs font-semibold text-ink tabular-nums">
                <span className="sr-only">Quantity </span>× {c.quantity}
              </span>
            </li>
          ))}
        </ul>
        {extra > 0 && (
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded((v) => !v)}
            className="mt-1 inline-flex min-h-8 items-center gap-1 text-[0.8125rem] font-medium text-ink-soft hover:text-ink [&_svg]:size-4"
          >
            {expanded ? 'Show fewer' : `Show ${extra} more`}
            <ChevronDown
              aria-hidden="true"
              className={`transition-transform ${expanded ? 'rotate-180' : ''}`}
            />
          </button>
        )}
      </div>

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
        {pkg.status === 'active' && pkg.bookable && (
          <Link
            to={`/packages/${pkg.slug}`}
            className={`${buttonClass('ghost', 'sm')} min-h-9 mr-auto`}
          >
            <ExternalLink aria-hidden="true" />
            View in catalogue
          </Link>
        )}
        <button
          type="button"
          className={`${buttonClass('secondary', 'sm')} min-h-9`}
          aria-label={`Edit ${pkg.name}`}
          aria-haspopup="dialog"
          onClick={onEdit}
        >
          <Pencil aria-hidden="true" />
          Edit
        </button>
        {flo && (
          <button
            type="button"
            className={buttonClass('ghost', 'sm')}
            aria-label={`Ask Flo about ${pkg.name}`}
            onClick={() => flo.select({ kind: 'package', id: pkg.id, label: pkg.name })}
          >
            Ask Flo
          </button>
        )}
        {archived ? (
          <button
            type="button"
            className={`${buttonClass('secondary', 'sm')} min-h-9`}
            onClick={() =>
              act(() => vendorReservationsApi.restorePackage(pkg.id), `“${pkg.name}” restored.`)
            }
          >
            <ArchiveRestore aria-hidden="true" />
            Restore
          </button>
        ) : (
          <ConfirmButton
            variant="small"
            confirmLabel="Archive"
            onConfirm={() =>
              act(() => vendorReservationsApi.archivePackage(pkg.id), `“${pkg.name}” archived.`)
            }
          >
            Archive
          </ConfirmButton>
        )}
      </div>
    </article>
  );
}

/**
 * `/vendor/packages` (Phase R4): rental packages as bundle cards — each lists
 * its equipment models with the quantity of each — plus create, edit, archive
 * and restore. Packages hold no stock of their own; availability is checked
 * on the included equipment for the customer's dates.
 */
export default function PackagesManagePage() {
  const [editing, setEditing] = useState(null); // 'new' | package id | null
  const [params, setParams] = useUrlSearchParams();
  const status = params.get('status');
  const filter = ['active', 'archived'].includes(status) ? status : 'all';
  const setFilter = (value) => setParams(value === 'all' ? {} : { status: value });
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

  // Thumbnails come from the active equipment already loaded for the form;
  // anything not in that list shows the neutral placeholder.
  const imageFor = (id) => primaryImage(equipment.data?.find((e) => e.id === id)?.images);
  const all = list.data ?? [];
  const counts = {
    all: all.length,
    active: all.filter((p) => p.status === 'active').length,
    archived: all.filter((p) => p.status === 'archived').length,
  };
  const shown = all.filter((p) => filter === 'all' || p.status === filter);
  const editingPackage = all.find((p) => p.id === editing);

  return (
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Rental packages"
        description="Bundles of existing equipment, booked from real stock. Archiving hides a package from customers; existing reservations keep it."
        actions={
          <Button
            variant="accent"
            icon={Plus}
            className="flex-1 sm:flex-none"
            onClick={() => setEditing('new')}
            aria-haspopup="dialog"
          >
            New package
          </Button>
        }
      />

      <div className="empty:hidden">
        <FormMessage tone={notice.tone}>{notice.text}</FormMessage>
      </div>

      {list.data && all.length > 0 && (
        <FilterTabs
          label="Show"
          items={['all', 'active', 'archived'].map((value) => ({
            value,
            label: `${value === 'all' ? 'All' : RECORD_STATUS_LABELS[value]} (${counts[value]})`,
          }))}
          value={filter}
          onChange={setFilter}
          className="border-b border-line"
        />
      )}

      {list.status === 'error' && !list.data ? (
        <LoadError error={list.error} onRetry={list.reload} what="packages" />
      ) : !list.data ? (
        <div aria-busy="true" className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          <p role="status" className="sr-only">
            Loading packages…
          </p>
          {[0, 1].map((n) => (
            <Skeleton key={n} className="h-56 w-full rounded-xl" />
          ))}
        </div>
      ) : all.length === 0 ? (
        <EmptyState icon={PackageIcon} title="No packages yet">
          Create a bundle such as “Wedding photography kit”.
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState compact title="No packages here">
          Nothing matches this filter.
        </EmptyState>
      ) : (
        <ul aria-label="Packages" className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
          {shown.map((pkg) => (
            <li key={pkg.id} className="min-w-0">
              <PackageCard
                pkg={pkg}
                imageFor={imageFor}
                act={act}
                onEdit={() => setEditing(pkg.id)}
              />
            </li>
          ))}
        </ul>
      )}

      <Dialog
        open={Boolean(editing)}
        onClose={() => setEditing(null)}
        size="lg"
        title={editing === 'new' ? 'New package' : `Edit ${editingPackage?.name ?? 'package'}`}
        description="Choose existing equipment models and how many units of each the package includes."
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
