import {
  CalendarClock,
  Check,
  ChevronDown,
  CircleSlash,
  Minus,
  PackageCheck,
  PencilLine,
  Plus,
  RefreshCw,
  ScrollText,
  X,
} from 'lucide-react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import Link from '../../components/ui/Link.jsx';
import Button from '../../components/ui/Button.jsx';
import StatusBadge from '../../components/ui/StatusBadge.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import { inputStyles } from '../../components/ui/styles.js';
import {
  formatPKR,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../lib/format.js';
import { linkTo } from '../../lib/routing.js';
import { localInputToIso, toLocalInput } from '../../lib/time.js';
import QuoteSummary, { AvailabilityLine } from '../rental/QuoteSummary.jsx';
import ProductImage from '../catalog/ProductImage.jsx';
import { proposalApi } from './assistant.api.js';
import { publishProposal, useProposalState } from './chat/conversationLifecycle.js';

/**
 * Account and rental cards for Ask RentFlow. Every figure, status and link
 * comes from validated backend data (tools → server-built structured fields);
 * nothing is model-written. Confirming a rental request is the customer's own
 * explicit click on this card.
 */

const PROPOSAL_STATUS = {
  proposed: { label: 'Waiting for your confirmation', tone: 'warning' },
  unavailable: { label: 'Not available', tone: 'negative' },
  submitted: { label: 'Request submitted', tone: 'positive' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  superseded: { label: 'Replaced by updated terms', tone: 'neutral' },
  expired: { label: 'Expired — ask again for fresh prices', tone: 'neutral' },
  failed: { label: 'Not submitted', tone: 'negative' },
};

const reservationLink = (reference) => linkTo(`/account/reservations/${reference}`);
const RESERVATION_REF = /^RF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

function Section({ label, children, className = '' }) {
  return (
    <section
      aria-label={label}
      className={`rf-card-in rounded-xl border border-linen bg-ivory p-3.5 text-sm sm:p-4 ${className}`}
    >
      {children}
    </section>
  );
}

function ProposalLines({ proposal }) {
  return (
    <ul className="divide-y divide-linen" aria-label="Selected equipment">
      {proposal.lines.map((line, index) => (
        <li key={`${line.equipment}-${index}`} className="flex items-start gap-3 py-2">
          {/* Batch AI-1: catalogue photo (server-resolved URL; placeholder when none). */}
          {'image' in line && (
            <ProductImage
              image={line.image ? { url: line.image } : null}
              alt=""
              ratio="aspect-square"
              sizes="48px"
              className="w-12 shrink-0 rounded-lg"
            />
          )}
          <div className="min-w-0 flex-1">
            <Link
              to={`/equipment/${line.equipment}`}
              className="font-semibold break-words text-ink underline-offset-4 hover:underline"
            >
              {line.quantity} × {line.name}
            </Link>
            <p className="text-xs text-muted">
              {line.package ? `${line.package.name} · ` : ''}
              {line.billing} · deposit {formatPKR(line.deposit)}
            </p>
          </div>
          <span className="shrink-0 font-semibold tabular-nums">
            {formatPKR(line.rentalCharge)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function ChangeDates({ proposal, busy, onSubmit, onCancel }) {
  const [start, setStart] = useState(() => toLocalInput(new Date(proposal.startAt)));
  const [end, setEnd] = useState(() => toLocalInput(new Date(proposal.endAt)));
  const startAt = localInputToIso(start);
  const endAt = localInputToIso(end);
  const invalid = !startAt || !endAt || new Date(endAt) <= new Date(startAt);
  return (
    <form
      className="mt-3 space-y-2.5 rounded-lg border border-linen bg-porcelain p-3"
      aria-label="Change rental dates"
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
          Check new dates
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Back
        </Button>
      </div>
    </form>
  );
}

function ChangeQuantity({ proposal, busy, onSubmit, onCancel }) {
  const initial = [
    ...proposal.items.map((i) => ({ kind: 'equipment', key: i.equipment, quantity: i.quantity })),
    ...proposal.packages.map((p) => ({ kind: 'package', key: p.package, quantity: p.quantity })),
  ];
  const [rows, setRows] = useState(initial);
  const nameOf = (row) =>
    row.kind === 'equipment'
      ? (proposal.lines.find((l) => l.equipment === row.key && !l.package)?.name ?? row.key)
      : (proposal.lines.find((l) => l.package?.slug === row.key)?.package.name ?? row.key);
  const max = (row) => (row.kind === 'package' ? 10 : 20);
  const set = (key, quantity) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, quantity } : r)));
  // Batch AI-1: a line can be removed (at least one must stay; the server re-quotes).
  const live = rows.filter((r) => !r.removed);
  const toggleRemove = (key) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, removed: !r.removed } : r)));
  const changed = rows.some((r, i) => r.removed || r.quantity !== initial[i].quantity);
  return (
    <form
      className="mt-3 space-y-2 rounded-lg border border-linen bg-porcelain p-3"
      aria-label="Change quantities"
      onSubmit={(e) => {
        e.preventDefault();
        if (!changed || live.length === 0) return;
        const pick = (kind, field) =>
          rows
            .filter((r) => r.kind === kind && !r.removed)
            .map((r) => ({ [field]: r.key, quantity: r.quantity }));
        const removed = rows.filter((r) => r.removed).map((r) => ({ kind: r.kind, slug: r.key }));
        const items = pick('equipment', 'equipment');
        const packages = pick('package', 'package');
        onSubmit({
          ...(items.length > 0 && { items }),
          ...(packages.length > 0 && { packages }),
          ...(removed.length > 0 && { remove: removed }),
        });
      }}
    >
      {rows.map((row) => (
        <div key={row.key} className="flex items-center justify-between gap-3">
          <span
            className={`min-w-0 truncate text-sm ${row.removed ? 'text-muted line-through' : 'text-ink'}`}
          >
            {nameOf(row)}
          </span>
          <span className="inline-flex items-center gap-1">
            {rows.length > 1 && (
              <button
                type="button"
                className="mr-1 inline-flex min-h-9 items-center rounded-full px-2.5 text-xs font-semibold text-ink-soft hover:bg-sf-hover disabled:opacity-40"
                aria-pressed={Boolean(row.removed)}
                aria-label={`${row.removed ? 'Keep' : 'Remove'} ${nameOf(row)}`}
                disabled={!row.removed && live.length <= 1}
                onClick={() => toggleRemove(row.key)}
              >
                {row.removed ? 'Keep' : 'Remove'}
              </button>
            )}
            <button
              type="button"
              className="inline-flex size-9 items-center justify-center rounded-md border border-linen bg-white text-ink disabled:opacity-40"
              aria-label={`Decrease quantity of ${nameOf(row)}`}
              disabled={row.removed || row.quantity <= 1}
              onClick={() => set(row.key, row.quantity - 1)}
            >
              <Minus aria-hidden="true" className="size-3.5" />
            </button>
            <output
              aria-label={`Quantity of ${nameOf(row)}`}
              className="w-8 text-center text-sm font-semibold tabular-nums"
            >
              {row.quantity}
            </output>
            <button
              type="button"
              className="inline-flex size-9 items-center justify-center rounded-md border border-linen bg-white text-ink disabled:opacity-40"
              aria-label={`Increase quantity of ${nameOf(row)}`}
              disabled={row.removed || row.quantity >= max(row)}
              onClick={() => set(row.key, row.quantity + 1)}
            >
              <Plus aria-hidden="true" className="size-3.5" />
            </button>
          </span>
        </div>
      ))}
      <div className="flex flex-wrap gap-2 pt-1">
        <Button type="submit" size="sm" loading={busy} disabled={!changed || live.length === 0}>
          Check new quantity
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          Back
        </Button>
      </div>
    </form>
  );
}

