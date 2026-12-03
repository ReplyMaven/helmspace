import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { isTyping } from '../shortcuts';
import { isComposing } from './keys';

/** How far PageUp and PageDown move. */
const PAGE = 8;

/** Letters typed within half a second build one query. */
function useTypeahead() {
  const buf = useRef('');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return (key: string) => {
    window.clearTimeout(timer.current);
    buf.current += key.toLowerCase();
    timer.current = window.setTimeout(() => { buf.current = ''; }, 500);
    return buf.current;
  };
}

/** A repeated single letter cycles through the matches; a longer query refines from the current one. */
function findByPrefix<T>(items: T[], text: (t: T) => string, query: string, from: number) {
  const n = items.length;
  const start = query.length === 1 ? from + 1 : from;
  for (let k = 0; k < n; k++) {
    const i = (((start + k) % n) + n) % n;
    if (text(items[i]!).toLowerCase().startsWith(query)) return i;
  }
  return -1;
}

export interface ActiveOptionOptions<T> {
  items: T[];
  getKey: (t: T) => string;
  /** ↑ on the first goes to the last, and back. Default: stop at the ends. */
  wrap?: boolean;
  onPick: (t: T) => void;
  /** The option to start on (the current value). Default: the first. */
  initialKey?: string;
  /** Letters jump to the option whose text starts with them, and Space picks. Only for a list that has focus itself, not a text field. */
  typeahead?: (t: T) => string;
  /** Tab picks too (suggestions while typing). */
  pickOnTab?: boolean;
  /** Keys move DOM focus to the active option (a listbox whose options take focus), rather than only aria-activedescendant. */
  moveFocus?: boolean;
  /** ↑ on the first option, to go back to a search box above the list. */
  onExitUp?: () => void;
}

/**
 * The highlighted option of a listbox, combobox or suggestion list. It follows its item by key, so it stays on the same
 * option when results arrive or reorder; when its item goes, it keeps its place in the list. Options pick on click,
 * after a mousedown preventDefault keeps focus where it was. Home and End stay with the caret in a text field.
 */
export function useActiveOption<T>({ items, getKey, wrap = false, onPick, initialKey, typeahead, pickOnTab = false, moveFocus = false, onExitUp }: ActiveOptionOptions<T>) {
  const prefix = useId();
  const [at, setAt] = useState(() => ({ key: initialKey, index: Math.max(0, items.findIndex((t) => getKey(t) === initialKey)) }));
  // Where its item was last seen, which moves as the list reorders: the place to keep when the item goes.
  const seen = useRef({ at, index: at.index });
  if (seen.current.at !== at) seen.current = { at, index: at.index };
  const found = at.key === undefined ? -1 : items.findIndex((t) => getKey(t) === at.key);
  if (found >= 0) seen.current.index = found;
  const activeIndex = items.length === 0 ? -1 : found >= 0 ? found : Math.min(seen.current.index, items.length - 1);
  const active = items[activeIndex];
  const idOf = (i: number) => `${prefix}-opt-${i}`;
  const type = useTypeahead();

  const setActiveKey = (key: string | undefined) => setAt({ key, index: Math.max(0, items.findIndex((t) => getKey(t) === key)) });
  const move = (i: number) => {
    const t = items[i];
    if (!t) return;
    setAt({ key: getKey(t), index: i });
    const el = document.getElementById(idOf(i));
    el?.scrollIntoView?.({ block: 'nearest' });
    if (moveFocus) el?.focus({ preventScroll: true });
  };

  /** Handles the key if it is the list's, and says whether it did. */
  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (isComposing(e) || !items.length) return false;
    const n = items.length;
    const i = activeIndex;
    const clamp = (j: number) => Math.max(0, Math.min(n - 1, j));
    const bare = !e.metaKey && !e.ctrlKey && !e.altKey;
    const inText = isTyping(e.target);
    let to: number | undefined;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && bare) {
      const step = e.key === 'ArrowDown' ? 1 : -1;
      if (step < 0 && i === 0 && onExitUp) { e.preventDefault(); onExitUp(); return true; }
      to = wrap ? (i + step + n) % n : clamp(i + step);
    } else if ((e.key === 'Home' || e.key === 'End') && !inText) to = e.key === 'Home' ? 0 : n - 1;
    else if (e.key === 'PageDown' || e.key === 'PageUp') to = clamp(i + (e.key === 'PageDown' ? PAGE : -PAGE));
    else if ((e.key === 'Enter' && bare && !e.shiftKey) || (e.key === ' ' && typeahead && !inText) || (e.key === 'Tab' && pickOnTab)) {
      if (!active) return false;
      e.preventDefault();
      onPick(active);
      return true;
    } else if (typeahead && !inText && bare && e.key.length === 1) {
      const j = findByPrefix(items, typeahead, type(e.key), i);
      if (j < 0) return false;
      to = j;
    }
    if (to === undefined) return false;
    e.preventDefault();
    move(to);
    return true;
  };

  const optionProps = (t: T, i: number) => ({
    id: idOf(i),
    role: 'option' as const,
    'aria-selected': i === activeIndex,
    tabIndex: moveFocus && i === activeIndex ? 0 : -1,
    onMouseDown: (e: MouseEvent) => e.preventDefault(),
    onClick: () => onPick(t),
    onMouseMove: () => { if (i !== activeIndex) setAt({ key: getKey(t), index: i }); },
  });

  return { active, activeIndex, activeId: active === undefined ? undefined : idOf(activeIndex), setActiveKey, onKeyDown, optionProps };
}

