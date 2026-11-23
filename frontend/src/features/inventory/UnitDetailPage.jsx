import { useState } from 'react';
import { Link, useParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles } from '../../components/ui/styles.js';
import { CONDITION_LABELS, formatDate, UNIT_STATUS_LABELS } from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import { inventoryApi } from './inventory.api.js';

const ACTIONS = {
  maintenance: { label: 'Send to maintenance', variant: 'secondary' },
  available: { label: 'Return to service', variant: 'secondary' },
  retired: { label: 'Retire unit', variant: 'danger' },
};

function Detail({ label, children }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-3 py-2.5">
      <dt className="text-muted">{label}</dt>
      <dd className="whitespace-pre-line">{children || '—'}</dd>
    </div>
  );
}

export default function UnitDetailPage() {
  const { unitId } = useParams();
  const [actionError, setActionError] = useState('');
  const resource = useResource(async (signal) => {
    const { unit } = await inventoryApi.unit(unitId, { signal });
    const { equipment } = await inventoryApi.equipment(unit.equipment, { signal });
    return { unit, equipment };
  }, `unit:${unitId}`);

  if (resource.status === 'loading') return <LoadingState label="Loading unit" />;
  if (resource.status === 'error') {
    return (
      <div className="py-8">
        <LoadError error={resource.error} onRetry={resource.reload} what="this unit" />
      </div>
    );
  }

  const { unit, equipment } = resource.data;

  async function changeStatus(status) {
    setActionError('');
    try {
      const { unit: updated } = await inventoryApi.changeUnitStatus(unit.id, status);
      resource.setData({ unit: updated, equipment });
    } catch (error) {
      setActionError(error.message);
    }
  }

  return (
    <div className="max-w-3xl">
      <PageHeader
        back={{ to: `/vendor/inventory/${equipment.id}`, label: equipment.name }}
        title={<span className="font-mono">{unit.assetCode}</span>}
        meta={
          <>
            <StatusBadge status={unit.status}>{UNIT_STATUS_LABELS[unit.status]}</StatusBadge>
            <span>Physical unit of {equipment.name}</span>
          </>
        }
        actions={
          <Link to={`/vendor/units/${unit.id}/edit`} className={buttonStyles.secondary}>
            {unit.status === 'retired' ? 'Edit notes' : 'Edit details'}
          </Link>
        }
      />

      <section className="border-t border-line py-6">
        <h2 className="text-base font-semibold">Operational status</h2>
        <p className="mt-1 text-sm text-ink-soft">
          {unit.status === 'retired'
            ? `Retired on ${formatDate(unit.retiredAt)}. Retired units are kept for records and cannot return to service.`
            : 'Units in maintenance are not offered to customers. Retiring is permanent.'}
        </p>
        <div className="mt-4 space-y-3">
          <FormMessage>{actionError}</FormMessage>
          <div className="flex flex-wrap gap-3">
            {unit.allowedTransitions.map((status) =>
              status === 'retired' ? (
                <ConfirmButton
                  key={status}
                  variant="danger"
                  prompt="Retiring cannot be undone."
                  confirmLabel="Retire permanently"
                  onConfirm={() => changeStatus(status)}
                >
                  {ACTIONS[status].label}
                </ConfirmButton>
              ) : (
                <button
                  key={status}
                  type="button"
                  className={buttonStyles[ACTIONS[status].variant]}
                  onClick={() => changeStatus(status)}
                >
                  {ACTIONS[status].label}
                </button>
              ),
            )}
          </div>
        </div>
      </section>

      <section className="border-t border-line py-6">
        <h2 className="text-base font-semibold">Details</h2>
        <dl className="mt-2 divide-y divide-line text-sm">
          <Detail label="Serial number">{unit.serialNumber}</Detail>
          <Detail label="Condition">{CONDITION_LABELS[unit.conditionGrade]}</Detail>
          <Detail label="Condition notes">{unit.conditionNotes}</Detail>
          <Detail label="Acquired on">{unit.acquiredOn && formatDate(unit.acquiredOn)}</Detail>
          <Detail label="Internal notes">{unit.internalNotes}</Detail>
          <Detail label="Status changed">{formatDate(unit.statusChangedAt)}</Detail>
          <Detail label="Added">{formatDate(unit.createdAt)}</Detail>
        </dl>
      </section>
    </div>
  );
}
