import { escapeHtml as esc } from '@helmspace/core';

export const BRAND_MARK = '<span class="mark" aria-hidden="true"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><circle cx="4" cy="8" r="2" fill="#0B0C0E"/><path d="M6.5 8L12 3.5M6.5 8H12.5M6.5 8L12 12.5" stroke="#0B0C0E" stroke-width="1.6" stroke-linecap="round"/></svg></span>';

/** The web app's static files, served from this origin. */
const LOGOS: Record<string, { src: string; invert?: boolean }> = { claude: { src: '/logos/claude.svg' }, grokbot: { src: '/logos/grok.svg', invert: true }, muse: { src: '/logos/muse.svg' }, dots: { src: '/logos/chatgpt.svg', invert: true } };

export function appTile(app: string, name: string, size: '' | 'sm' | 'xs' | 's16' | 's20' = '') {
  const logo = LOGOS[app];
  const cls = `tile${size ? ` ${size}` : ''}${app === 'other' ? ' other' : ''}`;
  if (logo) return `<span class="${cls}" aria-hidden="true"><img src="${logo.src}" alt=""${logo.invert ? ' style="filter:invert(1)"' : ''}></span>`;
  const initial = app === 'other' ? '+' : (name.trim()[0] ?? '?').toUpperCase();
  return `<span class="${cls}" aria-hidden="true">${esc(initial)}</span>`;
}

const SQUARES = `<span class="sqs" aria-hidden="true">${[2, 3, 4, 1, 2, 3, 0, 1, 2].map((d) => `<i style="animation-delay:.${d}s"></i>`).join('')}</span>`;
const svg = (d: string, size: number, opts: { vb?: string; sw?: number; color?: string } = {}) =>
  `<svg width="${size}" height="${size}" viewBox="${opts.vb ?? '0 0 16 16'}" fill="none" aria-hidden="true"><path d="${d}" stroke="${opts.color ?? 'currentColor'}" stroke-width="${opts.sw ?? 1.4}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const HAND = 'M18 11V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2M14 10V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2M10 10.5V6a2 2 0 0 0-2-2a2 2 0 0 0-2 2v8M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15';
const hand = (size: number, color = 'currentColor') => svg(HAND, size, { vb: '0 0 24 24', sw: 2.2, color });
const I = {
  inbox: 'M2.5 9h3l1 1.75h3l1-1.75h3M4.2 3.5h7.6l1.7 5.5v3.5h-11V9z',
  list: 'M6 4.5h7.5M6 8h7.5M6 11.5h7.5M2.75 4.5h.5M2.75 8h.5M2.75 11.5h.5',
  clock: 'M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 4.75V8l2.25 1.5',
  check: 'M3.5 8.5l3 3 6-7',
};

/** Helmspace's own task view, dimmed and cropped by the panel, with `agent` at work on one task. */
function stage(opts: { workspace: string; agent: { app: string; name: string }; status: 'attention' | 'running'; float: string }) {
  const { agent } = opts;
  const tile = (size: 'xs' | 's16' | 's20') => appTile(agent.app, agent.name, size);
  const research = (size: 'xs' | 's16') => appTile('grokbot', 'Research desk', size);
  const status = opts.status === 'attention' ? `<b class="att">${hand(12)}Needs attention</b>` : `<b class="run">${SQUARES}Running</b>`;
  const n = esc(agent.name);
  return `<div class="stage-scene" aria-hidden="true">
