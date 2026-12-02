import { Plus } from 'lucide-react';
import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import SectionHeader from '../../components/ui/SectionHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { assetUrl } from '../../lib/config.js';
import {
  CONDITION_LABELS,
  formatDate,
  formatPKR,
  RECORD_STATUS_LABELS,
  UNIT_STATUS_LABELS,
} from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import ImageManager from './ImageManager.jsx';
import { inventoryApi } from './inventory.api.js';
import { CUSTODY_LABELS } from './labels.js';

function UnitsTable({ equipmentId }) {
  const units = useResource(
    (signal) => inventoryApi.units(equipmentId, { signal }).then((r) => r.items),
    `units:${equipmentId}`,
  );
  if (units.status === 'error') {
    return <LoadError error={units.error} onRetry={units.reload} what="the units" />;
  }
  if (!units.data) return <LoadingState label="Loading units" />;
  if (units.data.length === 0) {
    return (
      <EmptyState title="No physical units yet">
        Customers see this item as unavailable until at least one unit is available.
      </EmptyState>
    );
  }
  return (
    <DataTable
      caption="Physical units"
      minWidth="40rem"
      rows={units.data}
      columns={[
        {
          key: 'assetCode',
          header: 'Asset code',
          render: (u) => (
            <Link
              to={`/vendor/units/${u.id}`}
              className="font-mono font-medium underline-offset-4 hover:underline"
            >
              {u.assetCode}
            </Link>
          ),
        },
        { key: 'serial', header: 'Serial number', render: (u) => u.serialNumber || '—' },
        {
          key: 'status',
          header: 'Status',
          render: (u) => (
            <StatusBadge status={u.status}>{UNIT_STATUS_LABELS[u.status]}</StatusBadge>
          ),
        },
        {
          key: 'custody',
          header: 'Custody',
          render: (u) => CUSTODY_LABELS[u.physicalState] ?? '—',
        },
        {
          key: 'condition',
          header: 'Condition',
          render: (u) => CONDITION_LABELS[u.conditionGrade],
        },
        { key: 'acquired', header: 'Acquired', render: (u) => formatDate(u.acquiredOn) },
      ]}
    />
  );
}

function Figure({ label, value, note }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-2">
      <dt className="text-sm text-ink-soft">
        {label}
        {note && <span className="block type-caption text-muted">{note}</span>}
      </dt>
      <dd className="text-right font-medium tabular-nums">{value}</dd>
    </div>
  );
}

