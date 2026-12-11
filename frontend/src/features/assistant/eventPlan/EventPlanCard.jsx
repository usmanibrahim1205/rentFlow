import {
  AlertTriangle,
  CalendarClock,
  Minus,
  PackageCheck,
  Plus,
  RefreshCw,
  Repeat,
  Users,
  Wallet,
} from 'lucide-react';
import { useState } from 'react';
import Link from '../../../components/ui/Link.jsx';
import Button from '../../../components/ui/Button.jsx';
import StatusBadge from '../../../components/ui/StatusBadge.jsx';
import FormMessage from '../../../components/form/FormMessage.jsx';
import { buttonClass, inputStyles } from '../../../components/ui/styles.js';
import { formatPKR } from '../../../lib/format.js';
import { localInputToIso, toLocalInput } from '../../../lib/time.js';
import AssistantAvatar from '../AssistantAvatar.jsx';
import { eventPlanApi } from '../assistant.api.js';
import {
  publishEventPlan,
  useEventPlanState,
  useProposalState,
} from '../chat/conversationLifecycle.js';
import { RentalProposalCard } from '../RentalCards.jsx';
import {
  BUDGET_BASIS,
  BUDGET_STATUS,
  MAX_PLAN_QUANTITY,
  PLAN_STATUS,
  VENUE_LABELS,
  budgetBody,
  datesBody,
  draftChanged,
  draftLeavesItems,
  draftRow,
  eventTypeLabel,
  initialDraft,
  normalizeEventPlan,
  planEditable,
  planMascotState,
  proposeBlocker,
  refreshBody,
  replaceBody,
  reviseBodyFromDraft,
  rowKey,
} from './eventPlanModel.js';

/**
 * An event plan from Ask RentFlow: an ESTIMATE priced by RentFlow's pricing
 * service (never model-written figures), with the customer's own controls.
 * Every change is re-priced by the server and returns a new plan that replaces
 * this one; "Prepare rental request" turns the current plan into the ordinary
 * rental proposal, which still needs the customer's explicit confirmation.
 * Nothing here reserves anything.
 */
