import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowRightLeft,
  CalendarClock,
  Check,
  CircleAlert,
  CircleCheck,
  CircleSlash,
  Clock3,
  FileText,
  QrCode,
  Repeat2,
  ShieldCheck,
  TriangleAlert,
} from 'lucide-react';
import { useId, useState } from 'react';
import Button from '../../../components/ui/Button.jsx';
import Link from '../../../components/ui/Link.jsx';
import StatusBadge from '../../../components/ui/StatusBadge.jsx';
import FormMessage from '../../../components/form/FormMessage.jsx';
import {
  formatPKR,
  RESERVATION_STATUS_LABELS,
  RESERVATION_STATUS_TONES,
} from '../../../lib/format.js';
import { linkTo } from '../../../lib/routing.js';
import ProductImage from '../../catalog/ProductImage.jsx';
import HandoverPass from '../../rental/HandoverPass.jsx';
import RentalDocuments from '../../operations/RentalDocuments.jsx';
import { customerOperationsApi } from '../../operations/operations.api.js';
import { actionApi, proposalApi } from '../assistant.api.js';
import { publishAction, publishProposal, useActionState } from '../chat/conversationLifecycle.js';
import { CUSTOMER_PAYMENT_STAGE, PAYMENT_OPEN } from '../../rental/paymentStage.js';

/**
 * Batch AI-1 — shared interactive cards for BOTH Flo interfaces (mini chat and the full
 * assistant page render the same StructuredAnswer). Every figure, status and document comes
 * from server-built structured data; the model writes none of it. Nothing changes until the
 * customer presses a button here, and the server re-checks everything when they do.
 */

const RESERVATION_REF = /^RF-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;
const signedDiff = (n) => (n > 0 ? `+${formatPKR(n)}` : n < 0 ? `−${formatPKR(-n)}` : 'Same');

export function CardShell({ label, tone = 'default', children, className = '' }) {
  const border =
    tone === 'action'
      ? 'border-forest/25 shadow-card'
      : tone === 'muted'
        ? 'border-linen opacity-90'
        : 'border-linen';
  return (
    <section
      aria-label={label}
      className={`rf-card-in rounded-2xl border bg-porcelain p-3.5 text-sm sm:p-4 ${border} ${className}`}
    >
      {children}
    </section>
  );
}

function Overline({ icon: Icon, children }) {
  return (
    <p className="flex items-center gap-1.5 type-overline text-muted">
      {Icon && <Icon aria-hidden="true" className="size-3.5 text-forest" />}
      {children}
    </p>
  );
}

function Money({ label, value, strong = false, hint }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1">
      <dt className={strong ? 'font-semibold text-ink' : 'text-ink-soft'}>
        {label}
        {hint && <span className="block text-xs font-normal text-muted">{hint}</span>}
      </dt>
      <dd className={`tabular-nums ${strong ? 'font-semibold text-ink' : 'text-ink'}`}>{value}</dd>
    </div>
  );
}

/** Refreshes reservation lists/pages that are open (My Rentals shows the change at once). */
function useRefreshRentals() {
  const queryClient = useQueryClient();
  return () =>
    queryClient?.invalidateQueries({
      predicate: (q) =>
        q.queryKey[0] === 'resource' &&
        q.queryKey.some((k) => /reservation|rental|handover|documents/i.test(String(k))),
    });
}

// ---- action confirmation (cancel / extension request / revised terms) ---------------------

const ACTION_COPY = {
  cancel_reservation: { icon: CircleSlash, confirm: 'Confirm cancellation', overline: 'Cancel' },
  request_extension: { icon: Clock3, confirm: 'Send extension request', overline: 'Extension' },
  accept_extension_revision: {
    icon: Check,
    confirm: 'Accept revised terms',
    overline: 'Revised extension',
  },
};
const ACTION_STATUS = {
  proposed: { label: 'Waiting for your confirmation', tone: 'warning' },
  executing: { label: 'Working…', tone: 'neutral' },
  executed: { label: 'Done', tone: 'positive' },
  cancelled: { label: 'Dismissed', tone: 'neutral' },
  superseded: { label: 'Replaced by updated terms', tone: 'neutral' },
  expired: { label: 'Expired — ask Flo again', tone: 'neutral' },
  failed: { label: 'Not completed', tone: 'negative' },
};
// Same wording as the vendor cards: a closed card always says nothing changed.
const CLOSED_COPY = {
  cancelled: 'You dismissed this proposal before confirming it.',
  superseded: 'A newer proposal replaced this card before it was confirmed.',
  expired: 'This proposal expired before it was confirmed.',
};

