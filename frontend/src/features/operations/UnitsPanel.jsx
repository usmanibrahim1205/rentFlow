import { useState } from 'react';
import InspectionAiPanel from '../vendor-ai/InspectionAiPanel.jsx';
import Link from '../../components/ui/Link.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { assetUrl } from '../../lib/config.js';
import { ALLOCATION_STATE_LABELS, formatPKR } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { operationsApi } from './operations.api.js';
import { OperationError, Panel } from './shared.jsx';
import { CONDITION_OPTIONS, useOperation } from './operations.utils.js';

const STATE_TONES = {
  allocated: 'neutral',
  prepared: 'positive',
  checked_out: 'warning',
  returned: 'warning',
  inspected: 'positive',
  lost: 'negative',
};

/** The three things only a person can confirm after a physical check (AI never does). */
const CONFIRMATIONS = [
  ['condition', 'I checked its physical condition'],
  ['functional', 'I tested it and it works'],
  ['safe', 'It is safe to rent again'],
];

const EVIDENCE_STAGE = {
  prepared: 'checkout',
  checked_out: 'return',
  returned: 'inspection',
  lost: 'loss',
};

function ReplaceUnit({ reservation, allocation, onDone }) {
  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState(null);
  const [choice, setChoice] = useState('');
  const [reason, setReason] = useState('');
  const op = useOperation(onDone);

  async function load() {
    setOpen(true);
    const result = await op.run(() =>
      operationsApi.replacements(reservation.id, allocation.unit.id),
    );
    if (result) setCandidates(result.items);
  }

  if (!open) {
    return (
      <button type="button" className={buttonClass('secondary', 'sm')} onClick={load}>
        Replace unit
      </button>
    );
  }
  return (
    <form
      className="mt-3 w-full space-y-3 rounded-lg bg-sunken/60 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        op.run(() =>
          operationsApi.reassign(reservation.id, allocation.unit.id, { unit: choice, reason }),
        );
      }}
    >
      <OperationError error={op.error} />
      {candidates && candidates.length === 0 && (
        <p className="text-sm text-ink-soft">
          No other unit of this equipment is free for the whole period (including turnaround).
        </p>
      )}
      {candidates && candidates.length > 0 && (
        <>
          <SelectField
            label={`Replacement for ${allocation.unit.assetCode}`}
            value={choice}
            placeholder="Choose a unit"
            onChange={(event) => setChoice(event.target.value)}
            options={candidates.map((u) => ({
              value: u.id,
              label: `${u.assetCode} (${u.conditionGrade})`,
            }))}
          />
          <TextField
            label="Reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
          <button
            type="submit"
            className={buttonClass('primary')}
            disabled={op.busy || !choice || reason.trim().length < 3}
          >
            Reassign
          </button>
        </>
      )}
      <button type="button" className={buttonClass('ghost', 'sm')} onClick={() => setOpen(false)}>
        Close
      </button>
    </form>
  );
}

function InspectionForm({ reservation, allocation, onDone, draft }) {
  const server = useResource(
    (signal) => operationsApi.inspectionDraft(reservation.id, allocation.unit.id, { signal }),
    `inspection-draft:${reservation.id}:${allocation.unit.id}:${reservation.updatedAt}`,
  );
  const prefill = server.data?.draft ?? null;
  if (!draft && !prefill && server.status === 'loading') {
    return <p className="mt-3 text-xs text-muted">Loading the inspection details…</p>;
  }
  return (
    <InspectionFormBody
      reservation={reservation}
      allocation={allocation}
      onDone={onDone}
      draft={
        draft ??
        (prefill?.damageDescription ? { damageDescription: prefill.damageDescription } : null)
      }
      prefill={prefill}
    />
  );
}

