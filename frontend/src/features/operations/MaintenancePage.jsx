import {
  Box,
  CalendarRange,
  CircleCheck,
  CircleDot,
  ClipboardCheck,
  Coins,
  Flag,
  Gauge,
  HeartPulse,
  Hammer,
  Receipt,
  SearchX,
  Tag,
  TriangleAlert,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import { useUrlSearchParams } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import CheckboxField from '../../components/form/CheckboxField.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card from '../../components/ui/Card.jsx';
import DataTable from '../../components/ui/DataTable.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import FilterTabs from '../../components/ui/FilterTabs.jsx';
import InlineSelect from '../../components/ui/InlineSelect.jsx';
import KpiCard from '../../components/ui/KpiCard.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import Pagination from '../../components/ui/Pagination.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { TabPanel, Tabs } from '../../components/ui/Tabs.jsx';
import WorkspaceHeader from '../../components/ui/WorkspaceHeader.jsx';
import {
  CONDITION_LABELS,
  formatPKR,
  MAINTENANCE_STATUS_LABELS,
  parseRupees,
} from '../../lib/format.js';
import { formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { KeyValueList } from '../inventory/ui.jsx';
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
const STATUS_TABS = [
  { value: 'active', label: 'Needs work' },
  { value: 'open', label: 'Not started' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'completed', label: 'Completed' },
  { value: 'all', label: 'All' },
];
const EMPTY_TEXT = {
  active: 'No unit is waiting for repair. Report a fault when a unit needs work.',
  open: 'Every reported fault has been picked up.',
  in_progress: 'No repair work is under way.',
  completed: 'Completed repairs appear here once a unit is verified.',
  all: 'Maintenance records appear here once a fault is reported.',
};
const SOURCE_LABELS = { inspection: 'Failed inspection', manual: 'Reported by staff' };
const OUTCOME_LABELS = {
  restore: 'Returned to service',
  keep_out_of_service: 'Kept out of service',
};
const sourceLabel = (s) => SOURCE_LABELS[s?.type] ?? String(s?.type ?? '—').replaceAll('_', ' ');

/** Whole days a record has been open (or was open, once completed). */
function daysOpen(record) {
  const end = record.completedAt ? new Date(record.completedAt) : new Date();
  const days = Math.floor((end - new Date(record.openedAt)) / 86_400_000);
  return Number.isFinite(days) && days >= 0 ? days : null;
}
const daysText = (d) => (d === 0 ? 'Opened today' : `${d} day${d === 1 ? '' : 's'} open`);

// ---- record drawer ----------------------------------------------------------------------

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
      className="space-y-3 rounded-lg bg-sunken/60 p-3 sm:p-4"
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
      <div>
        <h3 className="text-sm font-semibold text-ink">Complete and verify</h3>
        <p className="mt-0.5 text-[0.8125rem] text-muted">
          Record the condition you checked and whether the unit can be rented again.
        </p>
      </div>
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
      <Notice tone="warning" icon={TriangleAlert}>
        Completing maintenance does not resolve flagged reservations — check each one. A retired
        unit is never returned to service from here.
      </Notice>
      <OperationError error={op.error} />
      <Button type="submit" loading={op.busy}>
        Complete maintenance
      </Button>
    </form>
  );
}