/** The real reservation created by a confirmation (its own status and billing). */
export function RentalSubmitted({ reservation }) {
  const status = reservation.status;
  return (
    <div className="mt-3 rounded-lg border border-success/30 bg-success-soft/60 p-3" role="status">
      <p className="flex items-start gap-2 font-semibold text-success-ink">
        <PackageCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>
          Rental request {reservation.reference} submitted.{' '}
          {status === 'pending_confirmation'
            ? 'The shop still has to confirm it — this is not a confirmed booking yet.'
            : `Status: ${RESERVATION_STATUS_LABELS[status] ?? status}.`}
        </span>
      </p>
      {reservation.pricing && (
        <div className="mt-2.5">
          <QuoteSummary pricing={reservation.pricing} compact />
        </div>
      )}
      {RESERVATION_REF.test(reservation.reference) && (
        <Link
          {...reservationLink(reservation.reference)}
          className="mt-2.5 inline-flex min-h-9 items-center gap-1.5 font-semibold text-forest underline underline-offset-4"
        >
          View request {reservation.reference}
        </Link>
      )}
    </div>
  );
}

/**
 * A proposed rental request: verified summary plus Confirm / Change dates /
 * Change quantity / Cancel. Any change creates NEW terms that need a new
 * confirmation; the server rechecks everything again on Confirm.
 */
