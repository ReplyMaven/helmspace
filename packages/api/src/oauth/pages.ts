import { firstLetter, markColor } from '@helmspace/core/marks';
import type { Context } from 'hono';
import { escapeHtml as esc, oauth, runners } from '@helmspace/core';
import type { CoreEnv } from '../session';
import { appTile, brandMark, CONNECT_ASIDE, consentAside, runnerAside } from './aside';
import { STYLE } from './styles';

export const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

const CHECK_ICON = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const BOX_CHECK = '<svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7" stroke="#0B0C0E" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CHEVRON = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const ALERT = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 14A6 6 0 1 0 8 2a6 6 0 0 0 0 12zM8 5v3.5M8 10.75v.01" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

/**
 * An email address as text. Cloudflare's email obfuscation (on by default for proxied sites, tunnels included)
 * rewrites addresses in HTML and needs a script our CSP blocks, which leaves "[email protected]". email_off opts out.
 */
const showEmail = (email: string) => `<!--email_off-->${esc(email)}<!--/email_off-->`;

export function hidden(params: Record<string, string | undefined>) {
  return Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v!)}">`).join('');
}

export function authorizePath(params: Record<string, string | undefined>, extra: Record<string, string> = {}) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...params, ...extra })) if (v !== undefined) u.set(k, v);
  return `/oauth/authorize?${u}`;
}

/** A workspace's logo, or its first letter on its colour, as in the app. */
function workspaceMark(w: { slug: string; name: string; logoUrl: string | null }): string {
  return w.logoUrl
    ? `<img class="ws-mark" src="${esc(w.logoUrl)}" alt="">`
    : `<span class="ws-mark" aria-hidden="true" style="background:${markColor(w.slug)}">${esc(firstLetter(w.name))}</span>`;
}

function page(c: Context, title: string, body: string, status = 200, aside = CONNECT_ASIDE) {
  const host = new URL(c.req.url).host;
  // Workspace logos come from the files address, which a deployment can set apart from this one.
  const files = (c as Context<CoreEnv>).var.core?.ports.config.filesUrl;
  const filesOrigin = files ? new URL(files).origin : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="same-origin"><title>${esc(title)} · Helmspace</title><style>${STYLE}</style></head>
<body><div class="split"><main class="side-form"><div class="brand">${brandMark('hm')}Helmspace</div><div class="body"><div>${body}</div></div><div class="host">${esc(host)}</div></main>
<aside class="auth-aside" aria-label="About this connection">${aside}</aside></div></body></html>`;
  return c.html(html, status as 200, {
    ...NO_STORE,
    'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'${filesOrigin ? ` ${filesOrigin}` : ''}; frame-ancestors 'none'; base-uri 'none'`,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    // Not no-referrer: with it, browsers send "Origin: null" on this page's own form posts and the same-origin check rejects them.
    // same-origin still keeps the URL (client_id, state) from leaking to the app's site.
    'Referrer-Policy': 'same-origin',
  });
}

/** `message` is plain text. Without a `footer`, links back to the app when `backUrl` is set, else to Helmspace. */
export function errorPage(c: Context, message: string, status = 400, opts: { appName?: string; backUrl?: string; footer?: string } = {}) {
  const footer = opts.footer
    ?? (opts.backUrl
      ? `<footer><a href="${esc(opts.backUrl)}">Back to the app (${esc(oauth.redirectHost(opts.backUrl))})</a></footer>`
      : '<footer><a class="small" href="/">Open Helmspace</a></footer>');
  const heading = opts.appName ? `Cannot connect ${esc(opts.appName)}` : 'Cannot connect';
  return page(c, 'Cannot connect', `<div class="notice"><span class="tile" aria-hidden="true">${ALERT}</span><div class="lead"><h1>${heading}</h1><p class="muted">${esc(message)}</p></div></div>${footer}`, status);
}


/** Signing in on the way to linking a machine says so, beside what the runner does, not what connecting an app does. */
const isRunner = (next: string) => next.startsWith('/oauth/runner?');
const asideFor = (c: Context, next: string) => (isRunner(next) ? runnerAside(new URL(c.req.url).host) : CONNECT_ASIDE);

