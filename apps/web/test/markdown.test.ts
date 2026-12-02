import { describe, expect, it } from 'vitest';
import { renderMarkdown } from '../src/components/Markdown';
import type { ActorRef } from '../src/api';

const actors = new Map<string, ActorRef>([['a1', { id: 'a1', name: 'Olivia "O" <Ops>', kind: 'user' }]]);
const render = (text: string) => {
  const box = document.createElement('div');
  box.innerHTML = renderMarkdown(text, actors);
  return box;
};

describe('renderMarkdown', () => {
  it('turns a mention into a span with the escaped name', () => {
    const box = render('Hi @[actor:a1], see **this**');
    const mention = box.querySelector('span.mention');
    expect(mention?.textContent).toBe('@Olivia "O" <Ops>');
    expect(box.querySelector('strong')?.textContent).toBe('this');
  });

  it('never lets a mention inside an attribute break out of it', () => {
    const box = render('<a href="https://x.test/@[actor:a1]<img src=https://evil.test/p>">link</a>');
    expect(box.querySelector('img')).toBeNull();
    expect(box.querySelectorAll('a')).toHaveLength(1);
    expect(box.querySelector('a')?.getAttribute('rel')).toBe('noopener noreferrer nofollow');
    expect(box.querySelector('a')?.getAttribute('target')).toBe('_blank');
  });

  it('drops data-* and aria-* attributes, styles, classes, images and script links', () => {
    const box = render('<p data-popover aria-hidden="true" class="x" style="position:fixed">t</p><img src="https://e.test/a.png"><a href="javascript:alert(1)">j</a>');
    const p = box.querySelector('p')!;
    expect(p.getAttributeNames()).toEqual([]);
    expect(box.querySelector('img')).toBeNull();
    expect(box.querySelector('a')?.hasAttribute('href')).toBe(false);
  });

  it('cannot be tricked into a mention by text that looks like the placeholder', () => {
    const box = render('mention12345678x0x and mentionabcx0x');
    expect(box.querySelector('span.mention')).toBeNull();
  });
});