export function RentalProposalCard({ proposal: initial, nested = false, onBusyChange }) {
  const live = useProposalState(initial?.id);
  // A substitution accepted on another card supersedes this one (`superseded` flag).
  const proposal =
    live?.proposal ??
    (live?.superseded && initial
      ? { ...initial, status: 'superseded', confirmable: false }
      : initial);
  const queryClient = useQueryClient();
  const submission = live?.submission ?? null;
  // Live changes from this page, else the latest terms the server reported with the history.
  const replacedBy =
    live?.replacedBy ?? (initial?.replacement?.id && !nested ? initial.replacement : null);
  const notice = live?.notice ?? null;
  const [mode, setMode] = useState('view'); // view | edit | dates | quantity
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  if (!proposal?.id || !Array.isArray(proposal.lines) || !proposal.totals) return null;
  const status = PROPOSAL_STATUS[proposal.status] ?? PROPOSAL_STATUS.expired;
  const reservation =
    submission ??
    (proposal.reservation
      ? { reference: proposal.reservation.reference, status: proposal.reservation.status }
      : null);

  async function run(kind, action) {
    setBusy(kind);
    onBusyChange?.(kind); // lets a parent (event plan) show Flo processing
    setError(null);
    try {
      await action();
      setMode('view');
    } catch (err) {
      const next = err.details?.[0]?.proposal;
      if (err.status === 409 && next?.id) {
        publishProposal(proposal.id, {
          proposal: { ...proposal, status: 'superseded', confirmable: false },
          replacedBy: next,
          notice:
            err.code === 'PROPOSAL_UNAVAILABLE'
              ? 'Availability changed since this proposal. Nothing was submitted.'
              : 'The price or terms changed since this proposal. Review the updated terms below.',
        });
      } else {
        setError(err);
        if (err.status === 409 || err.status === 404) {
          // Show the server's current state instead of stale buttons.
          proposalApi
            .get(proposal.id)
            .then((r) => publishProposal(proposal.id, { proposal: r.proposal }))
            .catch(() => {});
        }
      }
    } finally {
      setBusy(null);
      onBusyChange?.(null);
    }
  }

  const confirm = () =>
    run('confirm', async () => {
      const result = await proposalApi.confirm(proposal.id, proposal.quoteVersion);
      publishProposal(proposal.id, { proposal: result.proposal, submission: result.reservation });
      // My Rentals (and any open reservation page) shows the new request at once.
      queryClient?.invalidateQueries({
        predicate: (q) =>
          q.queryKey[0] === 'resource' && q.queryKey.some((k) => /reservation/i.test(String(k))),
      });
    });
  const revise = (body) =>
    run('revise', async () => {
      const result = await proposalApi.revise(proposal.id, body);
      publishProposal(proposal.id, {
        proposal: { ...proposal, status: 'superseded', confirmable: false },
        replacedBy: result.proposal,
        notice: 'Updated terms below — please review and confirm them.',
      });
    });
  const cancel = () =>
    run('cancel', async () => {
      const result = await proposalApi.cancel(proposal.id);
      publishProposal(proposal.id, { proposal: result.proposal });
    });

  return (
    <>
      <Section
        label={nested ? 'Updated rental request' : 'Rental request summary'}
        className={proposal.confirmable ? 'border-forest/25 shadow-card' : ''}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <p className="type-overline text-muted">
              {nested ? 'Updated rental request' : 'Rental request'}
            </p>
            <p className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-ink">
              <CalendarClock aria-hidden="true" className="size-4 text-forest" />
              {proposal.period}
            </p>
            <p className="text-xs text-muted">Billable duration: {proposal.duration}</p>
          </div>
          <StatusBadge tone={status.tone} wrap>
            {status.label}
          </StatusBadge>
        </div>

        <div className="mt-2.5">
          <ProposalLines proposal={proposal} />
        </div>

        {proposal.availability?.length > 0 &&
          !['submitted', 'cancelled', 'superseded'].includes(proposal.status) && (
            <div className="mt-2 space-y-1">
              {proposal.availability.map((a) => (
                <AvailabilityLine
                  key={a.equipment}
                  availability={a}
                  name={proposal.availability.length > 1 ? a.name : undefined}
                />
              ))}
            </div>
          )}

        <div className="mt-3">
          <QuoteSummary
            pricing={{
              billableHours: proposal.billableHours,
              rentalSubtotal: proposal.totals.rentalSubtotal,
              depositTotal: proposal.totals.depositTotal,
              totalPayable: proposal.totals.totalPayable,
            }}
          />
          <p className="mt-2 text-xs text-muted">
            Calculated by RentFlow’s pricing service. No taxes, discounts or booking fees apply; the
            deposit is refundable after return and inspection.
          </p>
          {Array.isArray(proposal.terms) && proposal.terms.length > 0 && (
            <details className="group mt-2 rounded-lg border border-linen bg-porcelain px-3 py-2 text-xs">
              <summary className="flex min-h-8 cursor-pointer list-none items-center gap-1.5 font-semibold text-ink [&::-webkit-details-marker]:hidden">
                <ScrollText aria-hidden="true" className="size-3.5 text-forest" />
                Rental terms
                <ChevronDown
                  aria-hidden="true"
                  className="ml-auto size-3.5 transition-transform duration-200 group-open:rotate-180 motion-reduce:transition-none"
                />
              </summary>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-ink-soft">
                {proposal.terms.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </details>
          )}
        </div>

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

        {reservation && <RentalSubmitted reservation={reservation} />}

        {proposal.confirmable && mode === 'view' && (
          <>
            <p className="mt-3 text-xs text-ink-soft">
              Nothing is reserved until you confirm. RentFlow checks availability and price again
              when you do.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Button
                size="sm"
                icon={Check}
                onClick={confirm}
                loading={busy === 'confirm'}
                disabled={Boolean(busy)}
              >
                Confirm rental request
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon={PencilLine}
                onClick={() => setMode('edit')}
                disabled={Boolean(busy)}
              >
                Edit request
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={X}
                onClick={cancel}
                loading={busy === 'cancel'}
                disabled={Boolean(busy)}
              >
                Cancel
              </Button>
            </div>
          </>
        )}
        {proposal.confirmable && mode === 'edit' && (
          <div
            className="mt-3 rounded-lg border border-linen bg-porcelain p-3"
            role="group"
            aria-label="Edit request"
          >
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => setMode('quantity')}>
                Change quantity
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setMode('dates')}>
                Change dates
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setMode('view')}>
                Back
              </Button>
            </div>
            <p className="mt-2 text-xs text-ink-soft">
              To add, remove or swap equipment, just tell Flo — for example “add a tripod” or “swap
              the camera for something cheaper”.
            </p>
          </div>
        )}
        {proposal.status === 'expired' && mode === 'view' && !reservation && (
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <p className="text-xs text-ink-soft">
              Prices and availability are only held on this card for a short time.
            </p>
            <Button
              size="sm"
              variant="secondary"
              icon={RefreshCw}
              loading={busy === 'revise'}
              onClick={() =>
                revise({
                  startAt: new Date(proposal.startAt).toISOString(),
                  endAt: new Date(proposal.endAt).toISOString(),
                })
              }
            >
              Check again
            </Button>
          </div>
        )}
        {proposal.status === 'unavailable' && mode === 'view' && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setMode('dates')}
              disabled={Boolean(busy)}
            >
              Try other dates
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => setMode('quantity')}
              disabled={Boolean(busy)}
            >
              Change quantity
            </Button>
          </div>
        )}
        {mode === 'dates' && (
          <ChangeDates
            proposal={proposal}
            busy={busy === 'revise'}
            onSubmit={(body) => revise(body)}
            onCancel={() => setMode('view')}
          />
        )}
        {mode === 'quantity' && (
          <ChangeQuantity
            proposal={proposal}
            busy={busy === 'revise'}
            onSubmit={(body) => revise(body)}
            onCancel={() => setMode('view')}
          />
        )}
        {proposal.status === 'cancelled' && (
          <p className="mt-3 flex items-center gap-1.5 text-xs text-muted">
            <CircleSlash aria-hidden="true" className="size-3.5" /> This proposal was cancelled.
            Nothing was submitted.
          </p>
        )}
      </Section>
      {replacedBy && <RentalProposalCard proposal={replacedBy} nested />}
    </>
  );
}

