import { useCallback, useEffect, useRef, type RefObject } from 'react';

type Target = HTMLElement | { current: HTMLElement | null } | null;

/**
 * Focus on the next frame, once what was just rendered (a menu closing, a field appearing) is there. A newer call
 * replaces a pending one, and unmounting cancels it. `select` selects a field's text; `caret` places the caret.
 */
export function useFocusLater() {
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return useCallback((target: Target, opts: { select?: boolean; caret?: number | 'end'; preventScroll?: boolean } = {}) => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = target && 'current' in target ? target.current : target;
      if (!el?.isConnected) return;
      el.focus({ preventScroll: opts.preventScroll });
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
      // Some input types (email, number) have no selection and throw.
      try {
        if (opts.select) el.select();
        else if (opts.caret !== undefined) {
          const n = opts.caret === 'end' ? el.value.length : opts.caret;
          el.setSelectionRange(n, n);
        }
      } catch { /* no selection to set */ }
    });
  }, []);
}

/**
 * Keeps focus in a list when an item goes (a chip's ×, a criterion's delete): call it with the item's index as you
 * remove it, and once the list shows it gone, focus moves to the item now in its place, else the one before, else
 * `ref.current`. It waits for the DOM, so a removal that waits on the server works too.
 */
export function useFocusAfterRemove(ref: RefObject<HTMLElement | null>, selector: string) {
  const watch = useRef<MutationObserver | null>(null);
  useEffect(() => () => watch.current?.disconnect(), []);
  return useCallback((index: number) => {
    watch.current?.disconnect();
    const items = () => Array.from(ref.current?.querySelectorAll<HTMLElement>(selector) ?? []);
    const before = items();
    const gone = before[index];
    const land = () => {
      const now = items();
      // Gone when the list is shorter (rows keyed by index reuse the node) or the node itself left.
      if (now.length >= before.length && gone?.isConnected) return false;
      (now[index] ?? now[index - 1] ?? ref.current)?.focus();
      return true;
    };
    // The whole document: the list itself may re-render from a component other than the caller.
    const mo = new MutationObserver(() => { if (land()) mo.disconnect(); });
    mo.observe(document.body, { childList: true, subtree: true });
    watch.current = mo;
  }, [ref, selector]);
}
