import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextField from '../../components/form/TextField.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import { formatPKR, MAINTENANCE_STATUS_LABELS, parseRupees } from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { operationsApi } from './operations.api.js';
import { OperationError } from './shared.jsx';
import { CONDITION_OPTIONS, useOperation } from './operations.utils.js';
import MaintenanceHealth from '../vendor-ai/MaintenanceHealth.jsx';

const TONES = { open: 'warning', in_progress: 'warning', completed: 'neutral' };

function RecordActions({ record, onChange }) {
  const [note, setNote] = useState('');
  const [completing, setCompleting] = useState(false);
  const [form, setForm] = useState({
    conditionVerified: false,
    conditionGrade: 'good',
    notes: '',
    outcome: 'restore',
    actualCost: '',
  });
  const op = useOperation();
  const done = async (call) => {
    const result = await op.run(call);
    if (result?.maintenance) onChange(result.maintenance);
  };

  if (record.status === 'completed') return null;
  return (
    <div className="mt-3 space-y-3">
      <OperationError error={op.error} />
      <div className="flex flex-wrap gap-2">
        {record.status === 'open' && (
          <button
            type="button"
            className={buttonStyles.small}
            onClick={() => done(() => operationsApi.startMaintenance(record.id))}
          >
            Start work
          </button>
        )}
        <button
          type="button"
          className={buttonStyles.small}
          onClick={() => setCompleting((v) => !v)}
        >
          Complete…
        </button>
      </div>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          done(() => operationsApi.addMaintenanceNote(record.id, { text: note.trim() })).then(() =>
            setNote(''),
          );
        }}
      >
        <TextField
          label="Work note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          className="flex-1"
        />
        <button type="submit" className={buttonStyles.secondary} disabled={!note.trim()}>
          Add note
        </button>
      </form>
      {completing && (
        <form
          aria-label={`Complete maintenance of ${record.unit.assetCode}`}
          className="space-y-3 rounded-md border border-line p-3"
          onSubmit={(event) => {
            event.preventDefault();
            done(() =>
              operationsApi.completeMaintenance(record.id, {
                conditionVerified: form.conditionVerified,
                conditionGrade: form.conditionGrade,
                notes: form.notes.trim(),
                outcome: form.outcome,
                ...(parseRupees(form.actualCost) !== null && {
                  actualCost: parseRupees(form.actualCost),
                }),
              }),
            );
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <SelectField
              label="Verified condition"
              value={form.conditionGrade}
              onChange={(e) => setForm((f) => ({ ...f, conditionGrade: e.target.value }))}
              options={CONDITION_OPTIONS}
            />
            <SelectField
              label="Outcome"
              value={form.outcome}
              onChange={(e) => setForm((f) => ({ ...f, outcome: e.target.value }))}
              options={[
                { value: 'restore', label: 'Return to service' },
                { value: 'keep_out_of_service', label: 'Keep out of service' },
              ]}
            />
            <TextField
              label="Actual cost (Rs)"
              inputMode="numeric"
              value={form.actualCost}
              onChange={(e) => setForm((f) => ({ ...f, actualCost: e.target.value }))}
            />
          </div>
          <TextField
            label="Verification notes"
            value={form.notes}
            onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
          />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={form.conditionVerified}
              onChange={(e) => setForm((f) => ({ ...f, conditionVerified: e.target.checked }))}
            />
            I checked the unit and its condition is as recorded
          </label>
          <button type="submit" className={buttonStyles.primary} disabled={op.busy}>
            Complete maintenance
          </button>
        </form>
      )}
    </div>
  );
}

function OpenMaintenanceForm({ onDone }) {
  const [params] = useSearchParams();
  const [form, setForm] = useState({
    unit: params.get('unit') ?? '',
    fault: '',
    faultHold: false,
    estimatedCost: '',
  });
  const [affected, setAffected] = useState(null);
  const op = useOperation();
  return (
    <form
      aria-label="Report a fault"
      className="space-y-3 border-y border-line py-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = await op.run(() =>
          operationsApi.openMaintenance({
            unit: form.unit.trim(),
            fault: form.fault.trim(),
            faultHold: form.faultHold,
            ...(parseRupees(form.estimatedCost) !== null && {
              estimatedCost: parseRupees(form.estimatedCost),
            }),
          }),
        );
        if (result) {
          setAffected(result.affectedReservations);
          setForm({ unit: '', fault: '', faultHold: false, estimatedCost: '' });
          onDone();
        }
      }}
    >
      <h2 className="text-base font-semibold">Report a fault</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <TextField
          label="Unit id"
          hint="Open a unit page and use “Report fault”, or paste its id"
          value={form.unit}
          onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))}
        />
        <TextField
          label="Fault"
          value={form.fault}
          onChange={(e) => setForm((f) => ({ ...f, fault: e.target.value }))}
        />
        <TextField
          label="Estimated cost (Rs)"
          inputMode="numeric"
          value={form.estimatedCost}
          onChange={(e) => setForm((f) => ({ ...f, estimatedCost: e.target.value }))}
        />
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          checked={form.faultHold}
          onChange={(e) => setForm((f) => ({ ...f, faultHold: e.target.checked }))}
        />
        Fault hold: take the unit out of service even if it is booked (bookings are flagged for
        replacement, never cancelled automatically)
      </label>
      <OperationError error={op.error} />
      <button type="submit" className={buttonStyles.primary} disabled={op.busy}>
        Open maintenance
      </button>
      {affected && affected.length > 0 && (
        <p role="status" className="text-sm text-accent-strong">
          Flagged reservations:{' '}
          {affected.map((a) => (
            <Link
              key={a.id}
              to={`/vendor/reservations/${a.id}`}
              className="mr-2 font-mono underline"
            >
              {a.reference}
            </Link>
          ))}
        </p>
      )}
    </form>
  );
}

