import { firstLetter, markColor } from '../marks';
import { escapeHtml as e } from '../util';

/**
 * The pieces every Helmspace email is built from: one column of text on the page, no boxes inside boxes. Mail clients
 * agree on little, so it is tables with inline styles: no SVG, no flex.
 *
 * Light by default, dark where the client follows the system (Apple Mail, iOS Mail, Outlook for Mac) through the
 * classes below. Gmail's dark mode inverts a light email on its own; it would invert a dark one to light. Images
 * never invert, so agent logos ship on their own dark tile.
 */

/** The app's dark tokens under their names in apps/web/src/styles.css. A test keeps them equal. */
export const C = {
  bg: '#0b0c0e', bgChipHover: '#26282e', text: '#ecedef', text2: '#c3c6cc', text3: '#a1a4ab', text4: '#858993', onText: '#4b4e55',
  runningText: '#9bdcf7', attentionText: '#f5c46b', doneText: '#86efac',
};
/** --r-sm, --r, --r-md. */
export const R = { sm: 4, base: 6, md: 8 };
/** Spacing on a 4px grid. */
export const S = { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24, 7: 28, 8: 32, 10: 40 } as const;
/** Avatar and logo sizes. */
export const AV = { sm: 20, md: 24, lg: 40, xl: 48 } as const;

/** What each colour is for, light and dark. Text roles set `color`; `bg`, `chip` and `button` set a background. */
const ROLES = {
  bg: ['#ffffff', C.bg],
  chip: ['#f0f1f3', C.bgChipHover],
  button: ['#16171a', C.text],
  text: ['#16171a', C.text],
  text2: ['#3d4046', C.text2],
  text3: ['#63666d', C.text3],
  text4: ['#8a8d94', C.text4],
  onButton: ['#ffffff', C.bg],
  line: ['#c4c7cc', C.onText],
  mention: ['#1769aa', C.runningText],
  attention: ['#9a5b00', C.attentionText],
  done: ['#1d7a45', C.doneText],
} as const;
export type Role = keyof typeof ROLES;
const light = (r: Role) => ROLES[r][0];

/** The dark mode, for the clients that read it. */
const DARK_CSS = '@media (prefers-color-scheme: dark) {'
  + (['bg', 'chip', 'button'] as Role[]).map((r) => `.b-${r}{background:${ROLES[r][1]}!important}`).join('')
  + (Object.keys(ROLES) as Role[]).map((r) => `.c-${r}{color:${ROLES[r][1]}!important}`).join('')
  + `.u-line{text-decoration-color:${ROLES.line[1]}!important}}`;

const SANS = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const MONO = "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const TYPE = {
  /** Task refs. */
  ref: { family: MONO, size: 12, line: 16, weight: 400, extra: '' },
  /** The line under the message. */
  fine: { family: SANS, size: 12, line: 18, weight: 400, extra: '' },
  code: { family: MONO, size: 13, line: 20, weight: 400, extra: '' },
  small: { family: SANS, size: 13, line: 20, weight: 400, extra: '' },
  /** Names, links and buttons. */
  ui: { family: SANS, size: 14, line: 20, weight: 500, extra: '' },
  body: { family: SANS, size: 15, line: 24, weight: 400, extra: '' },
  title: { family: SANS, size: 20, line: 28, weight: 600, extra: 'letter-spacing:-0.01em;' },
  /** The sign-in code. */
  display: { family: MONO, size: 32, line: 40, weight: 500, extra: 'letter-spacing:6px;' },
};

/** `class` and `style` for an element in one step of the type scale, in `role`'s colour, with `css` first and `after` last. */
export function paint(kind: keyof typeof TYPE, role: Role, o: { weight?: number; css?: string; after?: string; bg?: Role; cls?: string } = {}): string {
  const t = TYPE[kind];
  const cls = [o.cls, `c-${role}`, o.bg && `b-${o.bg}`].filter(Boolean).join(' ');
  return `class="${cls}" style="${o.css ?? ''}font-family:${t.family};font-size:${t.size}px;line-height:${t.line}px;font-weight:${o.weight ?? t.weight};${t.extra}`
    + `color:${light(role)};${o.bg ? `background:${light(o.bg)};` : ''}${o.after ?? ''}"`;
}

/** Apps whose logos ship at /email/<app>.png, each on its dark tile. */
const EMAIL_LOGOS = new Set(['claude', 'grokbot', 'muse', 'dots']);

export interface MailWorkspace { name: string; slug: string; logoUrl: string | null }
export interface MailActor { id: string; name: string; kind: string; app?: string; avatarUrl?: string | null }

const TABLE = 'role="presentation" cellpadding="0" cellspacing="0" border="0"';

