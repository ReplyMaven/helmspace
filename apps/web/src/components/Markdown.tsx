import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useMemo } from 'react';
import type { ActorRef } from '../api';
import { MENTION } from '../lib';

marked.setOptions({ gfm: true, breaks: true });

// Links open in a new tab without giving the target a handle on this window. A checklist's box is the only input,
// and it only shows: it cannot be ticked here, or sent anywhere.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer nofollow');
  }
  if (node.tagName === 'INPUT') {
    if (node.getAttribute('type') !== 'checkbox') return void node.remove();
    for (const name of node.getAttributeNames()) if (name !== 'type' && name !== 'checked') node.removeAttribute(name);
    node.setAttribute('disabled', '');
  }
});

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Plain text with line breaks, used when markdown cannot be rendered. */
const plain = (text: string) => `<p>${escapeHtml(text).replace(/\n/g, '<br>')}</p>`;

const SANITIZE = {
  ALLOWED_TAGS: ['p', 'br', 'strong', 'em', 'del', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'h1', 'h2', 'h3', 'h4', 'hr', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input'],
  ALLOWED_ATTR: ['href', 'type', 'checked', 'disabled'],
  ALLOWED_URI_REGEXP: /^(https?:|mailto:)/i,
  // Else a checkbox's type="checkbox" is checked as if it were a link, and dropped.
  ADD_URI_SAFE_ATTR: ['type'],
  // data-* and aria-* would otherwise pass: a comment could pose as an open menu or hide text from screen readers.
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
  RETURN_DOM_FRAGMENT: true as const,
};

/**
 * Renders markdown from people and agents. Text written by agents is untrusted: no raw styling hooks (no `class`
 * or `style`), no images, no form fields but a checklist's disabled box, http(s) and mailto links only. Mentions stand in as placeholders while the
 * text is parsed and sanitized, so nobody can forge one; afterwards each placeholder found in the text (never in an
 * attribute) becomes an element made here, never a string spliced into the HTML. Pathological input (deep nesting)
 * falls back to plain text.
 */
export function renderMarkdown(text: string, actors?: Map<string, ActorRef>): string {
  const nonce = Math.random().toString(36).slice(2, 10);
  const names: string[] = [];
  const withTokens = text.replace(MENTION, (_, id: string) => {
    names.push(actors?.get(id)?.name ?? 'someone');
    return `mention${nonce}x${names.length - 1}x`;
  });
  let fragment: DocumentFragment;
  try {
    fragment = DOMPurify.sanitize(marked.parse(withTokens, { async: false }) as string, SANITIZE);
  } catch {
    fragment = DOMPurify.sanitize(plain(withTokens), SANITIZE);
  }
  const token = new RegExp(`mention${nonce}x(\\d+)x`);
  const texts: Text[] = [];
  const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if (token.test(node.nodeValue ?? '')) texts.push(node as Text);
  for (const node of texts) {
    // split() with a capture group alternates: text, mention index, text, mention index, ...
    const parts = (node.nodeValue ?? '').split(new RegExp(token.source, 'g'));
    const replacement = document.createDocumentFragment();
    parts.forEach((part, i) => {
      if (i % 2 === 0) {
        if (part) replacement.append(part);
        return;
      }
      const mention = document.createElement('span');
      mention.className = 'mention';
      mention.textContent = `@${names[Number(part)] ?? 'someone'}`;
      replacement.append(mention);
    });
    node.replaceWith(replacement);
  }
  const box = document.createElement('div');
  box.append(fragment);
  return box.innerHTML;
}

export function Markdown({ text, actors, className }: { text: string; actors?: Map<string, ActorRef>; className?: string }) {
  const html = useMemo(() => renderMarkdown(text, actors), [text, actors]);
  return <div className={`md${className ? ` ${className}` : ''}`} dangerouslySetInnerHTML={{ __html: html }} />;
}
