import { ArrowRight } from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import Button from '../../components/ui/Button.jsx';
import { useToast } from '../../components/ui/toast.js';
import { checkPeriod } from '../../lib/time.js';
import JoinWaitlistButton from '../notifications/JoinWaitlistButton.jsx';
import PeriodPicker from './PeriodPicker.jsx';
import QuoteSummary, { AvailabilityLine } from './QuoteSummary.jsx';
import { rentalApi } from './rental.api.js';
import { useRentalCart } from './RentalCartContext.js';

const QUANTITIES = Array.from({ length: 10 }, (_, i) => ({ value: i + 1, label: String(i + 1) }));

/**
 * "Rent this" panel on the equipment page: uses the cart's common rental
 * period, checks date-specific availability and price with an authoritative
 * quote, and adds to the rental. Operational stock (shown above it) is not a
 * date check — this is.
 */
export default function RentPanel({ equipment }) {
  const cart = useRentalCart();
  const toast = useToast();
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
    cart.addItem(
      { slug: equipment.slug, name: equipment.name, image: equipment.images?.[0]?.url ?? null },
      quantity,
    );
    setAdded(true);
    toast.show({
      title: 'Added to your rental',
      message: `${quantity} × ${equipment.name}`,
    });
  }

  const quote = result?.quote;
  const availability = quote?.availability[0];

  return (
    <section aria-labelledby="rent-heading" className="border border-line bg-surface">
      <div className="border-b border-line px-5 py-4">
        <h2 id="rent-heading" className="type-section">
          Rent this equipment
        </h2>
        <p className="mt-0.5 text-sm text-ink-soft">
          Your dates apply to everything in your rental.
        </p>
      </div>
      <div className="space-y-5 px-5 py-5">
        <PeriodPicker
          period={cart.period}
          onChange={(change) => {
            cart.setPeriod(change);
            setResult(null);
          }}
        />
        <div className="flex flex-wrap items-end gap-3">
          <SelectField
            label="Quantity"
            className="w-24"
            options={QUANTITIES}
            value={quantity}
            onChange={(event) => {
              setQuantity(Number(event.target.value));
              setResult(null);
            }}
          />
          <Button
            variant="secondary"
            className="flex-1"
            disabled={!period.valid}
            loading={checking}
            loadingLabel="Checking…"
            onClick={check}
          >
            Check availability
          </Button>
        </div>

        {!period.valid && (
          <p className="text-xs text-muted">
            Choose pickup and return times to check availability and see the exact price.
          </p>
        )}
        {result?.error && <FormMessage>{result.error.message}</FormMessage>}
        {quote && (
          <div role="status" className="space-y-3 bg-canvas px-4 py-3">
            <AvailabilityLine availability={availability} />
            <QuoteSummary pricing={quote.pricing} />
            {!availability.available && (
              <div className="border-t border-line pt-3">
                <p className="mb-2 text-sm text-ink-soft">
                  Try other dates or a smaller quantity, or ask to be told when it frees up.
                </p>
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
          </div>
        )}

        <div className="space-y-3">
          <Button
            size="lg"
            className="w-full"
            disabled={quote ? !availability.available : false}
            onClick={add}
          >
            Add to rental
          </Button>
          {(added || inCart > 0) && (
            <Link
              to="/rental"
              className="group flex min-h-10 items-center justify-center gap-2 text-sm font-medium text-ink underline underline-offset-4"
            >
              {added ? 'Added — ' : ''}Review rental ({cart.count})
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
          )}
          <p className="text-xs text-muted">
            Adding holds nothing yet. Availability is confirmed when you submit the reservation
            request.
          </p>
        </div>
      </div>
    </section>
  );
}