export function signInPage(c: Context, next: string, opts: { email?: string; error?: string; status?: number } = {}) {
  return page(c, 'Sign in', `<h1>${isRunner(next) ? 'Sign in to link a machine' : 'Sign in to connect'}</h1><p class="muted">We will email you a code.</p>
${opts.error ? `<p class="error">${esc(opts.error)}</p>` : ''}
<form method="post" action="/oauth/signin/code">${hidden({ next })}
<label class="field" for="email">Email</label><input id="email" type="email" name="email" required autofocus autocomplete="email" value="${esc(opts.email ?? '')}">
<button class="primary" style="width:100%">Email me a code</button></form>`, opts.status, asideFor(c, next));
}

export function codePage(c: Context, next: string, email: string, error?: string) {
  return page(c, 'Enter code', `<h1>Check your email</h1><p class="muted">If ${showEmail(email)} can sign in, a 6-digit code is on its way.</p>
${error ? `<p class="error">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/signin/verify">${hidden({ next, email })}
<label class="field" for="code">Code</label><input id="code" inputmode="numeric" name="code" required autofocus autocomplete="one-time-code" pattern="[0-9 ]{6,7}" maxlength="7">
<button class="primary" style="width:100%">Continue</button></form>
<footer><form method="post" action="/oauth/signin/code">${hidden({ next, email })}<button class="link small">Send a new code</button></form></footer>`, 200, asideFor(c, next));
}

function signedInFooter(email: string, next: string, cancelUrl?: string) {
  return `<footer><span class="small">${showEmail(email)} · <form method="post" action="/oauth/signout" style="display:inline">${hidden({ next })}<button class="link small">Use another email</button></form></span>
${cancelUrl ? `<a class="small" href="${esc(cancelUrl)}">Cancel</a>` : ''}</footer>`;
}

/** Shows where the code will actually be sent: the redirect URI of this request, not whatever the app registered first. */
function clientLine(req: oauth.AuthRequest) {
  const to = `Returns to <strong>${esc(oauth.redirectHost(req.redirectUri))}</strong>`;
  if (req.client.kind === 'cimd') return `${to} · app ID hosted at <strong>${esc(req.client.host)}</strong>`;
  return `${to}. The app chose its own name.`;
}

const appLabel = (app: string) => oauth.APP_LABELS[app as oauth.AgentApp] ?? app;

export async function consentPage(c: Context<CoreEnv>, req: oauth.AuthRequest, session: string, user: { id: string; email: string }, params: Record<string, string | undefined>, picked: string | undefined) {
  const core = c.var.core;
  const next = authorizePath(params);
  const cancel = oauth.errorRedirect(core, req, 'access_denied', 'The person cancelled');
  const appName = req.client.name ?? req.client.host;
  const footer = signedInFooter(user.email, next, cancel);
  let ctx: oauth.ConsentContext;
  try {
    ctx = await oauth.consentContext(core, user.id, req, picked);
  } catch (e) {
    if (e instanceof oauth.OAuthError) return errorPage(c, e.description, 403, { appName, footer });
    throw e;
  }
  if (ctx.step === 'workspace') {
    return page(c, 'Pick a workspace', `<div class="lead" style="margin-bottom:16px"><h1>Connect ${esc(appName)}</h1><p class="muted">Pick the workspace it will work in.</p></div>
<div class="list">${ctx.workspaces.map((w) => `<a class="ws" href="${esc(authorizePath(params, { workspace: w.slug }))}">${workspaceMark(w)}<span>${esc(w.name)}</span>${CHEVRON}</a>`).join('')}</div>
${footer}`);
  }
  if (!ctx.canCreate && ctx.agents.length === 0) {
    return errorPage(c, `Only admins can connect agents in ${ctx.workspace.name}.`, 403, { appName, footer });
  }
  // Only pre-select an agent this person connected from this app. Someone else's agent is never the default.
  const preferred = ctx.agents.find((a) => a.approvedByMe && a.usedThisApp && a.status === 'active');
  const checked = preferred?.id ?? (ctx.canCreate ? 'new' : '');
  const suggested = oauth.APPS.includes(ctx.suggestedApp) ? ctx.suggestedApp : oauth.APPS[0];
  const appOptions = oauth.APPS.map((a) => `<label><input class="sr" type="radio" name="app" value="${a}"${a === suggested ? ' checked' : ''}><span class="app">${appTile(a, appLabel(a), 'sm')}${esc(appLabel(a))}</span></label>`).join('');
  const choices = [
    ...ctx.agents.map((a) => `<div class="choice"><label class="pick"><input class="sr" type="radio" name="assignee" value="${esc(a.id)}"${a.id === checked ? ' checked' : ''}><span class="radio" aria-hidden="true"></span>${appTile(a.app, a.name)}
<span class="text"><span>${esc(a.name)}</span><span class="small">${esc(appLabel(a.app))}${a.status !== 'active' ? ` · ${esc(a.status)}` : ''}${a.approvedByMe ? '' : ` · connected by ${esc(a.approvedByName)}`} · keeps its tasks and history</span></span></label></div>`),
    ...(ctx.canCreate ? [`<div class="choice"><label class="pick"><input class="sr" type="radio" name="assignee" value="new"${checked === 'new' ? ' checked' : ''}><span class="radio" aria-hidden="true"></span><span class="tile new" aria-hidden="true">+</span>
<span class="text"><span>A new assignee</span><span class="small">Shows up in ${esc(ctx.workspace.name)} under this name</span></span></label>
<div class="new-fields"><input type="text" name="name" maxlength="80" value="${esc(ctx.suggestedName)}" aria-label="Name of the new assignee">
<fieldset class="apps"><legend class="sr">App</legend>${appOptions}</fieldset></div></div>`] : []),
  ].join('');
  const csrf = await oauth.consentToken(core, session, req);
  const perm = (text: string) => `<li>${CHECK_ICON}<span>${text}</span></li>`;
  const asideApp = ctx.agents.find((a) => a.id === checked)?.app ?? suggested;
  return page(c, 'Connect', `<div class="lead" style="margin-bottom:20px"><h1>Connect ${esc(appName)} to ${esc(ctx.workspace.name)}</h1>
<p class="small">${clientLine(req)}</p></div>
<form method="post" action="/oauth/authorize">${hidden({ ...params, workspace: ctx.workspace.slug, csrf })}
<h2>Shows up as</h2><div class="choices" role="radiogroup" aria-label="Shows up as">${choices}</div>
<h2 style="margin-top:22px">It will be able to</h2>
<ul class="perms">
${perm(`See tasks, comments and files in ${esc(ctx.workspace.name)}`)}
${req.scopes.includes('tasks:write') ? perm('Create tasks and update the ones it created or is assigned to') : ''}
${req.scopes.includes('comments:write') ? perm('Comment and ask people for review') : ''}
${req.scopes.includes('files:write') ? perm('Attach files') : ''}
${ctx.schedulesRequested ? `<li><label class="check"><input class="sr" type="checkbox" name="schedules" checked><span class="box" aria-hidden="true">${BOX_CHECK}</span><span>Create and change scheduled tasks</span></label></li>` : ''}
</ul>
<div class="row" style="margin-top:24px"><button name="action" value="deny">Cancel</button><button class="primary" name="action" value="approve">Connect</button></div>
</form>${signedInFooter(user.email, next)}`, 200, consentAside(appName, asideApp, ctx.workspace.name));
}

// ---------------------------------------------------------------- linking a machine (the Helmspace runner)

export function runnerPath(params: Record<string, string | undefined>) {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) u.set(k, v);
  return `/oauth/runner?${u}`;
}


function runnerPage(c: Context, title: string, body: string, status = 200) {
  return page(c, title, body, status, runnerAside(new URL(c.req.url).host));
}

/** What each access level lets a machine's sessions do, as the link page says it. */
const ACCESS_COPY: Record<runners.AccessLevel, { label: string; text: string }> = {
  auto: { label: 'Auto', text: 'Edits files and runs commands on its own, and asks you on the task before anything risky.' },
  edit: { label: 'Edit files', text: 'Edits files in that folder, and asks you on the task before running commands.' },
  read: { label: 'Read only', text: 'Reads files and works in Helmspace, and asks you on the task before any change.' },
};

/** The runner asked which agent to start: the person's own agents it can start, in every workspace they are in. */
export function runnerLinkPage(c: Context, opts: {
  agents: { id: string; name: string; app: string; machine: string | null; workspace: { slug: string; name: string } }[];
  params: Record<string, string | undefined>; csrf: string; email: string;
}) {
  const next = runnerPath(opts.params);
  const several = new Set(opts.agents.map((a) => a.workspace.slug)).size > 1;
  const choices = opts.agents.map((a, i) => {
    const where = [...(several || opts.agents.length === 1 ? [a.workspace.name] : []), a.machine ? `moves here from ${a.machine}` : ''].filter(Boolean).join(' · ');
    return `<div class="choice"><label class="pick"><input class="sr" type="radio" name="agent" value="${esc(a.id)}"${i === 0 ? ' checked' : ''} required><span class="radio" aria-hidden="true"></span>${appTile(a.app, a.name)}
<span class="text"><span>${esc(a.name)}</span>${where ? `<span class="small">${esc(where)}</span>` : ''}</span></label></div>`;
  }).join('');
  const levels = runners.ACCESS_LEVELS.map((level) => `<div class="choice"><label class="pick"><input class="sr" type="radio" name="access" value="${level}"${level === runners.DEFAULT_ACCESS ? ' checked' : ''} required><span class="radio" aria-hidden="true"></span>
<span class="text"><span>${ACCESS_COPY[level].label}</span><span class="small">${ACCESS_COPY[level].text}</span></span></label></div>`).join('');
  const harnesses = [...new Set(opts.agents.map((a) => runners.RUNNER_HARNESSES[a.app]).filter(Boolean))];
  const harness = harnesses.length === 1 ? esc(harnesses[0]!) : null;
  const perm = (text: string) => `<li>${CHECK_ICON}<span>${text}</span></li>`;
  const workspace = several ? '' : ` in ${esc(opts.agents[0]!.workspace.name)}`;
  // Without a port the code is shown to paste, so whoever started this gets it: say so before it is made.
  const pasted = opts.params.port ? '' : '<p class="small" style="margin-top:6px">Continue only if you ran the command yourself. The code goes to the terminal that opened this page.</p>';
  return runnerPage(c, 'Link a machine', `<div class="lead" style="margin-bottom:20px"><h1>Link a machine</h1>
<p class="muted">Pick the agent that starts there${workspace}.</p>${pasted}</div>
<form method="post" action="/oauth/runner">${hidden({ ...opts.params, csrf: opts.csrf })}
<div class="choices" role="radiogroup" aria-label="Agent">${choices}</div>
<h2 style="margin-top:22px">What it may do there</h2>
<div class="choices" role="radiogroup" aria-label="What it may do there">${levels}</div>
<p class="small" style="margin-top:8px">You can change this in Settings › Agents.</p>
<h2 style="margin-top:22px">On that machine</h2>
<ul class="perms">
${perm(`It starts ${harness ?? 'the agent’s app'} as you when the agent gets work, in the folder you ran the command in`)}
${perm(harness ? `Your ${harness} settings still apply: what they deny stays denied` : 'That app’s own settings still apply: what they deny stays denied')}
${perm('Helmspace sends it which task has news, never commands')}
</ul>
<div class="row" style="margin-top:24px"><button name="action" value="deny">Cancel</button><button class="primary" name="action" value="approve">Link</button></div>
</form>${signedInFooter(opts.email, next)}`);
}

/** Signed in, but with no agent the runner can start. */
export function runnerNoAgentPage(c: Context, email: string, next: string) {
  return runnerPage(c, 'No agent to start', `<div class="lead"><h1>No agent to start</h1>
<p class="muted">The runner starts a Claude agent you connected. Connect Claude to Helmspace first (in Claude, add Helmspace as a connector), then run the command again.</p></div>
${signedInFooter(email, next)}`);
}

/** The browser is not on the runner's machine: the code to paste there. */
export function runnerCodePage(c: Context, code: string, agent: string) {
  return runnerPage(c, 'Paste the code', `<div class="lead" style="margin-bottom:18px"><h1>Paste this in the terminal</h1>
<p class="muted">It links the machine to ${esc(agent)}. It works once, in the next 15 minutes.</p></div>
<div class="code" aria-label="Code">${esc(code)}</div>
<p class="small" style="margin-top:14px">Paste it only where you ran the command. Anyone you give it to could start ${esc(agent)} on their machine.</p>`);
}

/** Where the runner sends the browser once the machine is linked, and where a cancel ends. */
export function runnerDonePage(c: Context, linked: boolean) {
  return runnerPage(c, linked ? 'Linked' : 'Not linked', `<div class="lead"><h1>${linked ? 'This machine is linked' : 'Not linked'}</h1>
<p class="muted">${linked ? 'Go back to the terminal: the runner is starting. You can close this tab.' : 'Nothing was linked. You can close this tab.'}</p></div>`);
}
