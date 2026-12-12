/**
 * RentFlow lockup (R lettermark + "RentFlow" wordmark). Sized by the font-size
 * in `className`, so existing call sites keep their scale. `inverse` swaps the
 * forest green for ivory (lime accent kept) on dark surfaces.
 */
export default function Wordmark({ tone = 'default', className = '' }) {
  const inverse = tone === 'inverse';
  return (
    <span className={`inline-flex items-center ${className}`}>
      <img
        src={inverse ? '/brand/rentflow-logo-inverse.png' : '/brand/rentflow-logo.png'}
        alt="RentFlow"
        style={{ height: '1.15em', width: 'auto' }}
        draggable="false"
      />
    </span>
  );
}
