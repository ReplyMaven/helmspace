import type { Editor } from '@tiptap/core';
import { PluginKey, TextSelection, type EditorState } from '@tiptap/pm/state';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type FocusEvent, type ReactNode, type Ref } from 'react';
import { flushSync } from 'react-dom';
import type { ActorRef } from '../api';
import { keyHandler, useFocusLater } from '../hooks';
import { isMac } from '../shortcuts';
import { I, Icon } from './icons';
import { briefExtensions, draftMarkdown, EMAIL, SAFE_URL, sliceToMarkdown, toMarkdown, type Names } from './markdownDoc';

export interface MarkdownEditorHandle {
  focus: (at?: 'start' | 'end') => void;
  blur: () => void;
  /** The text as markdown, now. */
  markdown: () => string;
  /** Shows this markdown, dropping what was typed. */
  reset: (md: string) => void;
}

export interface MarkdownEditorProps {
  /** Markdown. Shown when it changes, unless it is what this editor just gave (or `holdWhileFocused` and it has focus). */
  value: string;
  /**
   * Each change, as markdown: on each keystroke a quick reading, then the checked one when you leave the field or
   * press ⌘↵ (they differ only in the rare text the quick one escapes wrongly).
   */
  onChange?: (md: string) => void;
  onFocus?: () => void;
  /** Focus left the editor (and its toolbar), with the text as markdown and whether it changed since it was shown. */
  onBlur?: (md: string, changed: boolean) => void;
  /** ⌘↵. Without it, ⌘↵ submits the form around the editor. */
  onModEnter?: () => void;
  /** Escape. Without it, Escape goes on to whatever holds the editor (a dialog closes). */
  onEscape?: () => void;
  /** A change from outside (the server) waits while you type, rather than replacing your text. */
  holdWhileFocused?: boolean;
  label: string;
  placeholder?: string;
  /** On the editor's box (`.mde`); the text itself is `.md`, set as rendered markdown is. */
  className?: string;
  actors?: Map<string, ActorRef>;
  autoFocus?: boolean;
  disabled?: boolean;
  handle?: Ref<MarkdownEditorHandle>;
}

/** Whether a plain-text paste reads as markdown worth formatting (rather than prose that happens to hold a `*`). */
const looksLikeMarkdown = (text: string) =>
  /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s?|```|\|.*\|\s*$|- \[[ xX]\]\s)/m.test(text) || /(\*\*|__|~~|`)[^\n]+\1|\[[^\]\n]+\]\([^)\s]+\)/.test(text);

/**
 * Markdown, edited as it reads: headings, lists, links and code show formatted while you type, and the text is kept
 * and saved as markdown. Typing markdown formats it (`**bold**`, `# `, `- `, `1. `, `> `, `[] `, ``` ``` ```, `---`),
 * and so do the usual keys (⌘B, ⌘I, ⌘E, ⌘⇧S); a selection gets a toolbar. Pasted markdown arrives formatted, and a
 * copied selection pastes as markdown into plain text. A click in a link puts the caret there; ⌘-click opens it.
 */
