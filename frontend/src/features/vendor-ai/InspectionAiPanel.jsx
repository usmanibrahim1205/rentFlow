import { useState } from 'react';
import CheckboxField from '../../components/form/CheckboxField.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { assetUrl } from '../../lib/config.js';
import { CONDITION_LABELS } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { AiBlock, AiError, Limitations, ProviderNotice } from './aiPresentation.jsx';
import { providerUnavailable, useVendorAiStatus } from './aiStatus.js';
import { CERTAINTY_LABELS, FINDING_LABELS, inspectionDraft, vendorAiApi } from './vendorAi.api.js';

const STAGE_LABELS = {
  checkout: 'Checkout (before)',
  return: 'Return (after)',
  inspection: 'Inspection (after)',
};
const NEW_SINCE = {
  yes: 'Not seen in the checkout photo',
  no: 'Also visible at checkout',
  unknown: 'New since checkout: unknown',
};
const REVIEW = {
  pending: { label: 'Not reviewed', tone: 'neutral' },
  accepted: { label: 'Accepted — draft', tone: 'positive' },
  edited: { label: 'Edited — draft', tone: 'positive' },
  dismissed: { label: 'Dismissed', tone: 'neutral' },
};

/** One selectable photo. Selecting or previewing sends nothing; only "Analyse with AI" does. */
function EvidenceTile({ item, selected, onToggle }) {
  const checked = selected.includes(item.key);
  return (
    <li>
      <label
        className={`block w-32 cursor-pointer border p-1 ${checked ? 'border-primary ring-1 ring-primary' : 'border-line hover:border-line-strong'}`}
      >
        <img
          src={assetUrl(item.url)}
          alt={`${STAGE_LABELS[item.stage]} photo, ${formatDateTime(item.at)}`}
          loading="lazy"
          className="aspect-square w-full bg-sunken object-cover"
        />
        <span className="mt-1 flex items-start gap-1.5 type-caption text-ink-soft">
          <input
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-carbon"
            checked={checked}
            onChange={() => onToggle(item.key)}
            aria-label={`Use ${STAGE_LABELS[item.stage]} photo from ${formatDateTime(item.at)}`}
          />
          <span className="min-w-0">
            <span className="block text-ink">
              {item.stage === 'checkout'
                ? 'Checkout'
                : item.stage === 'return'
                  ? 'Return'
                  : 'Inspection'}
            </span>
            <span className="block text-muted">
              {formatDateTime(item.at).replace(/^\w+, /, '')}
            </span>
          </span>
        </span>
      </label>
    </li>
  );
}

/** Before-and-after comparison: checkout photos beside return / inspection photos. */
function EvidenceComparison({ before, after, selected, onToggle }) {
  const column = (title, items, empty) => (
    <div className="min-w-0">
      <h4 className="type-label text-ink">{title}</h4>
      {items.length ? (
        <ul className="mt-2 flex flex-wrap gap-2">
          {items.map((e) => (
            <EvidenceTile key={e.key} item={e} selected={selected} onToggle={onToggle} />
          ))}
        </ul>
      ) : (
        <p className="mt-2 type-caption text-muted">{empty}</p>
      )}
    </div>
  );
  return (
    <div
      className="grid gap-4 sm:grid-cols-2 sm:gap-6"
      aria-label="Evidence comparison"
      role="group"
    >
      {column(
        'Before — at checkout',
        before,
        'No checkout photo on record, so no finding can be shown as new since checkout.',
      )}
      {column('After — at return or inspection', after, 'No return or inspection photo yet.')}
    </div>
  );
}