export default function EventPlanCard({ plan: initial, compact = false }) {
  const first = normalizeEventPlan(initial);
  const live = useEventPlanState(first?.id);
  const plan = normalizeEventPlan(live?.plan) ?? first;
  const proposal = live?.proposal ?? plan?.proposal ?? null;
  const proposalLive = useProposalState(proposal?.id);
  const [draft, setDraft] = useState(() => initialDraft(plan));
  const [draftFor, setDraftFor] = useState(plan?.planVersion);
  const [mode, setMode] = useState('view'); // view | dates | budget
  const [busy, setBusy] = useState(null); // revise | propose | confirm (from the proposal card)
  const [action, setAction] = useState(null); // which control started the revise
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(live?.notice ?? null);

  if (!plan) return null;
  // A new plan version (from either chat) resets the unsaved edits.
  if (draftFor !== plan.planVersion) {
    setDraftFor(plan.planVersion);
    setDraft(initialDraft(plan));
  }

  const editable = planEditable(plan);
  const submitted =
    Boolean(proposalLive?.submission) ||
    (proposalLive?.proposal ?? proposal)?.status === 'submitted';
  const mascot = planMascotState({ plan, busy, error, submitted });

  const accept = (next, message) => {
    publishEventPlan(first.id, { plan: next, notice: message ?? null });
    setNotice(message ?? null);
  };

  async function request(kind, run, label = kind) {
    setBusy(kind);
    setAction(label);
    setError(null);
    setNotice(null);
    try {
      await run();
      setMode('view');
    } catch (err) {
      const next = err.details?.[0]?.plan;
      if (err.status === 409 && next?.id) {
        accept(
          next,
          err.code === 'PLAN_UNAVAILABLE'
            ? 'Availability changed since this estimate. Nothing was submitted — review the updated plan.'
            : 'Prices changed since this estimate. Review the updated plan before submitting.',
        );
      } else {
        setError(err);
        if (err.status === 409 || err.status === 404) {
          // Show the server's current state instead of stale controls.
          eventPlanApi
            .get(plan.id)
            .then((r) => publishEventPlan(first.id, { plan: r.plan }))
            .catch(() => {});
        }
      }
    } finally {
      setBusy(null);
      setAction(null);
    }
  }

  const revise = (
    body,
    message = 'Updated estimate — the plan below replaces the previous one.',
    label = 'revise',
  ) =>
    request(
      'revise',
      async () => {
        const result = await eventPlanApi.revise(plan.id, body);
        accept(result.plan, message);
      },
      label,
    );

  const propose = () =>
    request('propose', async () => {
      const result = await eventPlanApi.propose(plan.id, plan.planVersion);
      publishEventPlan(first.id, { plan: result.plan, proposal: result.proposal, notice: null });
    });

  const changed = draftChanged(plan, draft);
  const blocker = proposeBlocker(plan, draft);
  const status = PLAN_STATUS[plan.status] ?? PLAN_STATUS.current;

  return (
    <section
      aria-label="Event plan"
      data-plan-status={plan.status}
      className={`rf-card-in rounded-xl border bg-ivory text-sm ${
        editable ? 'border-forest/25 shadow-card' : 'border-linen'
      } ${compact ? 'p-3.5' : 'p-4 sm:p-5'}`}
    >
      <PlanHeader plan={plan} status={status} mascot={mascot} compact={compact} />

      <PlanItems
        plan={plan}
        draft={draft}
        editable={editable && !busy}
        onDraft={(row, patch) =>
          setDraft((d) => ({ ...d, [rowKey(row)]: { ...draftRow(d, row), ...patch } }))
        }
        onReplace={(row, alt) =>
          revise(replaceBody(plan, row, alt.equipment), `Replaced ${row.name} with ${alt.name}.`)
        }
      />

      {changed && editable && (
        <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-linen bg-porcelain p-2.5">
          <p className="min-w-0 flex-1 text-xs text-ink-soft">
            {draftLeavesItems(plan, draft)
              ? 'You have unsaved changes. The estimate is recalculated by RentFlow.'
              : 'A plan needs at least one item.'}
          </p>
          <Button
            size="sm"
            onClick={() => revise(reviseBodyFromDraft(plan, draft))}
            loading={busy === 'revise'}
            disabled={Boolean(busy) || !draftLeavesItems(plan, draft)}
          >
            Update estimate
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDraft(initialDraft(plan))}
            disabled={Boolean(busy)}
          >
            Undo changes
          </Button>
        </div>
      )}

      <PlanTotals plan={plan} />
      <PlanBudget budget={plan.budget} />
      <PlanNotes plan={plan} />

      {notice && (
        <p role="status" className="mt-3 text-xs font-semibold text-warning-ink">
          {notice}
        </p>
      )}
      {error && (
        <div className="mt-3">
          <FormMessage>{error.message}</FormMessage>
        </div>
      )}

      {editable && mode === 'dates' && (
        <PlanDates
          plan={plan}
          busy={busy === 'revise'}
          onSubmit={(period) => revise(datesBody(plan, period))}
          onCancel={() => setMode('view')}
        />
      )}
      {editable && mode === 'budget' && (
        <PlanBudgetForm
          budget={plan.budget}
          busy={busy === 'revise'}
          onSubmit={(budget) => revise(budgetBody(plan, budget))}
          onCancel={() => setMode('view')}
        />
      )}

      {editable && mode === 'view' && (
        <div className="mt-3.5 space-y-2">
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              icon={PackageCheck}
              onClick={propose}
              loading={busy === 'propose'}
              disabled={Boolean(busy) || Boolean(blocker)}
            >
              Prepare rental request
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={CalendarClock}
              onClick={() => setMode('dates')}
              disabled={Boolean(busy)}
            >
              Change dates
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={Wallet}
              onClick={() => setMode('budget')}
              disabled={Boolean(busy)}
            >
              {plan.budget ? 'Change budget' : 'Add budget'}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              icon={RefreshCw}
              onClick={() =>
                revise(refreshBody(plan), 'Prices and availability re-checked.', 'refresh')
              }
              loading={action === 'refresh'}
              disabled={Boolean(busy)}
            >
              Refresh
            </Button>
          </div>
          <p className="text-xs text-ink-soft">
            {blocker ??
              'Preparing a request reserves nothing: you review the final quotation and confirm it yourself.'}
          </p>
        </div>
      )}

      {plan.status === 'superseded' && plan.supersededBy && (
        <div className="mt-3">
          <Button
            size="sm"
            variant="secondary"
            loading={busy === 'load'}
            disabled={Boolean(busy)}
            onClick={() =>
              request(
                'load',
                async () => {
                  const result = await eventPlanApi.get(plan.supersededBy);
                  accept(result.plan, null);
                },
                'load',
              )
            }
          >
            Show the latest plan
          </Button>
        </div>
      )}

      {proposal && (
        <div className="mt-3.5">
          <RentalProposalCard
            proposal={proposal}
            nested
            onBusyChange={(kind) => setBusy(kind ? 'confirm' : null)}
          />
        </div>
      )}
    </section>
  );
}

