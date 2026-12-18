import {
  ArchiveRestore,
  ArrowLeft,
  Ban,
  Banknote,
  Box,
  CalendarDays,
  Check,
  Clock,
  Eye,
  FileText,
  History,
  Info,
  Layers,
  Link2,
  ListChecks,
  Pencil,
  Plus,
  ImageOff,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import LoadingState, { Skeleton } from '../../components/feedback/LoadingState.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import Card, { CardHeader, CountBadge } from '../../components/ui/Card.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import DistributionDonut from '../../components/ui/DistributionDonut.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import IconTile from '../../components/ui/IconTile.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { TabPanel, Tabs } from '../../components/ui/Tabs.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { assetUrl } from '../../lib/config.js';
import { CONDITION_LABELS, formatDate, formatPKR, RECORD_STATUS_LABELS } from '../../lib/format.js';
import { useUrlSearchParams } from '../../lib/routing.js';
import { useResource } from '../../lib/useResource.js';
import ImageManager from './ImageManager.jsx';
import { inventoryApi } from './inventory.api.js';
import { CUSTODY_LABELS, UNIT_SERVICE_LABELS } from './labels.js';
import { primaryImage } from './images.js';
import { EquipmentImage, KeyValueList, Notice } from './ui.jsx';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'units', label: 'Physical units' },
  { id: 'pricing', label: 'Pricing' },
  { id: 'media', label: 'Media' },
];
const TAB_IDS = new Set(TABS.map((t) => t.id));

// Custody tones: a unit with a customer is in service but not on the shelf.
const CUSTODY_TONES = {
  in_stock: 'positive',
  checked_out: 'info',
  awaiting_inspection: 'warning',
};

// ---- summary (every tab) ---------------------------------------------------------------

function Summary({ equipment, runAction, actionError }) {
  const isArchived = equipment.status === 'archived';
  const brandModel = [equipment.brand, equipment.model].filter(Boolean).join(' · ');
  return (
    <Card aria-labelledby="equipment-title" className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-center gap-4">
          <EquipmentImage
            image={primaryImage(equipment.images)}
            className="hidden size-16 shrink-0 rounded-lg sm:block"
            iconClassName="size-5"
          />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <h1
                id="equipment-title"
                className="text-[1.375rem] leading-8 font-semibold tracking-[-0.02em] break-words text-ink sm:text-2xl"
              >
                {equipment.name}
              </h1>
              <StatusBadge status={equipment.status}>
                {RECORD_STATUS_LABELS[equipment.status]}
              </StatusBadge>
            </div>
            <p className="mt-1 flex flex-wrap gap-x-2 text-sm text-ink-soft">
              {brandModel && <span>{brandModel}</span>}
              {brandModel && <span aria-hidden="true">·</span>}
              <span>{equipment.category.name}</span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            to={`/vendor/inventory/${equipment.id}/edit`}
            className={`${buttonClass('secondary')} min-h-9`}
          >
            <Pencil aria-hidden="true" />
            Edit
          </Link>
          {isArchived ? (
            <button
              type="button"
              className={`${buttonClass('secondary')} min-h-9`}
              onClick={() => runAction(() => inventoryApi.restoreEquipment(equipment.id))}
            >
              <ArchiveRestore aria-hidden="true" />
              Restore
            </button>
          ) : (
            <ConfirmButton
              prompt="Hide from the catalogue?"
              confirmLabel="Archive"
              onConfirm={() => runAction(() => inventoryApi.archiveEquipment(equipment.id))}
            >
              Archive
            </ConfirmButton>
          )}
        </div>
      </div>

      <div className="space-y-2 empty:hidden [&:not(:empty)]:mt-4">
        <ActionError error={actionError} />
        {isArchived && (
          <Notice icon={Info}>
            Archived equipment is hidden from customers. Its units and photos are kept, and existing
            reservations are unaffected.
          </Notice>
        )}
        {equipment.category.status === 'archived' && (
          <Notice tone="warning" icon={Info}>
            Its category “{equipment.category.name}” is archived, so this item is hidden from the
            catalogue. Restore the category or move the item to an active category.
          </Notice>
        )}
      </div>
    </Card>
  );
}

// ---- shared pieces --------------------------------------------------------------------