function InspectionFormBody({ reservation, allocation, onDone, draft, prefill }) {
  const [confirmed, setConfirmed] = useState({ condition: false, functional: false, safe: false });
  const [form, setForm] = useState({
    result: 'pass',
    conditionGrade: allocation.outgoingCondition?.grade ?? 'good',
    damageDescription: draft?.damageDescription ?? '',
    faultDescription: '',
    notes: draft?.notes ?? '',
    recommendedAction: 'none',
    checklist: draft?.checklist ?? [],
  });
  const op = useOperation((doc, result) => onDone(doc, result.affectedReservations ?? []));
  const set = (field) => (event) => setForm((f) => ({ ...f, [field]: event.target.value }));

  return (
    <form
      aria-label={`Inspect ${allocation.unit.assetCode}`}
      className="mt-3 w-full space-y-3 rounded-lg bg-sunken/60 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        op.run(() =>
          operationsApi.inspect(reservation.id, allocation.unit.id, {
            ...form,
            confirmations: confirmed,
            ...(prefill?.ai?.analysis && { aiAnalysis: prefill.ai.analysis }),
          }),
        );
      }}
    >
      <p className="text-xs text-ink-soft">
        Out: {allocation.outgoingCondition?.grade ?? '—'}
        {allocation.outgoingCondition?.notes ? ` — ${allocation.outgoingCondition.notes}` : ''}.
        {allocation.missingAccessories.length > 0 &&
          ` Missing at return: ${allocation.missingAccessories.join(', ')}.`}
        {allocation.customerReportedIssues &&
          ` Customer reported: ${allocation.customerReportedIssues}.`}
      </p>
      {(prefill?.missingAccessoryCharge?.priced?.length > 0 ||
        prefill?.missingAccessoryCharge?.unpriced?.length > 0) && (
        <p className="text-xs text-ink-soft">
          {prefill.missingAccessoryCharge.priced.length > 0 &&
            `Replacement prices on file: ${prefill.missingAccessoryCharge.priced
              .map((p) => `${p.name} ${formatPKR(p.price)}`)
              .join(', ')}. `}
          {prefill.missingAccessoryCharge.complete
            ? 'Charged automatically after a pass with no damage.'
            : `Not priced: ${prefill.missingAccessoryCharge.unpriced.join(', ')} — you decide the charge.`}
        </p>
      )}

      {draft && (
        <p role="status" className="text-xs text-warning-ink">
          Pre-filled from accepted AI suggestions. Check the unit yourself, then choose the result —
          nothing is recorded until you press “Record inspection”.
        </p>
      )}
      <OperationError error={op.error} />
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField
          label="Result"
          value={form.result}
          onChange={set('result')}
          options={[
            { value: 'pass', label: 'Pass — back on the shelf' },
            { value: 'fail', label: 'Fail — send to maintenance' },
          ]}
        />
        <SelectField
          label="Condition"
          value={form.conditionGrade}
          onChange={set('conditionGrade')}
          options={CONDITION_OPTIONS}
        />
        <SelectField
          label="Recommended action"
          value={form.recommendedAction}
          onChange={set('recommendedAction')}
          options={['none', 'clean', 'repair', 'replace_part', 'retire'].map((v) => ({
            value: v,
            label: v.replace('_', ' '),
          }))}
        />
      </div>
      <TextField
        label="Damage found"
        value={form.damageDescription}
        onChange={set('damageDescription')}
      />
      {form.result === 'fail' && (
        <TextField
          label="Fault (opens a maintenance record)"
          value={form.faultDescription}
          onChange={set('faultDescription')}
          required
        />
      )}
      {form.checklist.length > 0 && (
        <fieldset className="space-y-1 text-sm">
          <legend className="text-xs font-medium">Checklist</legend>
          {form.checklist.map((c, i) => (
            <label key={c.item} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={c.passed}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    checklist: f.checklist.map((x, j) =>
                      j === i ? { ...x, passed: e.target.checked } : x,
                    ),
                  }))
                }
              />
              {c.item}
            </label>
          ))}
        </fieldset>
      )}
      <TextAreaField
        label="Internal notes"
        hint="Staff only — never shown to the customer."
        rows={2}
        value={form.notes}
        onChange={set('notes')}
      />
      <fieldset className="space-y-1 text-sm">
        <legend className="text-xs font-medium">Your confirmation</legend>
        {CONFIRMATIONS.map(([key, label]) => (
          <label key={key} className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-carbon"
              checked={confirmed[key]}
              onChange={(e) => setConfirmed((c) => ({ ...c, [key]: e.target.checked }))}
            />
            {label}
          </label>
        ))}
      </fieldset>
      <button
        type="submit"
        className={buttonClass('primary')}
        disabled={op.busy || (form.result === 'pass' && !Object.values(confirmed).every(Boolean))}
      >
        {op.busy ? 'Saving…' : 'Record inspection'}
      </button>
    </form>
  );
}

