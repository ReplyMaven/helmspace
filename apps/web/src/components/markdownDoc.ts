import { Node, getHTMLFromFragment, mergeAttributes, type AnyExtension, type Editor, type JSONContent } from '@tiptap/core';
import { HardBreak } from '@tiptap/extension-hard-break';
import { Link } from '@tiptap/extension-link';
import { BulletList, TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown, type MarkdownExtensionOptions } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { Marked } from 'marked';
import type { ActorRef } from '../api';

/** The links a brief may hold, as the renderer allows them: http(s) and mailto. */
export const SAFE_URL = /^(https?:|mailto:)/i;

/** Who a mention names, looked up when it is drawn. A ref, so the editor need not be rebuilt when people change. */
export type Names = { current?: Map<string, ActorRef> };

const nameOf = (names: Names, id: string) => names.current?.get(id)?.name ?? 'someone';

/**
 * `@[actor:id]`, shown as the person's name. It is one unit: the caret steps over it and Backspace takes it whole.
 * Nothing types one yet; it comes from the markdown, and goes back to it unchanged.
 */
const Mention = Node.create<{ names: Names }>({
  name: 'mention',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  addOptions: () => ({ names: {} }),
  addAttributes: () => ({ id: { default: null, parseHTML: (el) => el.getAttribute('data-id') } }),
  parseHTML: () => [{ tag: 'span[data-mention][data-id]' }],
  renderHTML({ node, HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'mention', 'data-mention': '', 'data-id': node.attrs.id }), `@${nameOf(this.options.names, node.attrs.id)}`];
  },
  renderText({ node }) {
    return `@${nameOf(this.options.names, node.attrs.id)}`;
  },
  markdownTokenizer: {
    name: 'mention',
    level: 'inline',
    start: (src) => src.indexOf('@[actor:'),
    tokenize(src) {
      const m = /^@\[actor:([A-Za-z0-9-]+)\]/.exec(src);
      return m ? { type: 'mention', raw: m[0], id: m[1] } : undefined;
    },
  },
  parseMarkdown: (token) => ({ type: 'mention', attrs: { id: token.id } }),
  renderMarkdown: (node) => `@[actor:${node.attrs?.id}]`,
});

/**
 * A link whose text is its own address is written bare, as GFM links it again: no `[url](url)`. Only when the address
 * has nothing escaping would touch, so the bare text is the address exactly.
 */