function ActionSummary({ action }) {
  const s = action.summary;
  return (
    <>
      {s.period && (
        <p className="mt-1 flex items-center gap-1.5 font-semibold text-ink">
          <CalendarClock aria-hidden="true" className="size-4 text-forest" />
          {s.period}
        </p>
      )}
      {Array.isArray(s.items) && s.items.length > 0 && (
        <p className="mt-1 text-xs break-words text-ink-soft">{s.items.join(', ')}</p>
      )}
      {(s.currentReturnTime || s.newReturnTime) && (
        <dl className="mt-2 grid gap-x-4 gap-y-1 rounded-xl bg-sf-lime-wash p-3 text-xs sm:grid-cols-2">
          {s.currentReturnTime && (
            <div>
              <dt className="text-muted">Current return</dt>
              <dd className="font-semibold text-ink">{s.currentReturnTime}</dd>
            </div>
          )}
          {s.newReturnTime && (
            <div>
              <dt className="text-muted">New return</dt>
              <dd className="font-semibold text-ink">{s.newReturnTime}</dd>
            </div>
          )}
          {s.additionalTime && (
            <div>
              <dt className="text-muted">Extra time</dt>
              <dd className="font-semibold text-ink">{s.additionalTime}</dd>
            </div>
          )}
        </dl>
      )}
      {Array.isArray(s.lines) && s.lines.length > 0 && (
        <ul className="mt-2 divide-y divide-linen" aria-label="Extension charges">
          {s.lines.map((l, i) => (
            <li key={`${l.name}-${i}`} className="flex justify-between gap-3 py-1.5 text-xs">
              <span className="text-ink-soft">
                {l.quantity} × {l.name}
              </span>
              <span className="tabular-nums text-ink">{formatPKR(l.charge)}</span>
            </li>
          ))}
        </ul>
      )}
      <dl className="mt-2 border-t border-linen pt-1.5">
        {Number.isFinite(s.rentalCharge) && (
          <Money label="Rental charge" value={formatPKR(s.rentalCharge)} />
        )}
        {Number.isFinite(s.refundableDeposit) && (
          <Money label="Refundable deposit" value={formatPKR(s.refundableDeposit)} />
        )}
        {s.paid > 0 && <Money label="Paid so far" value={formatPKR(s.paid)} />}
        {Number.isFinite(s.originalCharge) && (
          <Money label="Originally quoted" value={formatPKR(s.originalCharge)} />
        )}
        {Number.isFinite(s.totalCharge) && (
          <Money label="Extension charge" value={formatPKR(s.totalCharge)} strong />
        )}
        {s.lateFees?.total > 0 && <Money label="Late fees" value={formatPKR(s.lateFees.total)} />}
        {Number.isFinite(s.totalDue) && s.totalDue !== s.totalCharge && (
          <Money label="Total due" value={formatPKR(s.totalDue)} strong />
        )}
        {s.depositChange === 0 && <Money label="Deposit change" value="None" />}
      </dl>
      {Array.isArray(s.effects) && (
        <ul className="mt-2 space-y-1 text-xs text-ink-soft" aria-label="What this does">
          {s.effects.map((e) => (
            <li key={e} className="flex gap-1.5">
              <ShieldCheck aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-forest" />
              {e}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function RentalActionCard({ action: initial, nested = false }) {
  const live = useActionState(initial?.id);
  const action = live?.action ?? initial;
  const replacedBy = live?.replacedBy ?? null;
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const refresh = useRefreshRentals();
  if (!action?.id || !action.summary) return null;
  const copy = ACTION_COPY[action.kind] ?? ACTION_COPY.cancel_reservation;
  const status = ACTION_STATUS[action.status] ?? ACTION_STATUS.expired;

  async function run(kind, call) {
    setBusy(kind);
    setError(null);
    try {
      await call();
    } catch (err) {
      const next = err.details?.[0]?.action;
      if (err.status === 409 && next?.id) {
        publishAction(action.id, {
          action: { ...action, status: 'superseded', confirmable: false },
          replacedBy: next,
          notice: 'The terms changed. Review the updated card below.',
        });
      } else {
        setError(err);
        if (err.status === 409 || err.status === 404) {
          actionApi
            .get(action.id)
            .then((r) => publishAction(action.id, { action: r.action }))
            .catch(() => {});
        }
      }
    } finally {
      setBusy(null);
    }
  }

  const confirm = () =>
    run('confirm', async () => {
      const result = await actionApi.confirm(action.id, action.version);
      publishAction(action.id, { action: result.action });
      refresh();
    });
  const dismiss = () =>
    run('dismiss', async () => {
      const result = await actionApi.dismiss(action.id);
      publishAction(action.id, { action: result.action });
    });

  const ref = action.reference;
  return (
    <>
      <CardShell
        label={nested ? 'Updated action' : `${copy.overline} confirmation`}
        tone={action.confirmable ? 'action' : 'default'}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <Overline icon={copy.icon}>{nested ? 'Updated terms' : copy.overline}</Overline>
            <p className="mt-1 font-display text-[0.95rem] font-semibold text-ink">
              {action.summary.title}
            </p>
          </div>
          <StatusBadge tone={status.tone} wrap>
            {status.label}
          </StatusBadge>
        </div>
        <ActionSummary action={action} />
        {live?.notice && (
          <p role="status" className="mt-3 text-xs font-semibold text-warning-ink">
            {live.notice}
          </p>
        )}
        {error && (
          <div className="mt-3">
            <FormMessage>{error.message}</FormMessage>
          </div>
        )}
        {action.status === 'executed' && action.result && (
          <div
            role="status"
            className="mt-3 flex items-start gap-2 rounded-xl border border-success/30 bg-success-soft/60 p-3 font-semibold text-success-ink"
          >
            <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{action.result.message}</span>
          </div>
        )}
        {CLOSED_COPY[action.status] && !live?.notice && (
          <p className="mt-3 text-xs text-ink-soft">{CLOSED_COPY[action.status]}</p>
        )}
        {action.status === 'failed' && action.failure && (
          <p className="mt-3 flex items-start gap-1.5 text-xs text-danger-ink">
            <CircleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            {action.failure.message}
          </p>
        )}
        {action.confirmable && (
          <>
            <p className="mt-3 text-xs text-ink-soft">
              Nothing changes until you confirm. RentFlow checks the rental’s rules again when you
              do.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-2">
              <Button
                size="sm"
                variant={action.kind === 'cancel_reservation' ? 'danger' : 'primary'}
                icon={copy.icon}
                onClick={confirm}
                loading={busy === 'confirm'}
                disabled={Boolean(busy)}
              >
                {copy.confirm}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={dismiss}
                loading={busy === 'dismiss'}
                disabled={Boolean(busy)}
              >
                Not now
              </Button>
            </div>
          </>
        )}
        {RESERVATION_REF.test(ref ?? '') && !action.confirmable && (
          <Link
            {...linkTo(`/account/reservations/${ref}`)}
            className="mt-3 inline-flex min-h-9 items-center gap-1.5 font-semibold text-forest underline underline-offset-4"
          >
            View rental {ref}
          </Link>
        )}
      </CardShell>
      {replacedBy && <RentalActionCard action={replacedBy} nested />}
    </>
  );
}

// ---- rental management card ------------------------------------------------------------------

function TimelineList({ timeline }) {
  if (!timeline) return null;
  const rows = [
    ...timeline.events.map((e) => ({ ...e, done: true })),
    ...timeline.upcoming.map((e) => ({ ...e, done: false })),
  ];
  if (!rows.length) return null;
  return (
    <ol className="mt-3 space-y-0" aria-label="Rental timeline">
      {rows.map((e, i) => (
        <li key={`${e.title}-${i}`} className="relative flex gap-3 pb-2.5 last:pb-0">
          <span
            aria-hidden="true"
            className={`relative z-10 mt-1 size-2.5 shrink-0 rounded-full border-2 ${
              e.done ? 'border-forest bg-forest' : 'border-sage bg-porcelain'
            }`}
          />
          {i < rows.length - 1 && (
            <span
              aria-hidden="true"
              className="absolute top-3.5 left-[4.5px] h-full w-px bg-linen"
            />
          )}
          <div className="min-w-0 text-xs">
            <p className={e.done ? 'font-semibold text-ink' : 'text-ink-soft'}>
              {e.title}
              {!e.done && <span className="sr-only"> (expected)</span>}
            </p>
            {e.time && <p className="text-muted">{e.time}</p>}
          </div>
        </li>
      ))}
    </ol>
  );
}

const EXT_STATUS = {
  pending: 'Waiting for the shop',
  awaiting_customer: 'Revised terms — your answer needed',
  approved: 'Approved',
  rejected: 'Declined by the shop',
  withdrawn: 'Withdrawn',
  expired: 'Expired',
};

export function RentalManagementCard({ card, onFollowUp }) {
  const [show, setShow] = useState(null); // null | 'code' | 'documents'
  const headingId = useId();
  if (!card?.reference || !RESERVATION_REF.test(card.reference)) return null;
  const m = card.money ?? {};
  const ask = (text) => onFollowUp?.(text);
  return (
    <CardShell label={`Rental ${card.reference}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Overline icon={CalendarClock}>Your rental</Overline>
          <Link
            {...linkTo(`/account/reservations/${card.reference}`)}
            id={headingId}
            className="mt-1 inline-block font-display text-[0.95rem] font-semibold text-forest underline-offset-4 hover:underline"
          >
            {card.reference}
          </Link>
        </div>
        <StatusBadge tone={RESERVATION_STATUS_TONES[card.status] ?? 'neutral'} wrap>
          {RESERVATION_STATUS_LABELS[card.status] ?? card.status}
        </StatusBadge>
      </div>

      <dl className="mt-2.5 grid gap-x-4 gap-y-1.5 rounded-xl bg-sf-lime-wash p-3 text-xs sm:grid-cols-2">
        <div>
          <dt className="text-muted">Pickup</dt>
          <dd className="font-semibold text-ink">{card.pickupTime}</dd>
        </div>
        <div>
          <dt className="text-muted">Return</dt>
          <dd className="font-semibold text-ink">
            {card.returnTime}
            {card.originalReturnTime && (
              <span className="block font-normal text-muted">
                originally {card.originalReturnTime}
              </span>
            )}
          </dd>
        </div>
        {card.holdExpiresTime && (
          <div className="sm:col-span-2">
            <dt className="text-muted">
              {card.paymentStage === 'awaiting_payment'
                ? 'Pay the advance by'
                : PAYMENT_OPEN.has(card.paymentStage)
                  ? 'Held until'
                  : 'Shop decision due by'}
            </dt>
            <dd className="font-semibold text-ink">{card.holdExpiresTime}</dd>
          </div>
        )}
        {CUSTOMER_PAYMENT_STAGE[card.paymentStage] && (
          <div className="sm:col-span-2">
            <dt className="text-muted">Advance payment</dt>
            <dd className="font-semibold text-ink">
              {CUSTOMER_PAYMENT_STAGE[card.paymentStage].label}
              {PAYMENT_OPEN.has(card.paymentStage) && (
                <Link
                  {...linkTo(`/checkout/${card.reference}`)}
                  className="ml-2 font-medium text-forest underline underline-offset-2"
                >
                  {CUSTOMER_PAYMENT_STAGE[card.paymentStage].action}
                </Link>
              )}
            </dd>
          </div>
        )}
      </dl>

      <ul className="mt-2.5 space-y-2" aria-label="Rented equipment">
        {card.items.map((i) => (
          <li key={`${i.equipment}-${i.package ?? ''}`} className="flex items-center gap-3">
            <ProductImage
              image={i.image ? { url: i.image } : null}
              alt=""
              ratio="aspect-square"
              sizes="48px"
              className="w-12 shrink-0 rounded-lg"
            />
            <div className="min-w-0">
              <p className="font-semibold break-words text-ink">
                {i.quantity} × {i.name}
              </p>
              {i.package && <p className="text-xs text-muted">Part of {i.package}</p>}
            </div>
          </li>
        ))}
      </ul>

      <dl className="mt-2.5 border-t border-linen pt-1.5">
        <Money label="Rental charge" value={formatPKR(m.rentalCharge)} />
        <Money
          label="Refundable deposit"
          value={formatPKR(m.refundableDeposit)}
          hint="Returned after return and inspection"
        />
        {m.paid > 0 && <Money label="Paid" value={formatPKR(m.paid)} />}
        {m.paymentStatus === 'none' ? (
          <Money label="Payments" value="Nothing charged yet" />
        ) : (
          <Money
            label={m.paymentStatus === 'credit' ? 'Credit' : 'Outstanding'}
            value={m.paymentStatus === 'settled' ? 'Settled' : formatPKR(Math.abs(m.balance ?? 0))}
            strong
          />
        )}
      </dl>

      {card.reason && (
        <p className="mt-2 text-xs text-danger-ink">Reason given by the shop: {card.reason}</p>
      )}

      {card.extensionRequests?.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-semibold text-ink">Extension requests</p>
          <ul className="mt-1 space-y-1 text-xs" aria-label="Extension requests">
            {card.extensionRequests.map((e) => (
              <li key={e.id} className="flex flex-wrap justify-between gap-2">
                <span className="text-ink-soft">
                  To {e.newReturnTime} · {EXT_STATUS[e.status] ?? e.status}
                </span>
                <span className="tabular-nums text-ink">
                  {e.revisedCharge !== null && e.revisedCharge !== undefined
                    ? `${formatPKR(e.charge)} → ${formatPKR(e.revisedCharge)}`
                    : formatPKR(e.charge)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <TimelineList timeline={card.timeline} />

      <div className="mt-3 flex flex-wrap gap-2" aria-label={`Actions for ${card.reference}`}>
        {card.handover && (
          <Button
            size="sm"
            variant={show === 'code' ? 'primary' : 'secondary'}
            icon={QrCode}
            aria-expanded={show === 'code'}
            onClick={() => setShow(show === 'code' ? null : 'code')}
          >
            {card.handover === 'pickup' ? 'Pickup code' : 'Return code'}
          </Button>
        )}
        <Button
          size="sm"
          variant={show === 'documents' ? 'primary' : 'secondary'}
          icon={FileText}
          aria-expanded={show === 'documents'}
          onClick={() => setShow(show === 'documents' ? null : 'documents')}
        >
          Invoices &amp; receipts
        </Button>
        {card.permitted?.acceptRevisedExtension && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => ask(`Accept the revised extension terms for ${card.reference}`)}
          >
            Review revised terms
          </Button>
        )}
        {card.permitted?.requestExtension && (
          <Button
            size="sm"
            variant="secondary"
            icon={Clock3}
            onClick={() => ask(`I want to extend ${card.reference}`)}
          >
            Request extension
          </Button>
        )}
        {card.permitted?.repeat && (
          <Button
            size="sm"
            variant="secondary"
            icon={Repeat2}
            onClick={() => ask(`Repeat ${card.reference} for new dates`)}
          >
            Rent again
          </Button>
        )}
        {card.permitted?.cancel && (
          <Button
            size="sm"
            variant="ghost"
            icon={CircleSlash}
            onClick={() => ask(`Cancel ${card.reference}`)}
          >
            Cancel rental
          </Button>
        )}
      </div>

      {show === 'code' && (
        <div className="mt-3 [&_.rf-panel]:rounded-xl [&_.rf-panel]:border [&_.rf-panel]:border-linen [&_.rf-panel]:p-3">
          <HandoverPass embedded reservation={{ reference: card.reference, status: card.status }} />
        </div>
      )}
      {show === 'documents' && (
        <div className="mt-3">
          <RentalDocuments
            load={(options) => customerOperationsApi.documents(card.reference, options)}
            urlFor={(number) => customerOperationsApi.documentUrl(card.reference, number)}
            cacheKey={['ai', card.reference]}
          />
        </div>
      )}
    </CardShell>
  );
}

// ---- equipment substitution --------------------------------------------------------------------

const WHY = {
  unavailable: 'Not available for your dates',
  insufficient_quantity: 'Not enough units for your dates',
  over_budget: 'Over your budget',
  no_longer_offered: 'No longer offered',
  unsuitable: 'May not suit your needs',
};
const COMPAT = {
  confirmed: { label: 'Compatible (catalogue)', tone: 'positive' },
  unknown: { label: 'Compatibility unknown', tone: 'neutral' },
  different: { label: 'Different mount', tone: 'warning' },
  conflict: { label: 'May not fit your other gear', tone: 'negative' },
};

function Alternative({ alt, original, proposalId, onReplaced }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const e = alt.equipment;
  const compat = COMPAT[alt.compatibility?.status] ?? COMPAT.unknown;
  const canReplace = Boolean(proposalId) && alt.fullyAvailable === true;

  async function replace() {
    setBusy(true);
    setError(null);
    try {
      const result = await proposalApi.revise(proposalId, {
        replace: { from: { kind: 'equipment', slug: original.equipment }, to: e.equipment },
      });
      onReplaced(result.proposal, e.name);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="rounded-xl border border-linen bg-white p-3">
      <div className="flex gap-3">
        <ProductImage
          image={e.primaryImage ? { url: e.primaryImage } : null}
          alt=""
          ratio="aspect-square"
          sizes="64px"
          className="w-16 shrink-0 rounded-lg"
        />
        <div className="min-w-0 flex-1">
          <Link
            to={`/equipment/${e.equipment}`}
            className="font-semibold break-words text-ink underline-offset-4 hover:underline"
          >
            {e.name}
          </Link>
          <div className="mt-1 flex flex-wrap gap-1.5">
            <StatusBadge tone={compat.tone} wrap>
              {compat.label}
            </StatusBadge>
            {alt.availableQuantity !== null && alt.availableQuantity !== undefined && (
              <StatusBadge tone={alt.fullyAvailable ? 'positive' : 'negative'} wrap>
                {alt.fullyAvailable
                  ? `${alt.availableQuantity} available`
                  : `Only ${alt.availableQuantity} of ${alt.requestedQuantity} available`}
              </StatusBadge>
            )}
          </div>
        </div>
      </div>
      {alt.matchedSpecs?.length > 0 && (
        <ul
          className="mt-2 flex flex-wrap gap-1.5"
          aria-label={`Matching specifications of ${e.name}`}
        >
          {alt.matchedSpecs.map((s) => (
            <li
              key={`${s.key}-${s.value}`}
              className="rounded-full bg-sf-lime-wash px-2.5 py-0.5 text-xs text-ink-soft"
            >
              {s.key}: {s.value}
              {s.same && <span className="sr-only"> (same as requested)</span>}
            </li>
          ))}
        </ul>
      )}
      <dl className="mt-2 grid grid-cols-2 gap-x-3 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-muted">Daily rate</dt>
          <dd className="tabular-nums text-ink">
            {formatPKR(e.pricing.dailyRate)}{' '}
            <span className="text-muted">({signedDiff(alt.dailyRateDifference)})</span>
          </dd>
        </div>
        {alt.rentalChargeDifference !== null && alt.rentalChargeDifference !== undefined && (
          <div>
            <dt className="text-muted">Rental for your dates</dt>
            <dd className="tabular-nums text-ink">{signedDiff(alt.rentalChargeDifference)}</dd>
          </div>
        )}
        <div>
          <dt className="text-muted">Deposit</dt>
          <dd className="tabular-nums text-ink">{signedDiff(alt.depositDifference)}</dd>
        </div>
      </dl>
      {alt.compatibility?.note && (
        <p className="mt-1.5 text-xs text-ink-soft">{alt.compatibility.note}</p>
      )}
      {error && (
        <div className="mt-2">
          <FormMessage>{error.message}</FormMessage>
        </div>
      )}
      {canReplace && (
        <Button
          size="sm"
          className="mt-2.5"
          icon={ArrowRightLeft}
          loading={busy}
          onClick={replace}
          aria-label={`Replace in my request with ${e.name}`}
        >
          Replace in my request
        </Button>
      )}
    </li>
  );
}

export function SubstitutionCard({ substitution }) {
  const [replaced, setReplaced] = useState(null);
  const o = substitution?.original;
  if (!o?.equipment) return null;
  const alternatives = substitution.alternatives ?? [];
  const onReplaced = (proposal, name) => {
    // The open request card (either chat) now shows the re-quoted terms underneath.
    publishProposal(substitution.proposalId, {
      superseded: true,
      replacedBy: proposal,
      notice: `${o.name} was replaced with ${name}. Review the updated terms below and confirm them.`,
    });
    setReplaced(name);
  };
  return (
    <CardShell label="Alternative equipment">
      <Overline icon={ArrowRightLeft}>Alternative equipment</Overline>
      <div className="mt-2 flex items-center gap-3 rounded-xl bg-sf-lime-wash p-2.5">
        <ProductImage
          image={o.image ? { url: o.image } : null}
          alt=""
          ratio="aspect-square"
          sizes="48px"
          className="w-12 shrink-0 rounded-lg"
        />
        <div className="min-w-0">
          <p className="font-semibold break-words text-ink">
            {o.requestedQuantity} × {o.name}
          </p>
          <p className="flex items-center gap-1 text-xs text-warning-ink">
            <TriangleAlert aria-hidden="true" className="size-3.5" />
            {WHY[substitution.reason] ?? WHY.unsuitable}
            {o.availableQuantity !== null &&
              o.availableQuantity !== undefined &&
              ['unavailable', 'insufficient_quantity'].includes(substitution.reason) &&
              ` (${o.availableQuantity} free)`}
          </p>
        </div>
      </div>
      {substitution.period && (
        <p className="mt-2 text-xs text-muted">Checked for {substitution.period}</p>
      )}
      {substitution.packageDependency && (
        <p className="mt-2 text-xs text-ink-soft">
          This item is part of {substitution.packageDependency.package ?? 'a package'}. Packages are
          fixed by the shop, so it cannot be swapped on its own.
        </p>
      )}
      {replaced ? (
        <p
          role="status"
          className="mt-3 flex items-start gap-2 rounded-xl border border-success/30 bg-success-soft/60 p-3 font-semibold text-success-ink"
        >
          <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          Replaced with {replaced}. The request was re-checked — confirm the updated terms on the
          request card.
        </p>
      ) : alternatives.length === 0 || substitution.noSuitable ? (
        <p className="mt-3 text-sm text-ink-soft" role="status">
          {alternatives.length === 0
            ? 'No catalogue item does the same job. Try other dates or a smaller quantity.'
            : 'The closest matches are not available in the quantity you need for these dates.'}
        </p>
      ) : null}
      {!replaced && alternatives.length > 0 && (
        <ul className="mt-3 space-y-2.5" aria-label="Alternatives">
          {alternatives.map((alt) => (
            <Alternative
              key={alt.equipment.equipment}
              alt={alt}
              original={o}
              proposalId={substitution.proposalId}
              onReplaced={onReplaced}
            />
          ))}
        </ul>
      )}
      <p className="mt-2.5 text-xs text-muted">
        Nothing is replaced until you choose. Compatibility is shown only when the catalogue states
        it.
      </p>
    </CardShell>
  );
}