/** Reported → work started → completed, from the recorded timestamps only. */
function Progress({ record }) {
  const steps = [
    { key: 'opened', label: 'Reported', at: record.openedAt },
    { key: 'started', label: 'Work started', at: record.startedAt },
    { key: 'completed', label: 'Completed', at: record.completedAt },
  ];
  return (
    <ol aria-label="Repair progress" className="grid grid-cols-3 gap-2">
      {steps.map((s) => {
        const done = Boolean(s.at);
        return (
          <li key={s.key} className="min-w-0">
            <span
              aria-hidden="true"
              className={`block h-1 rounded-full ${done ? 'bg-primary' : 'bg-line'}`}
            />
            <p className={`mt-2 text-xs font-medium ${done ? 'text-ink' : 'text-muted'}`}>
              {s.label}
              <span className="sr-only">{done ? ' (done)' : ' (not yet)'}</span>
            </p>
            <p className="truncate text-xs text-muted tabular-nums">
              {done ? formatDateTime(s.at) : '—'}
            </p>
          </li>
        );
      })}
    </ol>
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
  const facts = [
    { label: 'Equipment', icon: Box, value: record.equipment.name ?? '—' },
    {
      label: 'Unit',
      icon: Tag,
      value: (
        <Link
          to={`/vendor/units/${record.unit.id}`}
          className="font-mono underline underline-offset-4"
        >
          {record.unit.assetCode}
        </Link>
      ),
    },
    {
      label: 'Unit condition',
      icon: Gauge,
      value: CONDITION_LABELS[record.unit.conditionGrade] ?? '—',
    },
    { label: 'Source', icon: Flag, value: sourceLabel(record.source) },
    {
      label: 'Reservation',
      icon: CalendarRange,
      value: record.source.reservation ? (
        <Link
          to={`/vendor/reservations/${record.source.reservation}`}
          className="underline underline-offset-4"
        >
          Open reservation
        </Link>
      ) : (
        'None'
      ),
    },
    { label: 'Estimated cost', icon: Coins, value: formatPKR(record.estimatedCost) },
    { label: 'Actual cost', icon: Receipt, value: formatPKR(record.actualCost) },
    { label: 'Outcome', icon: CircleCheck, value: OUTCOME_LABELS[record.outcome] ?? '—' },
  ];
  const days = daysOpen(record);

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={TONES[record.status]}>
            {MAINTENANCE_STATUS_LABELS[record.status]}
          </StatusBadge>
          {days !== null && record.status !== 'completed' && (
            <span className="text-xs text-muted tabular-nums">{daysText(days)}</span>
          )}
        </div>
        <p className="text-base leading-6 font-medium break-words text-ink">{record.fault}</p>
        <Progress record={record} />
      </div>

      <KeyValueList items={facts} className="border-y border-line" />

      {record.verification && (
        <Notice tone="success" icon={CircleCheck} title="Verified">
          {formatDateTime(record.verification.verifiedAt)} as{' '}
          {CONDITION_LABELS[record.verification.conditionGrade] ??
            record.verification.conditionGrade}
          {record.verification.notes ? ` — ${record.verification.notes}` : ''}
        </Notice>
      )}

      <section aria-labelledby="work-notes">
        <h3 id="work-notes" className="text-sm font-semibold text-ink">
          Work notes
        </h3>
        {record.notes.length === 0 ? (
          <p className="mt-1 text-sm text-muted">
            No notes yet. Notes keep a record of what was checked, ordered or repaired.
          </p>
        ) : (
          <ol className="mt-3 space-y-3 border-l border-line pl-4">
            {record.notes.map((n, i) => (
              <li key={i} className="relative text-sm">
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 -left-[1.3125rem] size-2 rounded-full bg-line-strong"
                />
                <p className="break-words text-ink">{n.text}</p>
                <p className="text-xs text-muted tabular-nums">{formatDateTime(n.at)}</p>
              </li>
            ))}
          </ol>
        )}
      </section>

      {record.status !== 'completed' && (
        <section aria-labelledby="record-actions" className="space-y-4 border-t border-line pt-5">
          <div>
            <h3 id="record-actions" className="text-sm font-semibold text-ink">
              Next step
            </h3>
            <p className="mt-0.5 text-[0.8125rem] text-muted">
              {record.status === 'open'
                ? 'Start work when the repair begins, or complete it once the unit is checked.'
                : 'Complete the record once the unit has been checked.'}
            </p>
          </div>
          <OperationError error={op.error} />
          <div className="flex flex-wrap gap-2">
            {record.status === 'open' && (
              <Button
                icon={Hammer}
                disabled={op.busy}
                onClick={() => done(() => operationsApi.startMaintenance(record.id))}
              >
                Start work
              </Button>
            )}
            <Button
              variant="secondary"
              icon={ClipboardCheck}
              aria-expanded={completing}
              onClick={() => setCompleting((v) => !v)}
            >
              Complete…
            </Button>
          </div>
          {completing && <CompleteForm record={record} onDone={onChange} />}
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
        </section>
      )}
    </div>
  );
}

// ---- fault report -------------------------------------------------------------------------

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
      <TextAreaField
        label="Fault"
        rows={3}
        hint="What is wrong, as specifically as you can."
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
      <div className="rounded-lg bg-sunken/60 p-3">
        <CheckboxField
          label="Fault hold: take the unit out of service even if it is booked"
          description="Affected bookings are flagged for replacement, never cancelled automatically. A unit with a customer cannot be put on hold until it is returned."
          checked={form.faultHold}
          onChange={(e) => setForm((f) => ({ ...f, faultHold: e.target.checked }))}
        />
      </div>
      <OperationError error={op.error} />
      <div className="flex justify-end border-t border-line pt-4">
        <Button type="submit" variant="accent" icon={Wrench} loading={op.busy}>
          Open maintenance
        </Button>
      </div>
    </form>
  );
}