/** A whole email: the preview line inboxes show, the message, and the line under it. */
export function page(o: { title: string; preheader: string; body: string; footer: string }): string {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + `<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${e(o.title)}</title>`
    + `<style>${DARK_CSS}</style></head>`
    + `<body class="b-bg" style="margin:0;padding:0;background:${light('bg')};-webkit-font-smoothing:antialiased">`
    + `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${e(o.preheader)}${'&#8199;&#847;'.repeat(40)}</div>`
    + `<table ${TABLE} width="100%" class="b-bg" bgcolor="${light('bg')}" style="background:${light('bg')}"><tr><td align="center" style="padding:${S[8]}px ${S[6]}px ${S[10]}px">`
    + `<table ${TABLE} width="560" style="width:100%;max-width:560px"><tr><td align="left" ${paint('body', 'text')}>${o.body}</td></tr>`
    + `<tr><td align="left" ${paint('fine', 'text4', { css: `padding:${S[10]}px 0 0;` })}>${o.footer}</td></tr>`
    + '</table></td></tr></table></body></html>';
}

/** Parts stacked with a gap between them: the message's rhythm by default, tighter inside a part. */
export const stack = (parts: (string | false | null | undefined)[], gap: number = S[7]) =>
  parts.filter(Boolean).map((p, i, all) => `<div style="margin:0 0 ${i === all.length - 1 ? 0 : gap}px">${p}</div>`).join('');

/** Two cells side by side, middle-aligned. */
export const row = (left: string, right: string, gap: number = S[2]) =>
  `<table ${TABLE}><tr><td valign="middle" style="padding:0 ${gap}px 0 0">${left}</td><td valign="middle">${right}</td></tr></table>`;

const img = (src: string, size: number, radius: string) =>
  `<img src="${e(src)}" width="${size}" height="${size}" alt="" style="display:block;width:${size}px;height:${size}px;border-radius:${radius};border:0">`;

/** A letter on a colour tile. The colours are fixed, so they read the same in light and dark. */
const letter = (size: number, radius: string, bg: string, text: string, fontSize: number, color = '#0b0c0e') =>
  `<table ${TABLE}><tr><td width="${size}" height="${size}" align="center" valign="middle" bgcolor="${bg}" style="width:${size}px;height:${size}px;border-radius:${radius};`
  + `background:${bg};font-family:${SANS};font-size:${fontSize}px;line-height:${size}px;font-weight:500;color:${color}">${e(text)}</td></tr></table>`;

/** A workspace's logo, or its first letter on its colour. As in the app's WorkspaceMark: a quarter-size radius, half-size letter. */
export function workspaceMark(ws: MailWorkspace, size: number = AV.sm): string {
  const radius = `${Math.round(size / 4)}px`;
  return ws.logoUrl ? img(ws.logoUrl, size, radius) : letter(size, radius, markColor(ws.slug), firstLetter(ws.name), Math.round(size / 2));
}

/** A person's photo or initial; an agent's app logo on its tile, or its initial on one. Sizes follow the app's Avatar. */
export function avatar(a: MailActor, size: number, publicUrl: string): string {
  const tile = `${Math.round(size / 3)}px`;
  if (a.kind === 'agent') {
    return a.app && EMAIL_LOGOS.has(a.app) ? img(`${publicUrl}/email/${a.app}.png`, size, tile)
      : letter(size, tile, C.bgChipHover, firstLetter(a.name), Math.round(size * 0.4), C.text2);
  }
  return a.avatarUrl ? img(a.avatarUrl, size, '50%') : letter(size, '50%', markColor(a.id), firstLetter(a.name), Math.round(size * 0.4));
}

/** The small line at the top: whose email this is. */
export const workspaceLabel = (ws: MailWorkspace) => row(workspaceMark(ws), `<span ${paint('small', 'text3', { weight: 500 })}>${e(ws.name)}</span>`);

export const brandLabel = (publicUrl: string) =>
  row(img(`${publicUrl}/email/helmspace.png`, AV.sm, `${R.sm}px`), `<span ${paint('small', 'text3', { weight: 500 })}>Helmspace</span>`);

export const heading = (text: string) => `<h1 ${paint('title', 'text', { css: 'margin:0;' })}>${e(text)}</h1>`;

/** "ENC-41" over the task's title. */
export const taskHeading = (ref: string, title: string) => `<div ${paint('ref', 'text3', { css: `margin:0 0 ${S[1]}px;` })}>${e(ref)}</div>${heading(title)}`;

/** A paragraph of `html` (already escaped). */
export const para = (html: string, role: Role = 'text2') => `<p ${paint('body', role, { css: 'margin:0;' })}>${html}</p>`;

export const small = (html: string, role: Role = 'text3') => `<p ${paint('small', role, { css: 'margin:0;' })}>${html}</p>`;

/** A sign-in code, large and spaced. */
export const codeDisplay = (code: string) => `<div ${paint('display', 'text')}>${e(code)}</div>`;