/** Counts of the loaded units by custody — only from the unit records themselves. */
function custodyCounts(units) {
  const counts = { in_stock: 0, checked_out: 0, awaiting_inspection: 0 };
  for (const u of units) {
    if (u.status === 'retired') continue;
    counts[u.physicalState ?? 'in_stock'] = (counts[u.physicalState ?? 'in_stock'] ?? 0) + 1;
  }
  return counts;
}

function StockRow({ icon, tone, label, value, hint }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      <IconTile icon={icon} tone={tone} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="text-sm text-ink">{label}</p>
        {hint && <p className="text-xs text-muted">{hint}</p>}
      </div>
      <p className="text-lg leading-6 font-semibold text-ink tabular-nums">{value}</p>
    </li>
  );
}

function StockCard({ equipment, units }) {
  const { unitCounts } = equipment;
  const custody = units.data ? custodyCounts(units.data) : null;
  const out = custody ? custody.checked_out + custody.awaiting_inspection : 0;
  return (
    <Card aria-labelledby="stock-heading" className="p-4 sm:p-5">
      <CardHeader id="stock-heading" title="Stock summary" />
      <ul className="mt-2 divide-y divide-line">
        <StockRow
          icon={Box}
          tone="success"
          label="Units in service"
          value={unitCounts.available}
          hint={
            custody && out > 0
              ? `${custody.checked_out} with customers${
                  custody.awaiting_inspection
                    ? ` · ${custody.awaiting_inspection} awaiting inspection`
                    : ''
                }`
              : undefined
          }
        />
        <StockRow
          icon={Wrench}
          tone={unitCounts.maintenance ? 'warning' : 'neutral'}
          label="In maintenance"
          value={unitCounts.maintenance}
        />
        <StockRow icon={Ban} tone="neutral" label="Retired" value={unitCounts.retired} />
      </ul>
      <p className="mt-3 text-xs leading-5 text-muted">
        Operational status today, not availability for particular dates — customers see
        date-specific availability when they choose a rental period.
      </p>
    </Card>
  );
}

function PricingCard({ pricing, onOpen }) {
  return (
    <Card aria-labelledby="pricing-heading" className="p-4 sm:p-5">
      <CardHeader
        id="pricing-heading"
        title="Rental pricing"
        actions={
          <button
            type="button"
            onClick={onOpen}
            className="text-[0.8125rem] font-medium text-ink-soft underline-offset-4 hover:text-ink hover:underline"
          >
            Details
          </button>
        }
      />
      <KeyValueList
        className="mt-2"
        items={[
          { label: 'Daily rate', icon: CalendarDays, value: formatPKR(pricing.dailyRate) },
          {
            label: 'Hourly rate',
            icon: Clock,
            value: pricing.hourlyRate === null ? 'Not offered' : formatPKR(pricing.hourlyRate),
          },
        ]}
      />
      <h3 className="mt-3 border-t border-line pt-3 text-[0.8125rem] font-semibold text-ink">
        Security deposit
      </h3>
      <KeyValueList
        items={[
          {
            label: 'Per unit',
            icon: ShieldCheck,
            tone: 'info',
            note: 'Refundable — never counted as revenue.',
            value: formatPKR(pricing.securityDeposit),
          },
        ]}
      />
    </Card>
  );
}

// ---- overview ---------------------------------------------------------------------------

