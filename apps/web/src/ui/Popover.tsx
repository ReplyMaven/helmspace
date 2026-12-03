import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { I, Icon } from '../components/icons';

/** The nearest element between `el` and its popover (inclusive) that scrolls vertically. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let n: HTMLElement | null = el.parentElement; n; n = n.parentElement) {
    if (n.scrollHeight > n.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowY)) return n;
    if (n.hasAttribute('data-popover')) return null;
  }
  return null;
}

/** Scrolls an item of a popover into view inside whatever scrolls it: centered, or just enough to show it. */
export function revealInPopover(el: HTMLElement | null, mode: 'center' | 'nearest' = 'nearest') {
  if (!el) return;
  const box = scrollParent(el);
  if (!box) return;
  const b = box.getBoundingClientRect();
  const r = el.getBoundingClientRect();
  const top = r.top - b.top + box.scrollTop;
  if (mode === 'center') box.scrollTop = top - box.clientHeight / 2 + r.height / 2;
  else if (r.top < b.top + 4) box.scrollTop = top - 4;
  else if (r.bottom > b.bottom - 4) box.scrollTop = top + r.height - box.clientHeight + 4;
}

/** What Tab visits inside `root`, in order: visible, enabled controls, outside any open popover. */
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'))
    .filter((el) => el.offsetParent !== null && !el.closest('[data-popover]'));
}

const MARGIN = 8;
const GAP = 4;

function autoSide(anchor: HTMLElement, r: DOMRect, w: number): 'start' | 'end' {
  const vw = window.innerWidth;
  const fitsStart = r.left + w <= vw - MARGIN;
  const fitsEnd = r.right - w >= MARGIN;
  if (!fitsStart) return fitsEnd ? 'end' : 'start';
  if (!fitsEnd) return 'start';
  // The container is the nearest ancestor clearly wider than the trigger (a grid cell, a form row), else the viewport.
  let c = anchor.parentElement;
  while (c && c !== document.body && c.getBoundingClientRect().width < r.width * 1.5 + 24) c = c.parentElement;
  const cr = c && c !== document.body ? c.getBoundingClientRect() : { left: 0, width: vw };
  return (r.left + r.right) / 2 > cr.left + cr.width / 2 ? 'end' : 'start';
}

/**
 * Opens below the trigger, or above when there is more room there, and scrolls inside when taller than the room it
 * has. `--pop-avail` on the surface is that room, for content that scrolls a part of itself (a list under a search box).
 * The room is the visual viewport, so a popover in a sheet stays above the on-screen keyboard.
 */