/** One confirmation for every returned unit with nothing to report. */
function InspectUnchanged({ reservation: r, onChange }) {
  const candidates = r.allocations.filter(
    (a) => a.state === 'returned' && a.missingAccessories.length === 0 && !a.customerReportedIssues,
  );
  const [confirmed, setConfirmed] = useState({ condition: false, functional: false, safe: false });
  const [result, setResult] = useState(null);
  const op = useOperation((doc, res) => {
    setResult(res);
    onChange(doc);
  });
  if (candidates.length === 0) return null;
  return (
    <div className="mb-3 rounded-lg border border-line p-3 sm:p-4">
      <p className="text-sm font-medium">
        {candidates.length} returned unit{candidates.length === 1 ? '' : 's'} with nothing reported
      </p>
      <p className="mt-0.5 text-xs text-muted">
        Check each one physically. If nothing changed since checkout, confirm once for all.
      </p>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {CONFIRMATIONS.map(([key, label]) => (
          <label key={key} className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-carbon"
              checked={confirmed[key]}
              onChange={(e) => setConfirmed((c) => ({ ...c, [key]: e.target.checked }))}
            />
            {label}
          </label>
        ))}
      </div>
      <OperationError error={op.error} />
      <button
        type="button"
        className={`${buttonClass('primary', 'sm')} mt-3`}
        disabled={op.busy || !Object.values(confirmed).every(Boolean)}
        onClick={() =>
          op.run(() =>
            operationsApi.inspectUnchanged(r.id, {
              units: candidates.map((a) => a.unit.id),
              confirmCondition: true,
              confirmFunctional: true,
              confirmSafe: true,
            }),
          )
        }
      >
        {op.busy ? 'Recording…' : `Pass ${candidates.length} unchanged`}
      </button>
      {result?.skipped?.length > 0 && (
        <p role="status" className="mt-2 text-xs text-warning-ink">
          Needs a full inspection: {result.skipped.map((s) => s.assetCode).join(', ')} (AI findings
          or other notes to review).
        </p>
      )}
    </div>
  );
}

