/**
 * Storefront RentFlow lockup (R lettermark + wordmark). Forest on ivory by
 * default; `tone="dark"` uses the ivory version for Dark Pine surfaces. Sized
 * by the font-size in `className`.
 */
export default function Wordmark({ tone = 'light', className = '' }) {
  const dark = tone === 'dark';
  return (
    <span className={`inline-flex items-center ${className}`}>
      <img
        src={dark ? '/brand/rentflow-logo-inverse.png' : '/brand/rentflow-logo.png'}
        alt="RentFlow"
        style={{ height: '1.15em', width: 'auto' }}
        draggable="false"
      />
    </span>
  );
}
