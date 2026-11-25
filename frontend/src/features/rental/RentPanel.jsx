import { useState } from 'react';
import { Link } from 'react-router';
import FormMessage from '../../components/form/FormMessage.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import { formatPKR } from '../../lib/format.js';
import { checkPeriod } from '../../lib/time.js';
import JoinWaitlistButton from '../notifications/JoinWaitlistButton.jsx';
import PeriodPicker from './PeriodPicker.jsx';
import { rentalApi } from './rental.api.js';
import { useRentalCart } from './RentalCartContext.js';

const QUANTITIES = Array.from({ length: 10 }, (_, i) => i + 1);

/**
 * "Rent this" panel on the equipment page: uses the cart's common rental
 * period, checks date-specific availability and price, and adds to the rental.
 */
export default function RentPanel({ equipment }) {
  const cart = useRentalCart();
  const [quantity, setQuantity] = useState(1);
  const [result, setResult] = useState(null); // { quote } | { error }
  const [checking, setChecking] = useState(false);
  const [added, setAdded] = useState(false);
  const period = checkPeriod(cart.period);
  const inCart = cart.items.find((x) => x.slug === equipment.slug)?.quantity ?? 0;

  async function check() {
    if (!period.valid) return;
    setChecking(true);
    setAdded(false);
    try {
      const { quote } = await rentalApi.quote({
        startAt: period.startAt,
        endAt: period.endAt,
        items: [{ equipment: equipment.slug, quantity }],
        packages: [],
      });
      setResult({ quote });
    } catch (error) {
      setResult({ error });
    } finally {
      setChecking(false);
    }
  }

  function add() {
    cart.addItem({ slug: equipment.slug, name: equipment.name }, quantity);
    setAdded(true);
  }

  const quote = result?.quote;
  const availability = quote?.availability[0];

  return (
    <section aria-labelledby="rent-heading" className="border border-line bg-surface p-5">
      <h2 id="rent-heading" className="text-base font-semibold">
        Rent this equipment
      </h2>
      <div className="mt-4 space-y-4">
        <PeriodPicker
          period={cart.period}
          onChange={(change) => {
            cart.setPeriod(change);
            setResult(null);
          }}
        />
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-sm">
            <span className="block font-medium">Quantity</span>
            <select
              className={`${filterSelectStyles} mt-1.5`}
              value={quantity}
              onChange={(event) => {
                setQuantity(Number(event.target.value));
                setResult(null);
              }}
            >
              {QUANTITIES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={buttonStyles.secondary}
            disabled={!period.valid || checking}
            onClick={check}
          >
            {checking ? 'Checking…' : 'Check availability'}
          </button>
        </div>

        {result?.error && <FormMessage>{result.error.message}</FormMessage>}
        {quote && (
          <div role="status" className="border-t border-line pt-4 text-sm">
            {availability.available ? (
              <p className="font-medium text-success">
                Available: {availability.availableQuantity} free for these dates
              </p>
            ) : (
              <p className="font-medium text-danger">
                {availability.availableQuantity === 0
                  ? 'Fully booked for these dates'
                  : `Only ${availability.availableQuantity} available for these dates`}
              </p>
            )}
            {!availability.available && (
              <div className="mt-3">
                <JoinWaitlistButton
                  selection={{
                    startAt: period.startAt,
                    endAt: period.endAt,
                    items: [{ equipment: equipment.slug, quantity }],
                    packages: [],
                  }}
                />
              </div>
            )}
            <p className="mt-1 text-ink-soft">
              Rental {formatPKR(quote.pricing.rentalSubtotal)} + refundable deposit{' '}
              {formatPKR(quote.pricing.depositTotal)} ={' '}
              <strong className="text-ink">{formatPKR(quote.pricing.totalPayable)}</strong>
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className={buttonStyles.primary}
            disabled={quote ? !availability.available : false}
            onClick={add}
          >
            Add to rental
          </button>
          {(added || inCart > 0) && (
            <Link
              to="/rental"
              className="text-sm font-medium text-accent underline-offset-4 hover:underline"
            >
              {added ? 'Added — ' : ''}Review rental ({cart.count})
            </Link>
          )}
        </div>
        {!period.valid && (
          <p className="text-xs text-muted">
            Choose pickup and return times to check availability.
          </p>
        )}
      </div>
    </section>
  );
}