/** The customer's own reservations, as returned by the account tools. */
export function RentalHistory({ rentals }) {
  const rows = rentals.filter((r) => RESERVATION_REF.test(r?.reference ?? ''));
  if (!rows.length) return null;
  return (
    <section aria-label="Your rentals" className="rf-card-in space-y-2">
      <ul className="space-y-2">
        {rows.map((r) => (
          <li key={r.reference} className="rounded-xl border border-linen bg-ivory p-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Link
                {...reservationLink(r.reference)}
                className="font-semibold text-forest underline-offset-4 hover:underline"
              >
                {r.reference}
              </Link>
              <StatusBadge tone={RESERVATION_STATUS_TONES[r.status] ?? 'neutral'} wrap>
                {RESERVATION_STATUS_LABELS[r.status] ?? r.status}
              </StatusBadge>
            </div>
            <p className="mt-1 text-xs text-ink-soft">
              {r.pickupTime} → {r.returnTime}
              {r.duration ? ` · ${r.duration}` : ''}
            </p>
            {Array.isArray(r.items) && r.items.length > 0 && (
              <p className="mt-1 text-xs break-words text-ink">{r.items.join(', ')}</p>
            )}
            <p className="mt-1.5 text-xs text-ink-soft tabular-nums">
              Rental {formatPKR(r.rentalCharge)} · refundable deposit{' '}
              {formatPKR(r.refundableDeposit)}
              {r.paymentStatus === 'balance_due' && ` · balance due ${formatPKR(r.balance)}`}
              {r.paymentStatus === 'settled' && ' · settled'}
            </p>
            {r.reason && (
              <p className="mt-1.5 text-xs text-danger-ink">Reason given by the shop: {r.reason}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AccountSummary({ account }) {
  if (!account?.name) return null;
  const c = account.reservations ?? {};
  const chips = [
    ['Current', c.current],
    ['Upcoming', c.upcoming],
    ['Awaiting confirmation', c.pending],
    ['Completed', c.completed],
    ['Cancelled', c.cancelled],
    ['Rejected', c.rejected],
  ].filter(([, n]) => Number.isFinite(n));
  return (
    <Section label="Your account">
      <p className="font-semibold text-ink">{account.name}</p>
      {account.memberSince && (
        <p className="text-xs text-muted">Member since {account.memberSince}</p>
      )}
      <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Reservations by stage">
        {chips.map(([label, n]) => (
          <li
            key={label}
            className="rounded-full border border-linen bg-porcelain px-2.5 py-1 text-xs text-ink-soft"
          >
            <span className="font-semibold text-ink tabular-nums">{n}</span> {label}
          </li>
        ))}
      </ul>
    </Section>
  );
}
