import type { KeyboardEvent as ReactKeyboardEvent, KeyboardEventHandler } from 'react';
import { isMac } from '../shortcuts';

/** The Enter that ends an input method's composition (Japanese, Chinese, Korean…) is still typing, not a command. */
export function isComposing(e: KeyboardEvent | ReactKeyboardEvent): boolean {
  const n = 'nativeEvent' in e ? e.nativeEvent : e;
  return n.isComposing || n.keyCode === 229;
}

/** A key's handler. Returning false means it did not apply: the key goes on as if there were no handler. */
type KeyFn<E extends Element> = (e: ReactKeyboardEvent<E>) => boolean | void;

/** What `keyHandler` answers. */
export interface KeyHandlers<E extends Element = HTMLElement> {
  /** Enter with no ⌘, Ctrl, Shift or Alt. */
  enter?: KeyFn<E>;
  /** ⌘↵ on a Mac, Ctrl+Enter elsewhere. */
  modEnter?: KeyFn<E>;
  escape?: KeyFn<E>;
  /**
   * Escape stays in this field: the dialog or page around it never sees it. Applies with or without `escape`, unless
   * `escape` returned false.
   */
  stopEscape?: boolean;
  /** Either direction; the handler reads `shiftKey`. */
  tab?: KeyFn<E>;
  /** Backspace in an empty field (popping the last chip, say). */
  backspaceEmpty?: KeyFn<E>;
  /** ↑ and ↓ with no modifier (moving through suggestions). */
  up?: KeyFn<E>;
  down?: KeyFn<E>;
}

const fieldValue = (t: EventTarget | null) => (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement ? t.value : null);

/**
 * The one keyboard handler fields use, so the IME guard, Escape and ⌘↵ behave the same everywhere. A handler that runs
 * gets the event and the key's default is prevented.
 *
 * `stopEscape` stops the event's propagation. React's stopPropagation stops the native event too, at the container
 * React listens on (the app root, or document.body for a portal), so `Modal`'s keydown listener on document never
 * hears that Escape. A `Popover` listens on document in the capture phase, before the field: Escape in a field inside
 * a popover still closes the popover.
 */
export function keyHandler<E extends Element = HTMLElement>(h: KeyHandlers<E>): KeyboardEventHandler<E> {
  return (e) => {
    if (isComposing(e)) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const other = isMac ? e.ctrlKey : e.metaKey;
    let fn: KeyFn<E> | undefined;
    if (e.key === 'Enter') {
      if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) fn = h.enter;
      else if (mod && !other && !e.shiftKey && !e.altKey) fn = h.modEnter;
    } else if (e.key === 'Escape') fn = h.escape;
    else if (e.key === 'Tab') fn = h.tab;
    else if (e.key === 'Backspace' && fieldValue(e.target) === '') fn = h.backspaceEmpty;
    else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) fn = e.key === 'ArrowUp' ? h.up : h.down;

    const ran = fn ? fn(e) !== false : false;
    if (ran) e.preventDefault();
    if (e.key === 'Escape' && h.stopEscape && (ran || !h.escape)) e.stopPropagation();
  };
}
