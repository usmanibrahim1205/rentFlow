import { ArrowRight, ChevronRight, CircleCheck } from 'lucide-react';
import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import SelectField from '../../components/form/SelectField.jsx';
import Button from '../../components/ui/Button.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { useToast } from '../../components/ui/toast.js';
import { formatPKR } from '../../lib/format.js';
import { checkPeriod } from '../../lib/time.js';
import { useResource } from '../../lib/useResource.js';
import NotFoundPage from '../../pages/NotFoundPage.jsx';
import ProductImage from '../catalog/ProductImage.jsx';
import JoinWaitlistButton from '../notifications/JoinWaitlistButton.jsx';
import PeriodPicker from './PeriodPicker.jsx';
import QuoteSummary, { AvailabilityLine } from './QuoteSummary.jsx';
import { rentalApi } from './rental.api.js';
import { useRentalCart } from './RentalCartContext.js';

const QUANTITIES = [1, 2, 3, 4, 5].map((n) => ({ value: n, label: String(n) }));

/**
 * Package rental controls: the same authoritative quote as the cart, with the
 * package expanded server-side into its items. One unavailable item means the
 * complete package cannot be reserved for those dates.
 */
function PackageRentPanel({ pkg }) {
  const cart = useRentalCart();
  const toast = useToast();
  const [quantity, setQuantity] = useState(1);
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);
  const [added, setAdded] = useState(false);
  const period = checkPeriod(cart.period);
  const selection = period.valid
    ? {
        startAt: period.startAt,
        endAt: period.endAt,
        items: [],
        packages: [{ package: pkg.slug, quantity }],
      }
    : null;

  async function check() {
    if (!selection) return;
    setChecking(true);
    setAdded(false);
    try {
      const { quote } = await rentalApi.quote(selection);
      setResult({ quote });
    } catch (error) {
      setResult({ error });
    } finally {
      setChecking(false);
    }
  }

  const quote = result?.quote;
  const blocked = quote ? quote.availability.filter((a) => !a.available) : [];

  return (
    <section aria-labelledby="rent-package-heading" className="border border-line bg-surface">
      <div className="border-b border-line px-5 py-4">
        <h2 id="rent-package-heading" className="type-section">
          Rent this package
        </h2>
        <dl className="mt-3 grid grid-cols-2 gap-4 text-sm">
          <div>
            <dt className="type-caption text-muted">Per day (sum of items)</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">
              {formatPKR(pkg.pricing.dailyRateTotal)}
            </dd>
          </div>
          <div>
            <dt className="type-caption text-muted">Refundable deposits</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">
              {formatPKR(pkg.pricing.securityDepositTotal)}
            </dd>
          </div>
        </dl>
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
            Choose pickup and return times to check every item and see the exact price (including
            any hourly pricing).
          </p>
        )}
        {result?.error && <FormMessage>{result.error.message}</FormMessage>}
        {quote && (
          <div role="status" className="space-y-3 bg-canvas px-4 py-3">
            {quote.available ? (
              <p className="flex items-start gap-2 text-sm font-medium text-success-ink">
                <CircleCheck aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                Every item in this package is available for these dates
              </p>
            ) : (
              <>
                <p className="text-sm font-medium text-danger-ink">
                  The complete package can’t be reserved for these dates —{' '}
                  {blocked.length === 1 ? 'one item is' : `${blocked.length} items are`} not
                  available:
                </p>
                <ul className="space-y-1">
                  {blocked.map((a) => (
                    <li key={a.equipment.slug}>
                      <AvailabilityLine availability={a} name={a.equipment.name} />
                    </li>
                  ))}
                </ul>
              </>
            )}
            <QuoteSummary pricing={quote.pricing} />
            {!quote.available && (
              <div className="border-t border-line pt-3">
                <JoinWaitlistButton selection={selection} />
              </div>
            )}
          </div>
        )}
        <div className="space-y-3">
          <Button
            size="lg"
            className="w-full"
            disabled={quote ? !quote.available : false}
            onClick={() => {
              cart.addPackage(
                {
                  slug: pkg.slug,
                  name: pkg.name,
                  image:
                    pkg.components.find((c) => c.equipment.primaryImage)?.equipment.primaryImage
                      .url ?? null,
                },
                quantity,
              );
              setAdded(true);
              toast.show({ title: 'Package added to your rental', message: pkg.name });
            }}
          >
            Add package to rental
          </Button>
          {added && (
            <Link
              to="/rental"
              className="flex min-h-10 items-center justify-center gap-2 text-sm font-medium text-ink underline underline-offset-4"
            >
              Added — choose dates and review ({cart.count})
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}

/** Public package detail: `/packages/:slug`. */
export default function PackagePage() {
  const { slug } = useParams({ strict: false });
  const resource = useResource(
    (signal) => rentalApi.package(slug, { signal }).then((r) => r.package),
    `package:${slug}`,
  );

  if (resource.status === 'loading') return <LoadingState label="Loading package" />;
  if (resource.status === 'error') {
    if (resource.error?.status === 404) return <NotFoundPage />;
    return (
      <div className="py-10">
        <LoadError error={resource.error} onRetry={resource.reload} what="this package" />
      </div>
    );
  }
  const pkg = resource.data;
  const unitCount = pkg.components.reduce((sum, c) => sum + c.quantity, 0);

  return (
    <article className="pt-6 pb-4 sm:pt-8">
      <nav aria-label="Breadcrumb">
        <ol className="flex flex-wrap items-center gap-1 text-sm text-muted">
          <li>
            <Link to="/packages" className="underline-offset-4 hover:text-ink hover:underline">
              Packages
            </Link>
          </li>
          <li aria-hidden="true">
            <ChevronRight className="size-3.5" />
          </li>
          <li aria-current="page" className="text-ink-soft">
            {pkg.name}
          </li>
        </ol>
      </nav>

      <div className="mt-6 grid gap-10 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] xl:gap-16">
        <div className="min-w-0">
          <p className="type-overline text-muted">
            Package · {unitCount} item{unitCount === 1 ? '' : 's'}
          </p>
          <h1 className="mt-2 type-headline break-words">{pkg.name}</h1>
          {pkg.description && (
            <p className="mt-4 max-w-reading whitespace-pre-line text-ink-soft">
              {pkg.description}
            </p>
          )}

          <section aria-labelledby="included-heading" className="mt-10">
            <h2 id="included-heading" className="type-section">
              Included equipment
            </h2>
            <ul className="mt-4 grid gap-x-6 gap-y-8 min-[480px]:grid-cols-2">
              {pkg.components.map((c) => (
                <li key={c.equipment.slug} className="group relative">
                  <ProductImage
                    image={c.equipment.primaryImage}
                    alt={c.equipment.name}
                    sizes="(min-width: 1024px) 25vw, 50vw"
                  />
                  <div className="mt-3 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link
                        to={`/equipment/${c.equipment.slug}`}
                        className="font-medium after:absolute after:inset-0 group-hover:underline group-hover:underline-offset-4"
                      >
                        {c.equipment.name}
                      </Link>
                      {(c.equipment.brand || c.equipment.model) && (
                        <p className="text-xs text-muted">
                          {[c.equipment.brand, c.equipment.model].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </div>
                    <span className="shrink-0 rounded-xs bg-sunken px-2 py-0.5 text-sm font-medium tabular-nums">
                      × {c.quantity}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>

        <div className="min-w-0 lg:sticky lg:top-24 lg:self-start">
          <PackageRentPanel pkg={pkg} />
        </div>
      </div>
    </article>
  );
}