const UNDERLINE = `text-decoration:underline;text-decoration-color:${light('line')};text-underline-offset:3px;`;

export const link = (label: string, url: string, role: Role = 'text2') =>
  `<a href="${e(url)}" ${paint('ui', role, { cls: 'u-line', after: UNDERLINE })}>${e(label)}</a>`;

/** A link in the line under the message. */
export const footerLink = (label: string, url: string) => `<a href="${e(url)}" class="c-text3" style="color:${light('text3')}">${e(label)}</a>`;

/** The one action, with an optional quieter one beside it. The app's large primary button (.btn.lg): 36px tall. */
export function buttons(primary: { label: string; url: string }, secondary?: { label: string; url: string }): string {
  const button = `<td class="b-button" bgcolor="${light('button')}" style="border-radius:${R.base}px;background:${light('button')}">`
    + `<a href="${e(primary.url)}" ${paint('ui', 'onButton', { css: `display:inline-block;padding:${S[2]}px ${S[4]}px;border-radius:${R.base}px;text-decoration:none;` })}>${e(primary.label)}</a></td>`;
  const quiet = secondary
    ? `<td style="padding:0 0 0 ${S[6]}px"><a href="${e(secondary.url)}" ${paint('ui', 'text2', { css: 'text-decoration:none;' })}>${e(secondary.label)}</a></td>`
    : '';
  return `<table ${TABLE}><tr>${button}${quiet}</tr></table>`;
}

/** "Olivia Park  assigned you" or "Researcher  needs you": who did it, and what. */
export const who = (a: MailActor, publicUrl: string, what: string, role: Role = 'text4', strong = false) =>
  row(avatar(a, AV.md, publicUrl), `<span ${paint('ui', 'text')}>${e(a.name)}</span>&nbsp;&nbsp;<span ${paint('ui', role, { weight: strong ? 500 : 400 })}>${e(what)}</span>`, S[3]);

/** A person with their email under the name. */
export const personCard = (a: MailActor, detail: string, publicUrl: string) =>
  row(avatar(a, AV.lg, publicUrl), `<div ${paint('body', 'text', { weight: 500 })}>${e(a.name)}</div>${small(e(detail))}`, S[3]);

export const fileChip = (name: string, size: string) =>
  `<span ${paint('small', 'text2', { bg: 'chip', css: `display:inline-block;margin:0 ${S[2]}px ${S[2]}px 0;padding:${S[1]}px ${S[3]}px;border-radius:${R.md}px;` })}>`
  + `${e(name)}&nbsp;&nbsp;<span class="c-text4" style="color:${light('text4')}">${e(size)}</span></span>`;

/** A row of facts ("Queued  High  Due Dec 4  ● Launch"), small and spaced. A fact with a colour gets a dot. */
export const facts = (items: { text: string; color?: string }[]) =>
  `<div ${paint('small', 'text3')}>${items.map((f, i) => `<span style="display:inline-block;margin:0 ${i === items.length - 1 ? 0 : S[6]}px 0 0">`
    + (f.color ? `<span style="display:inline-block;width:${S[2]}px;height:${S[2]}px;margin:0 ${S[2]}px 1px 0;border-radius:50%;background:${e(f.color)}"></span>` : '')
    + `${e(f.text)}</span>`).join('')}</div>`;

// ---------------------------------------------------------------- Markdown

const LIST_ITEM = /^\s*([-*+]|\d+[.)])\s+/;
const HEADING = /^\s{0,3}#{1,6}\s+/;

/**
 * Markdown from a comment or description, read the way the app shows it: a line break is a line break, a list may
 * follow a line without a blank one, a heading is a bold line. Code blocks, bold, italics, code, links and mentions
 * too. Cut after `max` characters.
 */
