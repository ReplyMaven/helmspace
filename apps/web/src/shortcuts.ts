import { useEffect, useRef, type RefObject } from 'react';

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** ⌘ on a Mac, Ctrl elsewhere, as it reads in a key hint. */
const MOD = isMac ? '⌘' : 'Ctrl ';

/**
 * Every shortcut, as the help sheet lists it. Single keys act on the focused task in a list, or on the open task.
 * `keys` are what to press (alternatives separated), as shown to people.
 */
export const SHORTCUTS = {
  newTask: { keys: ['C'], label: 'New task (a sub-task on a task page)' },
  search: { keys: [`${MOD}K`], label: 'Search or run a command' },
  settings: { keys: [`${MOD},`], label: 'Settings' },
  help: { keys: ['?'], label: 'Keyboard shortcuts' },
  down: { keys: ['↓', 'J'], label: 'Next task' },
  up: { keys: ['↑', 'K'], label: 'Previous task' },
  open: { keys: ['↵'], label: 'Open task' },
  back: { keys: ['Esc'], label: 'Go back' },
  status: { keys: ['S'], label: 'Status' },
  priority: { keys: ['P'], label: 'Priority' },
  assign: { keys: ['A'], label: 'Assign' },
  assignMe: { keys: ['I'], label: 'Assign to me' },
  labels: { keys: ['L'], label: 'Labels' },
  project: { keys: ['M'], label: 'Move to project' },
  due: { keys: ['D'], label: 'Due date' },
  archive: { keys: ['E'], label: 'Archive' },
  delete: { keys: [`${MOD}⌫`], label: 'Delete' },
  comment: { keys: ['R'], label: 'Write a comment' },
  send: { keys: [`${MOD}↵`], label: 'Create the task, send the comment' },
  pickStatus: { keys: ['1–7'], label: 'Pick a status' },
  pickPriority: { keys: ['0–4'], label: 'Pick a priority' },
} as const;
export type ShortcutName = keyof typeof SHORTCUTS;

/** "Status · S", for a tooltip on the control a shortcut opens. */
const withKey = (name: ShortcutName) => `${SHORTCUTS[name].label} · ${SHORTCUTS[name].keys.join(' or ')}`;

/** For the button a shortcut opens: its tooltip names the key, and the page finds the button by it. */
export const shortcutAttrs = (name?: ShortcutName) => (name ? { 'data-shortcut': name, title: withKey(name) } : {});

/** Typing in a field: single keys are text there. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

/** A dialog or menu is open: keys belong to it. */
export const overlayOpen = () => !!document.querySelector('[data-modal], [data-popover]');

/**
 * The name of a key press: "s", "?", "arrowdown", "escape", "mod+backspace". Shift with a letter and Alt (Option,
 * which types characters on a Mac) are never shortcuts. With a non-Latin input source on (Korean, Russian…) a
 * letter key reports its own character, so the key's position names it instead: the key where S is, is "s".
 */
export function keyName(e: KeyboardEvent): string | null {
  if (e.altKey || (isMac ? e.ctrlKey : e.metaKey)) return null;
  const mod = isMac ? e.metaKey : e.ctrlKey;
  const latin = e.key.length === 1 ? /^[\x20-\x7e]$/.test(e.key) : e.key !== 'Process';
  const k = latin ? e.key.toLowerCase()
    : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase()
      : /^Digit\d$/.test(e.code) ? e.code.slice(5) : e.key.toLowerCase();
  if (e.shiftKey && /^[a-z]$/.test(k)) return null;
  return `${mod ? 'mod+' : ''}${k}`;
}

/**
 * Page shortcuts, by key name. They stay quiet while you type in a field or while a dialog or menu is open, unless
 * `anywhere` (the ⌘ chords: ⌘K works while typing and over the palette it opened). A handler returning false lets the
 * key through (it did not apply).
 */
export function useHotkeys(handlers: Record<string, (e: KeyboardEvent) => boolean | void>, opts: { anywhere?: boolean } = {}) {
  const ref = useRef(handlers);
  ref.current = handlers;
  const anywhere = !!opts.anywhere;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Holding a key repeats only movement, never an action.
      if (e.defaultPrevented || (e.repeat && !/^(arrow|[jk]$)/.test(e.key.toLowerCase()))) return;
      if (!anywhere && (isTyping(e.target) || overlayOpen())) return;
      const name = keyName(e);
      const fn = name ? ref.current[name] : undefined;
      if (!fn) return;
      if (fn(e) === false) return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [anywhere]);
}

/**
 * What the last task list showed, in order, so J and K on a task page step through the same tasks; and the task to
 * focus when you come back to the list with Escape. `order` is the list's in workspace `ws`: refs repeat across workspaces.
 */
export const taskNav: { ws: string; order: string[]; returnTo: string | null } = { ws: '', order: [], returnTo: null };

/** Focus a list row and scroll just enough to show it (rows keep clear of the sticky header with scroll-margin). */
export function focusRow(el: HTMLElement | undefined, block: ScrollLogicalPosition = 'nearest') {
  if (!el) return;
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block });
}

/** A list's rows, in order. */
export const rowsOf = (list: HTMLElement | null, selector: string) => Array.from(list?.querySelectorAll<HTMLElement>(selector) ?? []);

/**
 * Keyboard for a list of task rows (each with `data-ref`): ↑ ↓ (or J K) move focus, Home and End jump to the ends
 * once a row has focus. The first press lands on the row `resume` names (the one you were on), else the first.
 * Back from a task page with Escape, that task's row has focus again.
 */
export function useRowKeys(list: RefObject<HTMLElement | null>, selector: string, resume?: (rows: HTMLElement[]) => HTMLElement | undefined) {
  const current = (all: HTMLElement[]) => all.indexOf((document.activeElement as HTMLElement | null)?.closest<HTMLElement>(selector) as HTMLElement);
  const move = (step: number) => () => {
    const all = rowsOf(list.current, selector);
    if (!all.length) return false;
    const i = current(all);
    if (i < 0) return focusRow(resume?.(all) ?? all[0]);
    focusRow(all[Math.max(0, Math.min(all.length - 1, i + step))]);
  };
  const edge = (end: boolean) => () => {
    const all = rowsOf(list.current, selector);
    if (current(all) < 0) return false;
    focusRow(end ? all[all.length - 1] : all[0]);
  };
  useHotkeys({ arrowdown: move(1), j: move(1), arrowup: move(-1), k: move(-1), home: edge(false), end: edge(true) });
  useEffect(() => {
    const ref = taskNav.returnTo;
    if (!ref) return;
    const row = rowsOf(list.current, selector).find((r) => r.dataset.ref === ref);
    if (!row) return;
    taskNav.returnTo = null;
    focusRow(row, 'center');
  });
}
