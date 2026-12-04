import { useEffect, useRef, useState, type RefObject } from 'react';

/**
 * Calls `onDismiss` on a press outside `refs` (a box that opens while you work in it). Presses in a menu or dialog it
 * opened (`ignore`) do not count, since those render elsewhere. Listens in the capture phase, so a press that something
 * else stops still counts.
 */
export function useDismiss(refs: RefObject<Element | null> | RefObject<Element | null>[], onDismiss: (e: Event) => void, {
  ignore = '[data-popover],[data-modal]', enabled = true, event = 'pointerdown',
}: { ignore?: string; enabled?: boolean; event?: 'pointerdown' | 'mousedown' } = {}) {
  const latest = useRef({ refs, onDismiss });
  latest.current = { refs, onDismiss };
  useEffect(() => {
    if (!enabled) return;
    const on = (e: Event) => {
      const t = e.target;
      if (!(t instanceof Node)) return;
      const { refs: r, onDismiss: dismiss } = latest.current;
      if ((Array.isArray(r) ? r : [r]).some((x) => x.current?.contains(t))) return;
      const el = t instanceof Element ? t : t.parentElement;
      if (ignore && el?.closest(ignore)) return;
      dismiss(e);
    };
    document.addEventListener(event, on, true);
    return () => document.removeEventListener(event, on, true);
  }, [enabled, event, ignore]);
}

const viewport = () => ({ top: window.visualViewport?.offsetTop ?? 0, height: window.visualViewport?.height ?? window.innerHeight });

/** The part of the window that is visible, kept current: on a phone the on-screen keyboard takes the rest. */
export function useVisualViewport(): { top: number; height: number } {
  const [v, setV] = useState(viewport);
  useEffect(() => {
    const vv = window.visualViewport;
    const on = () => setV((p) => { const n = viewport(); return n.top === p.top && n.height === p.height ? p : n; });
    on();
    vv?.addEventListener('resize', on);
    vv?.addEventListener('scroll', on);
    window.addEventListener('resize', on);
    return () => {
      vv?.removeEventListener('resize', on);
      vv?.removeEventListener('scroll', on);
      window.removeEventListener('resize', on);
    };
  }, []);
  return v;
}
