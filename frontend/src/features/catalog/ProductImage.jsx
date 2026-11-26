import { Camera } from 'lucide-react';
import { useState } from 'react';
import { assetUrl } from '../../lib/config.js';

/**
 * Product photo in a fixed-ratio frame (stable layout before it loads).
 * Falls back to a labelled placeholder when there is no image or the file
 * fails to load. Lazy-loaded unless `priority` (above-the-fold hero/gallery).
 */
export default function ProductImage({
  image,
  alt,
  ratio = 'aspect-[4/3]',
  fit = 'cover',
  priority = false,
  sizes = '(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw',
  className = '',
}) {
  const [failed, setFailed] = useState(false);
  const src = image?.url ? assetUrl(image.url) : null;

  return (
    <div className={`${ratio} relative overflow-hidden bg-sunken ${className}`}>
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
          className={`size-full transition-transform duration-500 ease-standard ${
            fit === 'contain' ? 'object-contain' : 'object-cover'
          }`}
        />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-2 text-muted">
          <Camera aria-hidden="true" strokeWidth={1.25} className="size-8 text-slate" />
          <span className="text-xs">No photo</span>
        </div>
      )}
    </div>
  );
}