/** Staff-authorised loss / theft / non-return of a unit still with the customer. */
function DeclareLoss({ reservation: r, allocation: a, onDone }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    kind: 'not_returned',
    summary: '',
    contactAttempts: '',
    policeReportReference: '',
    customerStatement: '',
    chargeAmount: '',
    chargeReason: '',
    chargeLateFee: true,
    confirmAuthorization: false,
  });
  const op = useOperation((doc) => {
    setOpen(false);
    onDone(doc);
  });
  const set = (field) => (event) => setForm((f) => ({ ...f, [field]: event.target.value }));
  if (!open) {
    return (
      <button
        type="button"
        className={buttonClass('secondary', 'sm')}
        onClick={() => setOpen(true)}
      >
        Report lost / not returned
      </button>
    );
  }
  const amount = Number.parseInt(form.chargeAmount, 10);
  return (
    <form
      aria-label={`Report ${a.unit.assetCode} lost`}
      className="mt-3 w-full basis-full space-y-3 rounded-lg border border-danger/40 bg-danger-soft/40 p-4"
      onSubmit={(event) => {
        event.preventDefault();
        op.run(() =>
          operationsApi.declareLoss(
            r.id,
            a.unit.id,
            {
              kind: form.kind,
              summary: form.summary.trim(),
              contactAttempts: form.contactAttempts.trim(),
              policeReportReference: form.policeReportReference.trim(),
              customerStatement: form.customerStatement.trim(),
              chargeLateFee: form.chargeLateFee,
              ...(amount > 0 && { charge: { amount, reason: form.chargeReason.trim() } }),
              confirmAuthorization: form.confirmAuthorization,
            },
            op.key(),
          ),
        );
      }}
    >
      <p className="text-xs text-danger-ink">
        This records the unit as lost — it is never treated as returned. Add photos or documents
        with “Add photo” (loss stage) for the record. Any charge is your decision.
      </p>
      <OperationError error={op.error} />
      <SelectField
        label="What happened"
        value={form.kind}
        onChange={set('kind')}
        options={[
          { value: 'not_returned', label: 'Not returned (rental overdue)' },
          { value: 'lost', label: 'Lost by the customer' },
          { value: 'stolen', label: 'Stolen' },
        ]}
      />
      <TextAreaField label="Summary" rows={2} value={form.summary} onChange={set('summary')} />
      <TextAreaField
        label="Customer contact attempts"
        hint={form.kind === 'not_returned' ? 'Required for a non-return' : 'Optional'}
        rows={2}
        value={form.contactAttempts}
        onChange={set('contactAttempts')}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField
          label="Police report reference"
          value={form.policeReportReference}
          onChange={set('policeReportReference')}
        />
        <TextField
          label="Customer statement"
          value={form.customerStatement}
          onChange={set('customerStatement')}
        />
        <TextField
          label="Replacement charge (Rs, optional)"
          inputMode="numeric"
          value={form.chargeAmount}
          onChange={set('chargeAmount')}
        />
        <TextField label="Charge reason" value={form.chargeReason} onChange={set('chargeReason')} />
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-carbon"
          checked={form.chargeLateFee}
          onChange={(e) => setForm((f) => ({ ...f, chargeLateFee: e.target.checked }))}
        />
        Charge the late fee accrued so far (shop policy)
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="size-4 accent-carbon"
          checked={form.confirmAuthorization}
          onChange={(e) => setForm((f) => ({ ...f, confirmAuthorization: e.target.checked }))}
        />
        I am authorised to declare this loss
      </label>
      <div className="flex gap-2">
        <button
          type="submit"
          className={buttonClass('danger')}
          disabled={op.busy || !form.confirmAuthorization}
        >
          {op.busy ? 'Recording…' : 'Record loss'}
        </button>
        <button type="button" className={buttonClass('secondary')} onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function RecoverLost({ reservation: r, allocation: a, onDone }) {
  const op = useOperation(onDone);
  return (
    <button
      type="button"
      className={buttonClass('secondary', 'sm')}
      disabled={op.busy}
      onClick={() => op.run(() => operationsApi.recoverLoss(r.id, a.unit.id, { note: '' }))}
    >
      {op.busy ? 'Recording…' : 'Unit recovered'}
    </button>
  );
}

function EvidenceUpload({ reservation, allocation, stage, onDone }) {
  const op = useOperation(onDone);
  return (
    <label className="text-xs text-muted">
      <span className="sr-only">
        Add {stage} photo for {allocation.unit.assetCode}
      </span>
      <input
        type="file"
        accept="image/jpeg,image/png,image/webp"
        aria-label={`Add ${stage} photo for ${allocation.unit.assetCode}`}
        className="block max-w-[14rem] text-xs"
        disabled={op.busy}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) {
            op.run(() =>
              operationsApi.uploadEvidence(reservation.id, allocation.unit.id, stage, file),
            );
          }
        }}
      />
      <OperationError error={op.error} />
    </label>
  );
}

// Progress in words for the current stage (from allocation states the API returns).
function progressLabel(r) {
  const total = r.allocations.length;
  const count = (states) => r.allocations.filter((a) => states.includes(a.state)).length;
  if (['confirmed', 'preparing'].includes(r.status))
    return `${count(['prepared'])} of ${total} unit(s) prepared`;
  if (['active', 'overdue', 'partially_returned'].includes(r.status))
    return `${count(['checked_out'])} out · ${count(['returned', 'inspected'])} returned`;
  if (r.status === 'awaiting_inspection') return `${count(['inspected'])} of ${total} inspected`;
  return `${total} unit(s)`;
}

/**
 * Batch AI-3: "Mark all as prepared" — one atomic request for every eligible assigned unit.
 * Already prepared units stay unchanged; the rental is never marked ready or handed over.
 */
