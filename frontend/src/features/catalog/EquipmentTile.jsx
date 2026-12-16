import { ArrowRight, Star } from 'lucide-react';
import Link from '../../components/ui/Link.jsx';
import { formatPKR } from '../../lib/format.js';
import ProductImage from './ProductImage.jsx';
import SaveButton from './SaveButton.jsx';
import StockIndicator from './StockIndicator.jsx';

/**
 * The customer-facing equipment card (catalogue grid and list, saved items).
 * Shows operational stock only — never date-specific availability, which
 * needs a check. `as` is the heading level for the name, so each page keeps
 * its outline. The whole card is one link (its ::after covers the tile);
 * the save toggle sits above that layer.
 */
export default function EquipmentTile({
  item,
  as: Heading = 'h2',
  priority = false,
  layout = 'grid',
  catalogue = false,
}) {
  const meta = [item.category?.name, item.brand].filter(Boolean).join(' · ');
  const list = layout === 'list';
  const linkClass = `after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-forest ${catalogue ? 'after:rounded-[1.125rem]' : 'after:rounded-lg'}`;
  return (
    <li
      className={`sf-press group relative flex border border-linen bg-sf-card transition-[border-color,box-shadow,transform] duration-300 sf-ease hover:border-sf-line-hover hover:shadow-card-hover ${
        catalogue ? 'rounded-[1.125rem] shadow-card' : 'rounded-lg'
      } ${
        list
          ? 'flex-row items-start gap-2.5 p-2.5 sm:gap-4'
          : catalogue
            ? 'flex-col p-0.5'
            : 'flex-col p-2'
      }`}
    >
      <div className={`relative shrink-0 ${list ? 'w-[35%] max-w-44' : ''}`}>
        <ProductImage
          image={item.primaryImage}
          alt={item.name}
          priority={priority}
          fit="contain"
          ratio={catalogue && !list ? 'aspect-[1.85]' : 'aspect-[4/3]'}
          sizes={list ? '176px' : '(min-width: 1280px) 22vw, (min-width: 640px) 33vw, 50vw'}
          className={`bg-sf-well group-hover:[&_img]:scale-[1.04] ${catalogue ? 'rounded-[0.9375rem]' : 'rounded-md'}`}
        />
        <SaveButton
          slug={item.slug}
          name={item.name}
          className={`absolute top-1.5 right-1.5 ${catalogue ? 'sm:size-10' : ''}`}
        />
      </div>
      <div
        className={`@container flex min-w-0 flex-1 flex-col ${
          list
            ? 'py-1 pr-1.5'
            : catalogue
              ? 'px-2 pt-2 pb-2 sm:px-3.5 sm:pb-3'
              : 'px-1.5 pt-3 pb-1.5'
        }`}
      >
        {meta && (!catalogue || list) && (
          <p className="truncate text-[0.6875rem] font-medium text-muted">{meta}</p>
        )}
        <Heading
          className={`text-sm leading-snug text-ink ${
            catalogue ? 'font-extrabold sm:text-[0.9375rem]' : 'mt-1 font-semibold'
          } ${
            list
              ? 'sm:text-[0.9375rem]'
              : catalogue
                ? 'line-clamp-2'
                : 'line-clamp-2 min-h-[2.75em]'
          }`}
        >
          {catalogue ? (
            item.name
          ) : (
            <Link to={`/equipment/${item.slug}`} className={linkClass}>
              {item.name}
            </Link>
          )}
        </Heading>
        {list && item.model && <p className="mt-0.5 text-xs text-muted">{item.model}</p>}
        {catalogue && (
          <p className="mt-1 flex min-h-5 items-center gap-1 text-xs text-ink sm:text-sm">
            {item.rating?.count > 0 ? (
              <>
                <Star aria-hidden="true" className="size-3.5 fill-amber-500 text-amber-500" />
                <span className="font-bold" aria-label={`${item.rating.average} out of 5`}>
                  {item.rating.average.toFixed(1)}
                </span>
                <span className="text-ink-soft" aria-label={`${item.rating.count} reviews`}>
                  ({item.rating.count})
                </span>
              </>
            ) : (
              <span className="text-muted">No reviews yet</span>
            )}
          </p>
        )}
        <div
          className={`mt-auto flex gap-1.5 ${catalogue ? 'flex-wrap items-center pt-1 @[12.5rem]:justify-between' : 'flex-col items-start pt-3 @[15rem]:flex-row @[15rem]:flex-wrap @[15rem]:items-center @[15rem]:justify-between @[15rem]:gap-x-3'} ${
            list ? '@[15rem]:justify-start @[15rem]:gap-x-6' : ''
          }`}
        >
          <p className="text-sm whitespace-nowrap">
            <span className="font-bold text-ink tabular-nums">
              {formatPKR(item.pricing.dailyRate)}
            </span>
            <span className="text-muted"> / day</span>
            {list && item.pricing.hourlyRate != null && (
              <span className="text-muted"> · {formatPKR(item.pricing.hourlyRate)} / hour</span>
            )}
          </p>
          <StockIndicator availability={item.availability} variant={catalogue ? 'badge' : 'pill'} />
        </div>
        {catalogue && (
          <Link
            to={`/equipment/${item.slug}`}
            aria-label={`View Equipment: ${item.name}`}
            className={`${linkClass} mt-3 flex min-h-9 w-full items-center justify-center gap-1.5 rounded-full bg-forest px-1.5 text-center text-xs leading-tight font-bold text-ivory transition-colors group-hover:bg-pine sm:mt-4 sm:min-h-9.5 sm:text-sm`}
          >
            View Equipment{' '}
            <ArrowRight aria-hidden="true" className="size-4 shrink-0 max-[380px]:hidden" />
          </Link>
        )}
      </div>
    </li>
  );
}
