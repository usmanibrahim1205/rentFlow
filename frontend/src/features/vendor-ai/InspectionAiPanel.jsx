import { useState } from 'react';
import FormMessage from '../../components/form/FormMessage.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, inputStyles } from '../../components/ui/styles.js';
import { assetUrl } from '../../lib/config.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { CERTAINTY_LABELS, FINDING_LABELS, inspectionDraft, vendorAiApi } from './vendorAi.api.js';

const STAGE_LABELS = {
  checkout: 'Checkout (before)',
  return: 'Return (after)',
  inspection: 'Inspection (after)',
};

function EvidencePicker({ evidence, selected, onToggle }) {
  if (!evidence.length)
    return <p className="text-xs text-muted">No photos recorded for this unit.</p>;
  return (
    <ul className="flex flex-wrap gap-3">
      {evidence.map((e) => (
        <li key={e.key}>
          <label className="flex cursor-pointer flex-col items-center gap-1 text-xs">
            <img
              src={assetUrl(e.url)}
              alt={`${STAGE_LABELS[e.stage]} photo`}
              className={`size-20 rounded border object-cover ${selected.includes(e.key) ? 'border-ink ring-2 ring-ink' : 'border-line'}`}
            />
            <span className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={selected.includes(e.key)}
                onChange={() => onToggle(e.key)}
                aria-label={`Use ${STAGE_LABELS[e.stage]} photo from ${formatDateTime(e.at)}`}
              />
              {STAGE_LABELS[e.stage]}
            </span>
          </label>
        </li>
      ))}
    </ul>
  );
}

function Finding({ analysis, finding, onUpdated, disabled }) {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    description: finding.review.description ?? finding.original.description,
    area: finding.review.area ?? finding.original.area ?? '',
    note: finding.review.note ?? '',
  });
  const [state, setState] = useState({ busy: false, error: null });
  const o = finding.original;

  async function decide(decision, extra = {}) {
    setState({ busy: true, error: null });
    try {
      const { analysis: updated } = await vendorAiApi.review(analysis.id, {
        findingId: finding.id,
        decision,
        version: finding.review.version,
        note: form.note,
        ...extra,
      });
      setEditing(false);
      setState({ busy: false, error: null });
      onUpdated(updated);
    } catch (error) {
      setState({ busy: false, error });
    }
  }

  const decision = finding.review.decision;
  return (
    <li className="space-y-2 border border-line p-3" data-testid="ai-finding">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">
          {FINDING_LABELS[finding.review.category ?? o.category] ?? o.category}
          {(finding.review.area ?? o.area) && (
            <span className="text-ink-soft"> · {finding.review.area ?? o.area}</span>
          )}
        </span>
        <span className="flex flex-wrap gap-1">
          <StatusBadge tone="neutral">{CERTAINTY_LABELS[o.certainty]}</StatusBadge>
          {o.newSinceCheckout === 'unknown' && (
            <StatusBadge tone="neutral">New since checkout: unknown</StatusBadge>
          )}
          {decision !== 'pending' && (
            <StatusBadge tone={decision === 'dismissed' ? 'neutral' : 'positive'}>
              {decision}
            </StatusBadge>
          )}
        </span>
      </div>
      <p className="text-sm">{finding.review.description ?? o.description}</p>
      {finding.review.description && (
        <p className="text-xs text-muted">AI suggestion: {o.description}</p>
      )}
      <p className="text-xs text-ink-soft">
        Evidence: {o.evidence.length ? o.evidence.join(', ') : 'notes only'} · Verify:{' '}
        {o.verification}
      </p>
      {editing ? (
        <div className="space-y-2">
          <label className="block text-xs">
            Area
            <input
              className={`${inputStyles} mt-1`}
              value={form.area}
              onChange={(e) => setForm({ ...form, area: e.target.value })}
            />
          </label>
          <label className="block text-xs">
            Description
            <textarea
              className={`${inputStyles} mt-1`}
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </label>
          <label className="block text-xs">
            Vendor note
            <input
              className={`${inputStyles} mt-1`}
              value={form.note}
              onChange={(e) => setForm({ ...form, note: e.target.value })}
            />
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              className={buttonStyles.small}
              disabled={state.busy}
              onClick={() => decide('edited', { description: form.description, area: form.area })}
            >
              Save edit
            </button>
            <button type="button" className={buttonStyles.ghost} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={buttonStyles.small}
            disabled={state.busy || disabled}
            onClick={() => decide('accepted')}
          >
            Accept
          </button>
          <button
            type="button"
            className={buttonStyles.small}
            disabled={state.busy || disabled}
            onClick={() => setEditing(true)}
          >
            Edit
          </button>
          <button
            type="button"
            className={buttonStyles.small}
            disabled={state.busy || disabled}
            onClick={() => decide('dismissed')}
          >
            Dismiss
          </button>
        </div>
      )}
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
    </li>
  );
}

