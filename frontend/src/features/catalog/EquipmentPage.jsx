import { Box, ChevronRight, Hash, Layers, ShieldCheck, Tag } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import { Skeleton } from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { TabPanel, Tabs } from '../../components/ui/Tabs.jsx';
import { formatPKR } from '../../lib/format.js';
import { useMediaQuery } from '../../lib/useMediaQuery.js';
import { useResource } from '../../lib/useResource.js';
import NotFoundPage from '../../pages/NotFoundPage.jsx';
import AssistantAboutEquipment from '../assistant/AssistantAboutEquipment.jsx';
import RecentlyViewedSection from '../browsing/RecentlyViewedSection.jsx';
import ListingReviews, { RatingLine } from '../reviews/ListingReviews.jsx';
import { reviewsApi } from '../reviews/reviews.api.js';
import ShopCard from '../reviews/ShopCard.jsx';
import { useRecordView } from '../browsing/useRecentlyViewed.js';
import RentPanel from '../rental/RentPanel.jsx';
import { catalogApi } from './catalog.api.js';
import { categoryIcon } from './categoryIcons.js';
import ProductGallery from './ProductGallery.jsx';
import StockIndicator from './StockIndicator.jsx';

const TAB_BASE = 'equipment-info';

/**
 * Phones and tablets: a slim bar with the price and a jump to the rental
 * controls while they are off screen. It leaves room for the chat launcher.
 */
