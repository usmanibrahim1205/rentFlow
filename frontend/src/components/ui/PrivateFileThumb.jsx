import { FileText, ImageOff } from 'lucide-react';
import { useState } from 'react';

/**
 * Thumbnail of a PRIVATE file (payment receipt) served by the API origin, which in
 * production is another host (api.rentflow.software) than the page. The browser sends the
 * session cookie with the request; the API answers no-store, nosniff and
 * Cross-Origin-Resource-Policy: same-site. When the preview cannot load (expired session,
 * a cross-site preview host), a plain tile says so instead of a broken image, and the link
 * still opens the file.
 */
export default function PrivateFileThumb({
  url,
  contentType,
  alt,
  className = '',
  label,
  fit = 'cover',
}) {
  const [failed, setFailed] = useState(false);
  const isImage = contentType?.startsWith('image/');
  const tile = `flex flex-col items-center justify-center gap-1 bg-sf-well text-center text-[0.6875rem] leading-tight text-muted ${className}`;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label ?? (isImage ? `Open ${alt}` : 'Download the PDF receipt')}
      className="block shrink-0 overflow-hidden rounded-md focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      {isImage && !failed ? (
        <img
          src={url}
          alt={alt}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className={`bg-sf-well ${fit === 'contain' ? 'object-contain' : 'object-cover'} ${className}`}
        />
      ) : (
        <span className={tile}>
          {isImage ? (
            <ImageOff aria-hidden="true" className="size-5" />
          ) : (
            <FileText aria-hidden="true" className="size-6" />
          )}
          {isImage ? 'Open file' : 'PDF'}
        </span>
      )}
    </a>
  );
}
