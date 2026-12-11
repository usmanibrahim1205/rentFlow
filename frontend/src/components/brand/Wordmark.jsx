/**
 * The lowercase "rentflow." wordmark (Space Grotesk). On dark surfaces the
 * full stop is the brand mark (storefront lime 14:1 on carbon, vendor light
 * sage 8.7:1 on Dark Pine); on light surfaces it stays
 * ink, because neither accent is legible on white.
 */
export default function Wordmark({ tone = 'default', className = '' }) {
  return (
    <span
      className={`font-display font-semibold tracking-[-0.04em] ${
        tone === 'inverse' ? 'text-on-inverse' : 'text-ink'
      } ${className}`}
    >
      rentflow
      <span aria-hidden="true" className={tone === 'inverse' ? 'text-brand-mark' : 'text-ink'}>
        .
      </span>
    </span>
  );
}