function AnalysisView({ analysis, onUpdated, onUseDraft }) {
  const kept = analysis.findings.filter((f) =>
    ['accepted', 'edited'].includes(f.review.decision),
  ).length;
  return (
    <div className="space-y-3" aria-label="AI inspection suggestions">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <StatusBadge tone={analysis.source === 'gemini' ? 'positive' : 'warning'}>
          {analysis.source === 'gemini'
            ? `AI suggestion (${analysis.model})`
            : 'Mock test analysis — not real AI'}
        </StatusBadge>
        <span className="text-muted">{formatDateTime(analysis.createdAt)}</span>
        {analysis.outdated && (
          <StatusBadge tone="warning">Evidence changed since this analysis</StatusBadge>
        )}
      </div>
      {analysis.status === 'failed' ? (
        <FormMessage>
          Analysis failed ({analysis.error?.code}). Nothing was changed. You can try again or
          inspect manually.
        </FormMessage>
      ) : (
        <>
          <p className="text-sm">{analysis.summary}</p>
          {analysis.limitations.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-accent-strong">
              {analysis.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
          {analysis.findings.length > 0 && (
            <ul className="space-y-2">
              {analysis.findings.map((f) => (
                <Finding key={f.id} analysis={analysis} finding={f} onUpdated={onUpdated} />
              ))}
            </ul>
          )}
          <div>
            <p className="text-xs font-medium">Suggested physical checklist</p>
            <ul className="list-disc pl-5 text-xs text-ink-soft">
              {analysis.checklist.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          </div>
          <button
            type="button"
            className={buttonStyles.secondary}
            onClick={() => onUseDraft(inspectionDraft(analysis))}
          >
            Use {kept} accepted finding{kept === 1 ? '' : 's'} in the inspection form
          </button>
        </>
      )}
    </div>
  );
}

/**
 * Vendor-only AI assistance for one returned unit. It never records an
 * inspection: accepted findings only pre-fill the normal form, which the
 * vendor reviews and submits explicitly.
 */
export default function InspectionAiPanel({ reservation, allocation, onUseDraft }) {
  const before = allocation.evidence.filter((e) => e.stage === 'checkout');
  const after = allocation.evidence.filter((e) => e.stage !== 'checkout');
  const [selected, setSelected] = useState(() => [
    ...before.slice(0, 1).map((e) => e.key),
    ...after.slice(-1).map((e) => e.key),
  ]);
  const [includeNotes, setIncludeNotes] = useState(true);
  const [acknowledged, setAcknowledged] = useState(false);
  const [state, setState] = useState({ busy: false, error: null });
  const [current, setCurrent] = useState(null);
  const history = useResource(
    (signal) =>
      vendorAiApi.analyses(reservation.id, allocation.unit.id, { signal }).then((r) => r.items),
    `ai-analyses-${reservation.id}-${allocation.unit.id}`,
  );
  const shown = current ?? history.data?.[0] ?? null;
  const toggle = (key) =>
    setSelected((list) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]));

  async function run() {
    setState({ busy: true, error: null });
    try {
      const { analysis } = await vendorAiApi.analyse(
        reservation.id,
        allocation.unit.id,
        {
          before: selected.filter((k) => before.some((e) => e.key === k)),
          after: selected.filter((k) => after.some((e) => e.key === k)),
          includeNotes,
          acknowledgeExternalProcessing: true,
        },
        crypto.randomUUID(),
      );
      setCurrent(analysis);
      history.reload();
      setState({ busy: false, error: null });
    } catch (error) {
      setState({ busy: false, error });
    }
  }

  return (
    <section
      aria-label={`AI inspection assistance for ${allocation.unit.assetCode}`}
      className="mt-3 space-y-3 rounded-md border border-dashed border-line p-3"
    >
      <p className="text-xs text-accent-strong">
        AI suggestions require human verification. They never pass or fail the inspection, change
        the unit, open maintenance or create charges.
      </p>
      <EvidencePicker evidence={allocation.evidence} selected={selected} onToggle={toggle} />
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={includeNotes}
          onChange={(e) => setIncludeNotes(e.target.checked)}
        />
        Include outgoing and return condition notes
      </label>
      <label className="flex items-start gap-2 text-xs">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
        />
        I understand the selected photos and notes will be sent to the external AI provider. No
        customer names, phone numbers or emails are sent.
      </label>
      <button
        type="button"
        className={buttonStyles.primary}
        disabled={!acknowledged || state.busy || selected.length + (includeNotes ? 1 : 0) === 0}
        onClick={run}
      >
        {state.busy ? 'Analysing…' : 'Analyse with AI'}
      </button>
      {state.busy && (
        <p role="status" className="text-xs text-muted">
          Comparing the selected evidence…
        </p>
      )}
      {state.error && (
        <FormMessage>
          {state.error.message}
          {state.error.code?.startsWith('AI_') && ' The normal inspection form below still works.'}
        </FormMessage>
      )}
      {shown && <AnalysisView analysis={shown} onUpdated={setCurrent} onUseDraft={onUseDraft} />}
      {history.data?.length > 1 && (
        <details className="text-xs">
          <summary className="cursor-pointer">Analysis history ({history.data.length})</summary>
          <ul className="mt-1 space-y-1">
            {history.data.map((a) => (
              <li key={a.id}>
                <button type="button" className={buttonStyles.ghost} onClick={() => setCurrent(a)}>
                  {formatDateTime(a.createdAt)} — {a.status}
                  {a.outdated ? ' (outdated)' : ''}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
