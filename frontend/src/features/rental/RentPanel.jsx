import { ArrowRight, CalendarCheck, ShoppingBag } from 'lucide-react';
import { useState } from 'react';
import Link from '../../components/ui/Link.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import QuantityStepper from '../../components/form/QuantityStepper.jsx';
import Button from '../../components/ui/Button.jsx';
import { useToast } from '../../components/ui/toast.js';
import { checkPeriod } from '../../lib/time.js';
import SaveButton from '../catalog/SaveButton.jsx';
import JoinWaitlistButton from '../notifications/JoinWaitlistButton.jsx';
import AvailabilityCalendar from './AvailabilityCalendar.jsx';
import PeriodPicker from './PeriodPicker.jsx';
import QuoteSummary, { AvailabilityLine } from './QuoteSummary.jsx';
import { rentalApi } from './rental.api.js';
import { useRentalCart } from './RentalCartContext.js';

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
    <section aria-labelledby="rent-heading" className="space-y-4">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="rent-heading" className="text-[0.9375rem] font-bold text-ink">
          Rent this equipment
        </h2>
        <p className="text-xs text-muted">Your dates apply to your whole rental.</p>
      </div>
      <div className="rounded-lg border border-linen bg-porcelain p-3.5 sm:p-4">
        <PeriodPicker
          period={cart.period}
          onChange={(change) => {
            cart.setPeriod(change);
            setResult(null);
          }}
        />
        <details open className="group mt-4 border-t border-linen pt-3">
          <summary className="cursor-pointer text-sm font-semibold text-forest underline-offset-4 hover:underline">
            Availability calendar
          </summary>
          <div className="mt-3">
            <AvailabilityCalendar
              kind="equipment"
              slug={equipment.slug}
              quantity={quantity}
              period={cart.period}
              onSelectPeriod={(next) => {
                cart.setPeriod(next);
                setResult(null);
              }}
            />
          </div>
        </details>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <QuantityStepper
          value={quantity}
          onChange={(next) => {
            setQuantity(next);
            setResult(null);
          }}
        />
        <Button
          variant="secondary"
          icon={CalendarCheck}
          className="min-h-10 rounded-lg border-linen bg-porcelain max-[380px]:w-full"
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
        <div
          role="status"
          className="animate-overlay-in space-y-3 rounded-lg border border-linen bg-porcelain px-4 py-3"
        >
          <AvailabilityLine availability={availability} />
          <QuoteSummary pricing={quote.pricing} />
          {!availability.available && (
            <div className="border-t border-linen pt-3">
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

      <div className="space-y-2.5">
        <div className="flex gap-2.5">
          <Button
            size="lg"
            icon={ShoppingBag}
            className="flex-1 rounded-full bg-forest text-ivory hover:bg-pine"
            disabled={quote ? !availability.available : false}
            onClick={add}
          >
            Add to rental
          </Button>
          <SaveButton slug={equipment.slug} name={equipment.name} variant="outline" />
        </div>
        {(added || inCart > 0) && (
          <Link
            to="/rental"
            className="group flex min-h-10 items-center justify-center gap-2 rounded-xs text-sm font-semibold text-forest underline underline-offset-4"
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
    </section>
  );
}
