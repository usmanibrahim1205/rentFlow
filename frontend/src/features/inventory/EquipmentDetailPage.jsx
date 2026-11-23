import { useState } from 'react';
import { Link, useParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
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

function Section({ title, actions, children }) {
  return (
    <section className="border-t border-line py-8">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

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
    <div className="overflow-x-auto">
      <table className="w-full min-w-[36rem] text-left text-sm">
        <thead className="border-b border-line text-xs text-muted">
          <tr>
            <th scope="col" className="py-2 pr-4 font-medium">
              Asset code
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Serial number
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Status
            </th>
            <th scope="col" className="py-2 pr-4 font-medium">
              Condition
            </th>
            <th scope="col" className="py-2 font-medium">
              Acquired
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {units.data.map((unit) => (
            <tr key={unit.id}>
              <td className="py-2.5 pr-4">
                <Link
                  to={`/vendor/units/${unit.id}`}
                  className="font-mono text-xs font-medium underline-offset-4 hover:underline"
                >
                  {unit.assetCode}
                </Link>
              </td>
              <td className="py-2.5 pr-4 text-ink-soft">{unit.serialNumber || '—'}</td>
              <td className="py-2.5 pr-4">
                <StatusBadge status={unit.status}>{UNIT_STATUS_LABELS[unit.status]}</StatusBadge>
              </td>
              <td className="py-2.5 pr-4">{CONDITION_LABELS[unit.conditionGrade]}</td>
              <td className="py-2.5 text-ink-soft">{formatDate(unit.acquiredOn)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function EquipmentDetailPage() {
  const { equipmentId } = useParams();
  const [actionError, setActionError] = useState('');
  const resource = useResource(
    (signal) => inventoryApi.equipment(equipmentId, { signal }).then((r) => r.equipment),
    `equipment:${equipmentId}`,
  );

  if (resource.status === 'error') {
    return (
      <div className="py-8">
        <LoadError
          error={resource.error}
          onRetry={resource.error?.status === 404 ? undefined : resource.reload}
          what="this equipment"
        />
        <Link to="/vendor/inventory" className={`${buttonStyles.ghost} mt-4`}>
          ← Back to inventory
        </Link>
      </div>
    );
  }
  if (resource.status === 'loading') return <LoadingState label="Loading equipment" />;

  const equipment = resource.data;
  const { pricing, unitCounts } = equipment;
  const isArchived = equipment.status === 'archived';
  const categoryArchived = equipment.category.status === 'archived';

  async function runAction(action) {
    setActionError('');
    try {
      const { equipment: updated } = await action();
      resource.setData(updated);
    } catch (error) {
      setActionError(error.message);
    }
  }

  return (
    <div>
      <PageHeader
        back={{ to: '/vendor/inventory', label: 'Inventory' }}
        title={equipment.name}
        meta={
          <>
            <StatusBadge status={equipment.status}>
              {RECORD_STATUS_LABELS[equipment.status]}
            </StatusBadge>
            <span>{[equipment.brand, equipment.model].filter(Boolean).join(' · ')}</span>
            <span aria-hidden="true">·</span>
            <span>{equipment.category.name}</span>
          </>
        }
        actions={
          <>
            <Link to={`/vendor/inventory/${equipment.id}/edit`} className={buttonStyles.secondary}>
              Edit
            </Link>
            {isArchived ? (
              <button
                type="button"
                className={buttonStyles.secondary}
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

      <div className="space-y-3 pb-6">
        <FormMessage>{actionError}</FormMessage>
        {isArchived && (
          <p className="border-l-2 border-line pl-3 text-sm text-ink-soft">
            Archived equipment is hidden from customers. Its units and photos are kept.
          </p>
        )}
        {categoryArchived && (
          <p className="border-l-2 border-accent pl-3 text-sm text-ink-soft">
            Its category “{equipment.category.name}” is archived, so this item is hidden from the
            catalogue. Restore the category or move the item to an active category.
          </p>
        )}
      </div>

      <Section title="Pricing and stock">
        <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-muted">Daily rate</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">
              {formatPKR(pricing.dailyRate)}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Hourly rate</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">
              {pricing.hourlyRate === null ? 'Not offered' : formatPKR(pricing.hourlyRate)}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Security deposit</dt>
            <dd className="mt-1 text-lg font-semibold tabular-nums">
              {formatPKR(pricing.securityDeposit)}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Units available</dt>
            <dd className="mt-1 tabular-nums">{unitCounts.available}</dd>
          </div>
          <div>
            <dt className="text-muted">In maintenance</dt>
            <dd className="mt-1 tabular-nums">{unitCounts.maintenance}</dd>
          </div>
          <div>
            <dt className="text-muted">Retired</dt>
            <dd className="mt-1 tabular-nums">{unitCounts.retired}</dd>
          </div>
        </dl>
      </Section>

      <Section
        title="Physical units"
        actions={
          <Link to={`/vendor/inventory/${equipment.id}/units/new`} className={buttonStyles.small}>
            Add unit
          </Link>
        }
      >
        <UnitsTable equipmentId={equipment.id} />
      </Section>

      <Section title="Photos">
        <ImageManager equipment={equipment} onChange={resource.setData} />
      </Section>

      <Section title="Details">
        <div className="grid gap-8 lg:grid-cols-2">
          <div>
            <h3 className="text-xs font-medium tracking-wide text-muted uppercase">Description</h3>
            <p className="mt-2 text-sm whitespace-pre-line text-ink-soft">
              {equipment.description || 'No description.'}
            </p>
          </div>
          <div className="space-y-6">
            <div>
              <h3 className="text-xs font-medium tracking-wide text-muted uppercase">
                Specifications
              </h3>
              {equipment.specifications.length === 0 ? (
                <p className="mt-2 text-sm text-muted">None listed.</p>
              ) : (
                <dl className="mt-2 divide-y divide-line text-sm">
                  {equipment.specifications.map((spec) => (
                    <div key={spec.key} className="grid grid-cols-[10rem_1fr] gap-3 py-2">
                      <dt className="text-muted">{spec.key}</dt>
                      <dd>{spec.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
            <div>
              <h3 className="text-xs font-medium tracking-wide text-muted uppercase">
                Included accessories
              </h3>
              {equipment.includedAccessories.length === 0 ? (
                <p className="mt-2 text-sm text-muted">None listed.</p>
              ) : (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
                  {equipment.includedAccessories.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
        <p className="mt-6 text-xs text-muted">
          Catalogue address <code className="font-mono">/equipment/{equipment.slug}</code> · Updated{' '}
          {formatDate(equipment.updatedAt)}
        </p>
      </Section>
    </div>
  );
}