function PrepareAll({ reservation: r, busy, onChange }) {
  const op = useOperation(onChange);
  const [outcome, setOutcome] = useState(null);
  const total = r.allocations.length;
  const prepared = r.allocations.filter((a) => a.state === 'prepared').length;
  const eligible = r.allocations.filter((a) => a.state === 'allocated').length;
  const pct = total ? Math.round((prepared / total) * 100) : 0;
  const run = async () => {
    setOutcome(null);
    const res = await op.run(() => operationsApi.prepareAll(r.id));
    if (res) setOutcome(res);
  };
  return (
    <div
      className="mb-3 rounded-2xl border border-line bg-sf-tint/60 p-3"
      data-testid="prepare-all"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-[12rem] flex-1">
          <p className="text-sm font-semibold text-ink">
            {prepared} of {total} unit{total === 1 ? '' : 's'} prepared
          </p>
          <div
            role="progressbar"
            aria-label="Units prepared"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={prepared}
            className="mt-1.5 h-2 overflow-hidden rounded-full bg-linen"
          >
            <span
              className="block h-full rounded-full bg-forest transition-[width] duration-300 motion-reduce:transition-none"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
        <button
          type="button"
          className={buttonClass('primary', 'sm')}
          disabled={busy || op.busy || eligible === 0}
          aria-busy={op.busy || undefined}
          onClick={run}
        >
          {op.busy
            ? 'Marking units…'
            : eligible === 0
              ? 'All units prepared'
              : `Mark all as prepared (${eligible})`}
        </button>
      </div>
      <OperationError error={op.error} />
      {outcome && (
        <p role="status" className="mt-2 text-xs text-success-ink">
          {outcome.prepared.length} unit{outcome.prepared.length === 1 ? '' : 's'} marked prepared
          {outcome.alreadyPrepared.length
            ? `, ${outcome.alreadyPrepared.length} already prepared`
            : ''}
          .
          {outcome.skipped.length > 0 &&
            ` Not prepared: ${outcome.skipped.map((x) => `${x.assetCode} (${x.reason})`).join('; ')}.`}
        </p>
      )}
    </div>
  );
}

const STAGE_LABELS = {
  checkout: 'At checkout',
  return: 'At return',
  inspection: 'At inspection',
  loss: 'Loss record',
};

