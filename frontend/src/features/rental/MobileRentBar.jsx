import { useEffect, useState } from 'react';

/**
 * Phones and tablets: a slim bar with the price and a jump to the rental
 * controls while they are off screen. It leaves room for the chat launcher.
 */
export default function MobileRentBar({ target, price }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const el = target.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(([entry]) => setVisible(!entry.isIntersecting));
    observer.observe(el);
    return () => observer.disconnect();
  }, [target]);
  return (
    <div
      data-visible={visible}
      className="fixed inset-x-0 bottom-0 z-40 translate-y-full border-t border-linen bg-porcelain/97 px-4 pt-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] pr-[calc(max(1rem,env(safe-area-inset-right))+4.25rem)] sm:pr-[calc(max(1.25rem,env(safe-area-inset-right))+4.75rem)] shadow-[0_-8px_24px_-16px_rgb(16_39_31/0.3)] transition-transform duration-300 data-[visible=true]:translate-y-0"
      inert={!visible}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm whitespace-nowrap">
          <span className="font-bold text-ink tabular-nums">{price}</span>
          <span className="text-muted"> / day</span>
        </p>
        <button
          type="button"
          className="inline-flex min-h-11 items-center rounded-full bg-forest px-4 text-sm font-semibold text-ivory transition-colors hover:bg-pine"
          onClick={() => {
            target.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            target.current?.querySelector('input[name="start"]')?.focus({ preventScroll: true });
          }}
        >
          Choose dates
        </button>
      </div>
    </div>
  );
}