export function Popover({ anchor, open, onClose, children, align = 'start', width, minWidth, maxWidth, label, role = 'dialog', tabCycle = false, className, returnFocus }: {
  anchor: RefObject<HTMLElement | null>; open: boolean; onClose: () => void; children: ReactNode;
  /** Where focus goes back to when it closes, when that is not the anchor (a menu opened by a shortcut on a list row). */
  returnFocus?: RefObject<HTMLElement | null>;
  /** 'auto' picks the trigger's right edge when the trigger sits in the right half of its container or the left edge would overflow. */
  align?: 'start' | 'end' | 'auto';
  /** A fixed width. Without it the popover takes its content's width, between minWidth and maxWidth. */
  width?: number; minWidth?: number; maxWidth?: number;
  label?: string;
  /** 'presentation' when the content carries its own role (a listbox, a menu). */
  role?: string;
  /** Tab moves between the popover's own controls instead of closing it (date picker: quick options and the calendar). */
  tabCycle?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; cap: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const place = () => {
      const el = ref.current;
      const a = anchor.current;
      if (!el || !a) return;
      const r = a.getBoundingClientRect();
      const vw = window.innerWidth;
      const vv = window.visualViewport;
      const vTop = vv?.offsetTop ?? 0;
      const vh = vv?.height ?? window.innerHeight;
      // Natural size: as wide as the content wants (within min/max) and as tall as it is, without the current cap.
      const saved = { width: el.style.width, maxHeight: el.style.maxHeight, scroll: el.scrollTop };
      if (!width) el.style.width = 'max-content';
      el.style.maxHeight = 'none';
      const w = Math.min(el.offsetWidth, vw - 2 * MARGIN);
      const h = el.offsetHeight;
      el.style.width = saved.width;
      el.style.maxHeight = saved.maxHeight;
      el.scrollTop = saved.scroll;

      const side = align === 'auto' ? autoSide(a, r, w) : align;
      let left = side === 'end' ? r.right - w : r.left;
      left = Math.max(MARGIN, Math.min(left, vw - w - MARGIN));

      const below = vTop + vh - r.bottom - GAP - MARGIN;
      const above = r.top - vTop - GAP - MARGIN;
      const limit = Math.round(vh * 0.7);
      let top: number;
      let cap: number;
      if (h <= below || below >= above) {
        cap = Math.min(below, limit);
        top = r.bottom + GAP;
      } else {
        cap = Math.min(above, limit);
        top = r.top - GAP - Math.min(h, cap);
      }
      // Never collapse to nothing (a tiny window, an on-screen keyboard): keep a usable height on screen.
      cap = Math.max(cap, Math.min(h, 120));
      top = Math.max(vTop + MARGIN, Math.min(top, vTop + vh - MARGIN - Math.min(h, cap)));
      setPos((p) => (p && p.top === top && p.left === left && p.cap === cap ? p : { top, left, cap }));
    };
    place();
    const raf = requestAnimationFrame(place);
    // Scrolling the page moves the trigger; scrolling inside the popover itself does not.
    const onScroll = (e: Event) => { if (!(e.target instanceof Node && ref.current?.contains(e.target))) place(); };
    const vv = window.visualViewport;
    window.addEventListener('resize', place);
    window.addEventListener('scroll', onScroll, true);
    vv?.addEventListener('resize', place);
    vv?.addEventListener('scroll', place);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', onScroll, true);
      vv?.removeEventListener('resize', place);
      vv?.removeEventListener('scroll', place);
    };
  }, [open, anchor, align, width, minWidth, maxWidth]);

  // Once the height is capped, bring the current choice into view (a long list opens on the selected item).
  const cap = pos?.cap;
  useLayoutEffect(() => {
    if (!open || cap === undefined) return;
    revealInPopover(ref.current?.querySelector<HTMLElement>('.ctl-opt.active, [aria-selected="true"], [aria-checked="true"]') ?? null, 'center');
  }, [open, cap]);
  useEffect(() => { if (!open) setPos(null); }, [open]);

  // Closing while focus is inside (a pick, Escape) hands it back to the trigger, so Tab carries on from there instead
  // of starting over at the top of the page or dialog. Focus moved elsewhere, or a click outside, keeps it there.
  // Only focusin counts: the item that had focus blurs as it is removed, and that is not focus leaving.
  const focusInside = useRef(false);
  const back = returnFocus ?? anchor;
  useEffect(() => {
    if (!open) return;
    const onIn = (e: FocusEvent) => { focusInside.current = !!ref.current?.contains(e.target as Node); };
    document.addEventListener('focusin', onIn);
    return () => document.removeEventListener('focusin', onIn);
  }, [open]);
  useEffect(() => {
    if (open || !focusInside.current) return;
    focusInside.current = false;
    const now = document.activeElement;
    if (!now || now === document.body || !now.isConnected) back.current?.focus({ preventScroll: true });
  }, [open, back]);

  // Move focus into the popover when it opens (unless something inside already took it, like a search box).
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      const el = ref.current;
      if (!el || el.contains(document.activeElement)) return;
      // In priority order: an explicit target, a search box, the current choice, then the first item.
      for (const sel of ['[data-autofocus]', 'input', '[aria-selected="true"]', '[aria-checked="true"]', '.menu-item', '[role="option"]', 'button', 'a[href]']) {
        const target = el.querySelector<HTMLElement>(sel);
        if (target) { target.focus({ preventScroll: true }); break; }
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        back.current?.focus();
      }
      if (e.key === 'ArrowDown' && document.activeElement instanceof HTMLInputElement && ref.current?.contains(document.activeElement)) {
        const first = ref.current.querySelector<HTMLElement>('.menu-item');
        if (first) { e.preventDefault(); first.focus(); }
      }
      // Tab leaves a popover as if from the button that opened it, on to the next field (or the one before), so a
      // form reads straight through. Inside a dialog it wraps around within it.
      if (e.key === 'Tab' && ref.current?.contains(document.activeElement)) {
        e.preventDefault();
        if (tabCycle) {
          const items = Array.from(ref.current.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled]):not([tabindex="-1"]), a[href], [tabindex="0"]'))
            .filter((el) => el.offsetParent !== null);
          if (!items.length) return;
          const i = items.indexOf(document.activeElement as HTMLElement);
          items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length]?.focus();
          return;
        }
        focusInside.current = false;
        onClose();
        const from = back.current;
        if (!from) return;
        const items = focusables(from.closest<HTMLElement>('[aria-modal="true"]') ?? document.body);
        const i = items.indexOf(from);
        (i < 0 ? from : items[(i + (e.shiftKey ? -1 : 1) + items.length) % items.length])?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      focusInside.current = false;
      onClose();
    };
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('mousedown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('mousedown', onDown);
    };
  }, [open, onClose, anchor, back, tabCycle]);

  if (!open) return null;
  return createPortal(
    <div ref={ref} className={className ? `popover ${className}` : 'popover'} data-popover role={role} aria-label={role === 'presentation' ? undefined : label}
      style={{
        top: pos?.top ?? -9999, left: pos?.left ?? -9999,
        ...(width ? { width: `min(${width}px, calc(100vw - ${2 * MARGIN}px))` } : {}),
        ...(minWidth ? { minWidth: `min(${minWidth}px, calc(100vw - ${2 * MARGIN}px))` } : {}),
        ...(maxWidth ? { maxWidth: `min(${maxWidth}px, calc(100vw - ${2 * MARGIN}px))` } : {}),
        ...(pos ? { maxHeight: pos.cap, ['--pop-avail' as string]: `${pos.cap}px` } : {}),
      }}>
      {children}
    </div>,
    document.body,
  );
}

