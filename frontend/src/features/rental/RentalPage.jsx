import { ArrowRight, CalendarRange, Lock, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import QuantityStepper from '../../components/form/QuantityStepper.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import { buttonClass } from '../../components/ui/styles.js';
import { formatPKR } from '../../lib/format.js';
import { checkPeriod, formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { STICKY_PANEL_CLASS, useStickyPanel } from '../../lib/useStickyPanel.js';
import AssistantEntry from '../assistant/AssistantEntry.jsx';
import { cartContext } from '../assistant/assistant.api.js';
import { useAuth } from '../auth/AuthContext.js';
import ProductImage from '../catalog/ProductImage.jsx';
import JoinWaitlistButton from '../notifications/JoinWaitlistButton.jsx';
import PeriodPicker from './PeriodPicker.jsx';
import QuoteBreakdown from './QuoteBreakdown.jsx';
import { rentalApi } from './rental.api.js';
import { toSelection, useRentalCart } from './RentalCartContext.js';

const RETRYABLE = new Set([
  'NETWORK_ERROR',
  'TIMEOUT',
  'TRY_AGAIN',
  'HTTP_ERROR',
  'INTERNAL_ERROR',
]);

function SelectionRow({ entry, kind, onQuantity, onRemove, unavailable }) {
  const href = kind === 'packages' ? `/packages/${entry.slug}` : `/equipment/${entry.slug}`;
  return (
    <li
      className={`flex items-center gap-3 rounded-lg border bg-sf-card p-2.5 transition-colors sm:gap-4 ${
        unavailable ? 'border-danger/35' : 'border-linen hover:border-sf-line-hover'
      }`}
    >
      <ProductImage
        image={entry.image ? { url: entry.image } : null}
        alt=""
        ratio="aspect-square"
        fit="contain"
        sizes="80px"
        className="w-16 shrink-0 rounded-md bg-sf-well sm:w-20 [&_span]:hidden"
      />
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="text-[0.6875rem] font-medium text-muted">
            {kind === 'packages' ? 'Rental package' : 'Equipment'}
          </p>
          <Link
            {...linkTo(href)}
            className="rounded-xs text-sm font-semibold break-words text-ink underline-offset-4 hover:underline sm:text-[0.9375rem]"
          >
            {entry.name}
          </Link>
          {unavailable && (
            <p className="mt-1 text-xs font-medium text-danger-ink">
              Not available in this quantity for your dates
            </p>
          )}
        </div>
        <div className="flex items-center gap-1">
          <QuantityStepper
            label={`Quantity of ${entry.name}`}
            showLabel={false}
            max={20}
            value={entry.quantity}
            onChange={onQuantity}
          />
          <IconButton
            icon={Trash2}
            label={`Remove ${entry.name}`}
            size="sm"
            className="rounded-md hover:bg-danger-soft hover:text-danger-ink max-lg:size-11"
            onClick={onRemove}
          />
        </div>
      </div>
    </li>
  );
}

/** Numbered step heading used by the three cart sections. */
function Step({ n, id, children, aside }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 id={id} className="flex items-center gap-2.5 text-[0.9375rem] font-bold text-ink">
        <span
          aria-hidden="true"
          className="inline-flex size-6 items-center justify-center rounded-md bg-sf-lime-soft text-xs font-bold text-forest tabular-nums"
        >
          {n}
        </span>
        {children}
      </h2>
      {aside}
    </div>
  );
}

const PANEL = 'rounded-xl border border-linen bg-porcelain p-4 sm:p-5';

/** How this quotation gets confirmed (from the server: prepaid checkout or shop approval). */
const paymentKind = (quote) =>
  quote?.payment?.mode !== 'prepaid'
    ? 'request'
    : quote.payment.verification === 'none'
      ? 'instant'
      : 'prepaid';

const SUBMIT_COPY = {
  request: {
    label: 'Submit reservation request',
    note: () =>
      'This sends a request — it is not confirmed yet. Your equipment is held for a limited time while the rental team confirms it. No payment is taken online; the deposit is refunded after return and inspection.',
  },
  prepaid: {
    label: 'Reserve and continue to payment',
    note: (quote) =>
      `Your equipment is held for ${quote.payment.holdMinutes} minutes while you send the advance. The booking is confirmed once the payment is verified; the deposit is refunded after return and inspection.`,
  },
  instant: {
    label: 'Confirm booking',
    note: () =>
      'No advance payment is needed for this selection, so the booking is confirmed straight away.',
  },
};

/**
 * Rental review: common period, selected items, live quotation and
 * submission. Prices and availability always come from the API.
 */
export default function RentalPage() {
  const cart = useRentalCart();
  const { status: authStatus, user } = useAuth();
  const navigate = useNavigate();
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [problem, setProblem] = useState(null); // { message, details? }
  // One idempotency key per reviewed quotation: retries of the same submission
  // reuse it (the server returns the same reservation), a new quote gets a new one.
  const submission = useRef({ version: null, key: null });
  // The quotation moves with the page until its bottom is in view, then sticks.
  const quotePanelRef = useStickyPanel(!cart.isEmpty);

  const period = checkPeriod(cart.period);
  const ready = period.valid && !cart.isEmpty;
  const selection = ready ? toSelection(cart, period) : null;

  const quoteResource = useResource(
    (signal) =>
      ready ? rentalApi.quote(selection, { signal }).then((r) => r.quote) : Promise.resolve(null),
    ['rental-quote', JSON.stringify(selection)],
  );
  const quote = quoteResource.data && ready ? quoteResource.data : null;
  const quoteIsCurrent = quoteResource.status === 'success' && quote;
  const unavailableSlugs = new Set(
    (quote?.availability ?? []).filter((a) => !a.available).map((a) => a.equipment.slug),
  );

  function edit(action) {
    setProblem(null);
    action();
  }

  async function submit() {
    if (!quoteIsCurrent || !quote.available || submitting) return;
    if (submission.current.version !== quote.quoteVersion) {
      submission.current = { version: quote.quoteVersion, key: crypto.randomUUID() };
    }
    setSubmitting(true);
    setProblem(null);
    try {
      const { reservation } = await rentalApi.createReservation(
        { ...selection, quoteVersion: quote.quoteVersion, customerNotes: notes.trim() },
        submission.current.key,
      );
      cart.clear();
      // Prepaid bookings continue to payment; replace so Back never resubmits the cart.
      if (reservation.payment && reservation.status === 'pending_confirmation') {
        navigate({ to: `/checkout/${reservation.reference}`, replace: true });
      } else {
        navigate({
          to: `/account/reservations/${reservation.reference}`,
          state: { justCreated: true },
        });
      }
    } catch (error) {
      setSubmitting(false);
      if (error.code === 'QUOTE_CHANGED' && error.details?.quote) {
        quoteResource.setData(error.details.quote);
        setProblem({
          message:
            'Prices changed since your quotation. Review the updated total below, then submit again.',
        });
      } else if (error.code === 'INSUFFICIENT_AVAILABILITY' || error.code === 'ITEMS_UNAVAILABLE') {
        quoteResource.reload();
        setProblem({
          message: 'Some equipment is no longer available for these dates.',
          details: (error.details ?? []).map((d) => d.message),
          waitlist: error.code === 'INSUFFICIENT_AVAILABILITY',
        });
      } else if (error.code === 'UNAUTHENTICATED') {
        navigate({ to: '/login', state: { from: { pathname: '/rental' } } });
      } else if (RETRYABLE.has(error.code)) {
        setProblem({
          message:
            'We could not confirm that your reservation was received. Submitting again is safe — you will not be booked twice.',
        });
      } else {
        setProblem({
          message:
            error.code === 'PAYMENT_AMOUNTS_EXHAUSTED'
              ? 'Many bookings are being paid for right now. Nothing was reserved — please try again in a few minutes.'
              : error.message,
        });
      }
    }
  }

  if (cart.isEmpty) {
    return (
      <div className="pt-4 sm:pt-8">
        <p className="text-[0.6875rem] font-bold tracking-[0.16em] text-muted uppercase">
          Rental cart
        </p>
        <h1 className="mt-1.5 font-manrope text-[1.75rem] leading-tight font-bold tracking-[-0.02em] text-ink sm:text-[2.125rem]">
          Your rental
        </h1>
        <div className="mt-6">
          <EmptyState
            title="Nothing selected yet"
            action={
              <div className="flex flex-wrap justify-center gap-3">
                <Link to="/equipment" className={buttonClass('primary')}>
                  Browse equipment
                </Link>
                <Link to="/packages" className={buttonClass('secondary')}>
                  Browse packages
                </Link>
              </div>
            }
          >
            Add equipment or a rental package, then choose your dates here.
          </EmptyState>
        </div>
      </div>
    );
  }

  const lineCount = cart.items.length + cart.packages.length;

  return (
    <div className="pt-4 pb-4 sm:pt-6">
      <header className="pb-4 sm:pt-2 sm:pb-5">
        <p className="text-[0.6875rem] font-bold tracking-[0.16em] text-muted uppercase">
          Rental cart
        </p>
        <h1 className="mt-1.5 font-manrope text-[1.75rem] leading-tight font-bold tracking-[-0.02em] text-ink sm:text-[2.125rem]">
          Your rental
        </h1>
        <p className="mt-1.5 max-w-2xl text-sm text-ink-soft sm:text-[0.9375rem]">
          One pickup and return time applies to everything in this reservation. Prices and
          availability below are checked live for your dates.
        </p>
      </header>

      <div className="grid gap-6 border-t border-linen pt-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
        <div className="min-w-0 space-y-5">
          <section aria-labelledby="period-heading" className={PANEL}>
            <Step n={1} id="period-heading">
              Rental period
            </Step>
            <div className="mt-4">
              <PeriodPicker period={cart.period} onChange={(p) => edit(() => cart.setPeriod(p))} />
            </div>
          </section>

          <section aria-labelledby="items-heading" className={PANEL}>
            <Step
              n={2}
              id="items-heading"
              aside={
                <Link
                  to="/equipment"
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-md px-2 text-sm font-semibold text-forest transition-colors hover:bg-sf-hover"
                >
                  <Plus aria-hidden="true" className="size-4" />
                  Add more equipment
                </Link>
              }
            >
              Selected items{' '}
              <span className="text-sm font-medium text-muted tabular-nums">({lineCount})</span>
            </Step>
            <ul className="mt-3 space-y-2">
              {cart.items.map((entry) => (
                <SelectionRow
                  key={`i-${entry.slug}`}
                  entry={entry}
                  kind="items"
                  unavailable={unavailableSlugs.has(entry.slug)}
                  onQuantity={(n) => edit(() => cart.setQuantity('items', entry.slug, n))}
                  onRemove={() => edit(() => cart.remove('items', entry.slug))}
                />
              ))}
              {cart.packages.map((entry) => (
                <SelectionRow
                  key={`p-${entry.slug}`}
                  entry={entry}
                  kind="packages"
                  onQuantity={(n) => edit(() => cart.setQuantity('packages', entry.slug, n))}
                  onRemove={() => edit(() => cart.remove('packages', entry.slug))}
                />
              ))}
            </ul>

            {user?.role !== 'vendor' && (
              <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg border border-sf-lime-soft bg-sf-lime-wash px-4 py-3.5">
                <p className="flex min-w-48 flex-1 items-start gap-2.5 text-sm text-ink-soft">
                  <span
                    aria-hidden="true"
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-forest text-sf-lime"
                  >
                    <Sparkles strokeWidth={1.8} className="size-3.5" />
                  </span>
                  <span>
                    Not sure you have everything? Ask RentFlow to review this selection. Nothing is
                    added automatically.
                  </span>
                </p>
                <div className="flex flex-wrap gap-2" aria-label="Assistant">
                  <AssistantEntry
                    prompt="Check my rental selection for missing essentials."
                    context={{ intent: 'missing_essentials', selection: cartContext(cart) }}
                  >
                    Check missing essentials
                  </AssistantEntry>
                  <AssistantEntry
                    prompt="Build a complete rental package around my selection for: "
                    context={{ intent: 'package', selection: cartContext(cart) }}
                  >
                    Build a package with AI
                  </AssistantEntry>
                </div>
              </div>
            )}
          </section>

          <section aria-labelledby="notes-heading" className={PANEL}>
            <Step n={3} id="notes-heading">
              Notes
            </Step>
            <TextAreaField
              className="mt-4"
              label="Notes for the rental team (optional)"
              name="customerNotes"
              rows={3}
              maxLength={1000}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </section>
        </div>

        <section
          ref={quotePanelRef}
          aria-labelledby="quote-heading"
          className={`min-w-0 ${STICKY_PANEL_CLASS}`}
        >
          <div className="overflow-hidden rounded-xl border border-linen bg-porcelain shadow-card">
            <div className="border-b border-linen px-4 py-4 sm:px-5">
              <h2 id="quote-heading" className="text-[0.9375rem] font-bold text-ink">
                Quotation
              </h2>
              {period.valid ? (
                <p className="mt-1.5 inline-flex flex-wrap items-center gap-1.5 rounded-md bg-sf-lime-soft px-2 py-1 text-[0.8125rem] font-medium text-forest tabular-nums">
                  <CalendarRange aria-hidden="true" className="size-3.5" />
                  {formatDateTime(period.startAt)}
                  <ArrowRight aria-label="to" className="mx-1.5 inline size-3.5 align-[-2px]" />
                  {formatDateTime(period.endAt)}
                </p>
              ) : (
                <p className="mt-1 text-sm text-muted">No dates selected</p>
              )}
            </div>

            <div className="px-4 py-5 sm:px-5">
              {!period.valid ? (
                <p className="text-sm text-muted">
                  Choose pickup and return times to see availability and prices.
                </p>
              ) : quoteResource.status === 'error' ? (
                <FormMessage>{quoteResource.error.message}</FormMessage>
              ) : !quote ? (
                <LoadingState label="Calculating" inline />
              ) : (
                <div
                  className={`transition-opacity ${quoteResource.status === 'loading' ? 'opacity-50' : ''}`}
                  aria-busy={quoteResource.status === 'loading'}
                  aria-live="polite"
                >
                  {!quote.available && (
                    <div className="mb-5 space-y-3">
                      <FormMessage>
                        Not everything is available for these dates.{' '}
                        {quote.availability
                          .filter((a) => !a.available)
                          .map(
                            (a) =>
                              `${a.equipment.name}: ${a.availableQuantity} of ${a.requestedQuantity} free.`,
                          )
                          .join(' ')}
                      </FormMessage>
                      <p className="text-sm text-ink-soft">
                        Change your dates or quantities, remove the item, or:
                      </p>
                      <JoinWaitlistButton selection={selection} />
                      <div className="flex flex-wrap gap-2">
                        {quote.availability
                          .filter((a) => !a.available)
                          .slice(0, 3)
                          .map((a) => (
                            <AssistantEntry
                              key={a.equipment.slug}
                              prompt={`Find alternatives to ${a.equipment.name} for my dates.`}
                              context={{
                                intent: 'alternatives',
                                equipment: [a.equipment.slug],
                                quantity: a.requestedQuantity,
                                selection: cartContext(cart),
                              }}
                            >
                              Find alternatives to {a.equipment.name}
                            </AssistantEntry>
                          ))}
                      </div>
                    </div>
                  )}
                  <QuoteBreakdown lines={quote.lines} pricing={quote.pricing} showAvailability />
                  {quote.payment?.mode === 'prepaid' && quote.payment.verification !== 'none' && (
                    <dl className="mt-3 ml-auto max-w-xs space-y-1.5 border-t border-line pt-3 text-sm">
                      <div className="flex justify-between gap-4 font-semibold text-forest">
                        <dt>Advance to confirm</dt>
                        <dd className="tabular-nums">
                          from {formatPKR(quote.payment.minimumAdvance)}
                        </dd>
                      </div>
                      <dd className="text-xs text-muted">
                        Half the refundable deposit, plus a small booking code amount (up to{' '}
                        {formatPKR(quote.payment.maxTopUp)}) that is also credited to your deposit.
                      </dd>
                    </dl>
                  )}
                </div>
              )}
            </div>

            <div className="space-y-3 border-t border-linen bg-ivory/60 px-4 py-5 sm:px-5">
              {problem && (
                <FormMessage>
                  {problem.message}
                  {problem.details?.map((d) => (
                    <span key={d} className="block">
                      {d}
                    </span>
                  ))}
                </FormMessage>
              )}
              {problem?.waitlist && quote?.available !== false && selection && (
                <JoinWaitlistButton selection={selection} />
              )}

              {authStatus !== 'authenticated' ? (
                <div className="space-y-3">
                  <p className="text-sm text-ink-soft">
                    Sign in to submit your reservation. Your selection is kept.
                  </p>
                  <div className="grid gap-2 min-[380px]:grid-cols-2">
                    <Link
                      to="/login"
                      state={{ from: { pathname: '/rental' } }}
                      className={`${buttonClass('primary', 'lg')} rounded-lg`}
                    >
                      Sign in to reserve
                    </Link>
                    <Link
                      to="/register"
                      state={{ from: { pathname: '/rental' } }}
                      className={`${buttonClass('secondary', 'lg')} rounded-lg`}
                    >
                      Create account
                    </Link>
                  </div>
                </div>
              ) : user.role !== 'customer' ? (
                <p className="text-sm text-ink-soft">
                  You are signed in as staff. Use a customer account to place a reservation.
                </p>
              ) : (
                <>
                  <Button
                    size="lg"
                    icon={Lock}
                    className="w-full rounded-lg"
                    disabled={!quoteIsCurrent || !quote.available}
                    loading={submitting}
                    loadingLabel="Submitting…"
                    onClick={submit}
                  >
                    {SUBMIT_COPY[paymentKind(quote)].label}
                  </Button>
                  <p className="text-xs text-muted">
                    {SUBMIT_COPY[paymentKind(quote)].note(quote)}
                  </p>
                </>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