/** Condition information already recorded for this unit (sent only if notes are included). */
function ConditionOnRecord({ allocation }) {
  const out = allocation.outgoingCondition;
  const rows = [
    ['Outgoing grade', out?.grade ? (CONDITION_LABELS[out.grade] ?? out.grade) : null],
    ['Outgoing notes', out?.notes],
    ['Return notes', allocation.returnNotes],
    ['Customer-reported issues', allocation.customerReportedIssues],
    ['Missing accessories', allocation.missingAccessories?.join(', ')],
  ].filter(([, v]) => v);
  if (!rows.length) return null;
  return (
    <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[11rem_1fr]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="type-caption text-muted sm:pt-0.5">{k}</dt>
          <dd className="break-words text-ink-soft">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Finding({ analysis, finding, onUpdated }) {
  const o = finding.original;
  const r = finding.review;
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    description: r.description ?? o.description,
    area: r.area ?? o.area ?? '',
    note: r.note ?? '',
  });
  const [state, setState] = useState({ busy: false, error: null });

  async function decide(decision, extra = {}) {
    setState({ busy: true, error: null });
    try {
      const { analysis: updated } = await vendorAiApi.review(analysis.id, {
        findingId: finding.id,
        decision,
        version: r.version,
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

  const review = REVIEW[r.decision] ?? REVIEW.pending;
  const area = r.area ?? o.area;
  return (
    <li
      className="space-y-2 border-t border-line pt-3 first:border-t-0 first:pt-0"
      data-testid="ai-finding"
    >
      <p className="type-overline text-muted">Potential issue</p>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="font-medium text-ink">
          {FINDING_LABELS[r.category ?? o.category] ?? o.category}
          {area && <span className="font-normal text-ink-soft"> · {area}</span>}
        </p>
        <span className="flex flex-wrap gap-1">
          <StatusBadge tone="neutral">{CERTAINTY_LABELS[o.certainty] ?? o.certainty}</StatusBadge>
          <StatusBadge tone="neutral" wrap>
            {NEW_SINCE[o.newSinceCheckout] ?? NEW_SINCE.unknown}
          </StatusBadge>
          <StatusBadge tone={review.tone}>{review.label}</StatusBadge>
        </span>
      </div>
      <p>{r.description ?? o.description}</p>
      {r.description && r.description !== o.description && (
        <p className="type-caption text-muted">Original AI text: {o.description}</p>
      )}
      <p className="type-caption text-ink-soft">
        Evidence: {o.evidence.length ? o.evidence.join(', ') : 'notes only'}
      </p>
      <p className="type-caption text-ink-soft">
        <span className="font-semibold">Physical verification required:</span> {o.verification}
      </p>
      {r.at && (
        <p className="type-caption text-muted">
          Reviewed {formatDateTime(r.at)}
          {r.note ? ` · Note: ${r.note}` : ''}
        </p>
      )}
      {editing ? (
        <div className="space-y-3 border border-line bg-surface p-3">
          <TextField
            label="Area"
            value={form.area}
            onChange={(e) => setForm({ ...form, area: e.target.value })}
          />
          <TextAreaField
            label="Description"
            rows={2}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
          />
          <TextField
            label="Vendor note"
            value={form.note}
            onChange={(e) => setForm({ ...form, note: e.target.value })}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              loading={state.busy}
              onClick={() => decide('edited', { description: form.description, area: form.area })}
            >
              Save edit
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={state.busy}
            onClick={() => decide('accepted')}
          >
            Accept
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={state.busy}
            onClick={() => setEditing(true)}
          >
            Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={state.busy}
            onClick={() => decide('dismissed')}
          >
            Dismiss
          </Button>
        </div>
      )}
      {state.error && <FormMessage>{state.error.message}</FormMessage>}
    </li>
  );
}

function ReferencedEvidence({ evidence }) {
  if (!evidence?.length) return null;
  return (
    <div>
      <p className="type-caption font-semibold text-ink-soft">Evidence analysed</p>
      <ul className="mt-1 flex flex-wrap gap-2">
        {evidence.map((e) => (
          <li key={e.ref} className="w-16">
            <img
              src={assetUrl(e.url)}
              alt={`${e.ref}: ${STAGE_LABELS[e.stage] ?? e.stage} photo`}
              loading="lazy"
              className="aspect-square w-full border border-line bg-sunken object-cover"
            />
            <span className="block text-center font-mono type-caption text-ink-soft">{e.ref}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function AnalysisView({ analysis, earlier, onUpdated, onUseDraft }) {
  const kept = analysis.findings.filter((f) =>
    ['accepted', 'edited'].includes(f.review.decision),
  ).length;
  return (
    <AiBlock
      label="AI inspection suggestions"
      title="AI inspection findings"
      source={analysis.source}
      model={analysis.model}
      kind="analysis"
      at={analysis.createdAt}
      meta={
        <>
          {analysis.outdated && (
            <StatusBadge tone="warning">Evidence changed since this analysis</StatusBadge>
          )}
          {earlier && <StatusBadge tone="neutral">Earlier analysis</StatusBadge>}
        </>
      }
    >
      {analysis.status === 'failed' ? (
        <FormMessage>
          Analysis failed ({analysis.error?.code}). Nothing was changed. You can try again or
          inspect manually.
        </FormMessage>
      ) : (
        <>
          <p className="text-ink">{analysis.summary}</p>
          {analysis.comparisonPossible === false && (
            <StatusBadge tone="warning" wrap>
              Comparison inconclusive — inspect the unit physically
            </StatusBadge>
          )}
          <ReferencedEvidence evidence={analysis.evidence} />
          <Limitations items={analysis.limitations} title="Limitations and uncertainty" />
          {analysis.findings.length > 0 ? (
            <ul className="space-y-3 border-y border-line py-3">
              {analysis.findings.map((f) => (
                <Finding key={f.id} analysis={analysis} finding={f} onUpdated={onUpdated} />
              ))}
            </ul>
          ) : (
            <p className="text-ink-soft">
              No potential issues were suggested. Inspect the unit as usual.
            </p>
          )}
          {analysis.checklist.length > 0 && (
            <div>
              <p className="type-caption font-semibold text-ink-soft">Suggested physical checks</p>
              <ul className="mt-1 list-disc pl-5 type-caption text-ink-soft">
                {analysis.checklist.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="space-y-2 border-t border-line pt-3">
            <Button
              variant="secondary"
              className="h-auto py-2 text-left whitespace-normal!"
              onClick={() => onUseDraft(inspectionDraft(analysis))}
            >
              Use {kept} accepted finding{kept === 1 ? '' : 's'} in the inspection form
            </Button>
            <p className="type-caption text-ink-soft">
              Accepted and edited findings only pre-fill the inspection form as a draft. You still
              choose pass or fail and press Record inspection — no AI finding passes or fails the
              inspection, changes the unit, opens maintenance, approves a charge or touches the
              deposit.
            </p>
          </div>
        </>
      )}
    </AiBlock>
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
  const status = useVendorAiStatus();
  const imageProvider = status.data?.image ?? null;
  const history = useResource(
    (signal) =>
      vendorAiApi.analyses(reservation.id, allocation.unit.id, { signal }).then((r) => r.items),
    `ai-analyses-${reservation.id}-${allocation.unit.id}`,
  );
  const latest = history.data?.[0] ?? null;
  const shown = current ?? latest;
  const toggle = (key) =>
    setSelected((list) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]));
  const chosenBefore = selected.filter((k) => before.some((e) => e.key === k));
  const chosenAfter = selected.filter((k) => after.some((e) => e.key === k));
  const equipmentName = reservation.items?.[allocation.itemIndex]?.equipment?.name;
  const nothingSelected = selected.length + (includeNotes ? 1 : 0) === 0;

  async function run() {
    setState({ busy: true, error: null });
    try {
      const { analysis } = await vendorAiApi.analyse(
        reservation.id,
        allocation.unit.id,
        {
          before: chosenBefore,
          after: chosenAfter,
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

  const plural = (n, word) => `${n} ${word} photo${n === 1 ? '' : 's'}`;
  return (
    <section
      aria-label={`AI inspection assistance for ${allocation.unit.assetCode}`}
      className="mt-4 space-y-4 border-t border-line pt-4"
    >
      <div>
        <h3 className="type-label text-ink">AI inspection assist</h3>
        <p className="mt-0.5 type-caption text-muted">
          {[reservation.reference, equipmentName, `Unit ${allocation.unit.assetCode}`]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <p className="mt-2 max-w-reading text-sm text-ink-soft">
          AI suggestions require human verification. They never pass or fail the inspection, change
          the unit, open maintenance or create charges.
        </p>
      </div>

      <ConditionOnRecord allocation={allocation} />
      <EvidenceComparison before={before} after={after} selected={selected} onToggle={toggle} />

      <div className="space-y-1 border-t border-line pt-3">
        <p className="text-sm text-ink" aria-live="polite">
          Will be analysed: {plural(chosenBefore.length, 'before')},{' '}
          {plural(chosenAfter.length, 'after')}
          {includeNotes ? ', condition notes' : ''}.
        </p>
        <CheckboxField
          label="Include outgoing and return condition notes"
          checked={includeNotes}
          onChange={(e) => setIncludeNotes(e.target.checked)}
        />
        <CheckboxField
          label="I understand the selected photos and notes will be sent to the external AI provider. No customer names, phone numbers or emails are sent."
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
        />
      </div>

      <ProviderNotice provider={imageProvider} manual="Use the inspection form as usual." />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          onClick={run}
          loading={state.busy}
          loadingLabel="Analysing…"
          disabled={!acknowledged || nothingSelected || providerUnavailable(imageProvider)}
        >
          Analyse with AI
        </Button>
        {state.busy && (
          <span role="status" className="type-caption text-muted">
            Comparing the selected evidence…
          </span>
        )}
      </div>
      <AiError
        error={state.error}
        unaffected={
          state.error?.code?.startsWith('AI_')
            ? 'The normal inspection form below still works.'
            : ''
        }
      />

      {shown && (
        <AnalysisView
          analysis={shown}
          earlier={Boolean(latest && shown.id !== latest.id)}
          onUpdated={setCurrent}
          onUseDraft={onUseDraft}
        />
      )}
      {history.data?.length > 1 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-ink-soft">
            Analysis history ({history.data.length})
          </summary>
          <ul className="mt-2 divide-y divide-line border-y border-line">
            {history.data.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="type-caption text-ink-soft">
                  {formatDateTime(a.createdAt)} · {a.status === 'failed' ? 'Failed' : 'Completed'}
                  {a.outdated ? ' · evidence changed since' : ''}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-current={shown?.id === a.id ? 'true' : undefined}
                  onClick={() => setCurrent(a)}
                >
                  {shown?.id === a.id ? 'Showing' : 'Show'}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