export default function MarkdownEditor(props: MarkdownEditorProps) {
  const { value, label, className, autoFocus, disabled, handle } = props;
  const live = useRef(props);
  live.current = props;
  const names = useRef<Names>({});
  names.current.current = props.actors;
  const box = useRef<HTMLDivElement>(null);
  /** The last `value` shown. */
  const given = useRef(value);
  /** The editor's text as markdown when it was shown, or as it last reported it: a `value` equal to it is not news. */
  const known = useRef<string | null>(null);
  const editorRef = useRef<Editor | null>(null);
  /** `onChange` last had the quick reading: the checked one is still owed. */
  const unchecked = useRef(false);
  const bar = useRef(new PluginKey('briefBar')).current;

  // Made once: the placeholder is read when drawn, so it can change without a new editor.
  const extensions = useMemo(() => briefExtensions({ placeholder: () => live.current.placeholder ?? '', names: names.current }), []);
  const editor = useEditor({
    extensions,
    content: value,
    contentType: 'markdown',
    editable: !disabled,
    autofocus: autoFocus ? 'end' : false,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: 'md', role: 'textbox', 'aria-multiline': 'true', 'aria-label': label, spellcheck: 'true' },
      // ⌘-click (Ctrl elsewhere) on a link follows it; a plain click puts the caret in its text, to edit it.
      handleClick(_view, _pos, event) {
        const a = (event.target as HTMLElement).closest('a');
        const href = a?.getAttribute('href') ?? '';
        if (!a || event.button !== 0 || !(isMac ? event.metaKey : event.ctrlKey) || !SAFE_URL.test(href)) return false;
        event.preventDefault();
        window.open(href, '_blank', 'noopener,noreferrer');
        return true;
      },
      clipboardTextSerializer: (slice): string => {
        const ed = editorRef.current;
        if (!ed) return slice.content.textBetween(0, slice.content.size, '\n\n');
        try {
          return sliceToMarkdown(ed, slice.content.toJSON() ?? []);
        } catch {
          return slice.content.textBetween(0, slice.content.size, '\n\n');
        }
      },
      handlePaste(_view, event): boolean {
        const ed = editorRef.current;
        const data = event.clipboardData;
        if (!ed || !data || ed.isActive('codeBlock')) return false;
        const text = data.getData('text/plain');
        // From a code editor (VS Code sends its own type alongside styled HTML) or as plain text: read it as markdown.
        const plain = !data.types.includes('text/html') || data.types.includes('vscode-editor-data');
        if (!text || !plain || !looksLikeMarkdown(text)) return false;
        return ed.commands.insertContent(text, { contentType: 'markdown' });
      },
    },
    onCreate: ({ editor: ed }) => { known.current ??= toMarkdown(ed); },
    onUpdate: ({ editor: ed }) => {
      if (!live.current.onChange) return;
      known.current = draftMarkdown(ed);
      unchecked.current = true;
      live.current.onChange(known.current);
    },
  });
  editorRef.current = editor;

  /** Hands `onChange` the checked markdown, if it only had the quick reading. */
  const settle = () => {
    if (!editor || !unchecked.current) return;
    unchecked.current = false;
    const md = toMarkdown(editor);
    if (md === known.current) return;
    known.current = md;
    live.current.onChange?.(md);
  };

  /** A new value from outside: shown, unless it is what the editor already says, or (held) you are typing over it. */
  const sync = () => {
    const v = live.current.value;
    if (!editor || v === given.current) return;
    if (v === known.current) {
      given.current = v;
      return;
    }
    if (live.current.holdWhileFocused && editor.isFocused) return;
    given.current = v;
    editor.commands.setContent(v, { contentType: 'markdown', emitUpdate: false });
    known.current = toMarkdown(editor);
    unchecked.current = false;
  };
  useEffect(sync);

  useEffect(() => { editor?.setEditable(!disabled, false); }, [editor, disabled]);

  useImperativeHandle(handle, () => ({
    focus: (at = 'end') => editor?.commands.focus(at),
    blur: () => editor?.commands.blur(),
    markdown: () => {
      settle();
      return editor ? toMarkdown(editor) : value;
    },
    reset: (md) => {
      if (!editor) return;
      given.current = md;
      editor.commands.setContent(md, { contentType: 'markdown', emitUpdate: false });
      known.current = toMarkdown(editor);
      unchecked.current = false;
    },
  }), [editor, value]);

  const onKeyDown = keyHandler<HTMLDivElement>({
    modEnter: () => {
      const p = live.current;
      if (p.onModEnter) {
        settle();
        return void p.onModEnter();
      }
      // Submit the form around it, as a textarea would; prevented, so a form that listens for ⌘↵ does not too. The
      // checked text is rendered first, so the form sends it rather than the quick reading.
      flushSync(settle);
      const form = box.current?.closest('form');
      if (!form) return false;
      form.requestSubmit();
    },
    escape: () => {
      if (live.current.onEscape) return void live.current.onEscape();
      // Escape goes on to what holds the editor (a dialog keeps a draft): with the checked text.
      flushSync(settle);
      return false;
    },
    stopEscape: true,
  });

  // Moving into the toolbar is not leaving.
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!editor || box.current?.contains(e.relatedTarget as Node | null)) return;
    // The toolbar would stay up after one of its buttons was used: it then skips the next blur, which is this one.
    if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(bar, 'hide'));
    settle();
    let changed = false;
    if (live.current.onBlur) {
      const md = toMarkdown(editor);
      changed = md !== known.current;
      known.current = md;
      live.current.onBlur(md, changed);
    }
    // What came in while you typed, unless what you typed is being saved over it.
    if (!changed) sync();
  };

  return (
    <div ref={box} className={className ? `mde ${className}` : 'mde'} onKeyDown={onKeyDown}
      // A click in the field's empty space, under the text, types at the end.
      onMouseDown={(e) => {
        if (!editor || disabled || (e.target !== box.current && e.target !== box.current?.firstChild)) return;
        e.preventDefault();
        // At once, not on the next frame as focus('end') does, so what is typed next lands here.
        editor.view.focus();
        editor.commands.focus('end');
      }} onFocus={() => {
      if (editor && known.current === null) known.current = toMarkdown(editor);
      live.current.onFocus?.();
    }} onBlur={onBlur}>
      <EditorContent editor={editor} />
      {editor && <Toolbar editor={editor} pluginKey={bar} />}
    </div>
  );
}