function Gallery({ equipment }) {
  const primary = primaryImage(equipment.images);
  const [selectedId, setSelectedId] = useState(null);
  const shown = equipment.images.find((i) => i.id === selectedId) ?? primary;
  return (
    <div className="min-w-0">
      {shown ? (
        <div className="aspect-[4/3] overflow-hidden rounded-lg bg-sunken">
          <img
            src={assetUrl(shown.url)}
            alt={`${equipment.name}, ${shown === primary ? 'primary photo' : 'photo'}`}
            width="640"
            height="480"
            className="size-full object-cover"
          />
        </div>
      ) : (
        <div className="flex aspect-[4/3] flex-col items-center justify-center gap-2 rounded-lg bg-sunken px-4 text-center text-sm text-muted">
          <ImageOff aria-hidden="true" strokeWidth={1.5} className="size-7 text-slate" />
          No photo yet — customers see a neutral placeholder.
        </div>
      )}
      {equipment.images.length > 1 && (
        <ul className="mt-2 grid grid-cols-5 gap-2" aria-label="Photos">
          {equipment.images.map((image, index) => {
            const active = image.id === shown.id;
            return (
              <li key={image.id}>
                <button
                  type="button"
                  aria-pressed={active}
                  aria-label={`Show photo ${index + 1}`}
                  onClick={() => setSelectedId(image.id)}
                  className={`block aspect-square w-full overflow-hidden rounded-md border-2 bg-sunken ${
                    active ? 'border-primary' : 'border-transparent hover:border-line-strong'
                  }`}
                >
                  <img
                    src={assetUrl(image.url)}
                    alt=""
                    loading="lazy"
                    className="size-full object-cover"
                  />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function OverviewPanel({ equipment, units, openTab }) {
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-4">
        <Card aria-labelledby="specs-heading" className="p-4 sm:p-5">
          <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
            <Gallery equipment={equipment} />
            <div className="min-w-0">
              <CardHeader
                id="specs-heading"
                title="Specifications"
                description="As listed on the catalogue page."
              />
              {equipment.specifications.length === 0 ? (
                <p className="mt-3 text-sm text-muted">None listed.</p>
              ) : (
                <KeyValueList
                  className="mt-2"
                  items={equipment.specifications.map((spec) => ({
                    key: spec.key,
                    label: spec.key,
                    value: spec.value,
                  }))}
                />
              )}
            </div>
          </div>
        </Card>

        <div className="grid gap-4 lg:grid-cols-2">
          <Card aria-labelledby="acc-heading" className="p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <IconTile icon={ListChecks} size="sm" />
              <CardHeader
                id="acc-heading"
                title="Included accessories"
                description="Checked at preparation and on return."
              />
            </div>
            {equipment.includedAccessories.length === 0 ? (
              <p className="mt-3 text-sm text-muted">None listed.</p>
            ) : (
              <ul className="mt-3 flex flex-wrap gap-2">
                {equipment.includedAccessories.map((item) => (
                  <li
                    key={item}
                    className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-[0.8125rem] text-ink"
                  >
                    <Check aria-hidden="true" className="size-3.5 shrink-0 text-success" />
                    <span className="break-words">{item}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card aria-labelledby="desc-heading" className="p-4 sm:p-5">
            <div className="flex items-start gap-3">
              <IconTile icon={FileText} size="sm" />
              <CardHeader id="desc-heading" title="Description" />
            </div>
            <p className="mt-3 text-sm leading-6 break-words whitespace-pre-line text-ink-soft">
              {equipment.description || 'No description.'}
            </p>
          </Card>
        </div>
      </div>

      <aside className="min-w-0 space-y-4" aria-label="Pricing and stock">
        <StockCard equipment={equipment} units={units} />
        <PricingCard pricing={equipment.pricing} onOpen={() => openTab('pricing')} />
        <Card aria-labelledby="catalogue-heading" className="p-4 sm:p-5">
          <CardHeader id="catalogue-heading" title="Catalogue" />
          <KeyValueList
            className="mt-2"
            items={[
              {
                label: 'Catalogue address',
                icon: Link2,
                value: <code className="font-mono text-xs">/equipment/{equipment.slug}</code>,
              },
              { label: 'Last updated', icon: History, value: formatDate(equipment.updatedAt) },
            ]}
          />
        </Card>
      </aside>
    </div>
  );
}

// ---- physical units -------------------------------------------------------------------

const UNIT_COLUMNS = [
  {
    key: 'assetCode',
    header: 'Asset code',
    render: (u) => (
      <Link
        to={`/vendor/units/${u.id}`}
        className="font-mono text-[0.8125rem] font-semibold tracking-tight text-ink underline-offset-4 hover:underline"
      >
        {u.assetCode}
      </Link>
    ),
  },
  { key: 'serial', header: 'Serial number', render: (u) => u.serialNumber || '—' },
  {
    key: 'status',
    header: 'Status',
    render: (u) => <StatusBadge status={u.status}>{UNIT_SERVICE_LABELS[u.status]}</StatusBadge>,
  },
  {
    key: 'custody',
    header: 'Custody',
    render: (u) =>
      u.status === 'retired' && (u.physicalState ?? 'in_stock') === 'in_stock' ? (
        <span className="text-muted">—</span>
      ) : (
        <StatusBadge tone={CUSTODY_TONES[u.physicalState ?? 'in_stock']} marker={false} wrap>
          {CUSTODY_LABELS[u.physicalState ?? 'in_stock'] ?? '—'}
        </StatusBadge>
      ),
  },
  {
    key: 'condition',
    header: 'Condition',
    render: (u) => CONDITION_LABELS[u.conditionGrade],
  },
  {
    key: 'acquired',
    header: 'Acquired',
    render: (u) => (
      <span className="whitespace-nowrap tabular-nums">
        {u.acquiredOn ? formatDate(u.acquiredOn) : '—'}
      </span>
    ),
  },
  {
    key: 'actions',
    header: <span className="sr-only">Actions</span>,
    align: 'right',
    render: (u) => (
      <div className="flex justify-end gap-1">
        <Link
          to={`/vendor/units/${u.id}`}
          className={buttonClass('ghost', 'sm')}
          aria-label={`View unit ${u.assetCode}`}
        >
          <Eye aria-hidden="true" />
          View
        </Link>
        <Link
          to={`/vendor/units/${u.id}/edit`}
          className={buttonClass('ghost', 'sm')}
          aria-label={`Edit unit ${u.assetCode}`}
        >
          <Pencil aria-hidden="true" />
          Edit
        </Link>
      </div>
    ),
  },
];

function UnitsPanel({ equipment, units }) {
  const addUnit = (
    <Link
      to={`/vendor/inventory/${equipment.id}/units/new`}
      className={`${buttonClass('secondary', 'sm')} min-h-9`}
    >
      <Plus aria-hidden="true" />
      Add unit
    </Link>
  );
  const list = units.data ?? [];
  const byStatus = { available: 0, maintenance: 0, retired: 0 };
  for (const u of list) byStatus[u.status] = (byStatus[u.status] ?? 0) + 1;
  const custody = custodyCounts(list);

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <Card aria-labelledby="units-heading" className="min-w-0 overflow-hidden">
        <CardHeader
          id="units-heading"
          title="Physical units"
          badge={units.data && <CountBadge count={list.length} label="units" />}
          description="Each unit is one physical item with its own asset code, condition and history."
          actions={addUnit}
          className="p-4 sm:p-5"
        />
        {units.status === 'error' && !units.data ? (
          <div className="px-4 pb-4 sm:px-5 sm:pb-5">
            <LoadError error={units.error} onRetry={units.reload} what="the units" />
          </div>
        ) : !units.data ? (
          <div aria-busy="true" className="space-y-2 px-4 pb-4 sm:px-5">
            <p role="status" className="sr-only">
              Loading units…
            </p>
            {[0, 1, 2].map((n) => (
              <Skeleton key={n} className="h-10 w-full" />
            ))}
          </div>
        ) : list.length === 0 ? (
          <div className="px-4 pb-4 sm:px-5 sm:pb-5">
            <EmptyState compact icon={Box} title="No physical units yet" action={addUnit}>
              Customers see this item as unavailable until at least one unit is in service.
            </EmptyState>
          </div>
        ) : (
          <div className="border-t border-line">
            <DataTable
              caption="Physical units"
              minWidth="46rem"
              stackBelow="lg"
              rows={list}
              columns={UNIT_COLUMNS}
              variant="card"
              density="comfortable"
            />
          </div>
        )}
      </Card>

      <div className="min-w-0 space-y-4">
        <Card aria-labelledby="unit-status-heading" className="p-4 sm:p-5">
          <CardHeader id="unit-status-heading" title="Unit status" />
          <DistributionDonut
            className="mt-4"
            size={112}
            stroke={14}
            centerLabel={list.length === 1 ? 'Unit' : 'Units'}
            segments={[
              {
                key: 'available',
                label: 'In service',
                value: byStatus.available,
                color: 'var(--color-success)',
                hint:
                  custody.checked_out + custody.awaiting_inspection > 0
                    ? `${custody.checked_out} with customers${
                        custody.awaiting_inspection
                          ? `, ${custody.awaiting_inspection} awaiting inspection`
                          : ''
                      }`
                    : undefined,
              },
              {
                key: 'maintenance',
                label: 'In maintenance',
                value: byStatus.maintenance,
                color: 'var(--color-warning)',
              },
              {
                key: 'retired',
                label: 'Retired',
                value: byStatus.retired,
                color: 'var(--color-chart-muted)',
              },
            ]}
          />
        </Card>
        <Card aria-labelledby="custody-help" className="bg-sunken/40 p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <Info aria-hidden="true" strokeWidth={1.75} className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0">
              <h2 id="custody-help" className="text-sm font-semibold text-ink">
                Status, custody and availability
              </h2>
              <ul className="mt-1.5 space-y-1.5 text-[0.8125rem] leading-5 text-ink-soft">
                <li>
                  <span className="font-medium text-ink">Status</span> — whether the unit may be
                  rented at all (in service, in maintenance, retired).
                </li>
                <li>
                  <span className="font-medium text-ink">Custody</span> — where it is now: on the
                  shelf, with a customer, or returned and awaiting inspection. A unit can be in
                  service while a customer has it.
                </li>
                <li>
                  <span className="font-medium text-ink">Availability</span> for particular dates is
                  decided per booking and is not shown here.
                </li>
              </ul>
              <Link
                to="/vendor/maintenance"
                className="mt-3 inline-flex text-[0.8125rem] font-medium text-ink underline underline-offset-4"
              >
                Open maintenance
              </Link>
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}

// ---- pricing ------------------------------------------------------------------------------

function PricingPanel({ equipment }) {
  const { pricing } = equipment;
  const edit = (
    <Link
      to={`/vendor/inventory/${equipment.id}/edit`}
      className={`${buttonClass('secondary', 'sm')} min-h-9`}
    >
      <Pencil aria-hidden="true" />
      Edit pricing
    </Link>
  );
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="min-w-0 space-y-4">
        <Card aria-labelledby="rates-heading" className="p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <IconTile icon={Banknote} size="sm" />
              <CardHeader
                id="rates-heading"
                title="Rental rates"
                description="Per unit, in whole Pakistani rupees."
              />
            </div>
            {edit}
          </div>
          <dl className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="rounded-lg border border-ink/80 p-4">
              <dt className="text-[0.8125rem] font-medium text-ink-soft">Daily rate</dt>
              <dd className="mt-1 text-[1.75rem] leading-9 font-semibold tracking-[-0.02em] text-ink tabular-nums">
                {formatPKR(pricing.dailyRate)}
                <span className="ml-1 text-sm font-normal tracking-normal text-muted">/ day</span>
              </dd>
            </div>
            <div className="rounded-lg border border-line p-4">
              <dt className="text-[0.8125rem] font-medium text-ink-soft">Hourly rate</dt>
              <dd className="mt-1 text-[1.75rem] leading-9 font-semibold tracking-[-0.02em] text-ink tabular-nums">
                {pricing.hourlyRate === null ? (
                  <span className="text-lg font-medium tracking-normal text-muted">
                    Not offered
                  </span>
                ) : (
                  <>
                    {formatPKR(pricing.hourlyRate)}
                    <span className="ml-1 text-sm font-normal tracking-normal text-muted">
                      / hour
                    </span>
                  </>
                )}
              </dd>
            </div>
          </dl>
        </Card>

        <Card aria-labelledby="deposit-panel-heading" className="p-4 sm:p-5">
          <div className="flex items-start gap-3">
            <IconTile icon={ShieldCheck} size="sm" />
            <CardHeader
              id="deposit-panel-heading"
              title="Refundable security deposit"
              description="Held per unit against damage or loss, returned after the unit passes inspection."
            />
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-4 rounded-lg bg-sunken/60 px-4 py-3">
            <p className="text-sm text-ink-soft">Per unit</p>
            <p className="text-xl leading-7 font-semibold text-ink tabular-nums">
              {formatPKR(pricing.securityDeposit)}
            </p>
          </div>
          <p className="mt-3 text-xs text-muted">
            Refundable — held separately from rental charges and never counted as revenue.
          </p>
        </Card>
      </div>

      <Card aria-labelledby="pricing-notes" className="h-fit p-4 sm:p-5">
        <div className="flex items-start gap-3">
          <IconTile icon={Info} size="sm" />
          <CardHeader id="pricing-notes" title="How pricing is applied" />
        </div>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-[0.8125rem] leading-5 text-ink-soft marker:text-slate">
          <li>Customers are quoted for their exact dates when they choose a rental period.</li>
          <li>Changes apply to new quotes; confirmed reservations keep their agreed prices.</li>
          <li>The security deposit is refundable and is not counted as revenue.</li>
        </ul>
      </Card>
    </div>
  );
}

// ---- media -------------------------------------------------------------------------------

function MediaPanel({ equipment, onChange }) {
  return (
    <Card aria-labelledby="photos-heading" className="p-4 sm:p-5">
      <div className="flex items-start gap-3">
        <IconTile icon={Layers} size="sm" />
        <CardHeader
          id="photos-heading"
          title="Photos"
          description="Shown in the catalogue; the primary photo leads. Changes are saved immediately."
        />
      </div>
      <div className="mt-4">
        <ImageManager equipment={equipment} onChange={onChange} />
      </div>
    </Card>
  );
}

// ---- page --------------------------------------------------------------------------------

/**
 * `/vendor/inventory/:equipmentId` (Phase R4): a persistent equipment summary
 * (name, brand · model, category, status, Edit and Archive/Restore) over four
 * tabs held in the URL (`?tab=`) — Overview, Physical units, Pricing, Media.
 * The media panel stays mounted while hidden, so an upload in progress or its
 * messages survive a tab switch; the read-only panels mount on demand.
 */
export default function EquipmentDetailPage() {
  const { equipmentId } = useParams({ strict: false });
  const [params, setParams] = useUrlSearchParams();
  const [actionError, setActionError] = useState(null);
  const resource = useResource(
    (signal) => inventoryApi.equipment(equipmentId, { signal }).then((r) => r.equipment),
    `equipment:${equipmentId}`,
  );
  const units = useResource(
    (signal) => inventoryApi.units(equipmentId, { signal }).then((r) => r.items),
    `units:${equipmentId}`,
  );

  const requested = params.get('tab');
  const tab = TAB_IDS.has(requested) ? requested : 'overview';

  if (!resource.data && resource.status === 'error') {
    return (
      <div className="space-y-4 py-8">
        <LoadError
          error={resource.error}
          onRetry={resource.error?.status === 404 ? undefined : resource.reload}
          what="this equipment"
        />
        <Link to="/vendor/inventory" className={buttonClass('ghost', 'sm')}>
          Back to equipment
        </Link>
      </div>
    );
  }
  if (!resource.data) return <LoadingState label="Loading equipment" />;

  const equipment = resource.data;

  function setTab(id) {
    setParams(
      (current) => {
        if (id === 'overview') current.delete('tab');
        else current.set('tab', id);
        return current;
      },
      { replace: true },
    );
  }

  async function runAction(action) {
    setActionError(null);
    try {
      const { equipment: updated } = await action();
      resource.setData(updated);
    } catch (error) {
      setActionError(error);
    }
  }

  const tabs = TABS.map((t) =>
    t.id === 'units' && units.data ? { ...t, count: units.data.length } : t,
  );

  return (
    <div className="space-y-4 pt-4 pb-10 sm:pt-6">
      <Link
        to="/vendor/inventory"
        className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Back to equipment
      </Link>

      <Summary equipment={equipment} runAction={runAction} actionError={actionError} />

      <Tabs
        items={tabs}
        value={tab}
        onChange={setTab}
        label="Equipment sections"
        idBase="equipment"
      />

      {tab === 'overview' && (
        <TabPanel idBase="equipment" id="overview">
          <OverviewPanel equipment={equipment} units={units} openTab={setTab} />
        </TabPanel>
      )}
      {tab === 'units' && (
        <TabPanel idBase="equipment" id="units">
          <UnitsPanel equipment={equipment} units={units} />
        </TabPanel>
      )}
      {tab === 'pricing' && (
        <TabPanel idBase="equipment" id="pricing">
          <PricingPanel equipment={equipment} />
        </TabPanel>
      )}
      {/* Mounted while hidden: uploads in progress and their messages survive a tab switch. */}
      <TabPanel idBase="equipment" id="media" hidden={tab !== 'media'}>
        <MediaPanel equipment={equipment} onChange={resource.setData} />
      </TabPanel>
    </div>
  );
}