export function markdown(md: string, opts: { names: (actorId: string) => string; max: number }): { html: string; text: string; cut: boolean } {
  let left = opts.max;
  let cut = false;
  const html: string[] = [];
  const text: string[] = [];
  // Mentions become placeholders, so escaping and the inline styles below never see (or split) a name. The marker
  // character is taken out of what people wrote first, so only placeholders made here carry it.
  md = md.replace(/\u0001/g, '');
  const people: string[] = [];
  const mention = (s: string) => s.replace(/@\[actor:([A-Za-z0-9-]{1,64})\]/g, (_m, id: string) => `\u0001${people.push(opts.names(id)) - 1}\u0001`);
  const named = (s: string, styled: boolean) => s.replace(/\u0001(\d+)\u0001/g, (_m, i: string) => {
    const name = people[Number(i)];
    if (name === undefined) return '';
    return styled ? `<span class="c-mention" style="color:${light('mention')};font-weight:500">@${e(name)}</span>` : `@${name}`;
  });
  const inline = (s: string) => named(styled(s), true);
  const plain = (s: string) => named(s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)'), false);
  const take = (s: string): string => {
    if (s.length <= left) { left -= s.length; return s; }
    cut = true;
    const room = s.slice(0, Math.max(0, left)).replace(/\u0001\d*$/, '');
    left = 0;
    // End on a sentence when one ends late enough, else on a word.
    const sentence = room.search(/[.!?](?=[^.!?]*$)/);
    const end = sentence > room.length * 0.6 ? sentence + 1 : room.lastIndexOf(' ') > 0 ? room.lastIndexOf(' ') : room.length;
    return `${room.slice(0, end).trimEnd()}…`;
  };
  /** The lines that fit what is left, each cut to fit. */
  const fit = (lines: string[], strip: RegExp | null) => {
    const kept: string[] = [];
    for (const l of lines) {
      if (left <= 0) { cut = true; break; }
      kept.push(take(mention(strip ? l.replace(strip, '') : l.trim())));
    }
    return kept;
  };

  const paragraph = (lines: string[], bold = false) => {
    const kept = fit(lines, null);
    if (!kept.length) return;
    const body = kept.map(inline).join('<br>');
    html.push(para(bold ? `<strong style="font-weight:600">${body}</strong>` : body, 'text'));
    text.push(kept.map(plain).join('\n'));
  };
  const list = (lines: string[]) => {
    const ordered = /^\s*\d/.test(lines[0]!);
    const kept = fit(lines, LIST_ITEM);
    if (!kept.length) return;
    const tag = ordered ? 'ol' : 'ul';
    html.push(`<${tag} ${paint('body', 'text', { css: `margin:0;padding:0 0 0 ${S[6]}px;` })}>${kept.map((it) => `<li style="margin:0 0 ${S[1]}px">${inline(it)}</li>`).join('')}</${tag}>`);
    text.push(kept.map((it, i) => `${ordered ? `${i + 1}.` : '-'} ${plain(it)}`).join('\n'));
  };

  // Code blocks first, so a blank line inside one never splits it.
  for (const part of md.replace(/\r\n?/g, '\n').trim().split(/(```[^\n]*\n[\s\S]*?(?:```|$))/)) {
    if (left <= 0) { if (part.trim()) cut = true; break; }
    if (part.startsWith('```')) {
      const code = take(part.replace(/^```[^\n]*\n?/, '').replace(/\n?```\s*$/, ''));
      html.push(`<pre ${paint('code', 'text2', { bg: 'chip', css: `margin:0;padding:${S[3]}px ${S[4]}px;border-radius:${R.md}px;white-space:pre-wrap;word-break:break-word;` })}>${e(code)}</pre>`);
      text.push(code);
      continue;
    }
    for (const block of part.split(/\n\s*\n/)) {
      // Runs of lines: list items together, a heading on its own, everything else one paragraph that keeps its breaks.
      let run: string[] = [];
      let kind: 'list' | 'para' | null = null;
      const flush = () => { if (kind === 'list') list(run); else if (kind === 'para') paragraph(run); run = []; kind = null; };
      for (const line of block.split('\n')) {
        if (!line.trim()) continue;
        if (HEADING.test(line)) { flush(); paragraph([line.replace(HEADING, '')], true); continue; }
        const next = LIST_ITEM.test(line) ? 'list' : 'para';
        if (kind && kind !== next) flush();
        kind = next;
        run.push(next === 'para' ? line.replace(/^\s{0,3}>\s?/, '') : line);
      }
      flush();
      if (left <= 0) break;
    }
  }
  return { html: stack(html, S[3]), text: text.join('\n\n'), cut };
}

/** Escapes, then styles **bold**, *italics*, `code`, [links](https://…) and bare web addresses. Only http(s) and mailto links survive. */
function styled(s: string): string {
  const a = (href: string, label: string) =>
    `<a href="${href}" class="c-text u-line" style="color:${light('text')};${UNDERLINE}">${label}</a>`;
  let out = e(s);
  out = out.replace(/`([^`]+)`/g, `<span class="b-chip" style="font-family:${MONO};font-size:${TYPE.small.size}px;padding:0 ${S[1]}px;border-radius:${R.sm}px;background:${light('chip')}">$1</span>`);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong style="font-weight:600">$1</strong>');
  out = out.replace(/(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, (_m, label: string, href: string) => a(href, label));
  // Bare addresses only outside the links just made: one in a link's label ([see https://a](https://b)) stays text,
  // never a link inside a link. The text was escaped above, so every "<a" here is one of ours.
  return out.split(/(<a\b[^>]*>[\s\S]*?<\/a>)/).map((part, i) => i % 2 ? part
    : part.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,!?:;'"])/g, (_m, pre: string, href: string) => `${pre}${a(href, href)}`)).join('');
}
