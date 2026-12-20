import { useEffect, useRef } from 'react';

/**
 * Publishes a sticky side panel's height as `--sticky-panel-height`, so its
 * `top` can be `min(header offset, 100dvh - panel height - gap)`: a short
 * panel sticks under the header, a tall one moves with the page until its
 * bottom can stick in view (the catalog filters' behaviour).
 */
export function useStickyPanel(enabled = true) {
  const ref = useRef(null);
  useEffect(() => {
    const panel = ref.current;
    if (!enabled || !panel) return undefined;
    function measure() {
      panel.style.setProperty('--sticky-panel-height', `${panel.offsetHeight}px`);
    }
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [enabled]);
  return ref;
}

export const STICKY_PANEL_CLASS =
  'lg:sticky lg:top-[min(calc(var(--sf-header-h)+1rem),calc(100dvh-var(--sticky-panel-height,0px)-1rem))] lg:self-start';
