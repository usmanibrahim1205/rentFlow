import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import CheckboxField from '../../components/form/CheckboxField.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { TabPanel, Tabs } from '../../components/ui/Tabs.jsx';
import {
  CONDITION_LABELS,
  formatPKR,
  MAINTENANCE_STATUS_LABELS,
  parseRupees,
} from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import MaintenanceHealth from '../vendor-ai/MaintenanceHealth.jsx';
import { operationsApi } from './operations.api.js';
import { CONDITION_OPTIONS, useOperation } from './operations.utils.js';
import { OperationError } from './shared.jsx';

const TONES = { open: 'warning', in_progress: 'info', completed: 'neutral' };
const STATUS_FILTERS = [
  { value: 'active', label: 'Open and in progress' },
  { value: 'open', label: 'Open' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'all', label: 'All records' },
];
const SOURCE_LABELS = { inspection: 'Failed inspection', manual: 'Reported by staff' };
const OUTCOME_LABELS = {
  restore: 'Returned to service',
  keep_out_of_service: 'Kept out of service',
};
const sourceLabel = (s) => SOURCE_LABELS[s?.type] ?? String(s?.type ?? '—').replaceAll('_', ' ');

function CompleteForm({ record, onDone }) {
  const [form, setForm] = useState({
    conditionVerified: false,
    conditionGrade: 'good',
    notes: '',
    outcome: 'restore',
    actualCost: '',
  });
  const op = useOperation();
  const set = (field) => (e) => setForm((f) => ({ ...f, [field]: e.target.value }));
  return (
    <form
      aria-label={`Complete maintenance of ${record.unit.assetCode}`}
      className="space-y-3 border border-line bg-canvas p-3"
      onSubmit={async (event) => {
        event.preventDefault();
        const result = await op.run(() =>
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
        if (result?.maintenance) onDone(result.maintenance);
      }}
    >
      <h3 className="type-label text-ink">Complete and verify</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <SelectField
          label="Verified condition"
          value={form.conditionGrade}
          onChange={set('conditionGrade')}
          options={CONDITION_OPTIONS}
        />
        <SelectField
          label="Outcome"
          value={form.outcome}
          onChange={set('outcome')}
          options={[
            { value: 'restore', label: 'Return to service' },
            { value: 'keep_out_of_service', label: 'Keep out of service' },
          ]}
        />
      </div>
      <TextField
        label="Actual cost (Rs)"
        inputMode="numeric"
        optional
        value={form.actualCost}
        onChange={set('actualCost')}
      />
      <TextField label="Verification notes" value={form.notes} onChange={set('notes')} />
      <CheckboxField
        label="I checked the unit and its condition is as recorded"
        checked={form.conditionVerified}
        onChange={(e) => setForm((f) => ({ ...f, conditionVerified: e.target.checked }))}
      />
      <p className="type-caption text-ink-soft">
        Completing maintenance does not resolve flagged reservations — check each one. A retired
        unit is never returned to service from here.
      </p>
      <OperationError error={op.error} />
      <Button type="submit" loading={op.busy}>
        Complete maintenance
      </Button>
    </form>
  );
}

/** Record detail and its permitted actions (start, notes, complete), in a side panel. */
function RecordDetail({ record, onChange }) {
  const [note, setNote] = useState('');
  const [completing, setCompleting] = useState(false);
  const op = useOperation();
  const done = async (call) => {
    const result = await op.run(call);
    if (result?.maintenance) onChange(result.maintenance);
    return result;
  };
  const rows = [
    ['Equipment', record.equipment.name ?? '—'],
    [
      'Unit',
      <Link
        key="u"
        to={`/vendor/units/${record.unit.id}`}
        className="font-mono underline underline-offset-4"
      >
        {record.unit.assetCode}
      </Link>,
    ],
    ['Unit condition', CONDITION_LABELS[record.unit.conditionGrade] ?? '—'],
    ['Source', sourceLabel(record.source)],
    [
      'Reservation',
      record.source.reservation ? (
        <Link
          key="r"
          to={`/vendor/reservations/${record.source.reservation}`}
          className="underline underline-offset-4"
        >
          Open reservation
        </Link>
      ) : (
        'None'
      ),
    ],
    ['Opened', formatDateTime(record.openedAt)],
    ['Work started', formatDateTime(record.startedAt)],
    ['Completed', formatDateTime(record.completedAt)],
    ['Estimated cost', formatPKR(record.estimatedCost)],
    ['Actual cost', formatPKR(record.actualCost)],
    ['Outcome', OUTCOME_LABELS[record.outcome] ?? '—'],
  ];
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <StatusBadge tone={TONES[record.status]}>
          {MAINTENANCE_STATUS_LABELS[record.status]}
        </StatusBadge>
        <p className="text-base text-ink">{record.fault}</p>
      </div>
      <dl className="divide-y divide-line border-y border-line">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-4 py-1.5">
            <dt className="text-ink-soft">{k}</dt>
            <dd className="text-right tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {record.verification && (
        <p className="text-ink-soft">
          Verified {formatDateTime(record.verification.verifiedAt)} as{' '}
          {CONDITION_LABELS[record.verification.conditionGrade] ??
            record.verification.conditionGrade}
          {record.verification.notes ? ` — ${record.verification.notes}` : ''}
        </p>
      )}
      <section aria-labelledby="work-notes">
        <h3 id="work-notes" className="type-label text-ink">
          Work notes
        </h3>
        {record.notes.length === 0 ? (
          <p className="mt-1 text-muted">No notes yet.</p>
        ) : (
          <ol className="mt-2 space-y-2 border-l border-line pl-3">
            {record.notes.map((n, i) => (
              <li key={i}>
                <p>{n.text}</p>
                <p className="type-caption text-muted">{formatDateTime(n.at)}</p>
              </li>
            ))}
          </ol>
        )}
      </section>
      {record.status !== 'completed' && (
        <div className="space-y-4 border-t border-line pt-4">
          <OperationError error={op.error} />
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              done(() => operationsApi.addMaintenanceNote(record.id, { text: note.trim() })).then(
                (r) => r && setNote(''),
              );
            }}
          >
            <TextField
              label="Work note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="min-w-0 flex-1"
            />
            <Button type="submit" variant="secondary" disabled={!note.trim() || op.busy}>
              Add note
            </Button>
          </form>
          <div className="flex flex-wrap gap-2">
            {record.status === 'open' && (
              <Button
                variant="secondary"
                disabled={op.busy}
                onClick={() => done(() => operationsApi.startMaintenance(record.id))}
              >
                Start work
              </Button>
            )}
            <Button
              variant="secondary"
              aria-expanded={completing}
              onClick={() => setCompleting((v) => !v)}
            >
              Complete…
            </Button>
          </div>
          {completing && <CompleteForm record={record} onDone={onChange} />}
        </div>
      )}
    </div>
  );
}