/** Every allocated unit with its physical state and the actions its state allows. */
export default function UnitsPanel({ reservation, onChange }) {
  const [inspecting, setInspecting] = useState(null);
  const [assisting, setAssisting] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [notice, setNotice] = useState(null);
  const prep = useOperation(onChange);
  const r = reservation;
  const equipmentName = (a) => r.items[a.itemIndex]?.equipment.name ?? '';

  return (
    <Panel
      title="Units"
      description="Preparation, inspection, replacement and photo evidence for each physical unit."
      id="units-heading"
      actions={
        <p className="text-xs text-muted tabular-nums" aria-live="polite">
          {progressLabel(r)}
        </p>
      }
    >
      {r.allowedActions.prepare && r.allocations.length > 0 && (
        <PrepareAll reservation={r} busy={prep.busy} onChange={onChange} />
      )}
      <OperationError error={prep.error} />
      <InspectUnchanged reservation={r} onChange={onChange} />
      {notice && (
        <p
          role="status"
          className="mb-2 border-l-2 border-warning bg-warning-soft px-3 py-2 text-sm text-warning-ink"
        >
          {notice}
        </p>
      )}
      <ul className="divide-y divide-line text-sm">
        {r.allocations.map((a) => (
          <li key={a.unit.id} className="py-3" data-testid={`unit-${a.unit.assetCode}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <Link
                  to={`/vendor/units/${a.unit.id}`}
                  className="font-mono text-sm font-medium underline-offset-4 hover:underline"
                >
                  {a.unit.assetCode}
                </Link>{' '}
                <span className="text-ink-soft">{equipmentName(a)}</span>
                <div className="mt-1 flex flex-wrap gap-2 text-xs text-muted">
                  <StatusBadge tone={STATE_TONES[a.state]}>
                    {ALLOCATION_STATE_LABELS[a.state]}
                  </StatusBadge>
                  {a.checkedOutAt && <span>Out {formatDateTime(a.checkedOutAt)}</span>}
                  {a.returnedAt && <span>Back {formatDateTime(a.returnedAt)}</span>}
                  {a.lateFee && a.lateFee.amount > 0 && (
                    <span className="font-medium text-danger-ink">
                      Late {a.lateFee.overdueMinutes} min → {formatPKR(a.lateFee.amount)}
                    </span>
                  )}
                  {a.inspection && <span>Inspection: {a.inspection.result}</span>}
                  {a.loss && (
                    <span className="font-medium text-danger-ink">
                      {a.loss.kind.replace('_', ' ')} · {formatDateTime(a.loss.declaredAt)}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {r.allowedActions.prepare && ['allocated', 'prepared'].includes(a.state) && (
                  <button
                    type="button"
                    className={buttonClass('secondary', 'sm')}
                    disabled={prep.busy}
                    onClick={() =>
                      prep.run(() =>
                        operationsApi.prepareUnit(r.id, a.unit.id, { accessoriesVerified: [] }),
                      )
                    }
                  >
                    {a.state === 'prepared' ? 'Re-check' : 'Mark prepared'}
                  </button>
                )}
                {a.state === 'returned' && (
                  <button
                    type="button"
                    className={buttonClass('secondary', 'sm')}
                    onClick={() => setInspecting(inspecting === a.unit.id ? null : a.unit.id)}
                  >
                    Inspect
                  </button>
                )}
                {a.state === 'returned' && a.id && (
                  <button
                    type="button"
                    className={buttonClass('secondary', 'sm')}
                    aria-expanded={assisting === a.unit.id}
                    onClick={() => setAssisting(assisting === a.unit.id ? null : a.unit.id)}
                  >
                    AI inspection assist
                  </button>
                )}
                {r.allowedActions.reassign && (
                  <ReplaceUnit reservation={r} allocation={a} onDone={onChange} />
                )}
                {r.allowedActions.declareLoss && a.state === 'checked_out' && (
                  <DeclareLoss reservation={r} allocation={a} onDone={onChange} />
                )}
                {a.state === 'lost' && !a.loss?.recoveredAt && (
                  <RecoverLost reservation={r} allocation={a} onDone={onChange} />
                )}
                {a.id && EVIDENCE_STAGE[a.state] && (
                  <EvidenceUpload
                    reservation={r}
                    allocation={a}
                    stage={EVIDENCE_STAGE[a.state]}
                    onDone={onChange}
                  />
                )}
              </div>
            </div>
            {a.evidence.length > 0 && (
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
                {['checkout', 'return', 'inspection', 'loss']
                  .filter((stage) => a.evidence.some((e) => e.stage === stage))
                  .map((stage) => (
                    <figure key={stage} className="min-w-0">
                      <figcaption className="type-caption text-muted">
                        {STAGE_LABELS[stage]}
                      </figcaption>
                      <div className="mt-1 flex flex-wrap gap-2">
                        {a.evidence
                          .filter((e) => e.stage === stage)
                          .map((e) => (
                            <a key={e.key} href={assetUrl(e.url)} target="_blank" rel="noreferrer">
                              <img
                                src={assetUrl(e.url)}
                                alt={`${e.stage} photo of ${a.unit.assetCode}`}
                                loading="lazy"
                                className="size-20 rounded-md border border-line object-cover"
                              />
                            </a>
                          ))}
                      </div>
                    </figure>
                  ))}
              </div>
            )}
            {assisting === a.unit.id && a.state === 'returned' && (
              <InspectionAiPanel
                reservation={r}
                allocation={a}
                onUseDraft={(draft) => {
                  setDrafts((d) => ({ ...d, [a.unit.id]: draft }));
                  setInspecting(a.unit.id);
                }}
              />
            )}
            {inspecting === a.unit.id && a.state === 'returned' && (
              <InspectionForm
                key={JSON.stringify(drafts[a.unit.id] ?? null)}
                draft={drafts[a.unit.id]}
                reservation={r}
                allocation={a}
                onDone={(doc, affected) => {
                  setInspecting(null);
                  setNotice(
                    affected.length > 0
                      ? `${a.unit.assetCode} is on maintenance hold. Flagged reservations: ${affected.map((x) => x.reference).join(', ')}`
                      : null,
                  );
                  onChange(doc);
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
