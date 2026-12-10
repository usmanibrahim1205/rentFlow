import { ChevronLeft, ChevronRight, Maximize2 } from 'lucide-react';
import { useState } from 'react';
import Dialog from '../../components/ui/Dialog.jsx';
import { assetUrl } from '../../lib/config.js';
import ProductImage from './ProductImage.jsx';

const arrow =
  'inline-flex size-10 items-center justify-center rounded-full bg-porcelain/95 text-ink shadow-[0_1px_3px_rgb(16_39_31/0.18)] transition-colors hover:bg-white disabled:opacity-40 [&_svg]:size-5';

/**
 * Product gallery: thumbnails in a column beside the photo from `sm` (a row
 * under it on phones), one fixed 4:3 frame with the photo contained (never
 * cropped or stretched), and an enlarge control that opens the photo in a
 * dialog with previous/next. `images`: [{ url }].
 */
export default function ProductGallery({ images, name }) {
  const [selected, setSelected] = useState(0);
  const [zoom, setZoom] = useState(false);
  if (images.length === 0) {
    return (
      <ProductImage image={null} alt={name} fit="contain" className="rounded-lg bg-sf-well" />
    );
  }
  const index = Math.min(selected, images.length - 1);
  const current = images[index];
  const many = images.length > 1;
  const go = (delta) => setSelected((index + delta + images.length) % images.length);

  return (
    <div className="flex flex-col-reverse gap-2.5 sm:flex-row sm:gap-3">
      {many && (
        <ul
          className="flex shrink-0 gap-2 overflow-x-auto pb-1 [scrollbar-width:thin] sm:max-h-[min(24rem,52vw)] sm:w-[3.75rem] sm:flex-col sm:overflow-x-visible sm:overflow-y-auto sm:pr-0.5 sm:pb-0 lg:max-h-[min(24rem,26vw)]"
          aria-label="Photos"
        >
          {images.map((image, i) => (
            <li key={image.url} className="shrink-0">
              <button
                type="button"
                aria-label={`Show photo ${i + 1}`}
                aria-pressed={i === index}
                onClick={() => setSelected(i)}
                className={`block size-16 overflow-hidden rounded-md border-2 bg-sf-well p-1 transition-[border-color,opacity] duration-200 sm:size-[3.5rem] ${
                  i === index
                    ? 'border-sf-lime-hover'
                    : 'border-transparent opacity-75 hover:opacity-100'
                }`}
              >
                <img
                  src={assetUrl(image.url)}
                  alt=""
                  width={68}
                  height={68}
                  loading="lazy"
                  className="size-full rounded-sm object-contain"
                />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="relative min-w-0 flex-1">
        <ProductImage
          key={current.url}
          image={current}
          alt={name}
          fit="contain"
          priority
          sizes="(min-width: 1024px) 36vw, 512px"
          className="animate-overlay-in rounded-lg bg-sf-well [&_img]:p-[4%]"
        />
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label="Enlarge photo"
          title="Enlarge photo"
          onClick={() => setZoom(true)}
          className="absolute right-3 bottom-3 inline-flex size-9 items-center justify-center rounded-md bg-porcelain/95 text-ink shadow-[0_1px_3px_rgb(16_39_31/0.16)] transition-colors hover:bg-white [&_svg]:size-4"
        >
          <Maximize2 aria-hidden="true" strokeWidth={1.8} />
        </button>
      </div>

      <Dialog
        open={zoom}
        onClose={() => setZoom(false)}
        title={name}
        description={many ? `Photo ${index + 1} of ${images.length}` : undefined}
        size="xl"
      >
        {zoom && (
          <div className="relative">
            <img
              src={assetUrl(current.url)}
              alt={name}
              className="mx-auto max-h-[calc(100dvh-11rem)] w-auto max-w-full object-contain"
            />
            {many && (
              <div className="pointer-events-none absolute inset-x-2 top-1/2 flex -translate-y-1/2 justify-between">
                <button
                  type="button"
                  className={`${arrow} pointer-events-auto`}
                  aria-label="Previous photo"
                  onClick={() => go(-1)}
                >
                  <ChevronLeft aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`${arrow} pointer-events-auto`}
                  aria-label="Next photo"
                  onClick={() => go(1)}
                >
                  <ChevronRight aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