<div class="stage-win">
<div class="stage-side">
<div class="stage-ws">${BRAND_MARK}<span>${esc(opts.workspace)}</span></div>
<div class="stage-nav">${svg(I.inbox, 14)}<span>Inbox</span><em>2</em></div>
<div class="stage-nav">${hand(13, '#858993')}<span>Needs attention</span><em>1</em></div>
<div class="stage-nav on">${svg(I.list, 14)}<span>All tasks</span></div>
<div class="stage-nav">${svg(I.clock, 14)}<span>Scheduled</span></div>
<div class="stage-group">Projects</div>
<div class="stage-nav"><i class="stage-dot" style="background:#7DD3FC"></i><span>Newsletter</span></div>
<div class="stage-nav"><i class="stage-dot" style="background:#C4B5FD"></i><span>Launch</span></div>
</div>
<div class="stage-main">
<div class="stage-crumbs">Newsletter <span>/</span> <b>MKT-214</b></div>
<div class="stage-title">November newsletter</div>
<p class="stage-brief">Four sections: what shipped, two customer stories, and what is next. Keep it under 600 words.</p>
<div class="stage-crit"><span class="stage-box on">${svg(I.check, 10, { sw: 2.4, color: '#0B0C0E' })}</span>Two customer stories with quotes</div>
<div class="stage-crit"><span class="stage-box on">${svg(I.check, 10, { sw: 2.4, color: '#0B0C0E' })}</span>Under 600 words</div>
<div class="stage-crit"><span class="stage-box"></span>Subject line approved by Olivia</div>
<div class="stage-h">Activity</div>
<div class="stage-act"><span class="stage-av">O</span><span><b>Olivia</b> created this task and assigned ${n} and Research desk · 2h ago</span></div>
<div class="stage-act">${research('xs')}<span><b>Research desk</b> attached quotes.md · 58m ago</span></div>
<div class="stage-act top">${research('xs')}<div class="stage-card"><div class="stage-meta"><b>Research desk</b> · 55m ago</div>Pulled six quotes from the October customer calls. The two strongest are at the top.</div></div>
<div class="stage-act">${tile('xs')}<span><b>${n}</b> is drafting section 2 of 4 · 40m ago</span>${SQUARES}</div>
</div>
<div class="stage-props">
<div class="stage-prop"><span>Status</span>${status}</div>
<div class="stage-prop"><span>Assignees</span><b>${tile('s16')}${n}</b></div>
<div class="stage-prop"><span></span><b>${research('s16')}Research desk</b></div>
<div class="stage-prop"><span>Project</span><b>Newsletter</b></div>
<div class="stage-prop"><span>Due</span><b>Nov 28</b></div>
</div>
</div>
${opts.float}
</div>`;
}

/** Shown while signing in: a connected agent raising a hand. */
export const CONNECT_ASIDE = `<div class="stage"><div class="stage-copy"><h2 class="stage-headline">Connect an agent to Helmspace.</h2>
<p class="stage-lede">It joins your task list like a teammate: it picks up work, posts what it did, and raises a hand when it needs you.</p></div>
${stage({
  workspace: 'Acme Marketing',
  agent: { app: 'claude', name: 'Claude' },
  status: 'attention',
  float: `<div class="stage-float"><div class="stage-float-head">${appTile('claude', 'Claude', 's20')}<b>Claude</b><span class="stage-hand">${hand(13)}raised a hand</span><span class="stage-when">just now</span></div>
<p>The draft is ready. I could not tick &ldquo;Subject line approved by Olivia&rdquo;: that one is yours. Two options are at the top.</p><div class="stage-reply">Reply…</div></div>`,
})}</div>`;

/** Shown on the consent screen: this app already at work in this workspace. */
export function consentAside(appName: string, app: string, workspace: string) {
  const agent = { app: LOGOS[app] ? app : 'other', name: appName };
  const float = `<div class="stage-float"><div class="stage-float-head">${appTile(agent.app, appName, 's20')}<b>${esc(appName)}</b><span class="stage-run">${SQUARES}picked this up</span><span class="stage-when">just now</span></div>
<p>On it. I will post the draft here and raise a hand when it needs your call.</p><div class="stage-reply">Reply…</div></div>`;
  return `<div class="stage"><div class="stage-copy"><h2 class="stage-headline">${esc(appName)} will work in ${esc(workspace)}.</h2>
<p class="stage-lede">It sees tasks and comments, takes the tasks it is given, and raises a hand when it needs someone. You can disconnect it any time in Settings › Agents.</p></div>
${stage({ workspace, agent, status: 'running', float })}</div>`;
}