const BriefLink = Link.extend({
  renderMarkdown: (node, h, ctx) => {
    const href: string = node.attrs?.href ?? '';
    const title: string = node.attrs?.title ?? '';
    const text = h.renderChildren(node);
    const shown: string | undefined = ctx?.meta?.markText;
    const bare = !title && shown != null && !/[\\`*_~[\]<>&\s]/.test(shown)
      && ((/^https?:\/\//i.test(shown) && shown === href) || (/^www\./i.test(shown) && href === `http://${shown}`));
    if (bare) return text;
    return title ? `[${text}](${href} "${title}")` : `[${text}](${href})`;
  },
});

/**
 * A list right after another list is marked with `*`: two `-` lists a blank line apart would read as one list, so a
 * checklist under bullets would join them.
 */
const LISTS = new Set(['bulletList', 'taskList']);
const afterList = (md: string, previous?: JSONContent | null) => (previous?.type && LISTS.has(previous.type) ? md.replace(/^- /gm, '* ') : md);
const BriefBulletList = BulletList.extend({
  renderMarkdown(node, h, ctx) {
    return afterList(this.parent?.(node, h, ctx) ?? '', ctx?.previousNode);
  },
});
const TASK_ITEM = /^\s*[-+*]\s+\[[ xX]\]\s+/;

/**
 * Where a checklist at the start of `src` surely ends: at the first line that is neither blank, indented, nor an item,
 * which ends any checklist. Null when `src` does not open with one.
 */
function taskListEnd(src: string): number | null {
  let at = 0;
  let opened = false;
  while (at < src.length) {
    const nl = src.indexOf('\n', at);
    const line = src.slice(at, nl < 0 ? undefined : nl);
    if (TASK_ITEM.test(line)) opened = true;
    else if (line.trim() !== '' && !/^\s/.test(line)) return opened ? at : null;
    else if (!opened && line.trim() !== '') return null;
    if (nl < 0) break;
    at = nl + 1;
  }
  return opened ? src.length : null;
}

const stockTasks = TaskList.config.markdownTokenizer;

/**
 * Its tokenizer is the stock one, given only the checklist's own lines: the stock one splits all the text left into
 * lines at every block, so a long brief took seconds to read.
 */
const BriefTaskList = TaskList.extend({
  renderMarkdown(node, h, ctx) {
    return afterList(this.parent?.(node, h, ctx) ?? '', ctx?.previousNode);
  },
  markdownTokenizer: stockTasks && {
    ...stockTasks,
    tokenize: (src, tokens, lexer) => {
      const end = taskListEnd(src);
      return end == null ? undefined : stockTasks.tokenize(src.slice(0, end), tokens, lexer);
    },
  },
});

/** A table's first two lines (head and `|---|` rule), found without splitting the rest of the text. */
function tableHead(src: string): [string, string] | null {
  const a = src.indexOf('\n');
  if (a < 0) return null;
  const b = src.indexOf('\n', a + 1);
  return [src.slice(0, a), src.slice(a + 1, b < 0 ? undefined : b)];
}

/**
 * A table, without the blank lines it would otherwise add above and below itself. Its `start` answers as the stock
 * one does, but reads two lines: the stock one splits all the text left at every paragraph, so a long brief took
 * seconds to read.
 */
const BriefTable = Table.extend({
  renderMarkdown(node, h, ctx) {
    return (this.parent?.(node, h, ctx) ?? '').replace(/^\n+|\n+$/g, '');
  },
  markdownTokenizer: Table.config.markdownTokenizer && {
    ...Table.config.markdownTokenizer,
    start: (src: string) => {
      const head = tableHead(src);
      if (!head) return -1;
      const [first, sep] = head;
      if (!/^[ \t|:]*-[ \t|:-]*$/.test(sep) || !sep.includes('|')) return -1;
      return first.includes('|') ? 0 : -1;
    },
  },
});

/**
 * What a brief can hold, and how it reads and writes markdown: what the renderer (marked, GFM, `breaks`) shows, so a
 * line break is a plain newline rather than two trailing spaces nobody sees. No underline: markdown has none. Call it
 * once per editor: the list holds that editor's parser.
 */
export function briefExtensions({ placeholder = '', names = {} }: { placeholder?: string | (() => string); names?: Names } = {}): AnyExtension[] {
  return [
    StarterKit.configure({ underline: false, trailingNode: false, hardBreak: false, link: false, bulletList: false }),
    BriefBulletList,
    // ⇧↵ breaks the line; ⌘↵ is the field's own (save, or submit the form).
    HardBreak.extend({
      renderMarkdown: () => '\n',
      addKeyboardShortcuts() {
        return { 'Shift-Enter': () => this.editor.commands.setHardBreak() };
      },
    }).configure({ keepMarks: true }),
    BriefLink.configure({
      openOnClick: false,
      autolink: true,
      linkOnPaste: true,
      defaultProtocol: 'https',
      protocols: ['http', 'https', 'mailto'],
      isAllowedUri: (url) => SAFE_URL.test(url),
      shouldAutoLink: (url) => /^(https?:\/\/|www\.)/i.test(url),
      HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow', class: null },
    }),
    BriefTaskList,
    TaskItem.configure({ nested: true }),
    BriefTable.configure({ resizable: false }),
    TableRow,
    TableHeader,
    TableCell,
    Mention.configure({ names }),
    Placeholder.configure({ placeholder: typeof placeholder === 'function' ? () => placeholder() : placeholder }),
    // Its own parser: by default every editor adds its rules to the one shared `marked` again, and reading slows
    // with each editor ever opened. (Typed as the shared one, whose static helpers Tiptap never calls.)
    Markdown.configure({ marked: new Marked() as unknown as MarkdownExtensionOptions['marked'], markedOptions: { gfm: true, breaks: true } }),
  ];
}

/* ------------------------------------------------------------------ Writing markdown people and agents can read */

const PUNCT = /[!-/:-@[-`{-~]/;
/** Beyond a mark's edge: some character, but not known which, so neither space nor letter. */
const UNKNOWN = '\u0000';
const isSpace = (c: string) => c === '' || /\s/.test(c);
const isWord = (c: string) => /[\p{L}\p{N}]/u.test(c);

/**
 * Escapes only what would read as markdown, where it would: `snake_case`, `2 * 3`, `[WIP]`, `a < b` and `R&D` stay as
 * typed. `edge` says whether each end of the text is a line's end (so it counts as space), not a mark's edge.
 */
export function escapeText(text: string, edge: { start: boolean; end: boolean }): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    const prev = i > 0 ? text[i - 1]! : edge.start ? '' : UNKNOWN;
    const next = i < text.length - 1 ? text[i + 1]! : edge.end ? '' : UNKNOWN;
    const rest = text.slice(i);
    if (c === '\\') out += PUNCT.test(next) || next === UNKNOWN ? '\\\\' : c;
    else if (c === '`') out += '\\`';
    else if (c === '*' || c === '~') out += isSpace(prev) && isSpace(next) ? c : `\\${c}`;
    else if (c === '_') out += (isWord(prev) && isWord(next)) || (isSpace(prev) && isSpace(next)) ? c : '\\_';
    else if (c === ']') out += /[([:]/.test(next) || next === UNKNOWN ? '\\]' : c;
    else if (c === '<') out += /[A-Za-z/!?]/.test(next) || next === UNKNOWN ? '\\<' : c;
    else if (c === '&') out += /^&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/i.test(rest) ? '&amp;' : c;
    else out += c;
  }
  if (!edge.start) return out;
  // What starts a line can start a block: a heading, a quote, a list, a checkbox, a rule.
  return out
    .replace(/^(#{1,6})(?=\s|$)/, '\\$1')
    .replace(/^>/, '\\>')
    .replace(/^([*+-])(?=\s|$)/, '\\$1')
    .replace(/^(\d+)([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^\[([ xX])\](?=\s|$)/, '\\[$1]')
    .replace(/^([=-])(?=\1*\s*$)/, '\\$1');
}

type Manager = {
  serialize: (doc: JSONContent) => string;
  parse: (md: string) => JSONContent;
  encodeTextForMarkdown: (text: string, node: JSONContent, parent?: JSONContent) => string;
  codeTypes: Set<string>;
};

const isCode = (m: Manager, node: JSONContent, parent?: JSONContent) =>
  (parent?.type != null && m.codeTypes.has(parent.type)) || (node.marks ?? []).some((k) => m.codeTypes.has(k.type));

/** Light escaping in place of the editor's own, which escapes every `_`, `*`, `[` and `<` it meets. */
function serializeLight(m: Manager, doc: JSONContent): string {
  const own = m.encodeTextForMarkdown;
  m.encodeTextForMarkdown = (text, node, parent) => {
    if (isCode(m, node, parent)) return text;
    const siblings = parent?.content ?? [];
    const i = siblings.indexOf(node);
    const start = i <= 0 || siblings[i - 1]?.type === 'hardBreak';
    const end = i < 0 || i === siblings.length - 1 || siblings[i + 1]?.type === 'hardBreak';
    return escapeText(text, { start, end });
  };
  try {
    return m.serialize(doc);
  } finally {
    m.encodeTextForMarkdown = own;
  }
}

const tidy = (md: string) => md.replace(/^\n+/, '').trimEnd();

/** Empty paragraphs at either end: the saved text is trimmed, so they are not kept, and do not count. */
const trimEmpty = (html: string) => html.replace(/^(<p><\/p>)+|(<p><\/p>)+$/g, '');

/** Whether markdown reads back as the document: compared as HTML, so how text nodes are split does not count. */
function readsAs(editor: Editor, m: Manager, md: string, html: string): boolean {
  try {
    return trimEmpty(getHTMLFromFragment(editor.schema.nodeFromJSON(m.parse(md)).content, editor.schema)) === html;
  } catch {
    return false;
  }
}

/**
 * The editor's document as markdown. Text is escaped only where it would otherwise read as formatting, so it is plain
 * to read; if that ever reads back differently, the editor's own escape-everything output is used where that one
 * reads back right. So what is saved means what was on screen.
 */
export function toMarkdown(editor: Editor): string {
  const m = editor.markdown as unknown as Manager | undefined;
  if (!m) return '';
  const doc = editor.getJSON();
  const light = tidy(serializeLight(m, doc));
  const html = trimEmpty(getHTMLFromFragment(editor.state.doc.content, editor.schema));
  if (readsAs(editor, m, light, html)) return light;
  const strict = tidy(m.serialize(doc));
  return readsAs(editor, m, strict, html) ? strict : light;
}

/**
 * The document as markdown, quickly: the light escaping without reading it back to check. A few ms however long the
 * text, so it can run on every keystroke; `toMarkdown` is the checked version, for when the text is kept.
 */
export function draftMarkdown(editor: Editor): string {
  const m = editor.markdown as unknown as Manager | undefined;
  return m ? tidy(serializeLight(m, editor.getJSON())) : '';
}

/** A fragment (a copied selection) as markdown, for pasting into plain text. */
export function sliceToMarkdown(editor: Editor, content: JSONContent[]): string {
  const m = editor.markdown as unknown as Manager | undefined;
  return m ? tidy(serializeLight(m, { type: 'doc', content })) : '';
}
