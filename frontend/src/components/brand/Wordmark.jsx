/**
 * The lowercase "rentflow." wordmark (Space Grotesk). On dark surfaces the
 * full stop is electric lime (14:1 on carbon); on light surfaces it stays
 * carbon, because lime on white is not legible (1.3:1).
 */
export default function Wordmark({ tone = 'default', className = '' }) {
  return (
    <span
      className={`font-display font-semibold tracking-[-0.04em] ${
        tone === 'inverse' ? 'text-on-inverse' : 'text-ink'
      } ${className}`}
    >
      rentflow
      <span aria-hidden="true" className={tone === 'inverse' ? 'text-lime' : 'text-ink'}>
        .
      </span>
    </span>
  );
}
