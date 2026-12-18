import { ArrowRight, ChevronRight, CircleCheck } from 'lucide-react';
import { useRef, useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import FormMessage from '../../components/form/FormMessage.jsx';
import QuantityStepper from '../../components/form/QuantityStepper.jsx';
import Button from '../../components/ui/Button.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { useToast } from '../../components/ui/toast.js';
import { formatPKR } from '../../lib/format.js';
import { checkPeriod } from '../../lib/time.js';
import { useMediaQuery } from '../../lib/useMediaQuery.js';
import { useResource } from '../../lib/useResource.js';
import NotFoundPage from '../../pages/NotFoundPage.jsx';
import { categoryIcon } from '../catalog/categoryIcons.js';
import ProductGallery from '../catalog/ProductGallery.jsx';
import ProductImage from '../catalog/ProductImage.jsx';
import SaveButton from '../catalog/SaveButton.jsx';
import { packageCategories } from './packageCategories.js';
import RecentlyViewedSection from '../browsing/RecentlyViewedSection.jsx';
import ListingReviews from '../reviews/ListingReviews.jsx';
import ShopCard from '../reviews/ShopCard.jsx';
import { useRecordView } from '../browsing/useRecentlyViewed.js';
import JoinWaitlistButton from '../notifications/JoinWaitlistButton.jsx';
import AvailabilityCalendar from './AvailabilityCalendar.jsx';
import MobileRentBar from './MobileRentBar.jsx';
import PeriodPicker from './PeriodPicker.jsx';
import QuoteSummary, { AvailabilityLine } from './QuoteSummary.jsx';
import { rentalApi } from './rental.api.js';
import { useRentalCart } from './RentalCartContext.js';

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
    <section aria-labelledby="rent-package-heading" className="space-y-4">
      <h2 id="rent-package-heading" className="text-[0.9375rem] font-bold text-ink">
        Rent this package
      </h2>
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
              kind="package"
              slug={pkg.slug}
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
          max={5}
          value={quantity}
          onChange={(next) => {
            setQuantity(next);
            setResult(null);
          }}
        />
        <Button
          variant="secondary"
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
          Choose pickup and return times to check every item and see the exact price (including any
          hourly pricing).
        </p>
      )}
      {result?.error && <FormMessage>{result.error.message}</FormMessage>}
      {quote && (
        <div
          role="status"
          className="animate-overlay-in space-y-3 rounded-lg border border-linen bg-porcelain px-4 py-3"
        >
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
        <div className="flex gap-2.5">
          <Button
            size="lg"
            className="flex-1 rounded-full"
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
          <SaveButton kind="package" slug={pkg.slug} name={pkg.name} variant="outline" />
        </div>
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
  const rentRef = useRef(null);
  const compact = useMediaQuery('(max-width: 63.999rem)');
  useRecordView('package', resource.data?.slug, resource.status === 'success');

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
  const photos = pkg.components
    .filter((c) => c.equipment.primaryImage)
    .map((c) => c.equipment.primaryImage);
  const categories = packageCategories(pkg);

  return (
    <article className="pt-3 pb-4 sm:pt-5">
      <nav aria-label="Breadcrumb">
        <ol className="flex flex-wrap items-center gap-1 text-[0.8125rem] text-muted [&_a]:inline-flex [&_a]:items-center max-lg:[&_a]:min-h-10">
          <li>
            <Link
              to="/packages"
              className="rounded-xs underline-offset-4 hover:text-ink hover:underline"
            >
              Packages
            </Link>
          </li>
          <li aria-hidden="true">
            <ChevronRight className="size-3.5" />
          </li>
          <li aria-current="page" className="min-w-0 truncate text-ink-soft">
            {pkg.name}
          </li>
        </ol>
      </nav>

      <div className="mt-3 grid gap-6 sm:mt-4 md:gap-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,0.72fr)_minmax(0,1fr)] lg:gap-10">
        <div className="w-full min-w-0 max-lg:mx-auto max-lg:max-w-lg lg:sticky lg:top-[calc(var(--sf-header-h)+1rem)] lg:self-start">
          <ProductGallery images={photos} name={pkg.name} />
        </div>

        <div className="min-w-0">
          <p className="text-[0.8125rem] font-semibold text-ink-soft">
            Package · {unitCount} item{unitCount === 1 ? '' : 's'}
          </p>
          <h1 className="mt-0.5 font-manrope text-[1.625rem] leading-tight font-bold tracking-[-0.02em] break-words text-ink sm:text-[2rem]">
            {pkg.name}
          </h1>
          {pkg.description && (
            <p className="mt-2 max-w-reading text-[0.9375rem] whitespace-pre-line text-ink-soft">
              {pkg.description}
            </p>
          )}
          {categories.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-1.5" aria-label="Includes">
              {categories.map((category) => {
                const Icon = categoryIcon(category);
                return (
                  <li
                    key={category.slug}
                    className="inline-flex items-center gap-1 rounded-md border border-linen bg-porcelain px-2 py-1 text-xs font-medium text-ink-soft"
                  >
                    <Icon aria-hidden="true" strokeWidth={1.8} className="size-3.5" />
                    {category.name}
                  </li>
                );
              })}
            </ul>
          )}
          <dl className="mt-4 flex flex-wrap items-end gap-x-6 gap-y-2">
            <div>
              <dt className="sr-only">Per day (sum of items)</dt>
              <dd className="text-[1.75rem] leading-none font-bold tracking-[-0.02em] text-ink tabular-nums">
                {formatPKR(pkg.pricing.dailyRateTotal)}
                <span className="ml-1 text-sm font-medium tracking-normal text-muted">/ day</span>
              </dd>
            </div>
            <div className="flex items-baseline gap-1.5 text-[0.8125rem]">
              <dt className="text-muted">Refundable deposits</dt>
              <dd className="font-semibold text-ink tabular-nums">
                {formatPKR(pkg.pricing.securityDepositTotal)}
              </dd>
            </div>
          </dl>
          <p className="mt-1.5 text-xs text-muted">
            The daily price is the sum of the items — no bundle pricing.
          </p>

          <div ref={rentRef} className="mt-5 scroll-mt-20 border-t border-linen pt-5">
            <PackageRentPanel pkg={pkg} />
          </div>
          <div className="mt-5">
            <ShopCard context={{ kind: 'package', slug: pkg.slug }} about={pkg.name} />
          </div>
        </div>
      </div>

      <section aria-labelledby="included-heading" className="mt-8 sm:mt-10">
        <h2 id="included-heading" className="text-lg font-bold text-ink">
          Included equipment
        </h2>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {pkg.components.map((c) => (
            <li
              key={c.equipment.slug}
              className="group relative grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-3 rounded-lg border border-linen bg-sf-card p-2 transition-[border-color,box-shadow] duration-300 hover:border-sf-line-hover hover:shadow-card-hover"
            >
              <ProductImage
                image={c.equipment.primaryImage}
                alt={c.equipment.name}
                fit="contain"
                sizes="88px"
                className="rounded-md bg-sf-well [&_span]:hidden"
              />
              <div className="min-w-0 pr-1">
                {c.equipment.category && (
                  <p className="text-[0.6875rem] font-medium text-muted">
                    {c.equipment.category.name}
                  </p>
                )}
                <Link
                  to={`/equipment/${c.equipment.slug}`}
                  className="line-clamp-2 rounded-xs text-sm leading-snug font-semibold text-ink after:absolute after:inset-0 group-hover:underline group-hover:underline-offset-4"
                >
                  {c.equipment.name}
                </Link>
                {(c.equipment.brand || c.equipment.model) && (
                  <p className="truncate text-xs text-muted">
                    {[c.equipment.brand, c.equipment.model].filter(Boolean).join(' · ')}
                  </p>
                )}
                <span className="mt-1 inline-block rounded-md bg-sf-lime-soft px-1.5 py-0.5 text-xs font-bold text-forest tabular-nums">
                  × {c.quantity}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </section>
      <ListingReviews kind="package" slug={pkg.slug} className="mt-10 border-t border-linen pt-8" />
      <RecentlyViewedSection
        exclude={{ kind: 'package', slug: pkg.slug }}
        className="mt-10 border-t border-linen pt-8"
      />
      {compact && <MobileRentBar target={rentRef} price={formatPKR(pkg.pricing.dailyRateTotal)} />}
    </article>
  );
}
