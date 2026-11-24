import { useState } from 'react';
import { Link, useParams } from 'react-router';
import LoadingState from '../../components/feedback/LoadingState.jsx';
import LoadError from '../../components/ui/LoadError.jsx';
import { buttonStyles, filterSelectStyles } from '../../components/ui/styles.js';
import { assetUrl } from '../../lib/config.js';
import { formatPKR } from '../../lib/format.js';
import { useResource } from '../../lib/useResource.js';
import NotFoundPage from '../../pages/NotFoundPage.jsx';
import { rentalApi } from './rental.api.js';
import { useRentalCart } from './RentalCartContext.js';

/** Public package detail: `/packages/:slug`. */
export default function PackagePage() {
  const { slug } = useParams();
  const cart = useRentalCart();
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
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

  return (
    <article className="py-8">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link to="/packages" className="underline-offset-4 hover:text-ink hover:underline">
          Packages
        </Link>
      </nav>
      <div className="mt-4 grid gap-10 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">{pkg.name}</h1>
          {pkg.description && (
            <p className="mt-3 whitespace-pre-line text-ink-soft">{pkg.description}</p>
          )}
          <h2 className="mt-8 text-base font-semibold">Included equipment</h2>
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {pkg.components.map((c) => (
              <li key={c.equipment.slug} className="flex items-center gap-4 py-3">
                {c.equipment.primaryImage ? (
                  <img
                    src={assetUrl(c.equipment.primaryImage.url)}
                    alt=""
                    className="size-12 rounded object-cover"
                  />
                ) : (
                  <span aria-hidden="true" className="size-12 rounded bg-line/60" />
                )}
                <div className="min-w-0 flex-1">
                  <Link
                    to={`/equipment/${c.equipment.slug}`}
                    className="font-medium underline-offset-4 hover:underline"
                  >
                    {c.equipment.name}
                  </Link>
                  <p className="text-xs text-muted">
                    {[c.equipment.brand, c.equipment.model].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <span className="text-sm tabular-nums">× {c.quantity}</span>
              </li>
            ))}
          </ul>
        </div>

        <aside className="self-start border border-line bg-surface p-5">
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-ink-soft">Per day (sum of items)</dt>
              <dd className="text-lg font-semibold tabular-nums">
                {formatPKR(pkg.pricing.dailyRateTotal)}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-ink-soft">Refundable deposits</dt>
              <dd className="tabular-nums">{formatPKR(pkg.pricing.securityDepositTotal)}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-muted">
            The exact price for your dates (including any hourly pricing) is shown in your rental
            quotation.
          </p>
          <div className="mt-5 flex flex-wrap items-end gap-3">
            <label className="text-sm">
              <span className="block font-medium">Quantity</span>
              <select
                className={`${filterSelectStyles} mt-1.5`}
                value={quantity}
                onChange={(event) => setQuantity(Number(event.target.value))}
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={buttonStyles.primary}
              onClick={() => {
                cart.addPackage({ slug: pkg.slug, name: pkg.name }, quantity);
                setAdded(true);
              }}
            >
              Add package to rental
            </button>
          </div>
          {added && (
            <Link
              to="/rental"
              className="mt-3 inline-block text-sm font-medium text-accent underline-offset-4 hover:underline"
            >
              Added — choose dates and review ({cart.count})
            </Link>
          )}
        </aside>
      </div>
    </article>
  );
}
