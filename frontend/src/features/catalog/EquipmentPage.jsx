import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { useParams } from '@tanstack/react-router';
import Link from '../../components/ui/Link.jsx';
import { linkTo } from '../../lib/routing.js';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { assetUrl } from '../../lib/config.js';
import { formatPKR } from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import NotFoundPage from '../../pages/NotFoundPage.jsx';
import AssistantAboutEquipment from '../assistant/AssistantAboutEquipment.jsx';
import AvailabilityCalendar from '../rental/AvailabilityCalendar.jsx';
import RentPanel from '../rental/RentPanel.jsx';
import { catalogApi } from './catalog.api.js';
import ProductImage from './ProductImage.jsx';
import StockIndicator from './StockIndicator.jsx';

function Gallery({ images, name }) {
  const [selected, setSelected] = useState(0);
  if (images.length === 0) {
    return <ProductImage image={null} alt={name} fit="contain" />;
  }
  const current = images[Math.min(selected, images.length - 1)];

  return (
    <div>
      <ProductImage
        key={current.url}
        image={current}
        alt={name}
        fit="contain"
        priority
        sizes="(min-width: 1024px) 55vw, 100vw"
        className="animate-overlay-in"
      />
      {images.length > 1 && (
        <ul className="mt-3 flex gap-2 overflow-x-auto pb-1" aria-label="Photos">
          {images.map((image, index) => (
            <li key={image.url} className="shrink-0">
              <button
                type="button"
                aria-label={`Show photo ${index + 1}`}
                aria-pressed={index === selected}
                onClick={() => setSelected(index)}
                className={`block size-16 overflow-hidden border-2 transition-opacity sm:size-20 ${
                  index === selected
                    ? 'border-ink'
                    : 'border-transparent opacity-70 hover:opacity-100'
                }`}
              >
                <img
                  src={assetUrl(image.url)}
                  alt=""
                  width={80}
                  height={80}
                  loading="lazy"
                  className="size-full object-cover"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Public equipment detail: `/equipment/:slug`. */
export default function EquipmentPage() {
  const { slug } = useParams({ strict: false });
  const resource = useResource(
    (signal) => catalogApi.equipment(slug, { signal }).then((r) => r.equipment),
    `catalog-equipment:${slug}`,
  );

  if (resource.status === 'loading') return <LoadingState label="Loading equipment" />;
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

  return (
    <article className="pt-6 pb-4 sm:pt-8">
      <nav aria-label="Breadcrumb">
        <ol className="flex flex-wrap items-center gap-1 text-sm text-muted">
          <li>
            <Link to="/equipment" className="underline-offset-4 hover:text-ink hover:underline">
              Equipment
            </Link>
          </li>
          <li aria-hidden="true">
            <ChevronRight className="size-3.5" />
          </li>
          <li>
            <Link
              {...linkTo(`/equipment?category=${item.category.slug}`)}
              className="underline-offset-4 hover:text-ink hover:underline"
            >
              {item.category.name}
            </Link>
          </li>
        </ol>
      </nav>

      <div className="mt-6 grid gap-10 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] xl:gap-16">
        <Gallery images={item.images} name={item.name} />

        <div className="min-w-0 lg:sticky lg:top-24 lg:self-start">
          <p className="type-overline text-muted">{item.category.name}</p>
          <h1 className="mt-2 type-headline break-words">{item.name}</h1>
          {(item.brand || item.model) && (
            <p className="mt-2 text-ink-soft">
              {[item.brand, item.model].filter(Boolean).join(' · ')}
            </p>
          )}
          <div className="mt-3">
            <StockIndicator availability={item.availability} size="lg" />
          </div>

          <dl className="mt-6 grid grid-cols-2 border-y border-line sm:grid-cols-3">
            <div className="py-3 pr-4">
              <dt className="type-caption text-muted">Per day</dt>
              <dd className="mt-0.5 text-xl font-semibold tabular-nums">
                {formatPKR(pricing.dailyRate)}
              </dd>
            </div>
            {pricing.hourlyRate !== null && (
              <div className="py-3 pr-4">
                <dt className="type-caption text-muted">Per hour</dt>
                <dd className="mt-0.5 text-xl font-semibold tabular-nums">
                  {formatPKR(pricing.hourlyRate)}
                </dd>
              </div>
            )}
            <div className="col-span-2 border-t border-line py-3 sm:col-span-1 sm:border-t-0">
              <dt className="type-caption text-muted">Refundable security deposit</dt>
              <dd className="mt-0.5 text-xl font-semibold tabular-nums">
                {formatPKR(pricing.securityDeposit)}
              </dd>
            </div>
          </dl>

          <div className="mt-6">
            <RentPanel equipment={item} />
          </div>

          <AssistantAboutEquipment item={item} />
        </div>
      </div>

      <div className="mt-16 grid gap-12 border-t border-line pt-10 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] xl:gap-16">
        <div className="min-w-0 space-y-12">
          <section aria-labelledby="about-heading">
            <h2 id="about-heading" className="type-section">
              About this equipment
            </h2>
            <p className="mt-3 max-w-reading leading-relaxed whitespace-pre-line text-ink-soft">
              {item.description || 'No description provided.'}
            </p>
          </section>
          <section aria-labelledby="specs-heading">
            <h2 id="specs-heading" className="type-section">
              Specifications
            </h2>
            {item.specifications.length === 0 ? (
              <p className="mt-3 text-sm text-muted">No specifications listed.</p>
            ) : (
              <dl className="mt-3 divide-y divide-line border-y border-line text-sm">
                {item.specifications.map((spec) => (
                  <div key={spec.key} className="grid grid-cols-[minmax(7rem,38%)_1fr] gap-4 py-3">
                    <dt className="text-muted">{spec.key}</dt>
                    <dd className="break-words">{spec.value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        </div>
        <div className="min-w-0 space-y-12">
          {item.includedAccessories.length > 0 && (
            <section aria-labelledby="accessories-heading">
              <h2 id="accessories-heading" className="type-section">
                Included with every rental
              </h2>
              <ul className="mt-3 divide-y divide-line border-y border-line text-sm">
                {item.includedAccessories.map((accessory) => (
                  <li key={accessory} className="py-2.5">
                    {accessory}
                  </li>
                ))}
              </ul>
            </section>
          )}
          <div className="max-w-md">
            <AvailabilityCalendar slug={item.slug} />
          </div>
        </div>
      </div>
    </article>
  );
}
