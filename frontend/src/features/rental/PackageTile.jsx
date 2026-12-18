import { ArrowRight } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import { formatPKR } from '../../lib/format.js';
import { categoryIcon } from '../catalog/categoryIcons.js';
import ProductImage from '../catalog/ProductImage.jsx';
import SaveButton from '../catalog/SaveButton.jsx';
import { packageCategories } from './packageCategories.js';

/**
 * A vendor-defined package as a comparable card: the real component photos
 * (one lead photo and up to two more), the categories it includes, how many
 * items, and the summed daily rate and deposits exactly as the API reports
 * them (no invented discounts). The whole card links to the package.
 */
export default function PackageTile({ pkg, as: Heading = 'h2', priority = false, view = 'grid' }) {
  const list = view === 'list';
  const pictures = pkg.components.filter((c) => c.equipment.primaryImage).slice(0, 3);
  const categories = packageCategories(pkg);
  const unitCount = pkg.components.reduce((sum, c) => sum + c.quantity, 0);
  const [lead, ...rest] = pictures;

  return (
    <li
      className={`sf-press group relative flex rounded-2xl border border-linen bg-sf-card p-2 transition-[border-color,box-shadow] duration-300 sf-ease hover:border-sf-line-hover hover:shadow-card-hover ${list ? 'items-start gap-2' : 'flex-col'}`}
    >
      <div
        aria-hidden="true"
        className={`grid gap-1 overflow-hidden rounded-xl ${list ? 'aspect-square w-1/3 shrink-0' : 'aspect-[16/9]'} ${rest.length && !list ? 'grid-cols-[2fr_1fr]' : ''}`}
      >
        <ProductImage
          image={lead?.equipment.primaryImage ?? null}
          alt=""
          ratio="h-full"
          fit="contain"
          priority={priority}
          sizes="(min-width: 1024px) 22vw, (min-width: 640px) 33vw, 66vw"
          className="bg-sf-well [&_img]:p-[5%] [&_img]:transition-transform [&_img]:duration-500 group-hover:[&_img]:scale-[1.04]"
        />
        {!list && rest.length > 0 && (
          <div className={`grid min-h-0 gap-1 ${rest.length > 1 ? 'grid-rows-2' : ''}`}>
            {rest.map((c) => (
              <ProductImage
                key={c.equipment.slug}
                image={c.equipment.primaryImage}
                alt=""
                ratio="h-full"
                fit="contain"
                sizes="(min-width: 1024px) 11vw, 33vw"
                className="bg-sf-well [&_img]:p-[6%]"
              />
            ))}
          </div>
        )}
      </div>

      <SaveButton
        kind="package"
        slug={pkg.slug}
        name={pkg.name}
        className={`absolute top-3.5 ${list ? 'left-3.5' : 'right-3.5'}`}
      />
      <div className={`flex min-w-0 flex-1 flex-col px-2 pb-1.5 ${list ? 'pt-1' : 'pt-3'}`}>
        <p className="text-[0.6875rem] font-medium text-muted">
          {pkg.components.length} product{pkg.components.length === 1 ? '' : 's'} · {unitCount} item
          {unitCount === 1 ? '' : 's'}
        </p>
        <Heading className="mt-0.5 text-[0.9375rem] leading-snug font-bold text-ink">
          <Link
            to={`/packages/${pkg.slug}`}
            className="rounded-xs after:absolute after:inset-0 after:rounded-2xl focus-visible:outline-none group-has-[a:focus-visible]:after:outline-2 group-has-[a:focus-visible]:after:outline-offset-2 group-has-[a:focus-visible]:after:outline-forest"
          >
            {pkg.name}
          </Link>
        </Heading>
        <p className="mt-1 line-clamp-2 min-h-[2.6em] text-[0.8125rem] leading-[1.3] text-ink-soft">
          {pkg.description || 'A ready-made kit from the rental team.'}
        </p>
        {categories.length > 0 && (
          <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Includes">
            {categories.map((category) => {
              const Icon = categoryIcon(category);
              return (
                <li
                  key={category.slug}
                  className="inline-flex items-center gap-1 rounded-md border border-linen bg-ivory px-1.5 py-0.5 text-[0.6875rem] font-medium text-ink-soft"
                >
                  <Icon aria-hidden="true" strokeWidth={1.8} className="size-3" />
                  {category.name}
                </li>
              );
            })}
          </ul>
        )}
        <div className="mt-auto flex items-end justify-between gap-3 pt-3.5">
          <dl className="min-w-0">
            <div>
              <dt className="sr-only">Daily rate, sum of items</dt>
              <dd className="text-[0.9375rem] whitespace-nowrap">
                <span className="font-bold text-ink tabular-nums">
                  {formatPKR(pkg.pricing.dailyRateTotal)}
                </span>
                <span className="text-sm text-muted"> / day</span>
              </dd>
            </div>
            <div>
              <dt className="sr-only">Refundable deposits</dt>
              <dd className="text-[0.6875rem] text-muted">
                + {formatPKR(pkg.pricing.securityDepositTotal)} refundable deposit
              </dd>
            </div>
          </dl>
          <span
            aria-hidden="true"
            className={`${list ? 'hidden' : 'inline-flex'} size-8 shrink-0 items-center justify-center rounded-full bg-sf-lime text-forest transition-[background-color,transform] duration-300 group-hover:translate-x-0.5 group-hover:bg-sf-lime-hover`}
          >
            <ArrowRight strokeWidth={2} className="size-4" />
          </span>
        </div>
      </div>
    </li>
  );
}
