import Link from '../../components/ui/Link.jsx';
import { formatPKR } from '../../lib/format.js';
import ProductImage from './ProductImage.jsx';
import SaveButton from './SaveButton.jsx';
import StockIndicator from './StockIndicator.jsx';

/**
 * The customer-facing equipment card (catalogue grid and list, saved items).
 * Shows operational stock only — never date-specific availability, which
 * needs a check. `as` is the heading level for the name, so each page keeps
 * its outline. The whole card is one link (the name's ::after covers it);
 * the save toggle sits above that layer.
 */
export default function EquipmentTile({
  item,
  as: Heading = 'h2',
  priority = false,
  layout = 'grid',
}) {
  const meta = [item.category?.name, item.brand].filter(Boolean).join(' · ');
  const list = layout === 'list';
  return (
    <li
      className={`sf-press group relative flex rounded-lg border border-linen bg-sf-card transition-[border-color,box-shadow,transform] duration-300 sf-ease hover:border-sf-line-hover hover:shadow-card-hover ${
        list ? 'flex-row items-stretch gap-4 p-2.5 sm:gap-5' : 'flex-col p-2'
      }`}
    >
      <div className={`relative shrink-0 ${list ? 'w-32 sm:w-44' : ''}`}>
        <ProductImage
          image={item.primaryImage}
          alt={item.name}
          priority={priority}
          fit="contain"
          ratio={list ? 'aspect-[4/3]' : 'aspect-[4/3]'}
          sizes={list ? '176px' : '(min-width: 1280px) 22vw, (min-width: 640px) 33vw, 50vw'}
          className="rounded-md bg-sf-well [&_img]:transition-transform [&_img]:duration-500 group-hover:[&_img]:scale-[1.04]"
        />
        <SaveButton slug={item.slug} name={item.name} className="absolute top-2 right-2" />
      </div>
      <div
        className={`@container flex min-w-0 flex-1 flex-col ${list ? 'py-1 pr-2' : 'px-1.5 pt-3 pb-1.5'}`}
      >
        {meta && <p className="truncate text-[0.6875rem] font-medium text-muted">{meta}</p>}
        <Heading
          className={`mt-1 text-sm leading-snug font-semibold text-ink ${
            list ? 'sm:text-[0.9375rem]' : 'line-clamp-2 min-h-[2.75em]'
          }`}
        >
          <Link
            to={`/equipment/${item.slug}`}
            className="rounded-xs after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none group-has-[a:focus-visible]:after:outline-2 group-has-[a:focus-visible]:after:outline-offset-2 group-has-[a:focus-visible]:after:outline-forest"
          >
            {item.name}
          </Link>
        </Heading>
        {list && item.model && <p className="mt-0.5 text-xs text-muted">{item.model}</p>}
        <div
          className={`mt-auto flex flex-col items-start gap-1.5 pt-3 @[15rem]:flex-row @[15rem]:items-center @[15rem]:justify-between @[15rem]:gap-3 ${
            list ? '@[15rem]:justify-start @[15rem]:gap-6' : ''
          }`}
        >
          <p className="text-sm whitespace-nowrap">
            <span className="font-bold text-ink tabular-nums">
              {formatPKR(item.pricing.dailyRate)}
            </span>
            <span className="text-muted"> / day</span>
            {list && item.pricing.hourlyRate != null && (
              <span className="text-muted">
                {' '}
                · {formatPKR(item.pricing.hourlyRate)} / hour
              </span>
            )}
          </p>
          <StockIndicator availability={item.availability} variant="pill" />
        </div>
      </div>
    </li>
  );
}