/** `/vendor/inventory/:equipmentId` — one catalogue item and its physical units. */
export default function EquipmentDetailPage() {
  const { equipmentId } = useParams({ strict: false });
  const [actionError, setActionError] = useState(null);
  const resource = useResource(
    (signal) => inventoryApi.equipment(equipmentId, { signal }).then((r) => r.equipment),
    `equipment:${equipmentId}`,
  );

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
  const { pricing, unitCounts } = equipment;
  const isArchived = equipment.status === 'archived';
  const categoryArchived = equipment.category.status === 'archived';
  const primary = equipment.images.find((i) => i.isPrimary) ?? equipment.images[0];

  async function runAction(action) {
    setActionError(null);
    try {
      const { equipment: updated } = await action();
      resource.setData(updated);
    } catch (error) {
      setActionError(error);
    }
  }

  return (
    <div className="pb-12">
      <PageHeader
        back={{ to: '/vendor/inventory', label: 'Equipment' }}
        title={equipment.name}
        meta={
          <>
            <StatusBadge status={equipment.status}>
              {RECORD_STATUS_LABELS[equipment.status]}
            </StatusBadge>
            {(equipment.brand || equipment.model) && (
              <span>{[equipment.brand, equipment.model].filter(Boolean).join(' · ')}</span>
            )}
            <span>{equipment.category.name}</span>
          </>
        }
        actions={
          <>
            <Link
              to={`/vendor/inventory/${equipment.id}/edit`}
              className={buttonClass('secondary')}
            >
              Edit
            </Link>
            {isArchived ? (
              <button
                type="button"
                className={buttonClass('secondary')}
                onClick={() => runAction(() => inventoryApi.restoreEquipment(equipment.id))}
              >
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
          </>
        }
      />

      <div className="space-y-3 empty:hidden">
        <ActionError error={actionError} />
        {isArchived && (
          <p className="border-l-2 border-line-strong bg-sunken px-3 py-2 text-sm text-ink-soft">
            Archived equipment is hidden from customers. Its units and photos are kept, and existing
            reservations are unaffected.
          </p>
        )}
        {categoryArchived && (
          <p className="border-l-2 border-warning bg-warning-soft px-3 py-2 text-sm text-warning-ink">
            Its category “{equipment.category.name}” is archived, so this item is hidden from the
            catalogue. Restore the category or move the item to an active category.
          </p>
        )}
      </div>

      <div className="mt-6 grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <aside className="min-w-0 space-y-8 lg:order-2" aria-label="Pricing and stock">
          <div className="aspect-[4/3] overflow-hidden border border-line bg-sunken">
            {primary ? (
              <img
                src={assetUrl(primary.url)}
                alt={`${equipment.name}, primary photo`}
                width="640"
                height="480"
                className="size-full object-cover"
              />
            ) : (
              <p className="flex size-full items-center justify-center px-4 text-center text-sm text-muted">
                No photo yet — customers see a neutral placeholder.
              </p>
            )}
          </div>
          <section aria-labelledby="pricing-heading">
            <h2 id="pricing-heading" className="type-label text-ink">
              Rental pricing
            </h2>
            <dl className="mt-2 border-t border-ink">
              <Figure label="Daily rate" value={formatPKR(pricing.dailyRate)} />
              <Figure
                label="Hourly rate"
                value={pricing.hourlyRate === null ? 'Not offered' : formatPKR(pricing.hourlyRate)}
              />
            </dl>
          </section>
          <section aria-labelledby="deposit-heading">
            <h2 id="deposit-heading" className="type-label text-ink">
              Security deposit
            </h2>
            <dl className="mt-2 border-t border-ink">
              <Figure
                label="Per unit"
                note="Refundable — never counted as revenue."
                value={formatPKR(pricing.securityDeposit)}
              />
            </dl>
          </section>
          <section aria-labelledby="stock-heading">
            <h2 id="stock-heading" className="type-label text-ink">
              Stock summary
            </h2>
            <dl className="mt-2 border-t border-ink">
              <Figure label="Units in service" value={unitCounts.available} />
              <Figure label="In maintenance" value={unitCounts.maintenance} />
              <Figure label="Retired" value={unitCounts.retired} />
            </dl>
            <p className="mt-2 type-caption text-muted">
              Operational status today, not availability for particular dates — customers see
              date-specific availability when they choose a rental period.
            </p>
          </section>
          <p className="type-caption text-muted">
            Catalogue address <code className="font-mono">/equipment/{equipment.slug}</code>
            <br />
            Updated {formatDate(equipment.updatedAt)}
          </p>
        </aside>

        <div className="min-w-0 space-y-10">
          <section aria-labelledby="units-heading">
            <SectionHeader
              id="units-heading"
              title="Physical units"
              rule={false}
              description="Each unit is one physical item with its own asset code, condition and history."
              actions={
                <Link
                  to={`/vendor/inventory/${equipment.id}/units/new`}
                  className={buttonClass('secondary', 'sm')}
                >
                  <Plus aria-hidden="true" />
                  Add unit
                </Link>
              }
            />
            <UnitsTable equipmentId={equipment.id} />
          </section>

          <section aria-labelledby="specs-heading">
            <SectionHeader id="specs-heading" title="Specifications" />
            {equipment.specifications.length === 0 ? (
              <p className="text-sm text-muted">None listed.</p>
            ) : (
              <dl className="divide-y divide-line border-y border-line text-sm">
                {equipment.specifications.map((spec) => (
                  <div key={spec.key} className="grid gap-1 py-2 sm:grid-cols-[12rem_1fr] sm:gap-3">
                    <dt className="text-ink-soft">{spec.key}</dt>
                    <dd className="break-words">{spec.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>

          <section aria-labelledby="acc-heading">
            <SectionHeader
              id="acc-heading"
              title="Included accessories"
              description="Checked at preparation and on return."
            />
            {equipment.includedAccessories.length === 0 ? (
              <p className="text-sm text-muted">None listed.</p>
            ) : (
              <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                {equipment.includedAccessories.map((item) => (
                  <li key={item} className="border-b border-line py-1.5 break-words">
                    {item}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="desc-heading">
            <SectionHeader id="desc-heading" title="Description" />
            <p className="max-w-reading text-sm break-words whitespace-pre-line text-ink-soft">
              {equipment.description || 'No description.'}
            </p>
          </section>

          <section aria-labelledby="photos-heading">
            <SectionHeader
              id="photos-heading"
              title="Photos"
              description="Shown in the catalogue. Changes are saved immediately."
            />
            <ImageManager equipment={equipment} onChange={resource.setData} />
          </section>
        </div>
      </div>
    </div>
  );
}
