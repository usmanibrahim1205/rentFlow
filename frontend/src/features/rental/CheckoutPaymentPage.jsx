import {
  ArrowLeft,
  Check,
  CircleAlert,
  CircleCheck,
  Clock,
  Copy,
  Hourglass,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import ConfirmButton from '../../components/ui/ConfirmButton.jsx';
import Link from '../../components/ui/Link.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import Notice from '../../components/ui/Notice.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formatPKR } from '../../lib/format.js';
import { formatTime } from '../../lib/time.js';
import ReceiptUpload from './ReceiptUpload.jsx';
import { rentalApi } from './rental.api.js';

/** States in which the customer can still pay (the timer is running). */
const OPEN = new Set(['awaiting_payment', 'verifying', 'manual_verification']);
const POLL_MS = 15_000;
const READ_POLL_MS = 2_500;
const READING = new Set(['queued', 'pending']);
const PANEL = 'rounded-xl border border-linen bg-porcelain p-4 sm:p-5';

const HEADINGS = {
  awaiting_payment: {
    title: 'Pay the advance to confirm your booking',
    lead: 'Your equipment is held while you pay. The booking is confirmed automatically once your payment is verified.',
  },
  manual_verification: {
    title: 'Pay the advance to confirm your booking',
    lead: 'Your equipment is held while you pay. The rental team verifies this payment and confirms your booking.',
  },
  verifying: {
    title: 'We are verifying your payment',
    lead: 'Your receipt was received. The booking is confirmed as soon as the payment is matched — you do not need to stay on this page.',
  },
  needs_review: {
    title: 'Your payment is being reviewed',
    lead: 'The rental team is checking this payment by hand. You will be notified of the outcome.',
  },
  confirmed: {
    title: 'Your booking is confirmed',
    lead: 'Your advance has been credited to your refundable deposit. See you at pickup.',
  },
  expired: {
    title: 'This payment window has ended',
    lead: 'No verified payment arrived in time, so the equipment was released.',
  },
  cancelled: {
    title: 'This booking was cancelled',
    lead: 'The hold has ended and the equipment was released.',
  },
};

/** Remaining milliseconds, from the server's deadline corrected for clock skew. */
function useRemaining(view, receivedAt) {
  const [now, setNow] = useState(() => Date.now());
  const deadline = view?.deadline ?? null;
  useEffect(() => {
    if (!deadline) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [deadline]);
  if (!deadline) return null;
  const skew = new Date(view.serverTime).getTime() - receivedAt;
  return Math.max(0, new Date(deadline).getTime() - (now + skew));
}

const clock = (ms) => {
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = String(total % 60).padStart(2, '0');
  return `${m}:${s}`;
};

function CopyValue({ label, value, mono = true, large = false }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(String(value));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="text-xs font-medium text-muted">{label}</p>
        <p
          className={`break-all text-ink ${mono ? 'font-mono' : ''} ${
            large
              ? 'mt-0.5 font-manrope text-[1.75rem] leading-tight font-bold tracking-[-0.01em] tabular-nums sm:text-[2rem]'
              : 'mt-0.5 text-[0.9375rem] font-semibold'
          }`}
        >
          {value}
        </p>
      </div>
      <button
        type="button"
        onClick={copy}
        className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-md border border-linen bg-porcelain px-3 text-sm font-semibold text-forest transition-colors hover:border-sf-line-hover hover:bg-sf-hover"
        aria-label={`Copy ${label.toLowerCase()}`}
      >
        {copied ? (
          <Check aria-hidden="true" className="size-4" />
        ) : (
          <Copy aria-hidden="true" className="size-4" />
        )}
        <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
      </button>
    </div>
  );
}

function Countdown({ remaining, deadline, grace }) {
  const urgent = remaining < 5 * 60 * 1000;
  return (
    <div
      className={`sticky top-[calc(var(--sf-header-h)+0.5rem)] z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl px-4 py-3 lg:static ${
        urgent ? 'bg-warning-soft text-warning-ink' : 'bg-forest text-on-brand'
      }`}
      role="timer"
      aria-live="off"
    >
      <p className="flex items-center gap-2 text-sm font-medium">
        <Clock aria-hidden="true" className="size-4" />
        {grace ? 'Extra time while we verify' : 'Equipment held for'}
      </p>
      <p className="text-sm">
        <span className="font-manrope text-xl font-bold tabular-nums">{clock(remaining)}</span>
        <span className={urgent ? '' : 'text-sf-on-dark'}> · until {formatTime(deadline)} PKT</span>
      </p>
    </div>
  );
}

