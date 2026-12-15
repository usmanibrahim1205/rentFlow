import { useEffect } from 'react';

export function useChatVisualViewport(panelRef, active) {
  useEffect(() => {
    const el = panelRef.current;
    const vv = window.visualViewport;
    const phone = window.matchMedia?.('(max-width: 639px)');
    if (!active || !el || !vv || !phone) return undefined;
    const sync = () => {
      if (phone.matches) {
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
    phone.addEventListener?.('change', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      phone.removeEventListener?.('change', sync);
      el.style.removeProperty('--rf-vv-h');
      el.style.removeProperty('--rf-vv-top');
    };
  }, [active, panelRef]);
}