export function usePopover<T extends HTMLElement = HTMLButtonElement>() {
  const anchor = useRef<T>(null);
  const [open, setOpen] = useState(false);
  return { anchor, open, setOpen, toggle: () => setOpen((o) => !o), close: () => setOpen(false) };
}

/**
 * On a phone, a bottom sheet that a drag down on its grip closes. Focus starts on `data-autofocus`, else the first field.
 * `guardBackdrop` ignores clicks on the backdrop (a form with unsaved input); Escape and the grip still call onClose,
 * so the dialog can ask before throwing anything away.
 */
export function Modal({ open, onClose, children, label, width, className, guardBackdrop = false }: {
  open: boolean; onClose: () => void; children: ReactNode; label: string; width?: number; className?: string; guardBackdrop?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      // Only the top dialog answers keys (a confirmation opened over a form).
      const modals = document.querySelectorAll('[data-modal]');
      if (modals[modals.length - 1] !== overlay.current) return;
      if (e.key === 'Escape' && !document.querySelector('[data-popover]')) close.current();
      if (e.key === 'Tab' && ref.current && !document.querySelector('[data-popover]')) {
        const items = focusables(ref.current);
        if (!items.length) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        else if (!ref.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', onKey);
    // The backdrop covers only what is visible, so a sheet rests on top of the on-screen keyboard instead of behind it.
    const vv = window.visualViewport;
    const fit = () => {
      if (!vv || !overlay.current) return;
      overlay.current.style.setProperty('--vv-top', `${vv.offsetTop}px`);
      overlay.current.style.setProperty('--vv-h', `${vv.height}px`);
    };
    fit();
    vv?.addEventListener('resize', fit);
    vv?.addEventListener('scroll', fit);
    const first = ref.current?.querySelector<HTMLElement>('[data-autofocus]') ?? ref.current?.querySelector<HTMLElement>('input, textarea, button, select');
    first?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      vv?.removeEventListener('resize', fit);
      vv?.removeEventListener('scroll', fit);
      prev?.focus({ preventScroll: true });
    };
  }, [open]);

  // Drag the grip down: past a third of the sheet (or a quick flick) it closes, otherwise it springs back.
  const drag = useRef<{ y: number; t: number; dy: number } | null>(null);
  const onGripDown = (e: ReactPointerEvent) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { y: e.clientY, t: e.timeStamp, dy: 0 };
    ref.current?.style.setProperty('transition', 'none');
  };
  const onGripMove = (e: ReactPointerEvent) => {
    if (!drag.current || !ref.current) return;
    drag.current.dy = Math.max(0, e.clientY - drag.current.y);
    ref.current.style.transform = `translateY(${drag.current.dy}px)`;
  };
  const springBack = () => ref.current?.style.removeProperty('transform');
  const endDrag = () => {
    const d = drag.current;
    drag.current = null;
    ref.current?.style.removeProperty('transition');
    return d;
  };
  const onGripUp = (e: ReactPointerEvent) => {
    const d = endDrag();
    const el = ref.current;
    if (!d || !el) return;
    const fast = d.dy > 40 && d.dy / Math.max(1, e.timeStamp - d.t) > 0.6;
    if (d.dy > el.offsetHeight / 3 || fast) {
      close.current();
      // A guarded dialog stays open (it asks first): it springs back once it has had the chance to close.
      requestAnimationFrame(springBack);
    } else springBack();
  };

  if (!open) return null;
  return createPortal(
    <div ref={overlay} className="overlay" data-modal onMouseDown={(e) => { if (e.target === e.currentTarget && !guardBackdrop) onClose(); }}>
      <div ref={ref} className={className ? `dialog ${className}` : 'dialog'} role="dialog" aria-modal="true" aria-label={label} style={width ? { width: `min(${width}px, 100%)` } : undefined}>
        <div className="sheet-grip" aria-hidden="true" onPointerDown={onGripDown} onPointerMove={onGripMove} onPointerUp={onGripUp} onPointerCancel={() => { endDrag(); springBack(); }} />
        {children}
      </div>
    </div>,
    document.body,
  );
}

/** A dialog's title and its close button. `focusClose` starts focus on the button (a sheet with nothing to type in). */
export function DialogHead({ title, onClose, focusClose }: { title: ReactNode; onClose: () => void; focusClose?: boolean }) {
  return (
    <div className="dlg-head">
      <h2>{title}</h2>
      <button type="button" className="icon-btn" aria-label="Close" onClick={onClose} data-autofocus={focusClose || undefined}><Icon d={I.x} size={12} /></button>
    </div>
  );
}