function PlanHeader({ plan, status, mascot, compact }) {
  const s = plan.summary ?? {};
  return (
    <div className="flex items-start gap-3">
      <AssistantAvatar size={compact ? 'md' : 'lg'} state={mascot} className="shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="type-overline text-muted">{plan.label ?? 'Estimate — not a reservation'}</p>
          <StatusBadge tone={status.tone} wrap>
            {status.label}
          </StatusBadge>
        </div>
        <h3 className="mt-1 font-manrope text-base leading-snug font-bold break-words text-ink">
          {plan.title ?? `${eventTypeLabel(s.eventType)} equipment plan`}
        </h3>
        <ul className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-xs text-ink-soft">
          {plan.period && (
            <li className="inline-flex items-center gap-1">
              <CalendarClock aria-hidden="true" className="size-3.5 text-forest" />
              {plan.period.text} · {plan.period.duration}
            </li>
          )}
          <li className="inline-flex items-center gap-1">
            <Users aria-hidden="true" className="size-3.5 text-forest" />
            {s.guestCount ? `${s.guestCount} guests` : 'Guest count not given'}
          </li>
          <li>{VENUE_LABELS[s.venue] ?? VENUE_LABELS.unknown}</li>
        </ul>
      </div>
    </div>
  );
}

function Availability({ row }) {
  const a = row.availability;
  return a.available ? (
    <StatusBadge tone="positive" wrap>
      Available for these dates
    </StatusBadge>
  ) : (
    <StatusBadge tone="negative" wrap>
      Not available ({a.availableQuantity ?? 0} of {a.requestedQuantity ?? row.quantity} free)
    </StatusBadge>
  );
}

