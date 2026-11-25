import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { CLASSIFICATION_LABELS, CLASSIFICATION_TONES, vendorAiApi } from './vendorAi.api.js';

const ORDER = ['maintenance_required', 'high_priority_review', 'review_recommended', 'normal'];
const SUFFICIENCY = {
  insufficient: 'Insufficient history',
  limited: 'Limited history',
  adequate: null,
};

function Indicators({ i }) {
  const rows = [
    ['Rentals recorded', i.rentalCount],
    ['Rental hours recorded', i.recordedRentalHours],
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
      i.rentalsSinceLastMaintenance,
    ],
    [
      'Failed inspections (recent / total)',
      `${i.recentFailedInspections} / ${i.failedInspections}`,
    ],
    ['Condition issues (recent)', i.repeatedConditionIssues],
    [
      'Maintenance incidents (recent / total)',
      `${i.recentMaintenanceIncidents} / ${i.maintenanceIncidents}`,
    ],
    ['Maintenance downtime (hours)', i.maintenanceDowntimeHours],
    [
      'Fault categories',
      i.maintenanceCategories === 'not_recorded'
        ? 'Not recorded (free-text faults)'
        : i.maintenanceCategories,
    ],
  ];
  return (
    <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-2 border-b border-line py-1">
          <dt className="text-muted">{k}</dt>
          <dd className="tabular-nums">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function UnitDetail({ unitId, onClose }) {
  const detail = useResource(
    (signal) => vendorAiApi.unitIntelligence(unitId, { signal }),
    `mi-${unitId}`,
  );
  const [state, setState] = useState({ busy: false, error: null, analysis: null });
  if (detail.status === 'error')
    return <LoadError error={detail.error} onRetry={detail.reload} what="unit indicators" />;
  if (!detail.data) return <LoadingState label="Loading indicators" />;
  const u = detail.data.unit;
  const analysis = state.analysis ?? detail.data.analyses[0] ?? null;

  async function analyse() {
    setState({ busy: true, error: null, analysis: null });
    try {
      const { analysis: a } = await vendorAiApi.analyseUnit(unitId);
      setState({ busy: false, error: null, analysis: a });
    } catch (error) {
      setState({ busy: false, error, analysis: null });
    }
  }

  return (
    <section
      aria-label={`Indicators for ${u.unit.assetCode}`}
      className="space-y-3 border border-line bg-surface p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">
          <Link
            to={`/vendor/units/${u.unit.id}`}
            className="font-mono underline-offset-4 hover:underline"
          >
            {u.unit.assetCode}
          </Link>{' '}
          <span className="font-normal text-ink-soft">{u.equipment?.name}</span>
        </h3>
        <button type="button" className={buttonStyles.ghost} onClick={onClose}>
          Close
        </button>
      </div>
      <StatusBadge tone={CLASSIFICATION_TONES[u.classification]}>
        {CLASSIFICATION_LABELS[u.classification]}
      </StatusBadge>
      {u.reasons.length > 0 ? (
        <ul className="list-disc pl-5 text-sm">
          {u.reasons.map((r) => (
            <li key={r.code}>{r.text}</li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No review rule is triggered.</p>
      )}
      <Indicators i={u.indicators} />
      {u.indicators.upcomingReservations.length > 0 && (
        <p className="text-xs">
          Upcoming:{' '}
          {u.indicators.upcomingReservations.map((r) => (
            <Link
              key={r.id}
              to={`/vendor/reservations/${r.id}`}
              className="mr-2 font-mono underline"
            >
              {r.reference}
            </Link>
          ))}
        </p>
      )}
      <details className="text-xs">
        <summary className="cursor-pointer">
          History ({u.history.inspections.length} inspections, {u.history.maintenance.length}{' '}
          maintenance)
        </summary>
        <ul className="mt-1 space-y-1">
          {u.history.inspections.map((i) => (
            <li key={i.id}>
              {formatDateTime(i.at)} — inspection {i.result}
              {i.fault ? `: ${i.fault}` : ''}
            </li>
          ))}
          {u.history.maintenance.map((m) => (
            <li key={m.id}>
              {formatDateTime(m.openedAt)} — maintenance {m.status}: {m.fault}
            </li>
          ))}
        </ul>
      </details>
      <div className="space-y-2 border-t border-line pt-3">
        <button
          type="button"
          className={buttonStyles.secondary}
          disabled={state.busy}
          onClick={analyse}
        >
          {state.busy ? 'Interpreting…' : 'Explain with AI'}
        </button>
        {state.error && (
          <FormMessage>{state.error.message} The indicators above are unaffected.</FormMessage>
        )}
        {analysis && (
          <div className="space-y-2 text-sm" aria-label="AI maintenance interpretation">
            <p className="text-xs text-muted">
              {analysis.source === 'gemini'
                ? `AI interpretation (${analysis.model})`
                : 'Mock test interpretation — not real AI'}{' '}
              · {formatDateTime(analysis.generatedAt)}
            </p>
            <p>{analysis.result.summary}</p>
            {analysis.result.units.map((x) => (
              <div key={x.unit.id} className="space-y-1">
                {x.reviewExplanation.map((e) => (
                  <p key={e.reasonCode} className="text-xs">
                    <span className="font-mono">{e.reasonCode}</span>: {e.explanation}
                  </p>
                ))}
                {x.priorities.map((p) => (
                  <p key={p.action} className="text-xs">
                    <StatusBadge tone={p.level === 'now' ? 'negative' : 'warning'}>
                      {p.level}
                    </StatusBadge>{' '}
                    {p.action}
                  </p>
                ))}
                {x.operationalRisks.map((r) => (
                  <p key={r.description} className="text-xs text-danger">
                    {r.description}
                  </p>
                ))}
                {x.insufficientData && (
                  <p className="text-xs text-muted">
                    Not enough recorded history for firm conclusions.
                  </p>
                )}
              </div>
            ))}
            <ul className="list-disc pl-5 text-xs text-muted">
              {analysis.result.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}

/** Evidence-based review classifications (not predictions); AI interprets on request. */
export default function MaintenanceHealth() {
  const [params, setParams] = useSearchParams();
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

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted">
        Classifications come from recorded inspections, maintenance and rentals using operational
        review rules (e.g. {thresholds.failedInspectionsForHighPriority} failed inspections in{' '}
        {thresholds.recentWindowDays} days → high-priority review). They are not failure predictions
        and never take a unit out of service.
      </p>
      <ul
        className="grid grid-cols-2 gap-px overflow-hidden border border-line bg-line sm:grid-cols-4"
        aria-label="Review classification counts"
      >
        {ORDER.map((c) => (
          <li key={c} className="bg-paper">
            <button
              type="button"
              className={`w-full px-4 py-3 text-left ${classification === c ? 'bg-surface' : ''}`}
              onClick={() =>
                setParams({ tab: 'health', ...(classification === c ? {} : { classification: c }) })
              }
              aria-pressed={classification === c}
            >
              <span className="block text-2xl font-semibold tabular-nums">{counts[c]}</span>
              <span className="text-xs text-ink-soft">{CLASSIFICATION_LABELS[c]}</span>
            </button>
          </li>
        ))}
      </ul>
      <select
        aria-label="Filter by classification"
        className={filterSelectStyles}
        value={classification}
        onChange={(e) =>
          setParams({ tab: 'health', ...(e.target.value && { classification: e.target.value }) })
        }
      >
        <option value="">All units</option>
        {ORDER.map((c) => (
          <option key={c} value={c}>
            {CLASSIFICATION_LABELS[c]}
          </option>
        ))}
      </select>
      {units.length === 0 ? (
        <EmptyState title="No units in this group" />
      ) : (
        <ul className="divide-y divide-line" aria-label="Units">
          {units.map((u) => (
            <li key={u.unit.id} className="py-3" data-testid={`health-${u.unit.assetCode}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono text-sm font-medium">{u.unit.assetCode}</span>{' '}
                  <span className="text-sm text-ink-soft">{u.equipment?.name}</span>
                  <div className="mt-1 flex flex-wrap gap-2 text-xs">
                    <StatusBadge tone={CLASSIFICATION_TONES[u.classification]}>
                      {CLASSIFICATION_LABELS[u.classification]}
                    </StatusBadge>
                    {SUFFICIENCY[u.dataSufficiency] && (
                      <StatusBadge tone="neutral">{SUFFICIENCY[u.dataSufficiency]}</StatusBadge>
                    )}
                    <span className="text-muted">
                      {u.indicators.rentalCount} rentals · {u.indicators.failedInspections} failed
                      inspections · {u.indicators.maintenanceIncidents} maintenance
                    </span>
                  </div>
                  {u.reasons.length > 0 && (
                    <p className="mt-1 text-xs">{u.reasons.map((r) => r.text).join(' ')}</p>
                  )}
                </div>
                <button
                  type="button"
                  className={buttonStyles.small}
                  onClick={() => setOpen(open === u.unit.id ? null : u.unit.id)}
                >
                  {open === u.unit.id ? 'Hide' : 'Indicators'}
                </button>
              </div>
              {open === u.unit.id && (
                <div className="mt-3">
                  <UnitDetail unitId={u.unit.id} onClose={() => setOpen(null)} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