function PaymentInstructions({ view }) {
  const { amounts, payee } = view;
  return (
    <section aria-labelledby="pay-heading" className={PANEL}>
      <h2 id="pay-heading" className="text-[0.9375rem] font-bold text-ink">
        Send this exact amount to our NayaPay account
      </h2>
      <div className="mt-2 divide-y divide-linen">
        <CopyValue label="Amount to send (PKR)" value={amounts.payableNow} large />
        {payee && (
          <>
            <CopyValue label="Account title" value={payee.title} mono={false} />
            <CopyValue label="NayaPay account" value={payee.account} />
            {payee.iban && <CopyValue label="IBAN" value={payee.iban} />}
          </>
        )}
      </div>
      {amounts.topUp > 0 && (
        <p className="mt-3 rounded-lg bg-sf-lime-wash px-3.5 py-3 text-sm text-ink-soft">
          <span className="font-semibold text-ink tabular-nums">
            {formatPKR(amounts.minimumAdvance)}
          </span>{' '}
          minimum advance +{' '}
          <span className="font-semibold text-ink tabular-nums">{formatPKR(amounts.topUp)}</span>{' '}
          booking code amount. The extra {formatPKR(amounts.topUp)} is not a fee: it is credited to
          your refundable deposit and lets us recognise your transfer.
        </p>
      )}
      <ul className="mt-4 space-y-1.5 text-sm text-ink-soft">
        <li>Send the amount exactly — a different amount has to be checked by hand.</li>
        <li>Send it in one transfer and keep the receipt or screenshot.</li>
      </ul>
    </section>
  );
}

