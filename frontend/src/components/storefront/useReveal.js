import { useCallback } from 'react';

let observer;

function sharedObserver() {
  if (observer !== undefined) return observer;
  const reduced =
    typeof window === 'undefined' ||
    typeof window.IntersectionObserver !== 'function' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  observer = reduced
    ? null
    : new window.IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            entry.target.dataset.reveal = 'shown';
            observer.unobserve(entry.target);
          }
        },
        { rootMargin: '0px 0px -10% 0px', threshold: 0.05 },
      );
  return observer;
}

/**
 * Ref callback for an editorial scroll reveal. The element is marked
 * `data-reveal="pending"` only when IntersectionObserver exists and the visitor
 * has not asked for reduced motion, so content is never hidden otherwise; its
 * `.sf-reveal-item` children rise in (staggered by `--i`) once it scrolls into
 * view. One observer serves the whole page.
 */
export function useReveal() {
  return useCallback((node) => {
    const io = sharedObserver();
    if (!node || !io) return undefined;
    if (node.dataset.reveal !== 'shown') {
      node.dataset.reveal = 'pending';
      io.observe(node);
    }
    return () => io.unobserve(node);
  }, []);
}