/** `/vendor/maintenance` — maintenance records, fault reports and completion. */
export default function MaintenancePage() {
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'active';
  const page = params.get('page') ?? '1';
  const list = useResource(
    (signal) => operationsApi.maintenance({ status, page }, { signal }),
    `maintenance:${status}:${page}`,
  );
  const [overrides, setOverrides] = useState({});
  const items = (list.data?.items ?? []).map((item) => overrides[item.id] ?? item);
  const tab = params.get('tab') === 'health' ? 'health' : 'records';
  const tabClass = (active) =>
    `-mb-px border-b-2 pb-2 text-sm ${active ? 'border-ink font-medium' : 'border-transparent text-muted hover:text-ink'}`;

  return (
    <div className="pb-12">
      <PageHeader
        title="Maintenance"
        meta={<span>Units out of service, their repair history and equipment health.</span>}
      />
      <div
        role="tablist"
        aria-label="Maintenance views"
        className="mb-4 flex gap-6 border-b border-line"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'records'}
          className={tabClass(tab === 'records')}
          onClick={() => setParams({})}
        >
          Records
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'health'}
          className={tabClass(tab === 'health')}
          onClick={() => setParams({ tab: 'health' })}
        >
          Equipment health
        </button>
      </div>
      {tab === 'health' ? (
        <MaintenanceHealth />
      ) : (
        <>
          <OpenMaintenanceForm onDone={list.reload} />
          <div className="py-4">
            <select
              aria-label="Maintenance status"
              className={filterSelectStyles}
              value={status}
              onChange={(e) => setParams({ status: e.target.value })}
            >
              <option value="active">Open + in progress</option>
              <option value="completed">Completed</option>
              <option value="all">All</option>
            </select>
          </div>
          {list.status === 'error' ? (
            <LoadError error={list.error} onRetry={list.reload} what="maintenance records" />
          ) : !list.data ? (
            <LoadingState label="Loading maintenance" />
          ) : items.length === 0 ? (
            <EmptyState title="No maintenance records" />
          ) : (
            <ul className="divide-y divide-line">
              {items.map((record) => (
                <li
                  key={record.id}
                  className="py-4 text-sm"
                  data-testid={`maintenance-${record.unit.assetCode}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <Link
                        to={`/vendor/units/${record.unit.id}`}
                        className="font-mono font-medium underline"
                      >
                        {record.unit.assetCode}
                      </Link>{' '}
                      <span className="text-ink-soft">{record.equipment.name}</span>
                    </div>
                    <StatusBadge tone={TONES[record.status]}>
                      {MAINTENANCE_STATUS_LABELS[record.status]}
                    </StatusBadge>
                  </div>
                  <p className="mt-1">{record.fault}</p>
                  <p className="text-xs text-muted">
                    Opened {formatDateTime(record.openedAt)} · source{' '}
                    {record.source.type.replace('_', ' ')}
                    {record.estimatedCost !== null &&
                      ` · estimate ${formatPKR(record.estimatedCost)}`}
                    {record.actualCost !== null && ` · cost ${formatPKR(record.actualCost)}`}
                    {record.outcome && ` · ${record.outcome.replaceAll('_', ' ')}`}
                  </p>
                  {record.notes.length > 0 && (
                    <ul className="mt-1 list-disc pl-5 text-xs text-ink-soft">
                      {record.notes.map((n, i) => (
                        <li key={i}>
                          {n.text} <span className="text-muted">({formatDateTime(n.at)})</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <RecordActions
                    record={record}
                    onChange={(updated) => setOverrides((o) => ({ ...o, [updated.id]: updated }))}
                  />
                </li>
              ))}
            </ul>
          )}
          {list.data && (
            <Pagination
              pagination={list.data.pagination}
              onPageChange={(p) => setParams({ status, page: String(p) })}
            />
          )}
        </>
      )}
    </div>
  );
}
