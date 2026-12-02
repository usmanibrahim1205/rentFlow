import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import Button from '../../components/ui/Button.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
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
        <div key={k} className="flex justify-between gap-4 py-1.5">
          <dt className="text-ink-soft">{k}</dt>
          <dd className="text-right tabular-nums">{v}</dd>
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
        <h3 id={`ind-${unitId}`} className="type-label text-ink">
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
        <h3 id={`ai-${unitId}`} className="type-label text-ink">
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
    <div className="space-y-6">
      <p className="max-w-reading text-sm text-ink-soft">
        Classifications come from recorded inspections, maintenance and rentals using operational
        review rules (e.g. {thresholds.failedInspectionsForHighPriority} failed inspections in{' '}
        {thresholds.recentWindowDays} days → high-priority review). They are not failure predictions
        and never take a unit out of service.
      </p>
      <ul
        className="grid grid-cols-2 gap-px overflow-hidden border border-line bg-line lg:grid-cols-4"
        aria-label="Review classification counts"
      >
        {ORDER.map((c) => {
          const active = classification === c;
          return (
            <li key={c} className="bg-surface">
              <button
                type="button"
                className={`flex h-full w-full flex-col items-start gap-1 px-4 py-3 text-left hover:bg-hover ${active ? 'bg-selected shadow-[inset_0_-2px_0_var(--color-ink)]' : ''}`}
                onClick={() =>
                  setParams({ tab: 'health', ...(active ? {} : { classification: c }) })
                }
                aria-pressed={active}
              >
                <span
                  className={`type-metric ${counts[c] > 0 && c !== 'normal' ? (c === 'review_recommended' ? 'text-warning-ink' : 'text-danger-ink') : 'text-ink'}`}
                >
                  {counts[c]}
                </span>
                <span className="type-caption text-ink-soft">{CLASSIFICATION_LABELS[c]}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {classification && (
        <p className="flex flex-wrap items-center gap-3 text-sm text-ink-soft">
          Showing: {CLASSIFICATION_LABELS[classification]}
          <Button size="sm" variant="ghost" onClick={() => setParams({ tab: 'health' })}>
            Show all units
          </Button>
        </p>
      )}
      {units.length === 0 ? (
        <EmptyState title="No units in this group" />
      ) : (
        <ul className="divide-y divide-line border-y border-line" aria-label="Units">
          {units.map((u) => (
            <li
              key={u.unit.id}
              className="grid gap-3 py-3 md:grid-cols-[minmax(0,13rem)_minmax(0,1fr)_auto] md:items-start"
              data-testid={`health-${u.unit.assetCode}`}
            >
              <div className="min-w-0">
                <p className="font-mono text-sm font-medium">{u.unit.assetCode}</p>
                <p className="truncate text-sm text-ink-soft">{u.equipment?.name}</p>
              </div>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap gap-1.5">
                  <StatusBadge tone={CLASSIFICATION_TONES[u.classification]}>
                    {CLASSIFICATION_LABELS[u.classification]}
                  </StatusBadge>
                  {SUFFICIENCY[u.dataSufficiency] && (
                    <StatusBadge tone="neutral">{SUFFICIENCY[u.dataSufficiency]}</StatusBadge>
                  )}
                </div>
                <p className="type-caption text-muted tabular-nums">
                  {known(u.indicators.rentalCount)} rentals ·{' '}
                  {known(u.indicators.failedInspections)} failed inspections ·{' '}
                  {known(u.indicators.maintenanceIncidents)} maintenance ·{' '}
                  {known(u.indicators.maintenanceDowntimeHours)} h downtime
                </p>
                {u.reasons.length > 0 && (
                  <p className="text-sm">{u.reasons.map((r) => r.text).join(' ')}</p>
                )}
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
