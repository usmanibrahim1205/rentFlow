import { useState } from 'react';
import Link from '../ui/Link.jsx';
import { assetUrl } from '../../lib/config.js';
import { formatPKR } from '../../lib/format.js';
import StockIndicator from '../../features/catalog/StockIndicator.jsx';
import ImageFallback from './ImageFallback.jsx';

/** Real catalogue photo in a stable 4:3 frame, or the linen fallback. */
export function ProductPhoto({ image, alt, priority = false, sizes, className = '' }) {
  const [failed, setFailed] = useState(false);
  const src = image?.url ? assetUrl(image.url) : null;
  return (
    <div className={`sf-zoom relative aspect-[4/3] overflow-hidden bg-sf-well ${className}`}>
      {src && !failed ? (
        <img
          src={src}
          alt={alt}
          width={1200}
          height={900}
          sizes={sizes}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      ) : (
        <ImageFallback />
      )}
    </div>
  );
}

/**
 * Storefront product card (Phase C1): the catalogue's real photo, brand and
 * category, the actual rate with its period, and operational stock. Stock is
 * units in service — never date availability. The name link is stretched over
 * the whole card; `as` keeps each page's heading outline.
 */
export default function ProductCard({
  item,
  as: Heading = 'h3',
  priority = false,
  sizes = '(min-width: 1024px) 22vw, 48vw',
  className = '',
  style,
}) {
  const meta = [item.brand, item.category?.name].filter(Boolean).join(' · ');
  const { dailyRate, hourlyRate } = item.pricing;
  return (
    <li
      style={style}
      className={`sf-press group relative flex flex-col overflow-hidden rounded-2xl border border-linen bg-porcelain transition-[box-shadow,border-color] duration-500 sf-ease hover:border-sf-line-hover hover:shadow-card-hover ${className}`}
    >
      <ProductPhoto image={item.primaryImage} alt={item.name} priority={priority} sizes={sizes} />
      <div className="flex flex-1 flex-col px-3 pt-3 pb-3.5 min-[400px]:px-4 sm:px-5 sm:pt-4 sm:pb-4">
        {meta && (
          <p className="text-xs font-medium text-muted max-sm:truncate sm:text-[0.6875rem] sm:tracking-wide">
            {meta}
          </p>
        )}
        <Heading className="mt-1 text-sm leading-snug font-bold text-ink sm:text-[0.9375rem]">
          <Link
            to={`/equipment/${item.slug}`}
            className="outline-none after:absolute after:inset-0 after:rounded-2xl focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-focus"
          >
            {item.name}
          </Link>
        </Heading>
        <p className="mt-2 text-[0.8125rem] text-ink-soft sm:text-sm">
          <span className="text-[0.9375rem] font-bold text-ink tabular-nums sm:text-base">
            {formatPKR(dailyRate)}
          </span>
          <span> / day</span>
          {hourlyRate ? (
            <span className="block text-xs text-muted sm:inline sm:text-sm">
              <span className="hidden sm:inline">{' · '}</span>
              <span className="tabular-nums">{formatPKR(hourlyRate)}</span> / hour
            </span>
          ) : null}
        </p>
        <div className="mt-auto pt-2.5 sm:pt-3">
          <StockIndicator availability={item.availability} />
        </div>
      </div>
    </li>
  );
}