function Summary({ view, onCancel }) {
  const { amounts } = view;
  const cancellable = ['awaiting_payment', 'manual_verification'].includes(view.state);
  return (
    <aside
      aria-labelledby="summary-heading"
      className="lg:sticky lg:top-[calc(var(--sf-header-h)+1rem)] lg:self-start"
    >
      <div className="overflow-hidden rounded-xl border border-linen bg-porcelain shadow-card">
        <h2
          id="summary-heading"
          className="border-b border-linen px-4 py-4 text-[0.9375rem] font-bold text-ink sm:px-5"
        >
          Payment summary
        </h2>
        <dl className="space-y-2 px-4 py-4 text-sm sm:px-5">
          <div className="flex justify-between gap-4">
            <dt className="text-ink-soft">Rental charges</dt>
            <dd className="tabular-nums">{formatPKR(amounts.rentalCharges)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-ink-soft">Refundable deposit</dt>
            <dd className="tabular-nums">{formatPKR(amounts.depositRequired)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-ink-soft">Minimum advance (half the deposit)</dt>
            <dd className="tabular-nums">{formatPKR(amounts.minimumAdvance)}</dd>
          </div>
          <div className="flex justify-between gap-4 border-t border-linen pt-2 font-semibold text-ink">
            <dt>{view.state === 'confirmed' ? 'Advance paid' : 'Pay now'}</dt>
            <dd className="tabular-nums">{formatPKR(amounts.payableNow)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-ink-soft">Remaining balance at pickup</dt>
            <dd className="tabular-nums">{formatPKR(amounts.balanceAfterAdvance)}</dd>
          </div>
        </dl>
        <p className="flex gap-2 border-t border-linen bg-ivory/60 px-4 py-3.5 text-xs text-muted sm:px-5">
          <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-forest" />
          The advance is part of your security deposit, refunded after the equipment is returned and
          inspected.
        </p>
        {cancellable && (
          <div className="border-t border-linen px-4 py-3.5 sm:px-5">
            <ConfirmButton
              variant="small"
              confirmLabel="Cancel booking"
              prompt="Release the equipment?"
              onConfirm={onCancel}
            >
              Cancel this booking
            </ConfirmButton>
          </div>
        )}
      </div>
    </aside>
  );
}

/**
 * `/checkout/:reference` — prepaid checkout. Every state and time comes from the
 * server; refreshing, leaving or reopening never resets the hold or creates a booking,
 * and nothing here can mark a payment as made.
 */
export default function CheckoutPaymentPage() {
  const { reference } = useParams({ strict: false });
  const queryClient = useQueryClient();
  const queryKey = ['checkout-payment', reference];
  const [actionError, setActionError] = useState('');

  // The server time travels with the data, so the countdown stays exact even when a
  // cached copy is shown first. Polls while the booking can still change, and again
  // whenever the customer comes back to the tab.
  const query = useQuery({
    queryKey,
    queryFn: async ({ signal }) => {
      const { payment } = await rentalApi.payment(reference, { signal });
      return { view: payment, receivedAt: Date.now() };
    },
    // Faster while a receipt is being read, so its details appear promptly.
    refetchInterval: (q) => {
      const v = q.state.data?.view;
      if (v?.receipts?.items?.some((r) => READING.has(r.extraction?.status))) return READ_POLL_MS;
      return OPEN.has(v?.state) ? POLL_MS : false;
    },
    refetchOnWindowFocus: 'always',
  });
  const data = query.data ?? null;
  const view = data?.view ?? null;
  const open = Boolean(view && OPEN.has(view.state));
  const remaining = useRemaining(view, data?.receivedAt ?? 0);
  const { refetch } = query;

  // At the deadline, ask the server for the outcome instead of guessing it.
  useEffect(() => {
    if (!open || remaining === null) return undefined;
    const timer = setTimeout(() => refetch(), remaining + 1500);
    return () => clearTimeout(timer);
    // Re-arm only when the deadline changes, not every second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, view?.deadline, refetch]);

  const showView = (payment) =>
    queryClient.setQueryData(queryKey, { view: payment, receivedAt: Date.now() });

  async function cancel() {
    setActionError('');
    try {
      const { payment } = await rentalApi.cancelPayment(reference);
      queryClient.setQueryData(queryKey, { view: payment, receivedAt: Date.now() });
    } catch (e) {
      setActionError(e.message);
      refetch();
    }
  }

  const back = (
    <Link
      to={`/account/reservations/${reference}`}
      className="inline-flex min-h-8 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-ink hover:underline"
    >
      <ArrowLeft aria-hidden="true" className="size-4" />
      Booking details
    </Link>
  );

  if (query.isError && !view) {
    return (
      <div className="space-y-4 pt-4 sm:pt-6">
        {back}
        <LoadError error={query.error} onRetry={() => refetch()} what="this payment" />
      </div>
    );
  }
  if (!view) return <LoadingState label="Loading payment" />;

  const heading = HEADINGS[view.state] ?? HEADINGS.confirmed;
  const showInstructions = open && view.state !== 'verifying';

  return (
    <div className="pt-4 pb-10 sm:pt-6">
      {back}
      <header className="pt-3 pb-4 sm:pb-5">
        <p className="font-mono text-[0.75rem] font-medium tracking-wide text-muted">
          Booking {view.reference}
        </p>
        <h1 className="mt-1.5 font-manrope text-[1.625rem] leading-tight font-bold tracking-[-0.02em] text-ink sm:text-[2.125rem]">
          {heading.title}
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm text-ink-soft sm:text-[0.9375rem]">{heading.lead}</p>
      </header>

      <div className="grid gap-5 border-t border-linen pt-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:gap-8">
        <div className="min-w-0 space-y-4">
          {open && remaining > 0 && (
            <Countdown
              remaining={remaining}
              deadline={view.deadline}
              grace={Boolean(view.graceUntil)}
            />
          )}
          {open && remaining === 0 && (
            <Notice tone="neutral" icon={Hourglass} role="status">
              Checking the latest status…
            </Notice>
          )}
          {actionError && (
            <Notice tone="danger" icon={CircleAlert} role="alert">
              {actionError}
            </Notice>
          )}

          {showInstructions && <PaymentInstructions view={view} />}
          {view.state === 'verifying' && (
            <Notice tone="info" icon={Hourglass} role="status" title="Verification in progress">
              We match your receipt with the payment received in our account. This page updates by
              itself.
            </Notice>
          )}
          {view.state === 'needs_review' && (
            <Notice
              tone="warning"
              icon={CircleAlert}
              role="status"
              title="Checked by the rental team"
            >
              Your payment could not be matched automatically (for example a different amount). The
              team will confirm or contact you; there is nothing more to send.
            </Notice>
          )}
          {view.state === 'confirmed' && (
            <Notice tone="success" icon={CircleCheck} role="status" title="Booking confirmed">
              You will receive the usual confirmation message with pickup details.
            </Notice>
          )}
          {view.state === 'expired' && (
            <Notice tone="warning" icon={CircleAlert} role="status" title="If you already paid">
              Do not send the payment again. A payment that arrives late is reviewed by the rental
              team and refunded if the booking cannot go ahead.
            </Notice>
          )}
          {view.mode === 'prepaid' && (open || view.receipts.count > 0) && (
            <ReceiptUpload view={view} onView={showView} />
          )}

          {!open && (
            <div className="flex flex-wrap gap-2">
              <Link
                to={`/account/reservations/${view.reference}`}
                className={buttonClass('primary')}
              >
                View booking
              </Link>
              {['expired', 'cancelled'].includes(view.state) && (
                <Link to="/equipment" className={buttonClass('secondary')}>
                  Browse equipment
                </Link>
              )}
            </div>
          )}
        </div>

        <Summary view={view} onCancel={cancel} />
      </div>
    </div>
  );
}
