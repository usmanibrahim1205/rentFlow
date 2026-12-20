import {
  ArrowLeft,
  Banknote,
  CalendarCheck,
  CalendarClock,
  CalendarPlus,
  CalendarRange,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Clock,
  Handshake,
  Package,
  PackageOpen,
  ReceiptText,
  Scale,
  ScanSearch,
  ShieldCheck,
  Timer,
  Undo2,
  UserRound,
  Wallet,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import TextField from '../../components/form/TextField.jsx';
import Button from '../../components/ui/Button.jsx';
import Card, { CardHeader } from '../../components/ui/Card.jsx';
import Dialog from '../../components/ui/Dialog.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import IconTile from '../../components/ui/IconTile.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import { TabPanel, Tabs } from '../../components/ui/Tabs.jsx';
import {
  ALLOCATION_STATE_LABELS,
  formatPKR,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { useUrlSearchParams } from '../../lib/routing.js';
import { durationLabel, formatDateTime, formatTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import QuoteBreakdown from '../rental/QuoteBreakdown.jsx';
import FinancePanel from '../operations/FinancePanel.jsx';
import { CheckoutForm, ExtensionForm, ReturnForm } from '../operations/HandoverForms.jsx';
import HandoverVerify from '../operations/HandoverVerify.jsx';
import { operationsApi } from '../operations/operations.api.js';
import RentalActivity from '../operations/RentalActivity.jsx';
import RentalDocuments from '../operations/RentalDocuments.jsx';
import { PanelStyle } from '../operations/shared.jsx';
import UnitsPanel from '../operations/UnitsPanel.jsx';
import VendorExtensionRequests from '../operations/VendorExtensionRequests.jsx';
import StatusTimeline from './StatusTimeline.jsx';
import { vendorReservationsApi } from './vendorReservations.api.js';
import MessageCustomerButton from '../messaging/MessageCustomerButton.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import { PAYMENT_STAGE } from '../payments/paymentLabels.js';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'operations', label: 'Rental operations' },
  { id: 'charges', label: 'Charges & settlement' },
  { id: 'activity', label: 'Activity' },
];
const TAB_IDS = new Set(TABS.map((t) => t.id));
// The ledger exists once a reservation is confirmed (same rule as before Phase R3).
const NO_FINANCE = ['pending_confirmation', 'rejected', 'expired'];
const ALLOCATION_TONES = {
  allocated: 'neutral',
  prepared: 'positive',
  checked_out: 'warning',
  returned: 'warning',
  inspected: 'positive',
};

/** Reject / cancel: a dialog with the required reason (shown to the customer). */
function ReasonAction({ label, confirmLabel, title, effect, onSubmit }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)} className="min-h-9">
        {label}
      </Button>
      <Dialog
        open={open}
        onClose={() => !busy && setOpen(false)}
        title={title}
        size="sm"
        dismissible={!busy}
      >
        {open && (
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setError(null);
              try {
                await onSubmit(reason.trim());
                setOpen(false);
              } catch (caught) {
                setError(caught.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <p className="text-ink-soft">{effect}</p>
            <TextField
              label="Reason (shown to the customer)"
              value={reason}
              minLength={3}
              required
              data-autofocus
              onChange={(event) => setReason(event.target.value)}
            />
            {error && <FormMessage>{error}</FormMessage>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
                Back
              </Button>
              <Button
                type="submit"
                variant="danger"
                loading={busy}
                loadingLabel="Working…"
                disabled={reason.trim().length < 3}
              >
                {confirmLabel}
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}

const ADVANCE_METHODS = [
  { value: 'cash', label: 'Cash' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'mobile_wallet', label: 'Mobile wallet' },
  { value: 'card_terminal', label: 'Card terminal' },
  { value: 'other', label: 'Other' },
];

/**
 * Small-deposit bookings the shop confirms by hand: confirmation records the advance it
 * actually received (refundable deposit) in the same step, so it cannot be skipped.
 * NayaPay money is matched to its verified email under Payments instead.
 */
function AdvanceConfirm({ r, onSubmit }) {
  const required = r.payment.advanceRequired;
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ amount: String(required), method: 'cash', reference: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const amount = Number(form.amount);
  const valid =
    Number.isInteger(amount) &&
    amount >= required &&
    amount <= r.payment.depositRequired &&
    (form.method === 'cash' || form.reference.trim().length >= 3);
  return (
    <>
      <Button className="min-h-9" onClick={() => setOpen(true)}>
        Record advance and confirm
      </Button>
      <Dialog
        open={open}
        onClose={() => !busy && setOpen(false)}
        title={`Confirm ${r.reference}`}
        size="sm"
        dismissible={!busy}
      >
        {open && (
          <form
            className="space-y-4"
            onSubmit={async (event) => {
              event.preventDefault();
              setBusy(true);
              setError(null);
              try {
                await onSubmit({ amount, method: form.method, reference: form.reference.trim() });
                setOpen(false);
              } catch (caught) {
                setError(caught.message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <p className="text-sm text-ink-soft">
              Check the money first. At least {formatPKR(required)} of the{' '}
              {formatPKR(r.payment.depositRequired)} refundable deposit is required; it is recorded
              as a deposit, not revenue.
            </p>
            <TextField
              label="Advance received (Rs)"
              inputMode="numeric"
              required
              value={form.amount}
              onChange={(e) =>
                setForm((f) => ({ ...f, amount: e.target.value.replace(/\D/g, '') }))
              }
            />
            <SelectField
              label="Received by"
              options={ADVANCE_METHODS}
              value={form.method}
              onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}
            />
            <TextField
              label={form.method === 'cash' ? 'Receipt number (optional)' : 'Transaction reference'}
              required={form.method !== 'cash'}
              maxLength={120}
              value={form.reference}
              onChange={(e) => setForm((f) => ({ ...f, reference: e.target.value }))}
            />
            {error && <FormMessage>{error}</FormMessage>}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>
                Back
              </Button>
              <Button type="submit" loading={busy} loadingLabel="Confirming…" disabled={!valid}>
                Confirm reservation
              </Button>
            </div>
          </form>
        )}
      </Dialog>
    </>
  );
}

/** What the pending hold is waiting for: the shop's approval, or the customer's payment. */
function PendingNotice({ r }) {
  const stage = r.payment?.stage;
  if (['awaiting_payment', 'verifying', 'needs_review'].includes(stage)) {
    return (
      <Notice tone="warning" icon={Clock}>
        {stage === 'needs_review'
          ? 'The advance payment needs your review. '
          : stage === 'verifying'
            ? 'The customer sent a receipt; waiting for NayaPay to confirm the money. '
            : `Waiting for the customer's advance of ${formatPKR(r.payment.advanceRequired)}. `}
        This prepaid booking confirms itself once the payment is verified; units are held until{' '}
        {formatTime(r.holdExpiresAt)}.{' '}
        <Link
          to={`/vendor/payments?view=all&search=${encodeURIComponent(r.reference)}`}
          className="font-medium underline underline-offset-2"
        >
          Open in Payments
        </Link>
      </Notice>
    );
  }
  return (
    <Notice tone="warning" icon={Clock}>
      Units are held until {formatTime(r.holdExpiresAt)}.{' '}
      {stage === 'manual_advance'
        ? `Record the advance of at least ${formatPKR(r.payment.advanceRequired)} and confirm before then, or the request expires automatically.`
        : 'Confirm before then, or the request expires automatically.'}
    </Notice>
  );
}

// ---- persistent summary ----------------------------------------------------------------

/**
 * One fact in a summary strip. `icon` (decorative) says what kind of fact it
 * is; `emphasis` sets the one figure that matters most on a brand tint.
 */
function Fact({ label, icon: Icon, emphasis = false, children }) {
  return (
    <div
      className={`min-w-0 ${emphasis ? '-mx-1 rounded-lg bg-brand-soft/55 px-3 py-2 sm:mx-0' : ''}`}
    >
      <dt className="flex items-center gap-1.5 text-xs font-medium text-muted">
        {Icon && (
          <Icon
            aria-hidden="true"
            strokeWidth={1.75}
            className={`size-3.5 shrink-0 ${emphasis ? 'text-carbon' : ''}`}
          />
        )}
        {label}
      </dt>
      <dd className="mt-1 text-sm text-ink">{children}</dd>
    </div>
  );
}

function Notice({ tone, icon: Icon, children, label }) {
  const tones = {
    warning: 'bg-warning-soft text-warning-ink',
    danger: 'bg-danger-soft text-danger-ink',
  };
  return (
    <div
      role={label ? 'region' : undefined}
      aria-label={label}
      className={`flex items-start gap-2.5 rounded-lg px-3 py-2.5 text-sm ${tones[tone]}`}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/**
 * Reference, status, customer, period and agreed total — visible on every tab —
 * with the status transitions the server allows right now, and any warnings.
 */
function Summary({ r, act, actOrThrow, actionError }) {
  const a = r.allowedActions;
  const openFlags = r.attention.filter((flag) => !flag.resolvedAt);
  const extended = r.originalEndAt && r.originalEndAt !== r.endAt;

  return (
    <Card aria-labelledby="reservation-title" className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <h1
            id="reservation-title"
            className="font-mono text-[1.375rem] leading-8 font-semibold tracking-tight break-all text-ink sm:text-2xl"
          >
            {r.reference}
          </h1>
          <StatusBadge tone={RESERVATION_STATUS_TONES[r.status]}>
            {RESERVATION_STATUS_LABELS[r.status]}
          </StatusBadge>
          {PAYMENT_STAGE[r.payment?.stage] && (
            <StatusBadge tone={PAYMENT_STAGE[r.payment.stage].tone} marker={false}>
              {PAYMENT_STAGE[r.payment.stage].label}
            </StatusBadge>
          )}
          <MessageCustomerButton reservationId={r.id} reference={r.reference} />
        </div>
        {(a.confirm || a.startPreparation || r.status === 'preparing' || a.reject || a.cancel) && (
          <div className="flex flex-wrap items-center gap-2">
            {a.reject && (
              <ReasonAction
                label="Reject"
                confirmLabel="Reject reservation"
                title={`Reject ${r.reference}?`}
                effect="The held units are released and the customer is told the reason."
                onSubmit={(reason) => actOrThrow(() => vendorReservationsApi.reject(r.id, reason))}
              />
            )}
            {a.cancel && (
              <ReasonAction
                label="Cancel"
                confirmLabel="Cancel reservation"
                title={`Cancel ${r.reference}?`}
                effect="The reservation is cancelled, its units are released, and the customer is told the reason."
                onSubmit={(reason) => actOrThrow(() => vendorReservationsApi.cancel(r.id, reason))}
              />
            )}
            {a.confirm && a.confirmNeedsAdvance && (
              <AdvanceConfirm
                r={r}
                onSubmit={(advance) =>
                  actOrThrow(() => vendorReservationsApi.confirm(r.id, '', advance))
                }
              />
            )}
            {a.confirm && !a.confirmNeedsAdvance && (
              <Button
                className="min-h-9"
                onClick={() => act(() => vendorReservationsApi.confirm(r.id))}
              >
                Confirm reservation
              </Button>
            )}
            {a.startPreparation && (
              <Button
                className="min-h-9"
                onClick={() => act(() => operationsApi.startPreparation(r.id))}
              >
                Start preparation
              </Button>
            )}
            {r.status === 'preparing' && (
              <Button
                className="min-h-9"
                disabled={!a.markReady}
                title={a.markReady ? undefined : 'Prepare every unit first'}
                onClick={() => act(() => operationsApi.markReady(r.id))}
              >
                Mark ready for pickup
              </Button>
            )}
          </div>
        )}
      </div>

      <dl className="mt-4 grid gap-x-6 gap-y-4 border-t border-line pt-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1.5fr)_minmax(0,0.8fr)_minmax(0,0.9fr)]">
        <Fact label="Customer" icon={UserRound}>
          <span className="block font-medium break-words">{r.customer.fullName}</span>
          <a
            href={`mailto:${r.customer.email}`}
            className="block text-[0.8125rem] break-all text-ink-soft underline decoration-line-strong underline-offset-2 hover:decoration-ink"
          >
            {r.customer.email}
          </a>
        </Fact>
        <Fact label="Rental period (PKT)" icon={CalendarRange}>
          <span className="block tabular-nums">
            {formatDateTime(r.startAt)} <span aria-hidden="true">→</span>
            <span className="sr-only">until</span> {formatDateTime(r.endAt)}
          </span>
          {extended && (
            <span className="block text-xs text-muted tabular-nums">
              Extended — originally until {formatDateTime(r.originalEndAt)}
            </span>
          )}
        </Fact>
        <Fact label="Billable duration" icon={Timer}>
          {durationLabel(r.pricing.billableHours)}
        </Fact>
        <Fact label="Agreed total" icon={Banknote} emphasis>
          <span className="block text-lg leading-6 font-semibold tabular-nums">
            {formatPKR(r.pricing.totalPayable)}
          </span>
          <span className="block text-xs text-muted">
            Fixed at booking, incl. refundable deposit
          </span>
        </Fact>
      </dl>

      {(r.status === 'pending_confirmation' ||
        r.status === 'overdue' ||
        (r.status === 'preparing' && !a.markReady) ||
        openFlags.length > 0 ||
        actionError) && (
        <div className="mt-4 space-y-2">
          {r.status === 'pending_confirmation' && <PendingNotice r={r} />}
          {r.status === 'preparing' && !a.markReady && (
            <p className="text-sm text-ink-soft">
              Prepare every unit under Rental operations; then the rental can be marked ready for
              pickup.
            </p>
          )}
          {r.status === 'overdue' && (
            <Notice tone="danger" icon={CircleAlert}>
              The return was due {formatDateTime(r.endAt)} PKT. Late fees are accruing — the
              estimate is under Charges &amp; settlement and is finalised when the return is
              recorded.
            </Notice>
          )}
          {openFlags.length > 0 && (
            <Notice tone="danger" icon={CircleAlert} label="Needs attention">
              <h2 className="font-semibold">Needs attention</h2>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-ink">
                {openFlags.map((flag) => (
                  <li key={flag.id}>{flag.message}</li>
                ))}
              </ul>
              <p className="mt-1.5 text-xs text-ink-soft">
                Nothing was changed automatically. Replace the unit under Rental operations, contact
                the customer, or cancel the reservation.
              </p>
            </Notice>
          )}
          {actionError && <FormMessage>{actionError}</FormMessage>}
        </div>
      )}
    </Card>
  );
}

// ---- overview -----------------------------------------------------------------------------

/** Units grouped under the line they were booked on (allocations, or the booked units). */
function unitGroups(r) {
  return r.items.map((item, index) => {
    const allocations = r.allocations.filter((x) => x.itemIndex === index);
    return {
      item,
      units:
        allocations.length > 0
          ? allocations.map((x) => ({ ...x.unit, allocation: x }))
          : item.units.map((u) => ({ ...u, allocation: null })),
    };
  });
}

function EquipmentCard({ r }) {
  const total = r.allocations.length;
  const out = r.allocations.filter((x) => x.state === 'checked_out').length;
  const back = r.allocations.filter((x) => ['returned', 'inspected'].includes(x.state)).length;
  const handedOver = r.allocations.some((x) => x.checkedOutAt);
  const checkedOutAt = r.allocations
    .map((x) => x.checkedOutAt)
    .filter(Boolean)
    .sort()[0];

  return (
    <Card aria-labelledby="overview-equipment" className="p-4 sm:p-5">
      <CardHeader
        id="overview-equipment"
        title="Equipment and schedule"
        description={
          handedOver
            ? `${back} of ${total} unit${total === 1 ? '' : 's'} returned · ${out} outstanding`
            : `${total} unit${total === 1 ? '' : 's'} assigned to this booking`
        }
      />

      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 rounded-lg bg-sunken/60 px-4 py-3 lg:grid-cols-4">
        <Fact label="Pickup" icon={CalendarCheck}>
          <span className="tabular-nums">{formatDateTime(r.startAt)}</span>
        </Fact>
        <Fact label="Expected return" icon={CalendarClock}>
          <span className="tabular-nums">{formatDateTime(r.endAt)}</span>
        </Fact>
        <Fact label="Checked out" icon={PackageOpen}>
          <span className="tabular-nums">{checkedOutAt ? formatDateTime(checkedOutAt) : '—'}</span>
        </Fact>
        <Fact
          label={handedOver ? 'Returned / outstanding' : 'Units'}
          icon={handedOver ? Undo2 : Package}
        >
          <span className="tabular-nums">{handedOver ? `${back} / ${out}` : total}</span>
        </Fact>
      </dl>

      <ul className="mt-4 divide-y divide-line">
        {unitGroups(r).map(({ item, units }, index) => (
          <li key={`${item.equipment.id}-${index}`} className="py-3 first:pt-0 last:pb-0">
            <div className="flex items-start gap-3">
              <IconTile icon={Package} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium break-words text-ink">
                  <span className="tabular-nums">{item.quantity}</span> × {item.equipment.name}
                </p>
                {(item.package || item.equipment.brand) && (
                  <p className="text-xs text-muted">
                    {item.package
                      ? `Part of ${item.package.name}`
                      : [item.equipment.brand, item.equipment.model].filter(Boolean).join(' ')}
                  </p>
                )}
                <ul className="mt-2 flex flex-col gap-1.5">
                  {units.map((unit) => {
                    const x = unit.allocation;
                    return (
                      <li
                        key={unit.id}
                        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted"
                      >
                        <Link
                          to={`/vendor/units/${unit.id}`}
                          className="font-mono text-[0.8125rem] font-medium text-ink underline-offset-4 hover:underline"
                        >
                          {unit.assetCode}
                        </Link>
                        {x && (
                          <StatusBadge tone={ALLOCATION_TONES[x.state]}>
                            {ALLOCATION_STATE_LABELS[x.state]}
                          </StatusBadge>
                        )}
                        {x?.checkedOutAt && (
                          <span className="tabular-nums">Out {formatDateTime(x.checkedOutAt)}</span>
                        )}
                        {x?.returnedAt && (
                          <span className="tabular-nums">Back {formatDateTime(x.returnedAt)}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Shortcuts to the workflows the server allows now; each opens the tab that holds it. */
function nextSteps(r) {
  const a = r.allowedActions;
  const steps = [];
  if (a.prepare)
    steps.push({
      icon: ClipboardCheck,
      title: 'Prepare units',
      text: 'Check each unit before pickup',
      tab: 'operations',
      target: 'units-heading',
    });
  if (a.checkout)
    steps.push({
      icon: Handshake,
      title: 'Check out to the customer',
      text: 'Record condition, payment and deposit',
      tab: 'operations',
      target: 'checkout-heading',
    });
  if (a.recordReturn)
    steps.push({
      icon: Undo2,
      title: 'Record a return',
      text: 'Full or partial, with accessories and issues',
      tab: 'operations',
      target: 'return-heading',
    });
  if (r.allocations.some((x) => x.state === 'returned'))
    steps.push({
      icon: ScanSearch,
      title: 'Inspect returned units',
      text: 'Pass back to the shelf or send to maintenance',
      tab: 'operations',
      target: 'units-heading',
    });
  if (a.extend)
    steps.push({
      icon: CalendarPlus,
      title: 'Extend the rental',
      text: 'Check the price and availability first',
      tab: 'operations',
      target: 'extension-heading',
    });
  if (a.recordPayment)
    steps.push({
      icon: Wallet,
      title: 'Record a payment or adjustment',
      text: 'Payments, deposits, refunds and credits',
      tab: 'charges',
      target: 'entry-heading',
    });
  if (a.complete)
    steps.push({
      icon: PackageOpen,
      title: 'Complete the rental',
      text: 'Close it once units and money are settled',
      tab: 'charges',
      target: 'finance-heading',
    });
  return steps;
}

function NextStepsCard({ r, open }) {
  const steps = nextSteps(r);
  return (
    <Card aria-labelledby="overview-next" className="p-4 sm:p-5">
      <CardHeader id="overview-next" title="Next steps" />
      {steps.length === 0 ? (
        <p className="mt-2 text-sm text-muted">
          {r.allowedActions.confirm
            ? 'Confirm or reject the request above.'
            : r.status === 'pending_confirmation' && r.payment?.mode === 'prepaid'
              ? 'This prepaid booking confirms itself once its advance payment is verified.'
              : 'No operational step is waiting on this reservation.'}
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {steps.map((step) => (
            <li key={step.title}>
              <button
                type="button"
                onClick={() => open(step.tab, step.target)}
                className="group -mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-2.5 text-left transition-colors duration-(--duration-fast) hover:bg-hover"
              >
                <IconTile icon={step.icon} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-ink">{step.title}</span>
                  <span className="block text-[0.8125rem] text-muted">{step.text}</span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  strokeWidth={1.75}
                  className="size-4 shrink-0 text-slate transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-ink"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** One money line; `icon` marks the category (charge, payment, balance, deposit). */
function MoneyLine({ label, value, tone = 'text-ink', hint, icon: Icon }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1.5">
      <dt className="flex items-start gap-2 text-ink-soft">
        {Icon && (
          <Icon
            aria-hidden="true"
            strokeWidth={1.75}
            className={`relative top-0.5 size-4 shrink-0 ${tone === 'text-ink' ? 'text-muted' : tone}`}
          />
        )}
        <span className="min-w-0">
          {label}
          {hint && <span className="block text-xs text-muted">{hint}</span>}
        </span>
      </dt>
      <dd className={`font-medium tabular-nums ${tone}`}>{value}</dd>
    </div>
  );
}

/** Compact money position from the same finance data as the Charges tab. */
function FinanceFigures({ r }) {
  const finance = useResource(
    (signal) => operationsApi.finance(r.id, { signal }),
    `finance:${r.id}:${r.updatedAt}`,
  );
  if (finance.status === 'error')
    return <p className="text-sm text-muted">Charges are unavailable right now.</p>;
  if (!finance.data) return <p className="text-sm text-muted">Loading charges…</p>;
  const { summary, lateFees } = finance.data;
  return (
    <>
      <MoneyLine label="Charges to date" icon={ReceiptText} value={formatPKR(summary.charges)} />
      <MoneyLine label="Payments received" icon={Wallet} value={formatPKR(summary.paid)} />
      <MoneyLine
        label={summary.expectedBalance < 0 ? 'Refund due' : 'Outstanding balance'}
        icon={Scale}
        value={formatPKR(Math.abs(summary.expectedBalance))}
        tone={summary.expectedBalance !== 0 ? 'text-danger-ink' : 'text-success-ink'}
      />
      <MoneyLine
        label="Deposit held"
        icon={ShieldCheck}
        hint="Refundable — not revenue"
        value={`${formatPKR(summary.depositHeld)} of ${formatPKR(summary.depositRequired)}`}
      />
      {lateFees.estimated > 0 && (
        <MoneyLine
          label="Late fees (estimate)"
          icon={Clock}
          hint="Not in any total until the return is recorded"
          value={formatPKR(lateFees.estimated)}
          tone="text-danger-ink"
        />
      )}
    </>
  );
}

function MoneyCard({ r, open }) {
  return (
    <Card aria-labelledby="overview-money" className="p-4 sm:p-5">
      <CardHeader
        id="overview-money"
        title="Money"
        actions={
          <Button variant="ghost" size="sm" iconEnd={ChevronRight} onClick={() => open('charges')}>
            Details
          </Button>
        }
      />
      <dl className="mt-2 divide-y divide-line text-sm">
        <MoneyLine
          label="Agreed total"
          icon={Banknote}
          hint="Fixed at booking"
          value={formatPKR(r.pricing.totalPayable)}
        />
        {NO_FINANCE.includes(r.status) ? (
          <MoneyLine
            label="Refundable deposit"
            icon={ShieldCheck}
            tone="text-info-ink"
            hint="Included in the agreed total"
            value={formatPKR(r.pricing.depositTotal)}
          />
        ) : (
          <FinanceFigures r={r} />
        )}
      </dl>
    </Card>
  );
}

function ActivityPreview({ r, open }) {
  return (
    <Card aria-labelledby="overview-activity" className="p-4 sm:p-5">
      <CardHeader
        id="overview-activity"
        title="Recent activity"
        actions={
          r.statusHistory.length > 3 && (
            <Button
              variant="ghost"
              size="sm"
              iconEnd={ChevronRight}
              onClick={() => open('activity')}
            >
              View all
            </Button>
          )
        }
      />
      <div className="mt-3">
        <StatusTimeline entries={r.statusHistory} limit={3} />
      </div>
    </Card>
  );
}

function NotesPreview({ r, open }) {
  if (!r.customerNotes && !r.vendorNotes) return null;
  return (
    <Card aria-labelledby="overview-notes" className="p-4 text-sm sm:p-5">
      <CardHeader
        id="overview-notes"
        title="Notes"
        actions={
          <Button
            variant="ghost"
            size="sm"
            iconEnd={ChevronRight}
            onClick={() => open('activity', 'notes-heading')}
          >
            Edit notes
          </Button>
        }
      />
      {r.customerNotes && (
        <div className="mt-3">
          <p className="text-xs font-medium text-muted">From the customer</p>
          <p className="mt-0.5 whitespace-pre-line text-ink-soft">“{r.customerNotes}”</p>
        </div>
      )}
      {r.vendorNotes && (
        <div className="mt-3">
          <p className="text-xs font-medium text-muted">Internal — staff only</p>
          <p className="mt-0.5 line-clamp-4 whitespace-pre-line text-ink-soft">{r.vendorNotes}</p>
        </div>
      )}
    </Card>
  );
}

// ---- page ------------------------------------------------------------------------------------

/**
 * `/vendor/reservations/:id` (Phase R3): a persistent summary (reference, status,
 * customer, period, agreed total, the allowed status transitions and warnings)
 * over four tabs — Overview, Rental operations, Charges & settlement, Activity.
 * Only what the server's `allowedActions` allows is offered; business rules
 * stay on the server. The operations and charges panels stay mounted while
 * hidden, so unsaved form input survives a tab switch; the notes draft is held
 * here for the same reason.
 */
export default function VendorReservationDetailPage() {
  const { reservationId } = useParams({ strict: false });
  const [params, setParams] = useUrlSearchParams();
  const [actionError, setActionError] = useState(null);
  const [notes, setNotes] = useState(null);
  const [notesSaved, setNotesSaved] = useState(false);
  // Batch B: a verified pickup / return code, used by the next checkout or return.
  const [handover, setHandover] = useState(null);
  const focusTarget = useRef(null);
  const resource = useResource(
    (signal) => vendorReservationsApi.get(reservationId, { signal }).then((r) => r.reservation),
    `vendor-reservation:${reservationId}`,
  );

  const requested = params.get('tab');
  const tab = TAB_IDS.has(requested) ? requested : 'overview';

  // After a "next step" shortcut, bring its form into view once the tab shows.
  useEffect(() => {
    if (!focusTarget.current) return;
    const node = document.getElementById(focusTarget.current);
    if (node && !node.closest('[hidden]')) {
      node.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      focusTarget.current = null;
    }
  }, [tab]);

  // Full-page loading only on first load: a background reload (e.g. after a failed
  // action) must keep the page — and any open dialog with its error — mounted.
  if (!resource.data && resource.status === 'loading')
    return <LoadingState label="Loading reservation" />;
  if (!resource.data && resource.status === 'error') {
    return (
      <div className="py-8">
        <LoadError error={resource.error} onRetry={resource.reload} what="this reservation" />
      </div>
    );
  }
  const r = resource.data;
  const a = r.allowedActions;

  function setTab(id) {
    setParams(
      (current) => {
        if (id === 'overview') current.delete('tab');
        else current.set('tab', id);
        return current;
      },
      { replace: true },
    );
  }
  function open(id, target) {
    setTab(id);
    if (target) focusTarget.current = target;
  }

  async function act(action) {
    setActionError(null);
    try {
      const { reservation } = await action();
      resource.setData(reservation);
    } catch (error) {
      setActionError(error.message);
      resource.reload();
    }
  }
  // For dialogs: keep the error inside the dialog (rethrow after reloading).
  async function actOrThrow(action) {
    setActionError(null);
    try {
      const { reservation } = await action();
      resource.setData(reservation);
    } catch (error) {
      resource.reload();
      throw error;
    }
  }

  const started = Boolean(r.lifecycle?.checkedOutAt ?? r.checkout?.at);
  const sideForms = a.extend || started;
  const hasOperations = r.allocations.length > 0 || a.checkout || a.recordReturn || a.extend;
  const handoverPurpose = a.checkout ? 'pickup' : a.recordReturn ? 'return' : null;
  const done = (updated) => {
    setHandover(null);
    resource.setData(updated);
  };

  return (
    <PanelStyle value="card">
      <div className="space-y-4 pt-4 pb-10 sm:pt-6">
        <Link
          to="/vendor/reservations"
          className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          Back to reservations
        </Link>

        <Summary r={r} act={act} actOrThrow={actOrThrow} actionError={actionError} />

        <Tabs
          items={TABS}
          value={tab}
          onChange={setTab}
          label="Reservation sections"
          idBase="reservation"
        />

        {tab === 'overview' && (
          <TabPanel idBase="reservation" id="overview">
            <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_24rem]">
              <div className="min-w-0 space-y-4">
                <EquipmentCard r={r} />
                <NextStepsCard r={r} open={open} />
              </div>
              <div className="min-w-0 space-y-4">
                <MoneyCard r={r} open={open} />
                <ActivityPreview r={r} open={open} />
                <NotesPreview r={r} open={open} />
              </div>
            </div>
          </TabPanel>
        )}

        {/* Mounted while hidden: forms keep what was typed. */}
        <TabPanel idBase="reservation" id="operations" hidden={tab !== 'operations'}>
          {hasOperations ? (
            <div className={`grid gap-4 ${sideForms ? 'xl:grid-cols-[minmax(0,1fr)_24rem]' : ''}`}>
              <div className="min-w-0 space-y-4">
                {handoverPurpose && (
                  <HandoverVerify
                    key={`${handoverPurpose}:${r.updatedAt}`}
                    reservation={r}
                    purpose={handoverPurpose}
                    verified={handover}
                    onVerified={setHandover}
                    onClear={() => setHandover(null)}
                  />
                )}
                {a.checkout && <CheckoutForm reservation={r} onDone={done} handover={handover} />}
                {a.recordReturn && (
                  <ReturnForm key={r.updatedAt} reservation={r} onDone={done} handover={handover} />
                )}
                {r.allocations.length > 0 && (
                  <UnitsPanel reservation={r} onChange={resource.setData} />
                )}
              </div>
              {sideForms && (
                <div className="min-w-0 space-y-4">
                  {started && (
                    <VendorExtensionRequests reservation={r} onChange={resource.setData} />
                  )}
                  {a.extend && (
                    <ExtensionForm
                      reservation={r}
                      title="Extend rental"
                      description="Choose a new return time; the server prices it and checks the units are free."
                      quote={(endAt) => operationsApi.extensionQuote(r.id, endAt)}
                      extend={(body, key) => operationsApi.extend(r.id, body, key)}
                      onDone={resource.setData}
                    />
                  )}
                </div>
              )}
            </div>
          ) : (
            <Card className="p-4 sm:p-5">
              <EmptyState compact icon={Package} title="No units are assigned to this reservation">
                Rental operations appear here once units are held for the booking.
              </EmptyState>
            </Card>
          )}
        </TabPanel>

        <TabPanel idBase="reservation" id="charges" hidden={tab !== 'charges'}>
          <div className="space-y-4">
            {NO_FINANCE.includes(r.status) ? (
              <Card className="p-4 sm:p-5">
                <EmptyState compact icon={ReceiptText} title="No charges recorded">
                  {r.status === 'pending_confirmation'
                    ? 'Charges, payments and deposits are recorded once the reservation is confirmed.'
                    : 'This reservation never reached confirmation, so nothing was charged.'}
                </EmptyState>
              </Card>
            ) : (
              <FinancePanel reservation={r} onChange={resource.setData} />
            )}
            {!NO_FINANCE.includes(r.status) && (
              <Card aria-labelledby="documents-heading" className="p-4 sm:p-5">
                <CardHeader
                  id="documents-heading"
                  title="Invoices and receipts"
                  description="Issued automatically and never edited; later changes get their own document. Not tax invoices."
                  className="mb-4"
                />
                <RentalDocuments
                  load={(options) => operationsApi.documents(r.id, options)}
                  urlFor={(number) => operationsApi.documentUrl(number)}
                  cacheKey={['vendor', r.id, r.updatedAt]}
                />
              </Card>
            )}
            <Card aria-labelledby="pricing-heading" className="p-4 sm:p-5">
              <CardHeader
                id="pricing-heading"
                title="Original pricing"
                description="Fixed at booking. Later charges, payments and deposit movements are in the ledger."
                className="mb-4"
              />
              <QuoteBreakdown lines={r.items} pricing={r.pricing} />
            </Card>
          </div>
        </TabPanel>

        {tab === 'activity' && (
          <TabPanel idBase="reservation" id="activity">
            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
              <div className="min-w-0 space-y-4">
                <Card aria-labelledby="rental-timeline-heading" className="p-4 sm:p-5">
                  <CardHeader
                    id="rental-timeline-heading"
                    title="Rental timeline"
                    description="Everything recorded for this rental, newest first, and what is coming up."
                    className="mb-4"
                  />
                  <RentalActivity
                    audience="vendor"
                    load={(options) => operationsApi.timeline(r.id, options)}
                    cacheKey={['vendor', r.id, r.updatedAt]}
                  />
                </Card>
                <Card aria-labelledby="history-heading" className="p-4 sm:p-5">
                  <CardHeader
                    id="history-heading"
                    title="Status history"
                    description="Every recorded status change, newest first."
                    className="mb-4"
                  />
                  <StatusTimeline entries={r.statusHistory} />
                </Card>
              </div>
              <div className="min-w-0 space-y-4">
                <Card aria-labelledby="notes-heading" className="p-4 sm:p-5">
                  <CardHeader
                    id="notes-heading"
                    title="Internal notes"
                    description="Visible to staff only — never shown to the customer."
                    className="mb-3"
                  />
                  <form
                    className="space-y-3"
                    onSubmit={async (event) => {
                      event.preventDefault();
                      setNotesSaved(false);
                      await act(() =>
                        vendorReservationsApi.updateNotes(r.id, notes ?? r.vendorNotes),
                      );
                      setNotesSaved(true);
                    }}
                  >
                    <TextAreaField
                      label="Internal notes"
                      hint="Visible to staff only."
                      rows={4}
                      value={notes ?? r.vendorNotes}
                      onChange={(event) => setNotes(event.target.value)}
                    />
                    <div className="flex items-center gap-3">
                      <Button type="submit" variant="secondary" size="sm">
                        Save notes
                      </Button>
                      {notesSaved && (
                        <span role="status" className="text-xs text-success-ink">
                          Saved
                        </span>
                      )}
                    </div>
                  </form>
                </Card>
                {r.customerNotes && (
                  <Card aria-labelledby="customer-notes-heading" className="p-4 text-sm sm:p-5">
                    <CardHeader id="customer-notes-heading" title="Customer notes" />
                    <p className="mt-2 whitespace-pre-line text-ink-soft">“{r.customerNotes}”</p>
                  </Card>
                )}
              </div>
            </div>
          </TabPanel>
        )}
      </div>
    </PanelStyle>
  );
}
