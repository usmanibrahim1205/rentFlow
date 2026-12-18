import { useEffect } from 'react';

/** Match the visible screen when the browser pans or resizes around the keyboard. */
export function useChatVisualViewport(panelRef, active, media = '(max-width: 639px)') {
  useEffect(() => {
    const el = panelRef.current;
    const vv = window.visualViewport;
    const screen = window.matchMedia?.(media);
    if (!active || !el || !vv || !screen) return undefined;
    const sync = () => {
      if (screen.matches) {
        el.style.setProperty('--rf-vv-h', `${Math.round(vv.height)}px`);
        el.style.setProperty('--rf-vv-top', `${Math.round(vv.offsetTop)}px`);
      } else {
        el.style.removeProperty('--rf-vv-h');
        el.style.removeProperty('--rf-vv-top');
      }
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    screen.addEventListener?.('change', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      screen.removeEventListener?.('change', sync);
      el.style.removeProperty('--rf-vv-h');
      el.style.removeProperty('--rf-vv-top');
    };
  }, [active, media, panelRef]);
}
