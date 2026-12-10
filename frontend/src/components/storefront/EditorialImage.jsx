/**
 * Art-directed storefront photograph (an `assets.js` image set) as <picture>:
 * AVIF first where it exists, WebP otherwise, with intrinsic width/height so the
 * frame never shifts while it loads. Lazy unless `priority` (the hero).
 */
export default function EditorialImage({
  image,
  alt = '',
  sizes = '100vw',
  priority = false,
  className = '',
  imgClassName = '',
}) {
  if (!image?.src) return null;
  return (
    <picture className={className}>
      {image.avif && <source type="image/avif" srcSet={image.avif} sizes={sizes} />}
      <source type="image/webp" srcSet={image.webp} sizes={sizes} />
      <img
        src={image.src}
        alt={alt}
        width={image.width}
        height={image.height}
        loading={priority ? 'eager' : 'lazy'}
        fetchPriority={priority ? 'high' : undefined}
        decoding={priority ? 'sync' : 'async'}
        className={imgClassName}
      />
    </picture>
  );
}