function OpenMaintenanceForm({ initialUnit, onDone }) {
  const [form, setForm] = useState({
    unit: initialUnit,
    fault: '',
    faultHold: false,
    estimatedCost: '',
  });
  const op = useOperation();
  return (
    <form
      aria-label="Report a fault"
      className="space-y-4"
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
        if (result) onDone(result);
      }}
    >
      <TextField
        label="Unit id"
        hint="Open a unit page and use “Report fault”, or paste its id."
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
        optional
        value={form.estimatedCost}
        onChange={(e) => setForm((f) => ({ ...f, estimatedCost: e.target.value }))}
      />
      <CheckboxField
        label="Fault hold: take the unit out of service even if it is booked"
        description="Affected bookings are flagged for replacement, never cancelled automatically. A unit with a customer cannot be put on hold until it is returned."
        checked={form.faultHold}
        onChange={(e) => setForm((f) => ({ ...f, faultHold: e.target.checked }))}
      />
      <OperationError error={op.error} />
      <Button type="submit" loading={op.busy}>
        Open maintenance
      </Button>
    </form>
  );
}

function Records({ refreshKey }) {
  const [params, setParams] = useUrlSearchParams();
  const status = params.get('status') ?? 'active';
  const page = params.get('page') ?? '1';
  const list = useResource(
    (signal) => operationsApi.maintenance({ status, page }, { signal }),
    `maintenance:${status}:${page}:${refreshKey}`,
  );
  const [overrides, setOverrides] = useState({});
  const [openId, setOpenId] = useState(null);
  const items = (list.data?.items ?? []).map((item) => overrides[item.id] ?? item);
  const openRecord = items.find((r) => r.id === openId);
  const update = (updated) => setOverrides((o) => ({ ...o, [updated.id]: updated }));

  const columns = [
    {
      key: 'unit',
      header: 'Unit',
      render: (r) => (
        <div className="min-w-0">
          <Link
            to={`/vendor/units/${r.unit.id}`}
            className="font-mono font-medium underline-offset-4 hover:underline"
          >
            {r.unit.assetCode}
          </Link>
          <p className="text-ink-soft">{r.equipment.name}</p>
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => (
        <StatusBadge tone={TONES[r.status]}>{MAINTENANCE_STATUS_LABELS[r.status]}</StatusBadge>
      ),
    },
    {
      key: 'fault',
      header: 'Fault',
      width: '30%',
      render: (r) => <p className="line-clamp-2 break-words">{r.fault}</p>,
    },
    {
      key: 'source',
      header: 'Source',
      render: (r) => (
        <div>
          <p>{sourceLabel(r.source)}</p>
          {r.source.reservation && (
            <Link
              to={`/vendor/reservations/${r.source.reservation}`}
              className="type-caption underline underline-offset-4"
            >
              Reservation
            </Link>
          )}
        </div>
      ),
    },
    { key: 'opened', header: 'Opened', render: (r) => formatDateTime(r.openedAt) },
    {
      key: 'cost',
      header: 'Cost',
      numeric: true,
      render: (r) =>
        r.actualCost !== null ? (
          formatPKR(r.actualCost)
        ) : r.estimatedCost !== null ? (
          <span className="text-ink-soft">est. {formatPKR(r.estimatedCost)}</span>
        ) : (
          '—'
        ),
    },
    {
      key: 'actions',
      header: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (r) => (
        <Button
          size="sm"
          variant="secondary"
          aria-haspopup="dialog"
          aria-label={`Manage ${r.unit.assetCode}`}
          onClick={() => setOpenId(r.id)}
        >
          {r.status === 'completed' ? 'View' : 'Manage'}
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <SelectField
          label="Status"
          className="w-full sm:w-56"
          value={status}
          onChange={(e) => setParams({ status: e.target.value })}
          options={STATUS_FILTERS}
        />
      </div>
      {list.status === 'error' ? (
        <LoadError error={list.error} onRetry={list.reload} what="maintenance records" />
      ) : !list.data ? (
        <LoadingState label="Loading maintenance" />
      ) : (
        <DataTable
          caption="Maintenance records"
          columns={columns}
          rows={items}
          minWidth="52rem"
          empty="No maintenance records match this filter."
        />
      )}
      {list.data && (
        <Pagination
          pagination={list.data.pagination}
          label="records"
          onPageChange={(p) => setParams({ status, page: String(p) })}
        />
      )}
      <Dialog
        open={Boolean(openRecord)}
        onClose={() => setOpenId(null)}
        placement="right"
        title={openRecord ? `Maintenance · ${openRecord.unit.assetCode}` : 'Maintenance'}
      >
        {openRecord && <RecordDetail record={openRecord} onChange={update} />}
      </Dialog>
    </div>
  );
}

/** `/vendor/maintenance` — maintenance records, fault reports and equipment health. */
export default function MaintenancePage() {
  const [params, setParams] = useUrlSearchParams();
  const tab = params.get('tab') === 'health' ? 'health' : 'records';
  const unitParam = params.get('unit') ?? '';
  const [reporting, setReporting] = useState(Boolean(unitParam));
  const [opened, setOpened] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);

  return (
    <div className="pb-12">
      <PageHeader
        title="Maintenance"
        meta={<span>Units out of service, their repair history and equipment health.</span>}
        actions={
          <Button aria-haspopup="dialog" onClick={() => setReporting(true)}>
            Report a fault
          </Button>
        }
      />
      {opened && (
        <div
          role="status"
          className="mb-4 border-l-2 border-warning bg-warning-soft px-3 py-2 text-sm text-warning-ink"
        >
          Maintenance opened for {opened.maintenance?.unit?.assetCode ?? 'the unit'}.
          {opened.affectedReservations?.length > 0 && (
            <>
              {' '}
              Flagged reservations (nothing was changed automatically — replace or reassign units
              from each reservation):{' '}
              {opened.affectedReservations.map((a) => (
                <Link
                  key={a.id}
                  to={`/vendor/reservations/${a.id}`}
                  className="mr-2 font-mono underline"
                >
                  {a.reference}
                </Link>
              ))}
            </>
          )}
        </div>
      )}
      <Tabs
        idBase="maintenance"
        label="Maintenance views"
        value={tab}
        onChange={(id) => setParams(id === 'health' ? { tab: 'health' } : {})}
        items={[
          { id: 'records', label: 'Records' },
          { id: 'health', label: 'Equipment health' },
        ]}
      />
      <TabPanel idBase="maintenance" id={tab} className="pt-5">
        {tab === 'health' ? <MaintenanceHealth /> : <Records refreshKey={refreshKey} />}
      </TabPanel>
      <Dialog
        open={reporting}
        onClose={() => setReporting(false)}
        title="Report a fault"
        description="Opens a maintenance record for one physical unit."
      >
        {reporting && (
          <OpenMaintenanceForm
            initialUnit={unitParam}
            onDone={(result) => {
              setReporting(false);
              setOpened(result);
              setRefreshKey((k) => k + 1);
            }}
          />
        )}
      </Dialog>
    </div>
  );
}
