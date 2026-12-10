/**
 * Storefront wordmark (Phase C1): lowercase "rentflow." in Manrope ExtraBold,
 * Deep Forest on ivory with a sage full stop (decorative; the word carries the
 * name), ivory with a light-sage stop on Dark Pine. The vendor portal keeps its
 * own `components/brand/Wordmark.jsx`.
 */
export default function Wordmark({ tone = 'light', className = '' }) {
  const dark = tone === 'dark';
  return (
    <span
      className={`font-manrope font-extrabold tracking-[-0.055em] ${
        dark ? 'text-ivory' : 'text-forest'
      } ${className}`}
    >
      rentflow
      <span aria-hidden="true" className={dark ? 'text-sage-light' : 'text-sage'}>
        .
      </span>
    </span>
  );
}