function MobileRentBar({ target, price }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = target.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(([entry]) => setVisible(!entry.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, [target]);
  return (
    <div
      data-visible={visible}
      className="fixed inset-x-0 bottom-0 z-40 translate-y-full border-t border-linen bg-porcelain/97 px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] pr-[5.25rem] shadow-[0_-8px_24px_-16px_rgb(16_39_31/0.3)] transition-transform duration-300 data-[visible=true]:translate-y-0"
      inert={!visible}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm whitespace-nowrap">
          <span className="font-bold text-ink tabular-nums">{price}</span>
          <span className="text-muted"> / day</span>
        </p>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-full bg-forest px-4 text-sm font-semibold text-ivory transition-colors hover:bg-pine"
          onClick={() => {
            target.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            target.current?.querySelector('input')?.focus({ preventScroll: true });
          }}
        >
          Choose dates
        </button>
      </div>
    </div>
  );
}

/** Loading placeholder in the page's own shape (no layout jump when data lands). */
function DetailSkeleton() {
  return (
    <div aria-busy="true" className="pt-4 pb-4 sm:pt-6">
      <p role="status" className="sr-only">
        Loading equipment…
      </p>
      <Skeleton className="h-4 w-56 bg-sf-skeleton" />
      <div className="mt-5 grid gap-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,0.72fr)_minmax(0,1fr)] lg:gap-10">
        <Skeleton className="aspect-[4/3] w-full rounded-lg bg-sf-skeleton" />
        <div className="space-y-3">
          <Skeleton className="h-3 w-20 bg-sf-skeleton" />
          <Skeleton className="h-9 w-3/4 bg-sf-skeleton" />
          <Skeleton className="h-7 w-40 bg-sf-skeleton" />
          <Skeleton className="mt-6 h-40 w-full rounded-lg bg-sf-skeleton" />
          <Skeleton className="h-12 w-full rounded-lg bg-sf-skeleton" />
        </div>
      </div>
    </div>
  );
}

function InfoRow({ icon: Icon, label, children }) {
  return (
    <div className="flex items-center gap-3 py-2.5">
      <Icon aria-hidden="true" strokeWidth={1.7} className="size-4 shrink-0 text-olive" />
      <dt className="text-ink-soft">{label}</dt>
      <dd className="ml-auto min-w-0 truncate text-right font-medium text-ink">{children}</dd>
    </div>
  );
}

/** Facts the catalogue actually holds about this item — nothing is inferred. */
function QuickInfo({ item }) {
  const CategoryIcon = categoryIcon(item.category);
  return (
    <section
      aria-labelledby="quick-info-heading"
      className="rounded-lg border border-linen bg-sf-sidebar px-4 pt-3.5 pb-1.5"
    >
      <h2 id="quick-info-heading" className="text-[0.9375rem] font-bold text-ink">
        Quick info
      </h2>
      <dl className="mt-1 divide-y divide-linen text-[0.8125rem]">
        <InfoRow icon={CategoryIcon} label="Category">
          {item.category.name}
        </InfoRow>
        {item.brand && (
          <InfoRow icon={Tag} label="Brand">
            {item.brand}
          </InfoRow>
        )}
        {item.model && (
          <InfoRow icon={Hash} label="Model">
            {item.model}
          </InfoRow>
        )}
        <InfoRow icon={Layers} label="Units in service">
          {item.availability.availableUnits}
        </InfoRow>
        {item.includedAccessories.length > 0 && (
          <InfoRow icon={Box} label="Included items">
            {item.includedAccessories.length}
          </InfoRow>
        )}
      </dl>
    </section>
  );
}

/** Rental terms built only from this item's real data and RentFlow's standing rules. */
function RentalTerms({ item }) {
  const { pricing } = item;
  const terms = [
    pricing.hourlyRate !== null
      ? `Rented by the day (${formatPKR(pricing.dailyRate)}) or by the hour (${formatPKR(pricing.hourlyRate)}). The exact charge for your times is shown when you check availability.`
      : `Rented by the day at ${formatPKR(pricing.dailyRate)}. The exact charge for your times is shown when you check availability.`,
    `A refundable security deposit of ${formatPKR(pricing.securityDeposit)} per unit is settled after the return inspection.`,
    'Adding to your rental holds nothing yet. Availability is confirmed when you submit the reservation request.',
    'The rental team confirms every reservation request — nothing is charged online.',
    'Pickup and return times are in Pakistan time (PKT).',
  ];
  return (
    <ul className="max-w-reading space-y-2.5 text-[0.9375rem] leading-relaxed text-ink-soft">
      {terms.map((term) => (
        <li key={term} className="flex gap-3">
          <ShieldCheck
            aria-hidden="true"
            strokeWidth={1.7}
            className="mt-1 size-4 shrink-0 text-forest"
          />
          {term}
        </li>
      ))}
    </ul>
  );
}

/**
 * A compact "4.3 · 12 reviews" line near the title, from the same public
 * reviews endpoint the full Customer reviews section below uses (its own,
 * separate request — the summary is tiny and this avoids coupling the two).
 */
function EquipmentRating({ slug }) {
  const resource = useResource(
    (signal) => reviewsApi.forEquipment(slug, { limit: 1 }, { signal }).then((r) => r.summary),
    `equipment-rating:${slug}`,
  );
  if (resource.status !== 'success' || !resource.data?.count) return null;
  return <RatingLine summary={resource.data} className="mt-1.5" />;
}

/** Public equipment detail: `/equipment/:slug`. */
export default function EquipmentPage() {
  const { slug } = useParams({ strict: false });
  const [tab, setTab] = useState('details');
  const rentRef = useRef(null);
  const compact = useMediaQuery('(max-width: 63.999rem)');
  const resource = useResource(
    (signal) => catalogApi.equipment(slug, { signal }).then((r) => r.equipment),
    `catalog-equipment:${slug}`,
  );
  // Only a successful load of a published listing counts as a view.
  useRecordView('equipment', resource.data?.slug, resource.status === 'success');

  if (resource.status === 'loading') return <DetailSkeleton />;
  if (resource.status === 'error') {
    if (resource.error?.status === 404) return <NotFoundPage />;
    return (
      <div className="py-10">
        <LoadError error={resource.error} onRetry={resource.reload} what="this equipment" />
      </div>
    );
  }

  const item = resource.data;
  const { pricing } = item;
  const tabs = [
    { id: 'details', label: 'Details' },
    {
      id: 'specifications',
      label: 'Specifications',
      count: item.specifications.length || undefined,
    },
    { id: 'terms', label: 'Rental terms' },
  ];

  return (
    <article className="pt-3 pb-4 sm:pt-5">
      <nav aria-label="Breadcrumb">
        <ol className="flex flex-wrap items-center gap-1 text-[0.8125rem] text-muted [&_a]:inline-flex [&_a]:items-center max-lg:[&_a]:min-h-10">
          <li>
            <Link
              to="/equipment"
              className="rounded-xs underline-offset-4 hover:text-ink hover:underline"
            >
              Equipment
            </Link>
          </li>
          <li aria-hidden="true">
            <ChevronRight className="size-3.5" />
          </li>
          <li>
            <Link
              {...linkTo(`/equipment?category=${item.category.slug}`)}
              className="rounded-xs underline-offset-4 hover:text-ink hover:underline"
            >
              {item.category.name}
            </Link>
          </li>
          <li aria-hidden="true" className="max-sm:hidden">
            <ChevronRight className="size-3.5" />
          </li>
          <li aria-current="page" className="min-w-0 truncate text-ink-soft max-sm:hidden">
            {item.name}
          </li>
        </ol>
      </nav>

      <div className="mt-3 grid gap-6 sm:mt-4 md:gap-8 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)] xl:grid-cols-[minmax(0,0.72fr)_minmax(0,1fr)] lg:gap-10">
        <div className="w-full min-w-0 max-lg:mx-auto max-lg:max-w-lg lg:sticky lg:top-[calc(var(--sf-header-h)+1rem)] lg:self-start">
          <ProductGallery images={item.images} name={item.name} />
        </div>

        <div className="min-w-0">
          {item.brand && (
            <p className="text-[0.8125rem] font-semibold text-ink-soft">{item.brand}</p>
          )}
          <h1 className="mt-0.5 font-manrope text-[1.625rem] leading-tight font-bold tracking-[-0.02em] break-words text-ink sm:text-[2rem]">
            {item.name}
          </h1>
          <p className="mt-1 text-[0.8125rem] text-muted">
            {[item.category.name, item.model].filter(Boolean).join(' · ')}
          </p>
          <EquipmentRating slug={item.slug} />

          <dl className="mt-4 flex flex-wrap items-end gap-x-6 gap-y-3">
            <div>
              <dt className="sr-only">Per day</dt>
              <dd className="text-[1.75rem] leading-none font-bold tracking-[-0.02em] text-ink tabular-nums">
                {formatPKR(pricing.dailyRate)}
                <span className="ml-1 text-sm font-medium tracking-normal text-muted">/ day</span>
              </dd>
            </div>
            {pricing.hourlyRate !== null && (
              <div className="flex items-baseline gap-1.5 text-sm">
                <dt className="sr-only">Per hour</dt>
                <dd className="font-semibold text-ink-soft tabular-nums">
                  {formatPKR(pricing.hourlyRate)}
                  <span className="font-normal text-muted"> / hour</span>
                </dd>
              </div>
            )}
          </dl>
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
            <StockIndicator availability={item.availability} size="lg" variant="pill" />
            <dl className="flex items-baseline gap-1.5 text-[0.8125rem]">
              <dt className="text-muted">Refundable security deposit</dt>
              <dd className="font-semibold text-ink tabular-nums">
                {formatPKR(pricing.securityDeposit)}
              </dd>
            </dl>
          </div>

          <div ref={rentRef} className="mt-5 scroll-mt-20 border-t border-linen pt-5">
            <RentPanel equipment={item} />
          </div>

          <AssistantAboutEquipment item={item} />
        </div>
      </div>

      <div className="mt-8 grid gap-6 sm:mt-10 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-10">
        <div className="min-w-0">
          <Tabs
            items={tabs}
            value={tab}
            onChange={setTab}
            label="Equipment information"
            idBase={TAB_BASE}
            className="[&_[role=tab]]:min-h-11"
          />
          <TabPanel idBase={TAB_BASE} id="details" hidden={tab !== 'details'} className="pt-5">
            <h2 className="text-lg font-bold text-ink">Overview</h2>
            <p className="mt-2 max-w-reading text-[0.9375rem] leading-relaxed whitespace-pre-line text-ink-soft">
              {item.description || 'No description provided.'}
            </p>
            {item.includedAccessories.length > 0 && (
              <section aria-labelledby="accessories-heading" className="mt-6">
                <h2 id="accessories-heading" className="text-[0.9375rem] font-bold text-ink">
                  Included with every rental
                </h2>
                <ul className="mt-2.5 flex flex-wrap gap-2 text-[0.8125rem]">
                  {item.includedAccessories.map((accessory) => (
                    <li
                      key={accessory}
                      className="rounded-md border border-linen bg-porcelain px-2.5 py-1.5 text-ink-soft"
                    >
                      {accessory}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </TabPanel>
          <TabPanel
            idBase={TAB_BASE}
            id="specifications"
            hidden={tab !== 'specifications'}
            className="pt-5"
          >
            <h2 className="sr-only">Specifications</h2>
            {item.specifications.length === 0 ? (
              <p className="text-sm text-muted">No specifications listed.</p>
            ) : (
              <dl className="max-w-2xl divide-y divide-linen overflow-hidden rounded-lg border border-linen bg-porcelain text-sm">
                {item.specifications.map((spec) => (
                  <div
                    key={spec.key}
                    className="grid grid-cols-[minmax(7rem,38%)_1fr] gap-4 px-4 py-2.5"
                  >
                    <dt className="text-muted">{spec.key}</dt>
                    <dd className="font-medium break-words text-ink">{spec.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </TabPanel>
          <TabPanel idBase={TAB_BASE} id="terms" hidden={tab !== 'terms'} className="pt-5">
            <h2 className="sr-only">Rental terms</h2>
            <RentalTerms item={item} />
          </TabPanel>
        </div>
        <aside
          className="rf-scrollbar-hidden min-w-0 space-y-5 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-8rem)] lg:self-start lg:overflow-y-auto lg:overscroll-contain"
          aria-label="At a glance"
        >
          <QuickInfo item={item} />
          <ShopCard context={{ kind: 'equipment', slug: item.slug }} about={item.name} />
        </aside>
      </div>
      <ListingReviews
        kind="equipment"
        slug={item.slug}
        className="mt-10 border-t border-linen pt-8"
      />
      <RecentlyViewedSection
        exclude={{ kind: 'equipment', slug: item.slug }}
        className="mt-10 border-t border-linen pt-8"
      />
      {compact && <MobileRentBar target={rentRef} price={formatPKR(pricing.dailyRate)} />}
    </article>
  );
}