function PlanItems({ plan, draft, editable, onDraft, onReplace }) {
  return (
    <ul className="mt-3 divide-y divide-linen" aria-label="Planned equipment">
      {plan.items.map((row) => {
        const d = draftRow(draft, row);
        const max = row.kind === 'package' ? 10 : MAX_PLAN_QUANTITY;
        return (
          <li
            key={rowKey(row)}
            data-role={d.role}
            className={`py-3 ${d.removed ? 'opacity-50' : ''}`}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                {row.kind === 'equipment' ? (
                  <Link
                    to={`/equipment/${row.slug}`}
                    className="font-semibold break-words text-ink underline-offset-4 hover:underline"
                  >
                    {row.quantity} × {row.name}
                  </Link>
                ) : (
                  <span className="font-semibold break-words text-ink">
                    {row.quantity} × {row.name} <span className="text-muted">(package)</span>
                  </span>
                )}
                <p className="text-xs text-muted">
                  {row.billing} · {formatPKR(row.dailyRate)}/day · refundable deposit{' '}
                  {formatPKR(row.depositTotal)}
                </p>
                {row.purpose && <p className="mt-0.5 text-xs text-ink-soft">{row.purpose}</p>}
                {row.components.length > 0 && (
                  <p className="mt-0.5 text-xs text-ink-soft">
                    Includes {row.components.map((c) => `${c.quantity} × ${c.name}`).join(', ')}
                  </p>
                )}
              </div>
              <span className="shrink-0 font-semibold tabular-nums">
                {formatPKR(row.rentalCharge)}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2">
              <StatusBadge tone={d.role === 'essential' ? 'positive' : 'neutral'}>
                {d.role === 'essential' ? 'Essential' : 'Optional'}
              </StatusBadge>
              <Availability row={row} />
            </div>
            {editable && (
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    className="inline-flex size-8 items-center justify-center rounded-md border border-linen bg-white text-ink disabled:opacity-40"
                    aria-label={`Decrease quantity of ${row.name}`}
                    disabled={d.removed || d.quantity <= 1}
                    onClick={() => onDraft(row, { quantity: d.quantity - 1 })}
                  >
                    <Minus aria-hidden="true" className="size-3.5" />
                  </button>
                  <span
                    className="w-7 text-center font-semibold tabular-nums"
                    aria-label={`Quantity of ${row.name}`}
                  >
                    {d.quantity}
                  </span>
                  <button
                    type="button"
                    className="inline-flex size-8 items-center justify-center rounded-md border border-linen bg-white text-ink disabled:opacity-40"
                    aria-label={`Increase quantity of ${row.name}`}
                    disabled={d.removed || d.quantity >= max}
                    onClick={() => onDraft(row, { quantity: d.quantity + 1 })}
                  >
                    <Plus aria-hidden="true" className="size-3.5" />
                  </button>
                </span>
                <button
                  type="button"
                  className={buttonClass('ghost', 'sm')}
                  disabled={d.removed}
                  onClick={() =>
                    onDraft(row, { role: d.role === 'essential' ? 'optional' : 'essential' })
                  }
                >
                  Mark {d.role === 'essential' ? 'optional' : 'essential'}
                </button>
                <button
                  type="button"
                  className={buttonClass('ghost', 'sm')}
                  aria-label={`${d.removed ? 'Keep' : 'Remove'} ${row.name}`}
                  onClick={() => onDraft(row, { removed: !d.removed })}
                >
                  {d.removed ? 'Keep' : 'Remove'}
                </button>
              </div>
            )}
            {row.alternatives.length > 0 && (
              <div className="mt-2 rounded-lg border border-linen bg-porcelain p-2.5">
                <p className="text-xs font-semibold text-ink-soft">
                  Available alternatives for these dates
                </p>
                <ul className="mt-1.5 space-y-1.5" aria-label={`Alternatives to ${row.name}`}>
                  {row.alternatives.map((alt) => (
                    <li key={alt.equipment} className="flex flex-wrap items-center gap-2 text-xs">
                      <Link
                        to={`/equipment/${alt.equipment}`}
                        className="min-w-0 flex-1 font-semibold break-words text-ink underline-offset-4 hover:underline"
                      >
                        {alt.quantity} × {alt.name}
                      </Link>
                      <span className="text-ink-soft tabular-nums">
                        {formatPKR(alt.rentalCharge)} + {formatPKR(alt.depositTotal)} deposit
                      </span>
                      {editable && (
                        <button
                          type="button"
                          className={buttonClass('secondary', 'sm')}
                          aria-label={`Use ${alt.name} instead of ${row.name}`}
                          onClick={() => onReplace(row, alt)}
                        >
                          <Repeat aria-hidden="true" className="size-3.5" />
                          Use instead
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function Row({ label, value, strong = false }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={strong ? 'font-semibold text-ink' : 'text-ink-soft'}>{label}</dt>
      <dd className={`tabular-nums ${strong ? 'font-bold text-ink' : 'text-ink'}`}>
        {formatPKR(value)}
      </dd>
    </div>
  );
}

function PlanTotals({ plan }) {
  const t = plan.totals;
  const hasOptional = (t.optional?.totalPayable ?? 0) > 0;
  return (
    <div className="mt-3 rounded-lg border border-linen bg-porcelain p-3">
      <dl className="space-y-1" aria-label="Estimated charges">
        <Row label="Estimated rental" value={t.rentalSubtotal} />
        <Row label="Refundable deposits" value={t.depositTotal} />
        <Row label="Total upfront" value={t.totalPayable} strong />
      </dl>
      {hasOptional && t.essential && (
        <p className="mt-2 text-xs text-ink-soft">
          Essentials only: {formatPKR(t.essential.rentalSubtotal)} rental +{' '}
          {formatPKR(t.essential.depositTotal)} deposits ={' '}
          <span className="font-semibold">{formatPKR(t.essential.totalPayable)}</span> upfront.
        </p>
      )}
      <p className="mt-2 text-xs text-muted">
        Estimate from RentFlow’s pricing service. No taxes, discounts or booking fees apply;
        deposits are refunded after return and inspection.
      </p>
    </div>
  );
}

function PlanBudget({ budget }) {
  if (!budget) return null;
  const status = BUDGET_STATUS[budget.status] ?? BUDGET_STATUS.insufficient_information;
  return (
    <div className="mt-3 rounded-lg border border-linen p-3" aria-label="Budget comparison">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-ink">
          Budget {formatPKR(budget.amount)}{' '}
          <span className="text-xs font-normal text-muted">
            ({BUDGET_BASIS[budget.basis] ?? budget.basis})
          </span>
        </p>
        <StatusBadge tone={status.tone} wrap>
          {status.label}
        </StatusBadge>
      </div>
      {budget.explanation && <p className="mt-1.5 text-xs text-ink-soft">{budget.explanation}</p>}
    </div>
  );
}

function PlanNotes({ plan }) {
  const { limitations, unresolved, packageComparisons, notes } = plan;
  if (!limitations.length && !unresolved.length && !packageComparisons.length && !notes.length) {
    return null;
  }
  return (
    <div className="mt-3 space-y-2.5 text-xs">
      {packageComparisons.length > 0 && (
        <div>
          <p className="font-semibold text-ink-soft">Packages compared</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink-soft">
            {packageComparisons.map((c) => (
              <li key={c.package}>{c.summary}</li>
            ))}
          </ul>
        </div>
      )}
      {limitations.length > 0 && (
        <div className="rounded-lg border border-warning/30 bg-warning-soft/40 p-2.5">
          <p className="flex items-center gap-1.5 font-semibold text-warning-ink">
            <AlertTriangle aria-hidden="true" className="size-3.5" />
            Check before you rely on this plan
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink-soft">
            {limitations.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </div>
      )}
      {unresolved.length > 0 && (
        <div>
          <p className="font-semibold text-ink-soft">Still open</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-ink-soft">
            {unresolved.map((u) => (
              <li key={u}>{u}</li>
            ))}
          </ul>
        </div>
      )}
      {notes.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-muted">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PlanDates({ plan, busy, onSubmit, onCancel }) {
  const [start, setStart] = useState(() =>
    plan.period ? toLocalInput(new Date(plan.period.startAt)) : '',
  );
  const [end, setEnd] = useState(() =>
    plan.period ? toLocalInput(new Date(plan.period.endAt)) : '',
  );
  const startAt = localInputToIso(start);
  const endAt = localInputToIso(end);
  const invalid = !startAt || !endAt || new Date(endAt) <= new Date(startAt);
  return (
    <form
      className="mt-3 space-y-2.5 rounded-lg border border-linen bg-porcelain p-3"
      aria-label="Change event dates"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) onSubmit({ startAt, endAt });
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-xs font-semibold text-ink-soft">
          Pickup
          <input
            type="datetime-local"
            className={`${inputStyles} mt-1 min-h-10!`}
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label className="block text-xs font-semibold text-ink-soft">
          Return
          <input
            type="datetime-local"
            className={`${inputStyles} mt-1 min-h-10!`}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </div>
      {invalid && start && end && (
        <p className="text-xs text-danger-ink">The return must be after the pickup.</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={busy} disabled={invalid}>
          Re-price for these dates
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Back
        </Button>
      </div>
    </form>
  );
}

function PlanBudgetForm({ budget, busy, onSubmit, onCancel }) {
  const [amount, setAmount] = useState(budget ? String(budget.amount) : '');
  const [basis, setBasis] = useState(budget?.basis ?? 'unclear');
  const value = Number(amount);
  const invalid = !Number.isInteger(value) || value < 100 || value > 100_000_000;
  return (
    <form
      className="mt-3 space-y-2.5 rounded-lg border border-linen bg-porcelain p-3"
      aria-label="Change budget"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid) onSubmit({ amount: value, basis });
      }}
    >
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-xs font-semibold text-ink-soft">
          Budget (PKR)
          <input
            type="number"
            inputMode="numeric"
            min={100}
            step={1}
            className={`${inputStyles} mt-1 min-h-10!`}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
        </label>
        <label className="block text-xs font-semibold text-ink-soft">
          The budget covers
          <select
            className={`${inputStyles} mt-1 min-h-10!`}
            value={basis}
            onChange={(e) => setBasis(e.target.value)}
          >
            {Object.entries(BUDGET_BASIS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={busy} disabled={invalid}>
          Compare with budget
        </Button>
        {budget && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => onSubmit(null)}
            disabled={busy}
          >
            Remove budget
          </Button>
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Back
        </Button>
      </div>
    </form>
  );
}