/**
 * Arrow keys move DOM focus among the items `selector` finds in `ref`: a menu (↑ ↓), or with `cols` a grid (← → ↑ ↓).
 * From outside the items (a search box above them) ↓ goes to the first. ↑ from the first row calls `onExitUp`.
 * Returns whether it handled the key.
 */
export function useRovingFocus(ref: RefObject<HTMLElement | null>, selector: string, opts: {
  wrap?: boolean;
  /** Home and End go to the first and last item. */
  homeEnd?: boolean;
  cols?: number;
  onExitUp?: () => void;
} = {}) {
  return (e: KeyboardEvent): boolean => {
    const root = ref.current;
    if (!root || isComposing(e) || e.metaKey || e.ctrlKey || e.altKey) return false;
    const items = Array.from(root.querySelectorAll<HTMLElement>(selector));
    const n = items.length;
    if (!n) return false;
    const focused = document.activeElement;
    const i = items.findIndex((el) => el === focused || el.contains(focused));
    const { wrap = false, homeEnd = false, cols, onExitUp } = opts;
    let to: number | undefined;
    if (i < 0) to = e.key === 'ArrowDown' ? 0 : undefined;
    else if (homeEnd && (e.key === 'Home' || e.key === 'End')) to = e.key === 'Home' ? 0 : n - 1;
    else if (cols && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      const j = i + (e.key === 'ArrowLeft' ? -1 : 1);
      to = wrap ? (j + n) % n : Math.max(0, Math.min(n - 1, j));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const c = cols ?? 1;
      const j = i + (e.key === 'ArrowDown' ? c : -c);
      if (j < 0 && onExitUp) { e.preventDefault(); onExitUp(); return true; }
      if (wrap && !cols) to = (j + n) % n;
      // A grid's columns never wrap. Below a cell with nothing under it in a shorter last row is that row's last cell.
      else to = j < 0 ? i : j < n ? j : Math.floor(i / c) < Math.floor((n - 1) / c) ? n - 1 : i;
    }
    if (to === undefined) return false;
    e.preventDefault();
    items[to]?.focus();
    return true;
  };
}

/**
 * A menu's search: every word typed must appear in the item's text, in any case and order. The query clears when the
 * menu closes, so it opens on the whole list next time.
 */
export function useMenuSearch<T>(items: T[], opts: { text: (t: T) => string; open?: boolean }) {
  const [q, setQ] = useState('');
  const [wasOpen, setWasOpen] = useState(opts.open);
  if (opts.open !== wasOpen) {
    setWasOpen(opts.open);
    if (opts.open === false) setQ('');
  }
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? items.filter((t) => { const s = opts.text(t).toLowerCase(); return words.every((w) => s.includes(w)); }) : items;
  return { q, setQ, shown, first: shown[0] };
}
