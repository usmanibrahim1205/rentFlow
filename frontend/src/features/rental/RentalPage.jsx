import { ArrowRight, Plus, Sparkles, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import Button from '../../components/ui/Button.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import IconButton from '../../components/ui/IconButton.jsx';
import { buttonClass, filterSelectStyles } from '../../components/ui/styles.js';
import { checkPeriod, formatDateTime } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import AssistantEntry from '../assistant/AssistantEntry.jsx';
import { cartContext } from '../assistant/assistant.api.js';
import { useAuth } from '../auth/AuthContext.js';
import ProductImage from '../catalog/ProductImage.jsx';
import JoinWaitlistButton from '../notifications/JoinWaitlistButton.jsx';
import PeriodPicker from './PeriodPicker.jsx';
import QuoteBreakdown from './QuoteBreakdown.jsx';
import { rentalApi } from './rental.api.js';
import { toSelection, useRentalCart } from './RentalCartContext.js';

const QUANTITIES = Array.from({ length: 20 }, (_, i) => i + 1);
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
    <li className="flex items-start gap-4 py-4">
      <ProductImage
        image={entry.image ? { url: entry.image } : null}
        alt=""
        ratio="aspect-square"
        sizes="80px"
        className="w-16 shrink-0 sm:w-20 [&_span]:hidden"
      />
      <div className="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <p className="type-caption text-muted">
            {kind === 'packages' ? 'Rental package' : 'Equipment'}
          </p>
          <Link
            {...linkTo(href)}
            className="font-medium break-words underline-offset-4 hover:underline"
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
          <label className="sr-only" htmlFor={`qty-${kind}-${entry.slug}`}>
            Quantity of {entry.name}
          </label>
          <select
            id={`qty-${kind}-${entry.slug}`}
            className={`${filterSelectStyles} w-20! min-h-9!`}
            value={entry.quantity}
            onChange={(event) => onQuantity(Number(event.target.value))}
          >
            {QUANTITIES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <IconButton icon={Trash2} label={`Remove ${entry.name}`} size="sm" onClick={onRemove} />
        </div>
      </div>
    </li>
  );
}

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
      navigate({
        to: `/account/reservations/${reservation.reference}`,
        state: { justCreated: true },
      });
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
        setProblem({ message: error.message });
      }
    }
  }

  if (cart.isEmpty) {
    return (
      <div className="pt-10 sm:pt-14">
        <p className="type-overline text-muted">Rental cart</p>
        <h1 className="mt-2 type-headline">Your rental</h1>
        <div className="mt-8">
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
    <div className="pt-10 pb-4 sm:pt-14">
      <header className="border-b border-line pb-8">
        <p className="type-overline text-muted">Rental cart</p>
        <h1 className="mt-2 type-headline">Your rental</h1>
        <p className="mt-3 max-w-2xl text-ink-soft">
          One pickup and return time applies to everything in this reservation. Prices and
          availability below are checked live for your dates.
        </p>
      </header>

      <div className="grid gap-12 pt-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)] xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <div className="min-w-0 space-y-10">
          <section aria-labelledby="period-heading">
            <h2 id="period-heading" className="type-section">
              <span className="mr-2 font-mono text-sm text-muted">01</span>Rental period
            </h2>
            <div className="mt-4">
              <PeriodPicker period={cart.period} onChange={(p) => edit(() => cart.setPeriod(p))} />
            </div>
          </section>

          <section aria-labelledby="items-heading">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 id="items-heading" className="type-section">
                <span className="mr-2 font-mono text-sm text-muted">02</span>Selected items{' '}
                <span className="text-sm font-normal text-muted tabular-nums">({lineCount})</span>
              </h2>
              <Link
                to="/equipment"
                className="inline-flex min-h-10 items-center gap-1.5 text-sm font-medium text-ink underline underline-offset-4"
              >
                <Plus aria-hidden="true" className="size-4" />
                Add more equipment
              </Link>
            </div>
            <ul className="mt-2 divide-y divide-line border-y border-line">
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
              <div className="mt-6 flex flex-wrap items-start gap-x-6 gap-y-3 bg-surface px-4 py-4">
                <p className="flex min-w-48 flex-1 items-start gap-2 text-sm text-ink-soft">
                  <Sparkles aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ink" />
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

          <section aria-labelledby="notes-heading">
            <h2 id="notes-heading" className="type-section">
              <span className="mr-2 font-mono text-sm text-muted">03</span>Notes
            </h2>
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
          aria-labelledby="quote-heading"
          className="min-w-0 lg:sticky lg:top-24 lg:self-start"
        >
          <div className="border border-line bg-surface">
            <div className="border-b border-line px-5 py-4">
              <h2 id="quote-heading" className="type-section">
                Quotation
              </h2>
              {period.valid ? (
                <p className="mt-1 text-sm text-ink-soft tabular-nums">
                  {formatDateTime(period.startAt)}
                  <ArrowRight aria-label="to" className="mx-1.5 inline size-3.5 align-[-2px]" />
                  {formatDateTime(period.endAt)}
                </p>
              ) : (
                <p className="mt-1 text-sm text-muted">No dates selected</p>
              )}
            </div>

            <div className="px-5 py-5">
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
                </div>
              )}
            </div>

            <div className="space-y-3 border-t border-line bg-canvas px-5 py-5">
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
                      className={buttonClass('primary', 'lg')}
                    >
                      Sign in to reserve
                    </Link>
                    <Link
                      to="/register"
                      state={{ from: { pathname: '/rental' } }}
                      className={buttonClass('secondary', 'lg')}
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
                    className="w-full"
                    disabled={!quoteIsCurrent || !quote.available}
                    loading={submitting}
                    loadingLabel="Submitting…"
                    onClick={submit}
                  >
                    Submit reservation request
                  </Button>
                  <p className="text-xs text-muted">
                    This sends a request — it is not confirmed yet. Your equipment is held for a
                    limited time while the rental team confirms it. No payment is taken online; the
                    deposit is refunded after return and inspection.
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