// ---- records list -------------------------------------------------------------------------

/** Whole-scope counts per status (list totals, never the visible page) plus health reviews. */
function useStatusTotal(status, refreshKey) {
  return useResource(
    (signal) => operationsApi.maintenance({ status, limit: 1 }, { signal }),
    `maintenance-total:${status}:${refreshKey}`,
  );
}

function KpiRow({ refreshKey }) {
  const open = useStatusTotal('open', refreshKey);
  const working = useStatusTotal('in_progress', refreshKey);
  const completed = useStatusTotal('completed', refreshKey);
  const dashboard = useResource((signal) => operationsApi.dashboard({ signal }), 'dashboard');
  const total = (r) => (r.status === 'error' ? '—' : (r.data?.pagination?.total ?? '—'));
  const loading = (r) => !r.data && r.status !== 'error';
  const reviews = dashboard.data?.counts?.highPriorityMaintenanceReviews;

  return (
    <div className="grid grid-cols-2 gap-2.5 sm:gap-4 xl:grid-cols-4">
      <KpiCard
        icon={CircleDot}
        iconTone={open.data?.pagination?.total > 0 ? 'warning' : 'neutral'}
        label="Not started"
        value={total(open)}
        loading={loading(open)}
        to="/vendor/maintenance?status=open"
        testId="kpi-open"
      >
        {open.status === 'error'
          ? 'Unavailable right now'
          : open.data?.pagination?.total > 0
            ? 'Reported faults waiting for work'
            : 'Every fault has been picked up'}
      </KpiCard>
      <KpiCard
        icon={Hammer}
        iconTone="lime"
        label="In progress"
        value={total(working)}
        loading={loading(working)}
        to="/vendor/maintenance?status=in_progress"
        testId="kpi-in-progress"
      >
        {working.status === 'error' ? 'Unavailable right now' : 'Units being repaired now'}
      </KpiCard>
      <KpiCard
        icon={CircleCheck}
        label="Completed"
        value={total(completed)}
        loading={loading(completed)}
        to="/vendor/maintenance?status=completed"
        testId="kpi-completed"
      >
        {completed.status === 'error' ? 'Unavailable right now' : 'Verified repairs, all time'}
      </KpiCard>
      <KpiCard
        icon={HeartPulse}
        iconTone={reviews > 0 ? 'danger' : 'neutral'}
        label="High-priority reviews"
        value={dashboard.status === 'error' ? '—' : (reviews ?? '—')}
        loading={!dashboard.data && dashboard.status !== 'error'}
        to="/vendor/maintenance?tab=health&classification=high_priority_review"
        testId="kpi-reviews"
      >
        {dashboard.status === 'error'
          ? 'Unavailable right now'
          : reviews > 0
            ? 'Units whose history suggests a check'
            : 'No unit history needs an urgent check'}
      </KpiCard>
    </div>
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
  const setStatus = (value) => setParams(value === 'active' ? {} : { status: value });

  const columns = [
    {
      key: 'unit',
      header: 'Unit',
      render: (r) => (
        <div className="min-w-0">
          <Link
            to={`/vendor/units/${r.unit.id}`}
            className="font-mono text-[0.8125rem] font-semibold text-ink underline-offset-4 hover:underline"
          >
            {r.unit.assetCode}
          </Link>
          <p className="text-xs text-muted">{r.equipment.name}</p>
        </div>
      ),
    },
    {
      key: 'fault',
      header: 'Fault',
      width: '30%',
      render: (r) => <p className="line-clamp-2 break-words text-ink">{r.fault}</p>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (r) => {
        const days = daysOpen(r);
        return (
          <>
            <StatusBadge tone={TONES[r.status]}>{MAINTENANCE_STATUS_LABELS[r.status]}</StatusBadge>
            {r.status !== 'completed' && days !== null && (
              <p
                className={`mt-1 text-xs tabular-nums ${days >= 7 ? 'font-medium text-warning-ink' : 'text-muted'}`}
              >
                {daysText(days)}
              </p>
            )}
          </>
        );
      },
    },
    {
      key: 'source',
      header: 'Source',
      render: (r) => (
        <div className="text-xs">
          <p className="text-ink-soft">{sourceLabel(r.source)}</p>
          {r.source.reservation && (
            <Link
              to={`/vendor/reservations/${r.source.reservation}`}
              className="text-ink underline underline-offset-4"
            >
              Reservation
            </Link>
          )}
        </div>
      ),
    },
    {
      key: 'opened',
      header: 'Opened (PKT)',
      render: (r) => (
        <span className="text-xs whitespace-nowrap text-ink-soft tabular-nums">
          {formatDateTime(r.openedAt)}
        </span>
      ),
    },
    {
      key: 'cost',
      header: 'Cost',
      numeric: true,
      render: (r) =>
        r.actualCost !== null ? (
          <span className="font-medium text-ink">{formatPKR(r.actualCost)}</span>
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
    <Card aria-labelledby="maintenance-results" className="overflow-hidden">
      <h2 id="maintenance-results" className="sr-only">
        Maintenance records
      </h2>
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2 border-b border-line px-4">
        <FilterTabs
          label="Quick status filter"
          items={STATUS_TABS}
          value={status}
          onChange={setStatus}
          className="min-w-0 max-sm:hidden"
        />
        <div className="flex w-full items-center gap-3 py-2 sm:w-auto">
          <p
            className="hidden text-[0.8125rem] text-muted tabular-nums md:block"
            aria-live="polite"
          >
            {list.data &&
              `${list.data.pagination.total} record${list.data.pagination.total === 1 ? '' : 's'}`}
          </p>
          <InlineSelect
            label="Status"
            prefix="Status"
            value={status}
            onChange={setStatus}
            options={STATUS_FILTERS}
            className="w-full sm:w-64"
          />
        </div>
      </div>
      {list.status === 'error' ? (
        <div className="p-4">
          <LoadError error={list.error} onRetry={list.reload} what="maintenance records" />
        </div>
      ) : !list.data ? (
        <div aria-busy="true" className="space-y-2 p-4">
          <p role="status" className="sr-only">
            Loading maintenance…
          </p>
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} className="h-12 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="p-4">
          <EmptyState compact icon={SearchX} title="No maintenance records here">
            {EMPTY_TEXT[status] ?? EMPTY_TEXT.all}
          </EmptyState>
        </div>
      ) : (
        <div
          className={`transition-opacity ${list.status === 'loading' ? 'opacity-60' : ''}`}
          aria-busy={list.status === 'loading'}
        >
          <DataTable
            caption="Maintenance records"
            columns={columns}
            rows={items}
            minWidth="56rem"
            stackBelow="lg"
            density="comfortable"
            variant="card"
          />
        </div>
      )}
      {list.data && items.length > 0 && (
        <div className="border-t border-line px-4">
          <Pagination
            pagination={list.data.pagination}
            label="records"
            onPageChange={(p) => setParams({ status, page: String(p) })}
          />
        </div>
      )}
      <Dialog
        open={Boolean(openRecord)}
        onClose={() => setOpenId(null)}
        placement="right"
        title={openRecord ? `Maintenance · ${openRecord.unit.assetCode}` : 'Maintenance'}
        description={openRecord ? openRecord.equipment.name : undefined}
      >
        {openRecord && <RecordDetail record={openRecord} onChange={update} />}
      </Dialog>
    </Card>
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
    <div className="space-y-5 pt-6 pb-10 sm:pt-7">
      <WorkspaceHeader
        title="Maintenance"
        description="Track repairs on physical units from fault report to verified return to service, and review which units their history says need a check."
        actions={
          <Button
            variant="accent"
            icon={Wrench}
            aria-haspopup="dialog"
            onClick={() => setReporting(true)}
            className="min-h-9 flex-1 sm:flex-none"
          >
            Report a fault
          </Button>
        }
      />
      {opened && (
        <Notice
          role="status"
          tone="warning"
          icon={TriangleAlert}
          title={`Maintenance opened for ${opened.maintenance?.unit?.assetCode ?? 'the unit'}.`}
        >
          {opened.affectedReservations?.length > 0 && (
            <p className="mt-0.5">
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
            </p>
          )}
        </Notice>
      )}

      <KpiRow refreshKey={refreshKey} />

      <div>
        <Tabs
          idBase="maintenance"
          label="Maintenance views"
          value={tab}
          onChange={(id) => setParams(id === 'health' ? { tab: 'health' } : {})}
          items={[
            { id: 'records', label: 'Repair records' },
            { id: 'health', label: 'Equipment health' },
          ]}
        />
        <TabPanel idBase="maintenance" id={tab} className="pt-5">
          {tab === 'health' ? <MaintenanceHealth /> : <Records refreshKey={refreshKey} />}
        </TabPanel>
      </div>
      <Dialog
        open={reporting}
        onClose={() => setReporting(false)}
        title="Report a fault"
        description="Opens a maintenance record for one physical unit. Its reservations are flagged, never changed automatically."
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
