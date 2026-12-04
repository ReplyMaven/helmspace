import { Editor, getHTMLFromFragment, type JSONContent } from '@tiptap/core';
import { afterEach, describe, expect, it } from 'vitest';
import { briefExtensions, draftMarkdown, toMarkdown } from '../src/components/markdownDoc';

let editor: Editor | undefined;
afterEach(() => editor?.destroy());

const open = (md: string) => {
  editor = new Editor({ extensions: briefExtensions(), content: md, contentType: 'markdown' });
  return editor;
};
const roundTrip = (md: string) => toMarkdown(open(md));
const typed = (...paragraphs: JSONContent[][]) => {
  editor = new Editor({ extensions: briefExtensions(), content: { type: 'doc', content: paragraphs.map((content) => ({ type: 'paragraph', content })) } });
  return editor;
};
const html = (ed: Editor) => getHTMLFromFragment(ed.state.doc.content, ed.schema);

describe('brief markdown', () => {
  it.each([
    'Plain paragraph.\n\nSecond one.',
    'Line one\nline two',
    '# Heading\n\n## Sub\n\nText with **bold**, *italic*, ~~strike~~, `code` and [a link](https://x.test).',
    '- one\n- two\n  - nested\n- three\n\n1. a\n2. b',
    '> quoted\n> more',
    '```ts\nconst a = 1;\n```',
    '---',
    '- [ ] task\n- [x] done\n  - [ ] nested',
    'Before\n\n- [ ] a\n- [x] b\n\nAfter the list.',
    '- [ ] a\n  - [ ] nested\n- [ ] b\n\n## Next\n\n- [ ] c',
    'Hi @[actor:abc-1], over to you.',
    'https://bare.test/link and www.x.test and [named](https://n.test)',
  ])('reads and writes %j unchanged', (md) => {
    expect(roundTrip(md)).toBe(md);
  });

  it('leaves text that only looks like markdown as it was typed', () => {
    const md = 'see [WIP] and snake_case_name, 2 * 3, a < b, R&D and **bold_with_under**';
    expect(roundTrip(md)).toBe(md);
  });

  it('keeps a checklist under bullets its own list', () => {
    expect(roundTrip('- a\n- b\n\n* [ ] c\n  - [ ] d')).toBe('- a\n- b\n\n* [ ] c\n  - [ ] d');
  });

  it('writes a table without blank lines around it', () => {
    expect(roundTrip('Before\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nAfter')).toBe('Before\n\n| a   | b   |\n| --- | --- |\n| 1   | 2   |\n\nAfter');
  });

  it('escapes typed text that would read as markdown, so it reads back as typed', () => {
    const ed = typed(
      [{ type: 'text', text: '# not a heading, *not italic*, [a](b), <div>, `tick`, a\\b' }],
      [{ type: 'text', text: '- not a list' }, { type: 'hardBreak' }, { type: 'text', text: '> not a quote' }, { type: 'hardBreak' }, { type: 'text', text: '1. not numbered' }],
    );
    const md = toMarkdown(ed);
    expect(md).toContain('\\# not a heading');
    expect(md).toContain('\\- not a list\n\\> not a quote\n1\\. not numbered');
    const again = open(md);
    expect(html(again)).toBe(html(ed));
  });

  it('gives the same markdown quickly, as typed, as it does checked', () => {
    const md = '# Goal\n\nShip **it**, see [WIP] and snake_case.\n\n- a\n- b\n\n* [ ] c\n\n| a | b |\n| --- | --- |\n| 1 | 2 |';
    const ed = open(md);
    expect(draftMarkdown(ed)).toBe(toMarkdown(ed));
  });

  it('gives an empty editor as empty text', () => {
    expect(roundTrip('')).toBe('');
  });

  it('shows a mention as the name, and keeps its id in the markdown', () => {
    editor = new Editor({
      extensions: briefExtensions({ names: { current: new Map([['a1', { id: 'a1', name: 'Olivia', kind: 'user' }]]) } }),
      content: 'Ask @[actor:a1]', contentType: 'markdown',
    });
    expect(editor.getText()).toBe('Ask @Olivia');
    expect(toMarkdown(editor)).toBe('Ask @[actor:a1]');
  });

  it('never makes a link of a script address', () => {
    const ed = open('[js](javascript:alert(1)) and <a href="javascript:x">h</a>');
    // The HTML is kept as written, as text: never an address.
    const box = document.createElement('div');
    box.innerHTML = ed.getHTML();
    expect(box.querySelector('a[href^="javascript" i]')).toBeNull();
    expect(toMarkdown(ed)).toContain('<a href="javascript:x">h</a>');
  });

  it.each([
    'See ![logo](https://example.com/a.png "Logo") here',
    'Before\n\n<!-- note for agents -->\n\nAfter',
    'Press <kbd>Ctrl</kbd>+<kbd>C</kbd>, a <b>bold</b> word, a <!-- hidden --> note',
    '<details>\n<summary>More</summary>\n\nInside\n\n</details>',
    '[![badge](https://x.test/b.svg)](https://x.test)',
  ])('keeps what it cannot show, as written: %j', (md) => {
    expect(roundTrip(md)).toBe(md);
  });

  it('shows an image by its alt text, without loading it', () => {
    const ed = open('![screenshot of the bug](https://x.test/bug.png)');
    expect(ed.getHTML()).toContain('>Image: screenshot of the bug</span>');
    expect(ed.getHTML()).not.toContain('<img');
  });

  it('writes no empty lines at the ends', () => {
    const ed = typed([], [{ type: 'text', text: 'Pricing changes.' }], [], []);
    expect(toMarkdown(ed)).toBe('Pricing changes.');
    expect(draftMarkdown(ed)).toBe('Pricing changes.');
  });

  it('writes a link to its own address bare when it reads back the same', () => {
    expect(roundTrip('https://x.test/a_b_c?q=1&r=2 and team@acme.test')).toBe('https://x.test/a_b_c?q=1&r=2 and team@acme.test');
    // A link ending in what GFM leaves off a bare link is written in full.
    const ed = typed([{ type: 'text', text: 'https://x.test/a.', marks: [{ type: 'link', attrs: { href: 'https://x.test/a.' } }] }]);
    expect(toMarkdown(ed)).toBe('[https://x.test/a.](https://x.test/a.)');
  });

  it('makes headings down to h4, the smallest the renderer shows', () => {
    const ed = open('Text');
    expect(ed.can().toggleHeading({ level: 4 })).toBe(true);
    expect(ed.can().toggleHeading({ level: 5 } as never)).toBe(false);
  });
});
