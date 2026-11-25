import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import JoinWaitlistButton from '../notifications/JoinWaitlistButton.jsx';
import TextAreaField from '../../components/form/TextAreaField.jsx';
import EmptyState from '../../components/ui/EmptyState.jsx';
import PageHeader from '../../components/ui/PageHeader.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import { checkPeriod } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import { useAuth } from '../auth/AuthContext.js';
import PeriodPicker from './PeriodPicker.jsx';
import QuoteBreakdown from './QuoteBreakdown.jsx';
import { rentalApi } from './rental.api.js';
import { toSelection, useRentalCart } from './RentalCartContext.js';
import AssistantEntry from '../assistant/AssistantEntry.jsx';
import { cartContext } from '../assistant/assistant.api.js';

const QUANTITIES = Array.from({ length: 20 }, (_, i) => i + 1);
const RETRYABLE = new Set([
  'NETWORK_ERROR',
  'TIMEOUT',
  'TRY_AGAIN',
  'HTTP_ERROR',
  'INTERNAL_ERROR',
]);

function SelectionRow({ entry, kind, onQuantity, onRemove }) {
  const href = kind === 'packages' ? `/packages/${entry.slug}` : `/equipment/${entry.slug}`;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <Link to={href} className="font-medium underline-offset-4 hover:underline">
          {entry.name}
        </Link>
        {kind === 'packages' && <p className="text-xs text-muted">Rental package</p>}
      </div>
      <div className="flex items-center gap-2">
        <label className="sr-only" htmlFor={`qty-${kind}-${entry.slug}`}>
          Quantity of {entry.name}
        </label>
        <select
          id={`qty-${kind}-${entry.slug}`}
          className={filterSelectStyles}
          value={entry.quantity}
          onChange={(event) => onQuantity(Number(event.target.value))}
        >
          {QUANTITIES.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
        <button
          type="button"
          className={buttonStyles.ghost}
          onClick={onRemove}
          aria-label={`Remove ${entry.name}`}
        >
          Remove
        </button>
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
    JSON.stringify(selection),
  );
  const quote = quoteResource.data && ready ? quoteResource.data : null;
  const quoteIsCurrent = quoteResource.status === 'success' && quote;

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
      navigate(`/account/reservations/${reservation.reference}`, {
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
        navigate('/login', { state: { from: { pathname: '/rental' } } });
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
      <div>
        <PageHeader title="Your rental" />
        <EmptyState
          title="Nothing selected yet"
          action={
            <div className="flex flex-wrap justify-center gap-3">
              <Link to="/equipment" className={buttonStyles.primary}>
                Browse equipment
              </Link>
              <Link to="/packages" className={buttonStyles.secondary}>
                Browse packages
              </Link>
            </div>
          }
        >
          Add equipment or a rental package, then choose your dates here.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="pb-12">
      <PageHeader
        title="Your rental"
        meta={<span>One pickup and return time applies to everything in this reservation.</span>}
      />

      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div className="space-y-8">
          <section aria-labelledby="period-heading">
            <h2 id="period-heading" className="mb-3 text-base font-semibold">
              Rental period
            </h2>
            <PeriodPicker period={cart.period} onChange={(p) => edit(() => cart.setPeriod(p))} />
          </section>

          <section aria-labelledby="items-heading">
            <h2 id="items-heading" className="text-base font-semibold">
              Selected items
            </h2>
            <ul className="mt-2 divide-y divide-line border-y border-line">
              {cart.items.map((entry) => (
                <SelectionRow
                  key={`i-${entry.slug}`}
                  entry={entry}
                  kind="items"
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
            <Link
              to="/equipment"
              className="mt-3 inline-block text-sm text-accent underline-offset-4 hover:underline"
            >
              + Add more equipment
            </Link>
            <div className="mt-4 flex flex-wrap gap-2" aria-label="Assistant">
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
          </section>

          <TextAreaField
            label="Notes for the rental team (optional)"
            name="customerNotes"
            rows={3}
            maxLength={1000}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </div>

        <section aria-labelledby="quote-heading" className="lg:sticky lg:top-6 lg:self-start">
          <h2 id="quote-heading" className="mb-3 text-base font-semibold">
            Quotation
          </h2>
          <div className="border border-line bg-surface p-5">
            {!period.valid ? (
              <p className="text-sm text-muted">
                Choose pickup and return times to see availability and prices.
              </p>
            ) : quoteResource.status === 'error' ? (
              <FormMessage>{quoteResource.error.message}</FormMessage>
            ) : !quote ? (
              <LoadingState label="Calculating" />
            ) : (
              <div
                className={quoteResource.status === 'loading' ? 'opacity-50' : ''}
                aria-busy={quoteResource.status === 'loading'}
              >
                {!quote.available && (
                  <div className="mb-4">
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
                    <div className="mt-3">
                      <JoinWaitlistButton selection={selection} />
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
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

            <div className="mt-6 space-y-3 border-t border-line pt-5">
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
                <div className="space-y-2">
                  <p className="text-sm text-ink-soft">
                    Sign in to submit your reservation. Your selection is kept.
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <Link
                      to="/login"
                      state={{ from: { pathname: '/rental' } }}
                      className={buttonStyles.primary}
                    >
                      Sign in to reserve
                    </Link>
                    <Link
                      to="/register"
                      state={{ from: { pathname: '/rental' } }}
                      className={buttonStyles.secondary}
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
                  <button
                    type="button"
                    className={`${buttonStyles.primary} w-full py-2.5`}
                    disabled={!quoteIsCurrent || !quote.available || submitting}
                    onClick={submit}
                  >
                    {submitting ? 'Submitting…' : 'Submit reservation request'}
                  </button>
                  <p className="text-xs text-muted">
                    Your equipment is held for a limited time while the rental team confirms the
                    request. No payment is taken online.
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
