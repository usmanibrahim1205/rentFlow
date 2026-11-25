import { useState } from 'react';
import { Link, useParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import NotFoundPage from '../../pages/NotFoundPage.jsx';
import { assetUrl } from '../../lib/config.js';
import { formatPKR } from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import AvailabilityCalendar from '../rental/AvailabilityCalendar.jsx';
import RentPanel from '../rental/RentPanel.jsx';
import { catalogApi } from './catalog.api.js';
import StockIndicator from './StockIndicator.jsx';
import AssistantAboutEquipment from '../assistant/AssistantAboutEquipment.jsx';

function Gallery({ images, name }) {
  const [selected, setSelected] = useState(0);
  if (images.length === 0) {
    return (
      <div className="flex aspect-[4/3] items-center justify-center rounded bg-line/50 text-sm text-muted">
        No photos yet
      </div>
    );
  }
  const current = images[Math.min(selected, images.length - 1)];

  return (
    <div>
      <div className="aspect-[4/3] overflow-hidden rounded bg-line/40">
        <img src={assetUrl(current.url)} alt={name} className="size-full object-contain" />
      </div>
      {images.length > 1 && (
        <ul className="mt-3 flex gap-2 overflow-x-auto" aria-label="Photos">
          {images.map((image, index) => (
            <li key={image.url}>
              <button
                type="button"
                aria-label={`Show photo ${index + 1}`}
                aria-pressed={index === selected}
                onClick={() => setSelected(index)}
                className={`block size-16 overflow-hidden rounded border-2 ${index === selected ? 'border-ink' : 'border-transparent opacity-70 hover:opacity-100'}`}
              >
                <img src={assetUrl(image.url)} alt="" className="size-full object-cover" />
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
  const { slug } = useParams();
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
    <article className="py-8">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/equipment" className="underline-offset-4 hover:text-ink hover:underline">
          Equipment
        </Link>
        <span aria-hidden="true"> / </span>
        <Link
          to={`/equipment?category=${item.category.slug}`}
          className="underline-offset-4 hover:text-ink hover:underline"
        >
          {item.category.name}
        </Link>
      </nav>

      <div className="mt-6 grid gap-10 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
        <Gallery images={item.images} name={item.name} />

        <div>
          <h1 className="text-3xl font-semibold tracking-tight">{item.name}</h1>
          {(item.brand || item.model) && (
            <p className="mt-1 text-ink-soft">
              {[item.brand, item.model].filter(Boolean).join(' · ')}
            </p>
          )}
          <div className="mt-3">
            <StockIndicator availability={item.availability} size="lg" />
          </div>

          <dl className="mt-6 divide-y divide-line border-y border-line text-sm">
            <div className="flex items-baseline justify-between py-3">
              <dt className="text-ink-soft">Per day</dt>
              <dd className="text-xl font-semibold tabular-nums">{formatPKR(pricing.dailyRate)}</dd>
            </div>
            {pricing.hourlyRate !== null && (
              <div className="flex items-baseline justify-between py-3">
                <dt className="text-ink-soft">Per hour</dt>
                <dd className="font-medium tabular-nums">{formatPKR(pricing.hourlyRate)}</dd>
              </div>
            )}
            <div className="flex items-baseline justify-between py-3">
              <dt className="text-ink-soft">Refundable security deposit</dt>
              <dd className="font-medium tabular-nums">{formatPKR(pricing.securityDeposit)}</dd>
            </div>
          </dl>

          <div className="mt-6">
            <RentPanel equipment={item} />
          </div>

          <AssistantAboutEquipment item={item} />

          {item.includedAccessories.length > 0 && (
            <section className="mt-8">
              <h2 className="text-sm font-semibold">Included with every rental</h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-soft">
                {item.includedAccessories.map((accessory) => (
                  <li key={accessory}>{accessory}</li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>

      <div className="mt-12 border-t border-line pt-8 lg:max-w-md">
        <AvailabilityCalendar slug={item.slug} />
      </div>

      <div className="mt-12 grid gap-10 border-t border-line pt-8 lg:grid-cols-2">
        <section>
          <h2 className="text-base font-semibold">About this equipment</h2>
          <p className="mt-3 text-sm leading-relaxed whitespace-pre-line text-ink-soft">
            {item.description || 'No description provided.'}
          </p>
        </section>
        <section>
          <h2 className="text-base font-semibold">Specifications</h2>
          {item.specifications.length === 0 ? (
            <p className="mt-3 text-sm text-muted">No specifications listed.</p>
          ) : (
            <dl className="mt-3 divide-y divide-line text-sm">
              {item.specifications.map((spec) => (
                <div key={spec.key} className="grid grid-cols-[minmax(8rem,40%)_1fr] gap-3 py-2.5">
                  <dt className="text-muted">{spec.key}</dt>
                  <dd>{spec.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      </div>
    </article>
  );
}
