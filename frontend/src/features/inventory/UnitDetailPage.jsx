import {
  ArrowLeft,
  Ban,
  Box,
  CalendarDays,
  CalendarPlus,
  CircleCheck,
  ClipboardCheck,
  Gauge,
  Hash,
  History as HistoryIcon,
  Lock,
  NotebookPen,
  Pencil,
  Tag,
  UserRound,
  Warehouse,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import ActionError from '../../components/ui/ActionError.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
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

const DETAIL_ICON_TONES = {
  success: 'text-success-ink',
  warning: 'text-warning-ink',
  info: 'text-info-ink',
};

/** One unit fact. `icon` marks its kind; `tone` colours the icon when the fact is a state. */
function Detail({ label, icon: Icon, tone, children }) {
  return (
    <div className="grid gap-1 py-2.5 sm:grid-cols-[10rem_minmax(0,1fr)] sm:gap-3">
      <dt className="flex items-start gap-2 text-ink-soft">
        {Icon && (
          <Icon
            aria-hidden="true"
            strokeWidth={1.75}
            className={`mt-0.5 size-4 shrink-0 ${DETAIL_ICON_TONES[tone] ?? 'text-muted'}`}
          />
        )}
        {label}
      </dt>
      <dd className="break-words whitespace-pre-line">{children || '—'}</dd>
    </div>
  );
}

const CUSTODY_ICONS = {
  in_stock: Warehouse,
  checked_out: UserRound,
  awaiting_inspection: ClipboardCheck,
};
const CUSTODY_TONES = { checked_out: 'info', awaiting_inspection: 'warning' };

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
    <div className="max-w-5xl space-y-4 pt-4 pb-10 sm:pt-6">
      <Link
        to={`/vendor/inventory/${equipment.id}`}
        className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        {equipment.name}
      </Link>

      <Card aria-labelledby="unit-title" className="p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="text-xs font-medium tracking-wide text-muted uppercase">Physical unit</p>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <h1
                id="unit-title"
                className="font-mono text-[1.375rem] leading-8 font-semibold tracking-tight break-all text-ink sm:text-2xl"
              >
                {unit.assetCode}
              </h1>
              <StatusBadge status={unit.status}>{UNIT_STATUS_LABELS[unit.status]}</StatusBadge>
            </div>
            <p className="mt-1 text-sm text-ink-soft">
              Unit of{' '}
              <Link
                to={`/vendor/inventory/${equipment.id}`}
                className="underline underline-offset-4"
              >
                {equipment.name}
              </Link>
            </p>
          </div>
          <Link
            to={`/vendor/units/${unit.id}/edit`}
            className={`${buttonClass('secondary')} min-h-9`}
          >
            <Pencil aria-hidden="true" />
            {retired ? 'Edit notes' : 'Edit details'}
          </Link>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Card aria-labelledby="state-heading" className="p-4 sm:p-5">
          <CardHeader
            id="state-heading"
            title="Status and custody"
            description="Three separate things: whether the unit may be rented (status), where it is now (custody), and whether it is free for particular dates (decided per booking, not shown here)."
          />
          <dl className="mt-3 divide-y divide-line text-sm">
            <Detail
              label="Operational status"
              icon={retired ? Ban : unit.status === 'maintenance' ? Wrench : CircleCheck}
              tone={retired ? undefined : unit.status === 'maintenance' ? 'warning' : 'success'}
            >
              {retired
                ? `Retired on ${formatDate(unit.retiredAt)} — kept for records, never returned to service.`
                : unit.status === 'maintenance'
                  ? 'Out of service for maintenance; not offered to customers.'
                  : 'In service; offered to customers.'}
            </Detail>
            <Detail
              label="Custody"
              icon={CUSTODY_ICONS[unit.physicalState] ?? Warehouse}
              tone={CUSTODY_TONES[unit.physicalState]}
            >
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
            <Detail label="Status changed" icon={HistoryIcon}>
              {formatDate(unit.statusChangedAt)}
            </Detail>
          </dl>
          <div className="mt-4 space-y-3 border-t border-line pt-4">
            <ActionError error={actionError} />
            <div className="flex flex-wrap gap-2">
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
              <p className="text-xs text-muted">
                Reporting a fault opens a maintenance record; units with a customer cannot be put on
                hold until they are returned.
              </p>
            )}
          </div>
        </Card>

        <Card aria-labelledby="details-heading" className="p-4 sm:p-5">
          <CardHeader id="details-heading" title="Identification and condition" />
          <dl className="mt-3 divide-y divide-line text-sm">
            <Detail label="Equipment" icon={Box}>
              {equipment.name}
            </Detail>
            <Detail label="Asset code" icon={Tag}>
              <span className="font-mono">{unit.assetCode}</span>
            </Detail>
            <Detail label="Serial number" icon={Hash}>
              {unit.serialNumber}
            </Detail>
            <Detail label="Acquired on" icon={CalendarDays}>
              {unit.acquiredOn && formatDate(unit.acquiredOn)}
            </Detail>
            <Detail label="Added to RentFlow" icon={CalendarPlus}>
              {formatDate(unit.createdAt)}
            </Detail>
            <Detail label="Condition grade" icon={Gauge}>
              {CONDITION_LABELS[unit.conditionGrade]}
            </Detail>
            <Detail label="Condition notes" icon={NotebookPen}>
              {unit.conditionNotes}
            </Detail>
            <Detail label="Internal notes" icon={Lock}>
              {unit.internalNotes}
            </Detail>
          </dl>
        </Card>
      </div>

      <Card aria-labelledby="history-heading" className="p-4 sm:p-5">
        <CardHeader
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
        <div className="mt-3">
          <History unitId={unit.id} />
        </div>
      </Card>
    </div>
  );
}
