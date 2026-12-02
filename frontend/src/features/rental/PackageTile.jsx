import Link from '../../components/ui/Link.jsx';
import { formatPKR } from '../../lib/format.js';
import ProductImage from '../catalog/ProductImage.jsx';

/**
 * A vendor-defined package as a curated collection: the real component
 * photos, what is included, and the summed daily rate and deposits exactly as
 * the API reports them (no invented discounts).
 */
export default function PackageTile({ pkg, as: Heading = 'h2' }) {
  const pictures = pkg.components.filter((c) => c.equipment.primaryImage).slice(0, 3);
  return (
    <li className="group relative flex flex-col border-t border-ink pt-4">
      <div className="grid grid-cols-3 gap-1" aria-hidden="true">
        {pictures.length < 2 ? (
          <ProductImage
            image={pictures[0]?.equipment.primaryImage ?? null}
            alt=""
            ratio="aspect-[3/1]"
            fit="contain"
            sizes="(min-width: 1024px) 33vw, 100vw"
            className="col-span-3"
          />
        ) : (
          [0, 1, 2].map((slot) =>
            pictures[slot] ? (
              <ProductImage
                key={pictures[slot].equipment.slug}
                image={pictures[slot].equipment.primaryImage}
                alt=""
                ratio="aspect-square"
                sizes="(min-width: 1024px) 11vw, 33vw"
              />
            ) : (
              <span key={`empty-${slot}`} className="aspect-square bg-sunken" />
            ),
          )
        )}
      </div>
      <Heading className="mt-4 type-section">
        <Link
          to={`/packages/${pkg.slug}`}
          className="after:absolute after:inset-0 group-hover:underline group-hover:underline-offset-4"
        >
          {pkg.name}
        </Link>
      </Heading>
      {pkg.description && <p className="mt-1 text-sm text-ink-soft">{pkg.description}</p>}
      <ul className="mt-3 space-y-0.5 text-sm text-ink-soft">
        {pkg.components.map((c) => (
          <li key={c.equipment.slug} className="flex gap-2">
            <span className="w-7 shrink-0 text-right font-medium text-ink tabular-nums">
              {c.quantity}×
            </span>
            <span className="min-w-0">{c.equipment.name}</span>
          </li>
        ))}
      </ul>
      <dl className="mt-auto flex flex-wrap gap-x-6 gap-y-1 pt-4 text-sm">
        <div>
          <dt className="sr-only">Daily rate, sum of items</dt>
          <dd>
            <span className="font-semibold tabular-nums">
              {formatPKR(pkg.pricing.dailyRateTotal)}
            </span>
            <span className="text-muted"> / day</span>
          </dd>
        </div>
        <div>
          <dt className="sr-only">Refundable deposits</dt>
          <dd className="text-muted">
            + {formatPKR(pkg.pricing.securityDepositTotal)} refundable deposit
          </dd>
        </div>
      </dl>
    </li>
  );
}
