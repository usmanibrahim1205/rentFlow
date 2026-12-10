import { CircleCheck, Eye, Info, TriangleAlert, Wrench } from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Button from '../../components/ui/Button.jsx';
import Card from '../../components/ui/Card.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import IconTile from '../../components/ui/IconTile.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { MAINTENANCE_STATUS_LABELS } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { AiBlock, AiError, Limitations, ProviderNotice } from './aiPresentation.jsx';
import { providerUnavailable, useVendorAiStatus } from './aiStatus.js';
import { CLASSIFICATION_LABELS, CLASSIFICATION_TONES, vendorAiApi } from './vendorAi.api.js';

const ORDER = ['maintenance_required', 'high_priority_review', 'review_recommended', 'normal'];
const SUFFICIENCY = {
  insufficient: 'Insufficient history',
  limited: 'Limited history',
  adequate: null,
};
const PRIORITY = { now: 'Review now', soon: 'Review soon', routine: 'Routine' };
const PRIORITY_TONES = { now: 'negative', soon: 'warning', routine: 'neutral' };
const known = (v, fmt = String) => (v === null || v === undefined ? 'Unknown' : fmt(v));

function Indicators({ i }) {
  const om = i.outstandingMaintenance;
  const rows = [
    ['Rentals recorded', known(i.rentalCount)],
    ['Rental hours recorded', known(i.recordedRentalHours, (v) => `${v} h`)],
    [
      'Last completed maintenance',
      i.lastCompletedMaintenanceAt
        ? formatDateTime(i.lastCompletedMaintenanceAt)
        : 'None on record',
    ],
    [
      i.sinceBasis === 'last_completed_maintenance'
        ? 'Rentals since maintenance'
        : 'Rentals (no maintenance on record)',
      known(i.rentalsSinceLastMaintenance),
    ],
    ['Days since maintenance', known(i.daysSinceLastMaintenance)],
    [
      'Failed inspections (recent / total)',
      `${known(i.recentFailedInspections)} / ${known(i.failedInspections)}`,
    ],
    ['Condition issues (recent)', known(i.repeatedConditionIssues)],
    [
      'Maintenance incidents (recent / total)',
      `${known(i.recentMaintenanceIncidents)} / ${known(i.maintenanceIncidents)}`,
    ],
    ['Maintenance downtime', known(i.maintenanceDowntimeHours, (v) => `${v} h`)],
    [
      'Open maintenance',
      om
        ? `${MAINTENANCE_STATUS_LABELS[om.status] ?? om.status} since ${formatDateTime(om.openedAt)}`
        : 'None',
    ],
    [
      'Fault categories',
      i.maintenanceCategories === 'not_recorded'
        ? 'Not recorded (free-text faults)'
        : known(i.maintenanceCategories),
    ],
  ];
  return (
    <dl className="divide-y divide-line border-y border-line text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-4 py-2">
          <dt className="text-ink-soft">{k}</dt>
          <dd className="text-right font-medium text-ink tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Interpretation({ analysis }) {
  return (
    <AiBlock
      label="AI maintenance interpretation"
      source={analysis.source}
      model={analysis.model}
      kind="interpretation"
      at={analysis.generatedAt}
    >
      <p className="text-ink">{analysis.result.summary}</p>
      {analysis.result.units.map((x) => (
        <div key={x.unit.id} className="space-y-2">
          {x.reviewExplanation.length > 0 && (
            <div>
              <p className="type-caption font-semibold text-ink-soft">Supporting indicators</p>
              <ul className="mt-1 space-y-1">
                {x.reviewExplanation.map((e) => (
                  <li key={e.reasonCode}>
                    <span className="font-mono type-caption text-muted">{e.reasonCode}</span>{' '}
                    <span>{e.explanation}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {x.priorities.length > 0 && (
            <div>
              <p className="type-caption font-semibold text-ink-soft">Suggested review actions</p>
              <ul className="mt-1 space-y-1">
                {x.priorities.map((p) => (
                  <li key={p.action} className="flex flex-wrap items-start gap-2">
                    <StatusBadge tone={PRIORITY_TONES[p.level] ?? 'neutral'}>
                      {PRIORITY[p.level] ?? p.level}
                    </StatusBadge>
                    <span>{p.action}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {x.operationalRisks.length > 0 && (
            <div>
              <p className="type-caption font-semibold text-ink-soft">Upcoming operational risks</p>
              <ul className="mt-1 list-disc pl-5">
                {x.operationalRisks.map((r) => (
                  <li key={r.description}>{r.description}</li>
                ))}
              </ul>
            </div>
          )}
          {x.insufficientData && (
            <p className="text-ink-soft">Not enough recorded history for firm conclusions.</p>
          )}
        </div>
      ))}
      <Limitations items={analysis.result.limitations} />
      <p className="type-caption text-ink-soft">
        Suggestions to review, not decisions. Nothing here opens maintenance, retires a unit,
        changes its condition, reassigns reservations or schedules service.
      </p>
    </AiBlock>
  );
}

function UnitDetail({ unitId }) {
  const detail = useResource(
    (signal) => vendorAiApi.unitIntelligence(unitId, { signal }),
    `mi-${unitId}`,
  );
  const status = useVendorAiStatus();
  const textProvider = status.data?.text ?? null;
  const [state, setState] = useState({ busy: false, error: null, analysis: null });
  if (detail.status === 'error')
    return <LoadError error={detail.error} onRetry={detail.reload} what="unit indicators" />;
  if (!detail.data) return <LoadingState label="Loading indicators" />;
  const u = detail.data.unit;
  const analysis = state.analysis ?? detail.data.analyses[0] ?? null;

  async function analyse() {
    setState((s) => ({ ...s, busy: true, error: null }));
    try {
      const { analysis: a } = await vendorAiApi.analyseUnit(unitId);
      setState({ busy: false, error: null, analysis: a });
    } catch (error) {
      setState((s) => ({ ...s, busy: false, error }));
    }
  }

  return (
    <div className="space-y-5" aria-label={`Indicators for ${u.unit.assetCode}`} role="group">
      <div className="space-y-2">
        <p className="text-ink-soft">
          {u.equipment?.name} ·{' '}
          <Link
            to={`/vendor/units/${u.unit.id}`}
            className="font-mono underline underline-offset-4"
          >
            Unit {u.unit.assetCode}
          </Link>
        </p>
        <div className="flex flex-wrap gap-1.5">
          <StatusBadge tone={CLASSIFICATION_TONES[u.classification]}>
            {CLASSIFICATION_LABELS[u.classification]}
          </StatusBadge>
          {SUFFICIENCY[u.dataSufficiency] && (
            <StatusBadge tone="neutral">{SUFFICIENCY[u.dataSufficiency]}</StatusBadge>
          )}
        </div>
        {u.reasons.length > 0 ? (
          <ul className="list-disc pl-5">
            {u.reasons.map((r) => (
              <li key={r.code}>{r.text}</li>
            ))}
          </ul>
        ) : (
          <p className="text-ink-soft">No review rule is triggered.</p>
        )}
      </div>

      <section aria-labelledby={`ind-${unitId}`}>
        <h3 id={`ind-${unitId}`} className="text-sm font-semibold text-ink">
          Recorded indicators
        </h3>
        <p className="mt-0.5 type-caption text-muted">
          Computed by RentFlow from rentals, inspections and maintenance records.
        </p>
        <div className="mt-2">
          <Indicators i={u.indicators} />
        </div>
        {u.indicators.upcomingReservations.length > 0 && (
          <p className="mt-2 text-sm">
            Upcoming:{' '}
            {u.indicators.upcomingReservations.map((r) => (
              <Link
                key={r.id}
                to={`/vendor/reservations/${r.id}`}
                className="mr-2 font-mono underline underline-offset-4"
              >
                {r.reference}
              </Link>
            ))}
          </p>
        )}
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-ink-soft">
            History ({u.history.inspections.length} inspections, {u.history.maintenance.length}{' '}
            maintenance)
          </summary>
          <ul className="mt-1 space-y-1 type-caption text-ink-soft">
            {u.history.inspections.map((i) => (
              <li key={i.id}>
                {formatDateTime(i.at)} — inspection {i.result}
                {i.fault ? `: ${i.fault}` : ''}
              </li>
            ))}
            {u.history.maintenance.map((m) => (
              <li key={m.id}>
                {formatDateTime(m.openedAt)} — maintenance{' '}
                {MAINTENANCE_STATUS_LABELS[m.status] ?? m.status}: {m.fault}
              </li>
            ))}
          </ul>
        </details>
      </section>

      <section aria-labelledby={`ai-${unitId}`} className="space-y-3 border-t border-line pt-4">
        <h3 id={`ai-${unitId}`} className="text-sm font-semibold text-ink">
          AI interpretation
        </h3>
        <p className="type-caption text-ink-soft">
          On request, these indicators and recent recorded fault text are sent to the AI provider
          for an explanation. No customer details are sent.
        </p>
        <ProviderNotice provider={textProvider} manual="The indicators above are unaffected." />
        <Button
          variant="secondary"
          onClick={analyse}
          loading={state.busy}
          loadingLabel="Interpreting…"
          disabled={providerUnavailable(textProvider)}
        >
          {analysis ? 'Explain again with AI' : 'Explain with AI'}
        </Button>
        <AiError error={state.error} unaffected="The indicators above are unaffected." />
        {analysis && <Interpretation analysis={analysis} />}
      </section>
    </div>
  );
}

const CLASS_ICONS = {
  maintenance_required: Wrench,
  high_priority_review: TriangleAlert,
  review_recommended: Eye,
  normal: CircleCheck,
};
const CLASS_HINTS = {
  maintenance_required: 'A repair is already open',
  high_priority_review: 'Check before the next rental',
  review_recommended: 'Check when convenient',
  normal: 'No review rule triggered',
};
const countTone = (c, n) =>
  n === 0 || c === 'normal' ? 'neutral' : c === 'review_recommended' ? 'warning' : 'danger';

/** Evidence-based review classifications (not predictions); AI interprets on request. */
export default function MaintenanceHealth() {
  const [params, setParams] = useUrlSearchParams();
  const classification = params.get('classification') ?? '';
  const [open, setOpen] = useState(null);
  const data = useResource(
    (signal) => vendorAiApi.intelligence(classification ? { classification } : {}, { signal }),
    `mi-overview-${classification}`,
  );
  if (data.status === 'error')
    return <LoadError error={data.error} onRetry={data.reload} what="equipment health" />;
  if (!data.data) return <LoadingState label="Calculating indicators" />;
  const { counts, units, thresholds } = data.data;
  const openUnit = units.find((u) => u.unit.id === open);

  return (
    <div className="space-y-5">
      <Notice icon={Info}>
        Classifications come from recorded inspections, maintenance and rentals using operational
        review rules (e.g. {thresholds.failedInspectionsForHighPriority} failed inspections in{' '}
        {thresholds.recentWindowDays} days → high-priority review). They are not failure predictions
        and never take a unit out of service.
      </Notice>
      <ul
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
        aria-label="Review classification counts"
      >
        {ORDER.map((c) => {
          const active = classification === c;
          return (
            <li key={c}>
              <button
                type="button"
                className={`flex h-full w-full items-start gap-3 rounded-xl border bg-surface p-4 text-left shadow-card transition-[border-color,box-shadow] duration-(--duration-fast) hover:shadow-card-hover ${
                  active
                    ? 'border-primary ring-1 ring-primary'
                    : 'border-line hover:border-line-strong/50'
                }`}
                onClick={() =>
                  setParams({ tab: 'health', ...(active ? {} : { classification: c }) })
                }
                aria-pressed={active}
              >
                <IconTile icon={CLASS_ICONS[c]} tone={countTone(c, counts[c])} size="sm" />
                <span className="min-w-0">
                  <span className="block text-[0.8125rem] leading-5 font-medium text-ink-soft">
                    {CLASSIFICATION_LABELS[c]}
                  </span>
                  <span className="mt-0.5 block text-[1.625rem] leading-8 font-semibold tracking-[-0.02em] text-ink tabular-nums">
                    {counts[c]}
                  </span>
                  <span className="block text-xs text-muted">{CLASS_HINTS[c]}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <Card aria-labelledby="health-units" className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <div>
            <h2 id="health-units" className="text-base font-semibold text-ink">
              Units
            </h2>
            <p className="text-[0.8125rem] text-muted">
              {classification
                ? `Showing: ${CLASSIFICATION_LABELS[classification]}`
                : 'Every unit, most urgent first. Select a group above to narrow the list.'}
            </p>
          </div>
          {classification && (
            <Button size="sm" variant="ghost" onClick={() => setParams({ tab: 'health' })}>
              Show all units
            </Button>
          )}
        </div>
        {units.length === 0 ? (
          <div className="p-4">
            <EmptyState compact icon={CircleCheck} title="No units in this group">
              Nothing here needs a review right now.
            </EmptyState>
          </div>
        ) : (
          <ul className="divide-y divide-line" aria-label="Units">
            {units.map((u) => (
              <li
                key={u.unit.id}
                className="grid gap-3 px-4 py-3.5 transition-colors hover:bg-hover/60 md:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto] md:items-start"
                data-testid={`health-${u.unit.assetCode}`}
              >
                <div className="min-w-0">
                  <Link
                    to={`/vendor/units/${u.unit.id}`}
                    className="font-mono text-[0.8125rem] font-semibold text-ink underline-offset-4 hover:underline"
                  >
                    {u.unit.assetCode}
                  </Link>
                  <p className="truncate text-xs text-muted">{u.equipment?.name}</p>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap gap-1.5">
                    <StatusBadge tone={CLASSIFICATION_TONES[u.classification]}>
                      {CLASSIFICATION_LABELS[u.classification]}
                    </StatusBadge>
                    {SUFFICIENCY[u.dataSufficiency] && (
                      <StatusBadge tone="neutral">{SUFFICIENCY[u.dataSufficiency]}</StatusBadge>
                    )}
                  </div>
                  {u.reasons.length > 0 && (
                    <p className="text-sm text-ink">{u.reasons.map((r) => r.text).join(' ')}</p>
                  )}
                  <p className="text-xs text-muted tabular-nums">
                    {known(u.indicators.rentalCount)} rentals ·{' '}
                    {known(u.indicators.failedInspections)} failed inspections ·{' '}
                    {known(u.indicators.maintenanceIncidents)} maintenance ·{' '}
                    {known(u.indicators.maintenanceDowntimeHours)} h downtime
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-haspopup="dialog"
                  onClick={() => setOpen(u.unit.id)}
                >
                  Indicators
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Dialog
        open={Boolean(openUnit)}
        onClose={() => setOpen(null)}
        placement="right"
        title={openUnit ? `Equipment health · ${openUnit.unit.assetCode}` : 'Equipment health'}
      >
        {openUnit && <UnitDetail unitId={openUnit.unit.id} />}
      </Dialog>
    </div>
  );
}
