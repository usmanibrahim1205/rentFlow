import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import SectionHeader from '../../components/ui/SectionHeader.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import {
  CONDITION_LABELS,
  formatDate,
  MAINTENANCE_STATUS_LABELS,
  UNIT_STATUS_LABELS,
} from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { vendorAiApi } from '../vendor-ai/vendorAi.api.js';
import { inventoryApi } from './inventory.api.js';
import { CUSTODY_LABELS } from './labels.js';

const ACTIONS = {
  maintenance: { label: 'Send to maintenance', variant: 'secondary' },
  available: { label: 'Return to service', variant: 'secondary' },
  retired: { label: 'Retire unit', variant: 'danger' },
};

function Detail({ label, children }) {
  return (
    <div className="grid gap-1 py-2.5 sm:grid-cols-[11rem_1fr] sm:gap-3">
      <dt className="text-ink-soft">{label}</dt>
      <dd className="break-words whitespace-pre-line">{children || '—'}</dd>
    </div>
  );
}

/** Recorded inspections and maintenance for this unit (read-only, from the existing indicators endpoint). */
function History({ unitId }) {
  const history = useResource(
    (signal) => vendorAiApi.unitIntelligence(unitId, { signal }).then((r) => r.unit.history),
    `unit-history:${unitId}`,
  );
  if (history.status === 'error')
    return <p className="text-sm text-muted">History could not be loaded.</p>;
  if (!history.data) return <LoadingState label="Loading history" />;
  const events = [
    ...history.data.inspections.map((i) => ({
      key: `i-${i.id}`,
      at: i.at,
      text: `Inspection ${i.result === 'fail' ? 'failed' : 'passed'}${i.fault ? `: ${i.fault}` : ''}`,
    })),
    ...history.data.maintenance.map((m) => ({
      key: `m-${m.id}`,
      at: m.openedAt,
      text: `Maintenance (${MAINTENANCE_STATUS_LABELS[m.status] ?? m.status}): ${m.fault}`,
    })),
  ].sort((a, b) => new Date(b.at) - new Date(a.at));
  if (!events.length)
    return <p className="text-sm text-muted">No inspections or maintenance recorded yet.</p>;
  return (
    <ol className="space-y-2 border-l border-line pl-4 text-sm">
      {events.map((e) => (
        <li key={e.key}>
          <p className="break-words">{e.text}</p>
          <p className="type-caption text-muted">{formatDateTime(e.at)}</p>
        </li>
      ))}
    </ol>
  );
}

/** `/vendor/units/:unitId` — one physical unit. */
export default function UnitDetailPage() {
  const { unitId } = useParams({ strict: false });
  const [actionError, setActionError] = useState(null);
  const resource = useResource(async (signal) => {
    const { unit } = await inventoryApi.unit(unitId, { signal });
    const { equipment } = await inventoryApi.equipment(unit.equipment, { signal });
    return { unit, equipment };
  }, `unit:${unitId}`);

  if (!resource.data && resource.status === 'error') {
    return (
      <div className="py-8">
        <LoadError error={resource.error} onRetry={resource.reload} what="this unit" />
      </div>
    );
  }
  if (!resource.data) return <LoadingState label="Loading unit" />;

  const { unit, equipment } = resource.data;
  const retired = unit.status === 'retired';

  async function changeStatus(status) {
    setActionError(null);
    try {
      const { unit: updated } = await inventoryApi.changeUnitStatus(unit.id, status);
      resource.setData({ unit: updated, equipment });
    } catch (error) {
      setActionError(error);
    }
  }

  return (
    <div className="max-w-4xl pb-12">
      <PageHeader
        back={{ to: `/vendor/inventory/${equipment.id}`, label: equipment.name }}
        eyebrow="Physical unit"
        title={<span className="font-mono">{unit.assetCode}</span>}
        meta={
          <>
            <StatusBadge status={unit.status}>{UNIT_STATUS_LABELS[unit.status]}</StatusBadge>
            <span>
              Unit of{' '}
              <Link
                to={`/vendor/inventory/${equipment.id}`}
                className="underline underline-offset-4"
              >
                {equipment.name}
              </Link>
            </span>
          </>
        }
        actions={
          <Link to={`/vendor/units/${unit.id}/edit`} className={buttonClass('secondary')}>
            {retired ? 'Edit notes' : 'Edit details'}
          </Link>
        }
      />

      <section aria-labelledby="state-heading">
        <SectionHeader
          id="state-heading"
          title="Status and custody"
          rule={false}
          description="Three separate things: whether the unit may be rented (status), where it is now (custody), and whether it is free for particular dates (decided per booking, not shown here)."
        />
        <dl className="divide-y divide-line border-y border-line text-sm">
          <Detail label="Operational status">
            {retired
              ? `Retired on ${formatDate(unit.retiredAt)} — kept for records, never returned to service.`
              : unit.status === 'maintenance'
                ? 'Out of service for maintenance; not offered to customers.'
                : 'In service; offered to customers.'}
          </Detail>
          <Detail label="Custody">
            {CUSTODY_LABELS[unit.physicalState] ?? unit.physicalState}
            {unit.custodyReservation && (
              <>
                {' · '}
                <Link
                  to={`/vendor/reservations/${unit.custodyReservation}`}
                  className="underline underline-offset-4"
                >
                  Open the rental
                </Link>
              </>
            )}
          </Detail>
          <Detail label="Status changed">{formatDate(unit.statusChangedAt)}</Detail>
        </dl>
        <div className="mt-4 space-y-3">
          <ActionError error={actionError} />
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
                  className={buttonClass(ACTIONS[status].variant)}
                  onClick={() => changeStatus(status)}
                >
                  {ACTIONS[status].label}
                </button>
              ),
            )}
            {!retired && (
              <Link
                {...linkTo(`/vendor/maintenance?unit=${unit.id}`)}
                className={buttonClass('ghost')}
              >
                Report a fault
              </Link>
            )}
          </div>
          {!retired && (
            <p className="type-caption text-muted">
              Reporting a fault opens a maintenance record; units with a customer cannot be put on
              hold until they are returned.
            </p>
          )}
        </div>
      </section>

      <section aria-labelledby="details-heading" className="pt-8">
        <SectionHeader id="details-heading" title="Identification and condition" />
        <dl className="divide-y divide-line border-y border-line text-sm">
          <Detail label="Equipment">{equipment.name}</Detail>
          <Detail label="Asset code">
            <span className="font-mono">{unit.assetCode}</span>
          </Detail>
          <Detail label="Serial number">{unit.serialNumber}</Detail>
          <Detail label="Acquired on">{unit.acquiredOn && formatDate(unit.acquiredOn)}</Detail>
          <Detail label="Added to RentFlow">{formatDate(unit.createdAt)}</Detail>
          <Detail label="Condition grade">{CONDITION_LABELS[unit.conditionGrade]}</Detail>
          <Detail label="Condition notes">{unit.conditionNotes}</Detail>
          <Detail label="Internal notes">{unit.internalNotes}</Detail>
        </dl>
      </section>

      <section aria-labelledby="history-heading" className="pt-8">
        <SectionHeader
          id="history-heading"
          title="Inspection and maintenance history"
          actions={
            <Link
              {...linkTo('/vendor/maintenance?tab=health')}
              className="text-sm underline underline-offset-4"
            >
              Equipment health
            </Link>
          }
        />
        <History unitId={unit.id} />
      </section>
    </div>
  );
}
