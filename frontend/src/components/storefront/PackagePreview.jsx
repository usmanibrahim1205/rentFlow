import { ArrowRight, Package } from 'lucide-react';
import Link from '../ui/Link.jsx';
import { assetUrl } from '../../lib/config.js';
import { formatPKR } from '../../lib/format.js';
import { packageCover } from './assets.js';
import EditorialImage from './EditorialImage.jsx';
import ImageFallback from './ImageFallback.jsx';
import { sfButton } from './styles.js';

const SHOWN_COMPONENTS = 4;

/** Package media: the editorial cover when one matches, else real component photos. */
function PackageMedia({ pkg }) {
  const cover = packageCover(pkg);
  if (cover) {
    return (
      <EditorialImage
        image={cover}
        sizes="(min-width: 1024px) 22vw, (min-width: 768px) 40vw, 92vw"
        className="block size-full"
        imgClassName="size-full object-cover"
      />
    );
  }
  const photos = pkg.components.filter((c) => c.equipment.primaryImage).slice(0, 3);
  if (photos.length === 0) return <ImageFallback icon={Package} label="" tone="dark" />;
  return (
    <div
      className={`grid size-full gap-px bg-pine sm:gap-1.5 sm:bg-porcelain ${COLLAGE[photos.length]}`}
    >
      {photos.map((c, index) => (
        <div
          key={c.equipment.slug}
          className={`min-h-0 overflow-hidden bg-sf-canvas sm:rounded-lg ${index === 0 ? LEAD[photos.length] : ''}`}
        >
          <img
            src={assetUrl(c.equipment.primaryImage.url)}
            alt=""
            width={1600}
            height={1200}
            loading="lazy"
            decoding="async"
            className="size-full object-cover"
          />
        </div>
      ))}
    </div>
  );
}

// Phones keep the side-by-side strips (the frame is wide and short there). From
// `sm` the frame is a tall column, so the photos become an editorial collage:
// one lead photo over the upper ~60% and up to two equal supporting photos
// below. Catalogue photos sit on the Ivory canvas, so `object-cover` only trims
// canvas margin, and the tile colour matches it where it does not fill.
const COLLAGE = {
  1: '',
  2: 'auto-cols-fr grid-flow-col sm:grid-flow-row sm:grid-rows-[3fr_2fr]',
  3: 'auto-cols-fr grid-flow-col sm:grid-flow-row sm:grid-cols-2 sm:grid-rows-[3fr_2fr]',
};
const LEAD = { 1: '', 2: '', 3: 'sm:col-span-2' };

/**
 * Package preview (Phase C1): an atmospheric cover beside the package's
 * purpose, its actual composition with quantities, and the summed daily rate
 * and refundable deposits exactly as the API reports them. The cover is
 * illustrative; the list below it is what the package contains.
 */
export default function PackagePreview({ pkg, as: Heading = 'h3', style }) {
  const shown = pkg.components.slice(0, SHOWN_COMPONENTS);
  const more = pkg.components.length - shown.length;
  return (
    <li
      style={style}
      className="sf-reveal-item sf-press group relative grid overflow-hidden rounded-2xl border border-linen bg-porcelain transition-[box-shadow,border-color] duration-500 sf-ease hover:border-sf-line-hover hover:shadow-card-hover sm:grid-cols-[minmax(0,0.95fr)_minmax(0,1fr)]"
    >
      <div className="sf-zoom relative aspect-[2/1] overflow-hidden bg-pine sm:m-3 sm:mr-0 sm:aspect-auto sm:min-h-64 sm:rounded-xl">
        <PackageMedia pkg={pkg} />
      </div>
      <div className="flex flex-col p-4 min-[400px]:p-5 sm:p-6">
        <Heading className="sf-title text-ink">
          <Link
            to={`/packages/${pkg.slug}`}
            className="outline-none after:absolute after:inset-0 after:z-10 after:rounded-2xl focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-focus"
          >
            {pkg.name}
          </Link>
        </Heading>
        {pkg.description && (
          <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-ink-soft sm:mt-2 sm:line-clamp-3">
            {pkg.description}
          </p>
        )}
        <p className="sr-only">Includes:</p>
        <ul className="mt-3 space-y-1 border-t border-linen pt-3 text-[0.8125rem] text-ink-soft sm:mt-4">
          {shown.map((c) => (
            <li key={c.equipment.slug} className="flex gap-2">
              <span className="w-6 shrink-0 font-bold text-forest tabular-nums">{c.quantity}×</span>
              <span className="min-w-0 truncate">{c.equipment.name}</span>
            </li>
          ))}
          {more > 0 && (
            <li className="pl-8 text-muted">
              + {more} more item{more === 1 ? '' : 's'}
            </li>
          )}
        </ul>
        <div className="mt-auto flex flex-wrap items-end justify-between gap-x-4 gap-y-3 pt-4 sm:block sm:pt-5">
          <dl>
            <div>
              <dt className="sr-only">Daily rate, sum of items</dt>
              <dd className="text-sm text-ink-soft">
                <span className="text-lg font-bold text-ink tabular-nums">
                  {formatPKR(pkg.pricing.dailyRateTotal)}
                </span>{' '}
                / day
              </dd>
            </div>
            <div>
              <dt className="sr-only">Refundable deposits</dt>
              <dd className="mt-0.5 text-xs text-muted">
                + {formatPKR(pkg.pricing.securityDepositTotal)} refundable deposit
              </dd>
            </div>
          </dl>
          <span aria-hidden="true" className={`${sfButton('primary')} self-start sm:mt-5`}>
            View package
            <ArrowRight strokeWidth={1.75} className="sf-arrow" />
          </span>
        </div>
      </div>
    </li>
  );
}