/** What the selection is, for the toolbar's pressed states. */
function useMarks(editor: Editor) {
  return useEditorState({
    editor,
    selector: ({ editor: ed }) => ({
      bold: ed.isActive('bold'),
      italic: ed.isActive('italic'),
      strike: ed.isActive('strike'),
      code: ed.isActive('code'),
      link: ed.isActive('link'),
      href: (ed.getAttributes('link').href as string | undefined) ?? '',
      empty: ed.state.selection.empty,
    }),
  });
}

/** Where a text selection (or the caret) starts, on its first line: the toolbar sits above it and runs right, as text reads. */
function selectionStart(editor: Editor) {
  const { selection } = editor.state;
  if (!(selection instanceof TextSelection)) return null;
  const at = editor.view.coordsAtPos(selection.from, 1);
  const rect = new DOMRect(at.left, at.top, 0, at.bottom - at.top);
  // The editor stands in for the selection's place in the page: what scrolls or clips it does the same to the selection.
  return { getBoundingClientRect: () => rect, getClientRects: () => [rect], contextElement: editor.view.dom };
}

/**
 * Over a selection: bold, italic, strikethrough, code and a link. Over the caret in a link: the link's own buttons, so
 * the keyboard can open or change it (Tab reaches them). Its buttons keep the editor's focus and selection.
 */
