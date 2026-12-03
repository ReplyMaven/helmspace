import { useLayoutEffect, useRef, useState, type ChangeEvent, type FocusEvent } from 'react';
import { useOptimisticSave } from './actions';
import { keyHandler } from './keys';

type Field = HTMLInputElement | HTMLTextAreaElement;
/** Where the caret goes when editing starts: an offset, the end, or the whole text selected. */
export type Caret = number | 'end' | 'all';

/** Puts the caret in a field. Some input types (email, number) have no selection and throw. */
function placeCaret(el: Field, at: Caret) {
  try {
    if (at === 'all') el.select();
    else {
      const n = at === 'end' ? el.value.length : Math.max(0, Math.min(at, el.value.length));
      el.setSelectionRange(n, n);
    }
  } catch { /* no selection to set */ }
}

export interface InlineEditOptions {
  /** The server's value. */
  value: string;
  onSave: (v: string) => Promise<unknown>;
  /** Plain Enter types a new line; ⌘↵ saves. Without it, line breaks typed or pasted are dropped. */
  multiline?: boolean;
  /** Applied to the draft before it is compared and saved. Default: trim. */
  normalize?: (s: string) => string;
  /** Saves an emptied field (a brief), instead of putting the old value back (a title). */
  allowEmpty?: boolean;
  /** Focus selects the whole text, ready to be typed over (a rename). */
  selectOnFocus?: boolean;
  /** False for an editor with its own Save and Cancel: leaving the field keeps the draft open instead of saving it. */
  commitOnBlur?: boolean;
  /** Toasts for the save, as `useWsAction` takes them. */
  ok?: string | ((v: string) => string);
  fail?: string;
  error?: (e: unknown) => string | undefined;
}

const trim = (s: string) => s.trim();

/**
 * Text edited where it is shown: a title, a brief, a name. Works for a field that is always there (editing while it has
 * focus) and for one shown only while editing (`start()`, then render the field). Enter saves, or ⌘↵ when multiline;
 * leaving the field saves; Escape drops the change, leaving the field without closing the dialog around it. An
 * unchanged value, or an empty one unless `allowEmpty`, saves nothing. The saved value shows until the server has it,
 * and the server's comes back if the save fails.
 *
 * `E` is the field's element type, for `fieldProps.ref`: `useInlineEdit<HTMLInputElement>` for an input.
 */
export function useInlineEdit<E extends Field = HTMLTextAreaElement>(o: InlineEditOptions) {
  const { multiline = false, normalize = trim, allowEmpty = false, selectOnFocus = false, commitOnBlur = true } = o;
  const [held, save] = useOptimisticSave(o.value, o.onSave, { fail: o.fail, error: o.error, ok: o.ok });
  const [draft, setDraftState] = useState<string | null>(null);
  const ref = useRef<E>(null);
  // Read by handlers that can run twice before a render (Enter commits, then the blur it causes commits again).
  const live = useRef({ draft: null as string | null, held });
  live.current.held = held;
  const setDraft = (d: string | null) => { live.current.draft = d; setDraftState(d); };

  // start() asks for focus; it happens once the field has rendered, before paint, so nothing moves.
  const [focusAsk, setFocusAsk] = useState<{ at: Caret } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!focusAsk || !el) return;
    el.focus({ preventScroll: true });
    placeCaret(el, focusAsk.at);
  }, [focusAsk]);

  const start = (caret: Caret = 'end') => {
    if (live.current.draft === null) setDraft(live.current.held);
    setFocusAsk({ at: caret });
  };
  const commit = () => {
    const d = live.current.draft;
    if (d === null) return;
    setDraft(null);
    const v = normalize(d);
    if (v === normalize(live.current.held) || (!allowEmpty && !v.trim())) return;
    save(v);
  };
  const cancel = () => {
    setDraft(null);
    ref.current?.blur();
  };
  const finish = () => {
    commit();
    ref.current?.blur();
  };

  return {
    /** The draft while editing, else the saved value. */
    shown: draft ?? held,
    editing: draft !== null,
    start,
    commit,
    cancel,
    fieldProps: {
      ref,
      value: draft ?? held,
      onChange: (e: ChangeEvent<E>) => setDraft(multiline ? e.target.value : e.target.value.replace(/\n/g, '')),
      onFocus: (e: FocusEvent<E>) => {
        if (live.current.draft === null) setDraft(live.current.held);
        if (selectOnFocus) e.currentTarget.select();
      },
      onBlur: () => { if (commitOnBlur) commit(); },
      onKeyDown: keyHandler<E>({ enter: multiline ? undefined : finish, modEnter: finish, escape: cancel, stopEscape: true }),
    },
  };
}
