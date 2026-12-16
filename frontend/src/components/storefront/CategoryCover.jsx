import { ArrowRight, Shapes } from 'lucide-react';
import Link from '../ui/Link.jsx';
import { assetUrl } from '../../lib/config.js';
import { linkTo } from '../../lib/routing.js';
import { categoryCover } from './assets.js';
import EditorialImage from './EditorialImage.jsx';
import ImageFallback from './ImageFallback.jsx';

const COVER_SIZES = '(min-width: 1024px) 19vw, (min-width: 640px) 26vw, 44vw';

/** The category's own cover (set by the vendor catalogue, served from image storage). */
function StoredCover({ image }) {
  const srcSet = image.thumbUrl
    ? `${assetUrl(image.thumbUrl)} ${image.thumbWidth}w, ${assetUrl(image.url)} ${image.width}w`
    : undefined;
  return (
    <img
      src={assetUrl(image.url)}
      srcSet={srcSet}
      sizes={srcSet ? COVER_SIZES : undefined}
      alt=""
      width={image.width}
      height={image.height}
      loading="lazy"
      decoding="async"
      className="size-full object-cover"
    />
  );
}

/**
 * Photography-led category entry (Phase C1). Uses the category's stored cover
 * image when it has one; else the bundled editorial cover when the category
 * matches one (cameras, lenses, lighting, audio, drones); otherwise a real
 * catalogue photo from that category, if the page already has one; else the
 * linen fallback. Name, item count and description come from the API, so new
 * categories render without design work.
 */
export default function CategoryCover({ category, photo, as: Heading = 'h3', style }) {
  const stored = category.coverImage?.url ? category.coverImage : null;
  const cover = stored ? null : categoryCover(category);
  const count = category.equipmentCount;
  return (
    <li style={style} className="sf-reveal-item">
      <Link
        {...linkTo(`/equipment?category=${category.slug}`)}
        className="sf-press group block rounded-2xl outline-offset-4"
      >
        <div className="sf-zoom relative aspect-square overflow-hidden rounded-2xl bg-sf-sand">
          {stored ? (
            <StoredCover image={stored} />
          ) : cover ? (
            <EditorialImage
              image={cover}
              sizes={COVER_SIZES}
              className="block size-full"
              imgClassName="size-full object-cover"
            />
          ) : photo?.url ? (
            <img
              src={assetUrl(photo.url)}
              alt=""
              width={1200}
              height={900}
              loading="lazy"
              decoding="async"
              className="size-full object-cover"
            />
          ) : (
            <ImageFallback icon={Shapes} label="" />
          )}
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 rounded-2xl ring-1 ring-pine/[0.06] ring-inset"
          />
        </div>
        <div className="mt-2.5 flex items-center gap-2 sm:mt-3">
          <Heading className="text-[0.9375rem] font-bold text-ink">{category.name}</Heading>
          <ArrowRight
            aria-hidden="true"
            strokeWidth={1.75}
            className="sf-arrow size-4 text-forest"
          />
        </div>
        <span className="mt-0.5 block text-xs text-muted tabular-nums">
          {count} item{count === 1 ? '' : 's'}
        </span>
        {category.description && (
          <span className="mt-1 line-clamp-2 hidden text-xs leading-relaxed text-ink-soft sm:block">
            {category.description}
          </span>
        )}
      </Link>
    </li>
  );
}