function Toolbar({ editor, pluginKey }: { editor: Editor; pluginKey: PluginKey }) {
  const marks = useMarks(editor);
  const [linking, setLinking] = useState(false);
  const [href, setHref] = useState('');
  const [refused, setRefused] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const focusLater = useFocusLater();
  const keep = (e: { preventDefault: () => void }) => e.preventDefault();
  const anchor = useCallback(() => selectionStart(editor), [editor]);

  // Fixed, so a field that scrolls, or a dialog's scrolling body, neither cuts it off nor pushes it below the line. It
  // follows the text when anything scrolls (Tiptap only watches the window), and hides when the text scrolls away.
  const shown = useRef(false);
  const shouldShow = useCallback(({ editor: ed, state, from, to }: { editor: Editor; state: EditorState; from: number; to: number }) => {
    if (!(ed.view.hasFocus() || linking) || ed.isActive('codeBlock')) return false;
    return state.selection.empty ? ed.isActive('link') : !!state.doc.textBetween(from, to).trim();
  }, [linking]);
  // Made once: Tiptap sends its options again whenever this object is new.
  const options = useMemo(() => ({
    strategy: 'fixed' as const, placement: 'top-start' as const, offset: 8, flip: true, shift: { padding: 8 }, hide: true,
    onShow: () => { shown.current = true; }, onHide: () => { shown.current = false; },
  }), []);
  useEffect(() => {
    const follow = () => {
      if (shown.current && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(pluginKey, 'updatePosition'));
    };
    document.addEventListener('scroll', follow, { capture: true, passive: true });
    return () => document.removeEventListener('scroll', follow, { capture: true });
  }, [editor, pluginKey]);

  const startLink = () => {
    setHref(marks.href);
    setRefused(false);
    setLinking(true);
    focusLater(input, { select: true });
  };
  const applyLink = () => {
    const typed = href.trim();
    // An email address mails; a bare address is a web page. `host:port` is not a scheme.
    const url = !typed ? '' : EMAIL.test(typed) ? `mailto:${typed}` : /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(typed) ? typed : `https://${typed}`;
    // Only the links a brief can show: anything else stays in the field, marked, rather than doing nothing.
    if (url && !SAFE_URL.test(url)) return void setRefused(true);
    const chain = editor.chain().focus().extendMarkRange('link');
    if (!url) chain.unsetLink().run();
    else chain.setLink({ href: url }).run();
    setLinking(false);
  };

  const mark = (name: string, title: string, glyph: ReactNode, on: boolean, run: () => void) => (
    <button type="button" className="mde-btn" aria-label={title} title={title} aria-pressed={on} onMouseDown={keep} onClick={run} key={name}>
      {glyph}
    </button>
  );

  return (
    <BubbleMenu editor={editor} pluginKey={pluginKey} className="mde-bar" getReferencedVirtualElement={anchor}
      options={options}
      shouldShow={shouldShow}>
      {linking ? (
        <form className="mde-link" onSubmit={(e) => { e.preventDefault(); applyLink(); }}>
          <input ref={input} type="text" inputMode="url" aria-label="Link address" placeholder="Paste or type a link" value={href}
            aria-invalid={refused || undefined} title={refused ? 'Use a web address (http or https) or an email address' : undefined}
            onChange={(e) => { setHref(e.target.value); setRefused(false); }}
            onKeyDown={keyHandler({ escape: () => { setLinking(false); editor.commands.focus(); }, stopEscape: true })}
            onBlur={() => setLinking(false)} />
        </form>
      ) : (
        <>
          {!marks.empty && (
            <>
              {mark('bold', 'Bold (⌘B)', <b>B</b>, marks.bold, () => editor.chain().focus().toggleBold().run())}
              {mark('italic', 'Italic (⌘I)', <i>I</i>, marks.italic, () => editor.chain().focus().toggleItalic().run())}
              {mark('strike', 'Strikethrough (⌘⇧S)', <s>S</s>, marks.strike, () => editor.chain().focus().toggleStrike().run())}
              {mark('code', 'Code (⌘E)', <Icon d={I.code} size={14} />, marks.code, () => editor.chain().focus().toggleCode().run())}
            </>
          )}
          {mark('link', marks.link ? 'Edit link' : 'Link', <Icon d={I.link} size={14} />, marks.link, startLink)}
          {marks.link && SAFE_URL.test(marks.href) && (
            <button type="button" className="mde-btn" aria-label="Open link" title={`Open link (${isMac ? '⌘' : 'Ctrl'}-click)`} onMouseDown={keep}
              onClick={() => window.open(marks.href, '_blank', 'noopener,noreferrer')}>
              <Icon d={I.external} size={14} />
            </button>
          )}
        </>
      )}
    </BubbleMenu>
  );
}
