#!/usr/bin/env node
/**
 * The Helmspace runner: one command, run in a folder on a machine where Claude Code is signed in. It starts Claude
 * Code there when its agent gets work in Helmspace, and picks the same session up again when there is news on a task.
 *
 *   - It only calls out. It links this folder to an agent once, in the browser (the page hands a one-time code back
 *     to this process on 127.0.0.1, or shows it to paste here), then holds a request open for work. Nothing can call
 *     into this machine.
 *   - Helmspace sends task references (which task, who, why), never commands. The session reads the task itself.
 *   - The session runs as you: your Claude Code sign-in, settings, skills and memory. What it may do is the access
 *     level the agent's person picks in Helmspace (lib.mjs HARNESSES maps it to Claude Code's permission modes). No
 *     level skips Claude Code's checks, and your settings still apply on top: what they deny stays denied.
 *   - The session reaches Helmspace through a proxy this process runs on 127.0.0.1: Claude Code is given a local
 *     address and a key that is only good on this machine while this runs, never the machine's sign-in. That is kept
 *     on this machine, in a file only the user who ran this can read (~/.helmspace/runner).
 *   - A step a session needs permission for (its access level doesn't cover it) is put to the agent's person on the
 *     task, through a hook the runner adds (ask.mjs), and the session waits for their allow or deny.
 *   - If the person turns it on, sessions also show in Claude Code itself: background sessions, with Remote Control.
 *   - Nothing a session prints is sent anywhere. People see what the agent writes to the task with its tools.
 *
 * No dependencies: Node 20 or newer, and the `claude` command.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  ACCESS_LABELS, accessArgs, sessionSettings, backgroundedId, byTask, choose, duration, HARNESSES, harnessLink, linkPage, oneLine, overLimit, parseArgs, pkce,
  question, readCallback, readPastedCode, resumeCommand, systemPrompt, taskPrompt, testPrompt, USAGE, why,
} from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
/** This runner's version: the hash its package was built under (build.json), or "dev" when run from the source. */
const BUILD = (() => {
  try {
    return String(JSON.parse(readFileSync(join(here, 'build.json'), 'utf8')).id);
  } catch {
    return 'dev';
  }
})();
/** How long Helmspace may hold a request for work open, and how long this side waits for it before giving up. */
const HOLD_SECONDS = 25;
const POLL_TIMEOUT = 45_000;
const MAX_BODY = 9 * 1024 * 1024;

class SignedOut extends Error {}
class Stop extends Error {}

const clock = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
const say = (line) => console.log(line);
const log = (line) => console.log(`${clock()} ${line}`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(`${e.message}\n\n${USAGE}`);
  process.exit(2);
}
if (opts.help || opts.version) {
  say(opts.help ? USAGE : BUILD);
  process.exit(0);
}

const origin = opts.server;
const folder = process.cwd();
const shownFolder = folder === homedir() ? '~' : folder.startsWith(`${homedir()}/`) ? `~${folder.slice(homedir().length)}` : folder;
const machine = oneLine(hostname().replace(/\.local$/, ''), 80) || 'this machine';

// ---------------------------------------------------------------- what is kept on this machine

const home = resolve(process.env.HELMSPACE_RUNNER_HOME || join(homedir(), '.helmspace', 'runner'));
mkdirSync(home, { recursive: true, mode: 0o700 });
/** One file per folder and workspace: the workspace's link and this folder, hashed. */
const keyFor = (workspaceLink) => createHash('sha256').update(`${workspaceLink}\n${folder}`).digest('hex').slice(0, 16);

/** Written whole and swapped in, readable only by you: it holds this machine's sign-in. */
function writePrivate(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

/** This folder's sign-ins on this Helmspace, one per workspace it was linked in. */
function linkedHere() {
  const out = [];
  for (const f of readdirSync(home)) {
    if (!/^[0-9a-f]{16}\.json$/.test(f)) continue;
    const s = readJson(join(home, f));
    if (s?.folder === folder && typeof s.link === 'string' && s.link.startsWith(`${origin}/mcp/`) && f === `${keyFor(s.link)}.json`) out.push(s);
  }
  return out;
}

/**
 * @type {null | { agentId: string, access: string, refresh: string, clientId: string, accessExpiresAt: number, agent: string, workspace: string,
 *   workspaceSlug: string, link: string, folder: string, signedOut?: boolean, through: number, queue: any[],
 *   sessions: Record<string, { sessionId: string, ref: string, at: number }>, starts: Record<string, number[]>, tested: boolean,
 *   accessLevel?: string | null, showInHarness?: boolean }}
 */
let state = null;
/** The workspace's MCP link: requests for work go to `${link}/runner/poll`, and the sessions' tool calls to `link`. */
let link = '';
let stateFile = '';
let lockFile = '';
let mcpFile = '';
let askFile = '';
function use(s) {
  state = s;
  link = s.link;
  const key = keyFor(link);
  stateFile = join(home, `${key}.json`);
  lockFile = join(home, `${key}.pid`);
  mcpFile = join(home, `${key}.mcp.json`);
  askFile = join(home, `${key}.ask.json`);
}
const save = () => writePrivate(stateFile, JSON.stringify(state, null, 2));

async function revokeSignIn(s) {
  await fetch(`${origin}/oauth/revoke`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: s.refresh, client_id: s.clientId }), signal: AbortSignal.timeout(10_000),
  }).catch(() => {});
}

if (opts.signOut) {
  const picked = choose(linkedHere(), { workspace: opts.workspace });
  if (picked.error) {
    console.error(picked.error);
    process.exit(2);
  }
  if (!picked.state) {
    say('This folder is not linked to Helmspace.');
    process.exit(0);
  }
  await revokeSignIn(picked.state);
  use(picked.state);
  for (const f of [stateFile, mcpFile, askFile]) rmSync(f, { force: true });
  say('Signed out. Turn it off in Helmspace too: Settings > Agents.');
  process.exit(0);
}

/** One runner per folder and workspace: two would start two sessions for the same work. */
function lock() {
  try {
    const pid = Number(readFileSync(lockFile, 'utf8'));
    if (pid && pid !== process.pid) {
      process.kill(pid, 0);
      console.error(`The runner is already running in this folder (process ${pid}). Stop that one first.`);
      process.exit(1);
    }
  } catch (e) {
    if (e.code === 'EPERM') {
      console.error('The runner is already running in this folder under another user.');
      process.exit(1);
    }
  }
  writeFileSync(lockFile, String(process.pid), { mode: 0o600 });
}

// ---------------------------------------------------------------- talking to Helmspace

async function postJson(url, body, { token, signal } = {}) {
  const res = await fetch(url, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'User-Agent': `helmspace-runner/${BUILD}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body), signal,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

const messageOf = (r) => r.json?.error?.message ?? r.json?.error_description ?? `Helmspace answered ${r.status}`;

const LINK_WAIT = 15 * 60_000;
const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Opens `url` in this machine's browser, without a shell. True if the browser was asked to. */
function openBrowser(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : ['xdg-open', [url]];
  return new Promise((done) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    } catch {
      done(false);
      return;
    }
    child.on('error', () => done(false));
    child.on('exit', (code) => done(code === 0));
    child.unref();
  });
}

/**
 * Links this folder to one of the person's agents, in the browser. The page is opened with a PKCE challenge, and
 * the one-time code it makes works only with this process's verifier. On this machine the page hands the code back
 * to 127.0.0.1; with the browser elsewhere (over SSH, say) it shows the code, to paste here. Either way the code
 * comes from the person's own signed-in page to this process, so a link someone else sends cannot sign their
 * machine in as your agent.
 */
async function linkFolder() {
  const { verifier, challenge } = pkce();
  const nonce = randomBytes(16).toString('base64url');
  let settle;
  const arrived = new Promise((done) => { settle = done; });
  const back = createServer((req, res) => {
    const got = req.method === 'GET' && req.headers.host === `127.0.0.1:${back.address().port}` ? readCallback(req.url ?? '/', nonce) : null;
    if (!got) {
      res.writeHead(404).end();
      return;
    }
    settle({ ...got, res });
  });
  await new Promise((ready, fail) => {
    back.once('error', fail);
    back.listen(0, '127.0.0.1', ready);
  });
  const here = linkPage(origin, { challenge, state: nonce, port: back.address().port });
  const elsewhere = linkPage(origin, { challenge, state: nonce });
  const remote = !!(process.env.SSH_CONNECTION || process.env.SSH_CLIENT || process.env.SSH_TTY);
  const display = process.platform === 'darwin' || process.platform === 'win32' || !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
  const opened = !remote && display && (await openBrowser(here));
  say(opened
    ? `Opened Helmspace in your browser: pick the agent that starts in ${shownFolder}.\nUsing a browser on another device? Open this there and paste the code it shows here:\n  ${elsewhere}`
    : `To pick the agent that starts in ${shownFolder}, open this in a browser and paste the code it shows here:\n  ${elsewhere}`);
  const typed = createInterface({ input: process.stdin });
  typed.on('line', (line) => {
    if (!line.trim()) return;
    const code = readPastedCode(line);
    if (code) settle({ code });
    else say('That is not the code from the page. It starts with hsp_.');
  });
  const timer = setTimeout(() => settle({ error: 'Linking took too long.' }), LINK_WAIT);
  const got = await arrived;
  clearTimeout(timer);
  typed.close();
  const answer = (status, text) => {
    if (!got.res) return;
    if (status === 303) got.res.writeHead(303, { Location: `${origin}/oauth/runner/done${text ? '?linked=0' : ''}` }).end();
    else got.res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><meta charset="utf-8"><title>Helmspace</title><p style="font:15px system-ui;margin:40px">${escapeHtml(text)} Go back to the terminal.</p>`);
  };
  try {
    if (got.error) {
      if (got.cancelled) answer(303, 'cancelled');
      else answer(200, got.error);
      throw new Stop(`${got.error} Run the command again to link this folder.`);
    }
    const r = await postJson(`${origin}/oauth/runner/pair`, { code: got.code, verifier, machine }, { signal: AbortSignal.timeout(30_000) });
    const mcpUrl = String(r.json?.mcp_url ?? '');
    if (r.status !== 200 || !r.json?.access_token || !/^\/mcp\/[a-z0-9-]+$/.test(mcpUrl.slice(origin.length)) || !mcpUrl.startsWith(origin)) {
      const why = messageOf(r);
      answer(200, `This folder was not linked: ${why.replace(/[.\s]+$/, '')}.`);
      throw new Stop(`This folder was not linked: ${why}`);
    }
    answer(303);
    const fresh = {
      agentId: String(r.json.agent?.id ?? ''),
      access: r.json.access_token, refresh: r.json.refresh_token, clientId: r.json.client_id, accessExpiresAt: Date.now() + (r.json.expires_in ?? 3600) * 1000,
      agent: oneLine(r.json.agent?.name, 80) || 'your agent', workspace: oneLine(r.json.workspace?.name, 80) || 'Helmspace',
      workspaceSlug: String(r.json.workspace?.slug ?? ''), link: mcpUrl, folder,
      through: 0, queue: [], sessions: {}, starts: {}, tested: false,
    };
    // Linked again to the same agent: carry on with its sessions and the work it had taken. Linked to another one:
    // the sign-in this folder had for the one before is ended, not left behind.
    const before = readJson(join(home, `${keyFor(mcpUrl)}.json`));
    if (before?.agentId === fresh.agentId) {
      Object.assign(fresh, { sessions: before.sessions ?? {}, starts: before.starts ?? {}, queue: before.queue ?? [], through: before.through ?? 0 });
    } else if (before?.refresh && !before.signedOut) await revokeSignIn(before);
    use(fresh);
    save();
    say(`Linked: ${fresh.agent} in ${fresh.workspace}.`);
  } finally {
    back.close();
  }
}

let refreshing = null;
/**
 * One refresh at a time: the refresh token changes with each use, and the new one is saved before anything else.
 * `stale` is the access token a call was refused with: if it has been replaced since, that newer one is the answer,
 * and refreshing again would only end it.
 */
function refresh(stale) {
  if (stale && state.access !== stale) return Promise.resolve(state.access);
  refreshing ??= (async () => {
    // A lost answer is safe to ask for again for half a minute: Helmspace gives the same one back. The tries stay
    // inside that time, because a used refresh token sent later than that ends the sign-in.
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(`${origin}/oauth/token`, {
          method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': `helmspace-runner/${BUILD}` },
          body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: state.refresh, client_id: state.clientId }), signal: AbortSignal.timeout(8_000),
        });
        const json = await res.json().catch(() => null);
        if (res.status === 200 && json?.access_token) {
          state.access = json.access_token;
          state.refresh = json.refresh_token ?? state.refresh;
          state.accessExpiresAt = Date.now() + (json.expires_in ?? 3600) * 1000;
          save();
          return state.access;
        }
        if (res.status === 400 || res.status === 401) throw new SignedOut();
        throw new Error(`Helmspace answered ${res.status}`);
      } catch (e) {
        if (e instanceof SignedOut || attempt >= 2) throw e;
        await sleep(1_000 * (attempt + 1));
      }
    }
  })().finally(() => { refreshing = null; });
  return refreshing;
}

const accessToken = () => (Date.now() < state.accessExpiresAt - 5 * 60_000 ? Promise.resolve(state.access) : refresh());

// ---------------------------------------------------------------- which sign-in

const again = 'Run the same command again to link this folder.';
{
  const picked = choose(linkedHere(), { workspace: opts.workspace, relink: opts.relink });
  if (picked.error) {
    console.error(picked.error);
    process.exit(2);
  }
  if (picked.state) use(picked.state);
  else {
    try {
      await linkFolder();
    } catch (e) {
      console.error(e instanceof Stop ? e.message : `${oneLine(e.message, 200)}\n${again}`);
      process.exit(1);
    }
  }
  lock();
}

// ---------------------------------------------------------------- the session's way to Helmspace

const proxy = { port: 0, secret: randomBytes(24).toString('base64url'), sawWork: false };

function sameSecret(header) {
  const a = Buffer.from(String(header ?? ''));
  const b = Buffer.from(`Bearer ${proxy.secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

const FORWARD = ['content-type', 'accept', 'mcp-protocol-version', 'mcp-session-id', 'mcp-method', 'mcp-name', 'last-event-id'];

/**
 * Claude Code is pointed here for its helmspace tools (/mcp), and its permission hook for questions (/ask). Each call
 * is passed on to Helmspace with this machine's sign-in, kept fresh; the session never holds it. Only this machine
 * can reach it, and only with the key the runner gave the sessions it started.
 */
const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== `127.0.0.1:${proxy.port}` || (req.url !== '/mcp' && req.url !== '/ask') || !sameSecret(req.headers.authorization)) {
      res.writeHead(401).end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST' }).end();
      return;
    }
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY) {
        res.writeHead(413).end();
        return;
      }
      parts.push(chunk);
    }
    const body = Buffer.concat(parts);
    if (req.url === '/ask') {
      await answerAsk(body, res);
      return;
    }
    const headers = { 'User-Agent': `helmspace-runner/${BUILD}` };
    for (const h of FORWARD) if (req.headers[h]) headers[h] = req.headers[h];
    const send = async (token) => fetch(link, { method: 'POST', redirect: 'error', headers: { ...headers, Authorization: `Bearer ${token}` }, body, signal: AbortSignal.timeout(120_000) });
    const token = await accessToken();
    let up = await send(token);
    if (up.status === 401) up = await send(await refresh(token));
    const answer = Buffer.from(await up.arrayBuffer());
    if (up.ok && !proxy.sawWork) noteWorkCheck(body, answer);
    const out = {};
    for (const h of ['content-type', 'mcp-session-id', 'mcp-protocol-version']) if (up.headers.get(h)) out[h] = up.headers.get(h);
    res.writeHead(up.status, out).end(answer);
  } catch (e) {
    if (!res.headersSent) res.writeHead(e instanceof SignedOut ? 401 : 502);
    res.end();
  }
});

/** The setup test passes when the session's get_my_work call came through here and Helmspace answered it. */
function noteWorkCheck(body, answer) {
  try {
    const call = JSON.parse(body.toString('utf8'));
    if (call?.method !== 'tools/call' || call.params?.name !== 'get_my_work') return;
    // Helmspace answers in JSON, or as an event stream carrying the same JSON on its data lines.
    const text = answer.toString('utf8');
    const payloads = /^\s*[{[]/.test(text) ? [text] : text.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5));
    for (const payload of payloads) {
      const got = JSON.parse(payload);
      if (got?.result && !got.result.isError) proxy.sawWork = true;
    }
  } catch {
    // Not a call this looks at.
  }
}

/** Calls Helmspace for the runner itself, with this machine's sign-in. */
async function toHelmspace(path, body) {
  const token = await accessToken();
  const r = await postJson(`${link}${path}`, body, { token, signal: AbortSignal.timeout(20_000) });
  return r.status === 401 ? postJson(`${link}${path}`, body, { token: await refresh(token), signal: AbortSignal.timeout(20_000) }) : r;
}

const waitOrAbort = (ms, signal) => new Promise((done) => {
  const t = setTimeout(done, ms);
  signal.addEventListener('abort', () => { clearTimeout(t); done(); }, { once: true });
});

/** The sessions running now, by task: until when each may run, and the questions it is waiting on. */
const live = new Map();
const ANSWERED = { allow: 'allowed', deny: 'denied', expired: 'not answered' };

/**
 * A session needs permission for a step: the question goes on its task for the agent's person, and this waits for
 * their answer ({ answer, message? }). It stops waiting when the session's time is up, it ends, or this runner stops:
 * then nobody can answer it any more, and the step is denied. Null when Helmspace could not be asked: Claude Code then
 * asks its own way.
 */
async function relay(session, tool, input, gone, sessionId) {
  const q = question(tool, input, { folder, home: homedir() });
  const shown = oneLine(q.detail, 200);
  if (!q.fits) {
    log(`${session.ref} needs permission to ${q.kind} ${shown}: too long to ask on the task, so it is denied.`);
    return { answer: 'deny', message: 'This is too long to ask about on the task. Do it in smaller steps the person can read, or say on the task what you need.' };
  }
  // The task says the session started before it shows what the session asks.
  session.started?.(sessionId);
  const own = typeof sessionId === 'string' && /^[\w-]{6,64}$/.test(sessionId) ? { session: { sessionId, resume: resumeCommand(sessionId, folder, homedir()) } } : {};
  const asked = await toHelmspace('/runner/questions', { taskId: session.taskId, kind: q.kind, detail: q.detail, ...own })
    .catch((e) => ({ status: 0, json: { error: { message: e.message } } }));
  if (asked.status !== 200 || typeof asked.json?.id !== 'string') {
    log(`${session.ref} needs permission to ${q.kind} ${shown}, but Helmspace could not be asked: ${oneLine(messageOf(asked), 120)}`);
    return null;
  }
  log(`${session.ref} asks: can I ${q.kind} ${shown}? · answer on the task`);
  for (;;) {
    const expire = gone.aborted || stopping || Date.now() >= session.limitAt;
    let answer = null;
    try {
      const r = await toHelmspace(`/runner/questions/${encodeURIComponent(asked.json.id)}`, expire ? { expire: true } : {});
      // Gone (this folder was linked again, or the machine removed): nobody can answer it here any more.
      answer = r.status === 404 || r.status === 409 ? 'expired' : Object.hasOwn(ANSWERED, r.json?.answer ?? '') ? r.json.answer : null;
    } catch (e) {
      if (e instanceof SignedOut) answer = 'expired';
    }
    if (answer || expire) {
      log(`${session.ref} ${ANSWERED[answer ?? 'expired']}: ${q.kind} ${shown}`);
      return { answer: answer ?? 'expired' };
    }
    await waitOrAbort(3_000, gone);
  }
}

/** The hook's request (ask.mjs): answered with the person's allow or deny, or 502 to let Claude Code ask its own way. */
async function answerAsk(body, res) {
  let got = null;
  try {
    got = JSON.parse(body.toString('utf8'));
  } catch {
    // Not a question.
  }
  const session = typeof got?.taskId === 'string' ? live.get(got.taskId) : null;
  if (!session || typeof got.tool !== 'string') {
    res.writeHead(404).end();
    return;
  }
  // The hook goes away when its session ends or Claude Code stops waiting for it: so does the question.
  const gone = new AbortController();
  res.on('close', () => { if (!res.writableFinished) gone.abort(); });
  session.asks.add(gone);
  try {
    const result = await relay(session, got.tool, got.input, gone.signal, typeof got.sessionId === 'string' ? got.sessionId : null);
    if (res.destroyed) return;
    if (!result) {
      res.writeHead(502).end();
      return;
    }
    const { answer, message } = result;
    const reply = answer === 'allow' ? { behavior: 'allow' }
      : { behavior: 'deny', message: message ?? `${answer === 'deny' ? 'Denied on the task' : 'Nobody answered on the task in time'}. Go on without it, or say on the task what you needed.` };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply));
  } finally {
    session.asks.delete(gone);
  }
}

await new Promise((ready, fail) => {
  server.once('error', fail);
  server.listen(0, '127.0.0.1', ready);
});
proxy.port = server.address().port;
writePrivate(mcpFile, JSON.stringify({ mcpServers: { helmspace: { type: 'http', url: `http://127.0.0.1:${proxy.port}/mcp`, headers: { Authorization: `Bearer ${proxy.secret}` } } } }));
writePrivate(askFile, JSON.stringify({ url: `http://127.0.0.1:${proxy.port}/ask`, key: proxy.secret }));

// ---------------------------------------------------------------- starting Claude Code

const children = new Set();
let stopping = false;

/**
 * Claude Code's options for one session. A task's session gets the hook that puts its permission questions on the
 * task. In the background (shown in Claude Code itself) Claude Code picks the session's id; here, the runner does.
 */
function claudeArgs({ sessionId, resume, name, level, taskId, limitMs, background }) {
  const args = background ? [...HARNESSES.claude.show] : ['-p', '--output-format', 'json'];
  args.push('--mcp-config', mcpFile, '--allowedTools', 'mcp__helmspace', '--append-system-prompt', systemPrompt({ agent: state.agent, workspace: state.workspace, machine }));
  const settings = sessionSettings({
    ask: taskId ? { node: process.execPath, script: join(here, 'ask.mjs'), file: askFile, taskId, seconds: limitMs / 1000 + 60 } : null,
    show: background ? HARNESSES.claude.showSettings : null,
  });
  if (settings) args.push('--settings', settings);
  if (resume) args.push('--resume', sessionId);
  else args.push(...(background ? [] : ['--session-id', sessionId]), '--name', name);
  args.push(...accessArgs(HARNESSES.claude, level));
  if (opts.model) args.push('--model', opts.model);
  // The person's own options for Claude Code, after `--` on the command line.
  args.push(...opts.harnessArgs);
  return args;
}

/**
 * A runner started from inside a Claude Code session must not tell the ones it starts that they are nested in it.
 * Everything else is passed on as it is: how Claude Code signs in on this machine is the machine's own setup.
 */
function claudeEnv() {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return env;
}

/**
 * One Claude Code run in this folder, to the end. The prompt goes in on standard input and nothing is run through a
 * shell, so no text from Helmspace is ever read as a command or an option.
 */
function runClaude({ prompt, sessionId, resume, name, level, taskId = null, limitMs = opts.maxMinutes * 60_000 }) {
  const args = claudeArgs({ sessionId, resume, name, level, taskId, limitMs, background: false });
  const env = claudeEnv();
  return new Promise((done) => {
    let child;
    try {
      child = spawn(opts.claude, args, { cwd: folder, env, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    } catch (e) {
      done({ ok: false, missing: e.code === 'ENOENT', detail: e.message });
      return;
    }
    children.add(child);
    let out = '';
    let err = '';
    // A session that hangs must not hold its place forever: it is stopped, and told so in the log.
    let timedOut = false;
    let force;
    const limit = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      force = setTimeout(() => child.kill('SIGKILL'), 10_000);
    }, limitMs);
    child.stdout.on('data', (d) => { if (out.length < 4_000_000) out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-4_000); });
    child.on('error', (e) => {
      clearTimeout(limit);
      clearTimeout(force);
      children.delete(child);
      done({ ok: false, missing: e.code === 'ENOENT', detail: e.code === 'ENOENT' ? `Claude Code was not found (looked for "${opts.claude}").` : e.message });
    });
    // The session is over when Claude Code exits. Something it left running (a dev server, a watcher) can keep its
    // output open for good, so that is given a moment and no longer.
    let finished = false;
    let grace;
    child.on('exit', (code) => { grace = setTimeout(() => finish(code), 2_000); });
    child.on('close', (code) => finish(code));
    const finish = (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(grace);
      clearTimeout(limit);
      clearTimeout(force);
      children.delete(child);
      child.stdout.destroy();
      child.stderr.destroy();
      if (timedOut) {
        done({ ok: false, timedOut: true, detail: `It ran for more than ${duration(limitMs)} and was stopped`, sessionId: null });
        return;
      }
      let result = null;
      for (const line of out.trim().split('\n').reverse()) {
        try {
          const j = JSON.parse(line);
          if (j && j.type === 'result') { result = j; break; }
        } catch {
          // Not the result line.
        }
      }
      const ok = code === 0 && !!result && !result.is_error;
      const detail = ok ? '' : oneLine(result?.is_error ? result.result : err.trim().split('\n').at(-1) || out.trim().split('\n').at(-1) || `Claude Code exited with ${code}`, 280);
      done({ ok, detail, sessionId: result?.session_id ?? null });
    };
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
  });
}

/** A short Claude Code command (claude agents, logs, stop): its output, whatever it says. Never through a shell. */
function claudeCommand(args, { input = '', timeoutMs = 30_000 } = {}) {
  return new Promise((done) => {
    let child;
    try {
      child = spawn(opts.claude, args, { cwd: folder, env: claudeEnv(), stdio: ['pipe', 'pipe', 'pipe'], shell: false });
    } catch (e) {
      done({ code: null, out: '', missing: e.code === 'ENOENT' });
      return;
    }
    let out = '';
    const keep = (d) => { if (out.length < 1_000_000) out += d; };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); done({ code: null, out, missing: e.code === 'ENOENT' }); });
    child.on('close', (code) => { clearTimeout(timer); done({ code, out }); });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** Background sessions running now, by the id `claude --bg` gave: stopped with the runner. */
const background = new Set();

async function backgroundEntry(id) {
  const r = await claudeCommand(['agents', '--json', '--all'], { timeoutMs: 20_000 });
  try {
    const list = JSON.parse(r.out.slice(r.out.indexOf('[')));
    return Array.isArray(list) ? { found: list.find((a) => a?.id === id) ?? null } : null;
  } catch {
    return null;
  }
}

/**
 * The same run, as a background session that shows in Claude Code itself, with Remote Control: the person can watch
 * it there, and answer it there too. It is followed with `claude agents` until its turn is over, then stopped; its
 * conversation stays, to pick up again. { fallback } when it can't run that way here: the runner then runs it as
 * usual, and Settings says why.
 */
async function runBackground({ prompt, sessionId, resume, name, level, taskId, onSession, limitMs = opts.maxMinutes * 60_000 }) {
  const started = Date.now();
  const r = await claudeCommand(claudeArgs({ sessionId, resume, name, level, taskId, limitMs, background: true }), { input: prompt, timeoutMs: 60_000 });
  if (r.missing) return { ok: false, missing: true, detail: `Claude Code was not found (looked for "${opts.claude}").` };
  const id = backgroundedId(r.out);
  const lastLine = oneLine(r.out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim().split('\n').at(-1), 200);
  if (!id) {
    if (/not trusted/i.test(r.out)) return { fallback: `${shownFolder} on ${machine} isn't trusted yet` };
    if (resume && /no conversation found|session.*not found|could not find/i.test(r.out)) return { ok: false, detail: lastLine };
    return { fallback: `it didn't start in the background (${lastLine || `Claude Code exited with ${r.code}`})` };
  }
  background.add(id);
  let session = null;
  let url = null;
  let seen = false;
  let idle = 0;
  // Said as soon as its id is known, and again once its link is: the task shows it started before anything it asks.
  let told = null;
  const tellOnce = () => {
    if (!session || told === (url ?? '')) return;
    if (told !== null && !url) return;
    told = url ?? '';
    onSession(session, url);
  };
  const liveTask = live.get(taskId);
  if (liveTask) {
    liveTask.started = (hookSession) => {
      if (!session && /^[\w-]{6,64}$/.test(hookSession ?? '')) session = hookSession;
      tellOnce();
    };
  }
  try {
    for (;;) {
      if (stopping) return { ok: false, detail: 'The runner stopped', sessionId: session };
      const list = await backgroundEntry(id);
      const me = list?.found;
      if (me) {
        seen = true;
        if (typeof me.sessionId === 'string' && /^[\w-]{6,64}$/.test(me.sessionId)) session = me.sessionId;
      }
      // Its Remote Control link shows in its output within moments of starting.
      if (!url && Date.now() - started < 60_000) url = harnessLink((await claudeCommand(['logs', id], { timeoutMs: 15_000 })).out);
      tellOnce();
      const waiting = (live.get(taskId)?.asks.size ?? 0) > 0;
      // Its turn is over once it is done, or idle twice in a row (it ended on a question for the person: their reply
      // on the task picks it up again).
      idle = me?.status === 'idle' ? idle + 1 : 0;
      const over = !me || me.state === 'done' || me.state === 'failed' || me.state === 'stopped' || idle >= 2;
      if (list && !waiting && (seen ? over : Date.now() - started > 60_000)) {
        tellOnce();
        return seen ? { ok: true, sessionId: session } : { ok: false, detail: 'The background session did not show in claude agents' };
      }
      if (Date.now() - started > limitMs) {
        tellOnce();
        return { ok: false, timedOut: true, detail: `It ran for more than ${duration(limitMs)} and was stopped`, sessionId: session };
      }
      await sleep(5_000);
    }
  } finally {
    await claudeCommand(['stop', id], { timeoutMs: 15_000 });
    background.delete(id);
  }
}

// ---------------------------------------------------------------- what the runner tells Helmspace

/** Sent with the next request for work: a session started, how the test went, why a session failed. */
let report = {};
let wake = null;
/** Two reports in one: the later fields win, and sessions add up. */
function merged(a, b) {
  const out = { ...a, ...b };
  if (a.sessions || b.sessions) out.sessions = [...(a.sessions ?? []), ...(b.sessions ?? [])].slice(-10);
  return out;
}
function tell(fields) {
  report = merged(report, fields);
  // Don't wait out a held request to say it.
  wake?.abort();
}

/** Whether sessions show in Claude Code itself: the command's say, else the switch in Helmspace. */
const showing = () => opts.showInHarness ?? !!state.showInHarness;
/** Why sessions can't show there right now, as last told to Helmspace. */
let harnessNote;
function noteHarness(reason) {
  const note = reason === null ? null : oneLine(reason, 200);
  if (note === harnessNote) return;
  harnessNote = note;
  tell({ harness: { byCommand: opts.showInHarness, note } });
}

// ---------------------------------------------------------------- working through what is waiting

const running = new Set();
/** Work starts once the setup test has passed, and Helmspace has said what the sessions may do. */
let ready = false;
let heard = false;
/** A session that could not run is tried again after a while. Its work stays saved here; a restart tries at once. */
const RETRY_AFTER = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000];
const retries = new Map();

function pump() {
  if (stopping || !ready || !heard) return;
  for (const items of byTask(state.queue)) {
    if (opts.maxSessions && running.size >= opts.maxSessions) return;
    const taskId = items[0].taskId;
    if (running.has(taskId) || (retries.get(taskId)?.at ?? 0) > Date.now()) continue;
    running.add(taskId);
    work(taskId, items).catch((e) => log(`${items[0].ref} failed: ${oneLine(e.message, 200)}`)).finally(() => {
      running.delete(taskId);
      pump();
    });
  }
}

async function work(taskId, items) {
  const ref = oneLine(items[0].ref, 30);
  const taken = new Set(items.map((i) => i.qid));
  const done = () => {
    state.queue = state.queue.filter((i) => !taken.has(i.qid));
    save();
  };
  const now = Date.now();
  const starts = (state.starts[taskId] ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (overLimit(starts, now)) {
    log(`${ref} has started ${starts.length} sessions in the last hour. Leaving it for now.`);
    done();
    return;
  }
  state.starts[taskId] = [...starts, now];
  const known = state.sessions[taskId];
  const title = oneLine(items[0].title, 60);
  log(`${ref} ${title ? `${title} · ` : ''}${items.map(why).join('; ')} · ${known ? 'picked up again' : 'started'}`);
  tell({ started: true });

  const name = `Helmspace ${ref}`;
  const level = state.accessLevel;
  const limitMs = opts.maxMinutes * 60_000;
  let sessionId = known?.sessionId ?? randomUUID();
  // Kept before it runs: a session cut short (stopped here, or over its time) is picked up again, not started over.
  // Whether Claude Code got as far as saving it is not known yet, so a failed pick-up starts the task fresh.
  if (!known) {
    state.sessions[taskId] = { sessionId, ref, at: now, unsure: true };
    save();
  }
  const session = { taskId, ref, limitAt: now + limitMs, asks: new Set() };
  live.set(taskId, session);
  let r;
  try {
    r = await runTask({ items, sessionId, resume: !!known, name, level, taskId, ref, limitMs });
    if (stopping) return;
    if (!r.ok && !r.timedOut && known && (known.unsure || /no conversation found|session.*not found|could not find/i.test(r.detail))) {
      // The session's transcript is gone from this machine: start the task fresh.
      sessionId = randomUUID();
      state.sessions[taskId] = { sessionId, ref, at: Date.now(), unsure: true };
      save();
      r = await runTask({ items, sessionId, resume: false, name, level, taskId, ref, limitMs });
      if (stopping) return;
    }
  } finally {
    live.delete(taskId);
    for (const ask of session.asks) ask.abort();
  }
  if (r.ok || r.sessionId) state.sessions[taskId] = { sessionId: r.sessionId ?? sessionId, ref, at: Date.now() };
  else if (!known && !r.timedOut) delete state.sessions[taskId];
  if (r.ok) {
    retries.delete(taskId);
    done();
    log(`${ref} session ended after ${duration(Date.now() - now)} · open it: claude --resume ${state.sessions[taskId].sessionId}`);
    tell({ error: null });
    return;
  }
  const tried = (retries.get(taskId)?.count ?? 0) + 1;
  const wait = r.timedOut ? 0 : RETRY_AFTER[tried - 1];
  if (wait) {
    // The work stays in the queue: nothing is lost while Claude Code cannot run here.
    retries.set(taskId, { count: tried, at: Date.now() + wait });
    save();
    setTimeout(pump, wait + 100);
    log(`${ref} could not run: ${r.detail} · trying again in ${duration(wait)}`);
  } else {
    retries.delete(taskId);
    done();
    log(`${ref} could not run: ${r.detail} · leaving it; news on the task starts it again`);
  }
  tell({ error: r.detail });
}

/**
 * Runs a task's session, shown in Claude Code itself when that is on, and says on the task that it started and how to
 * open it here: before anything the session asks, and before it ends.
 */
async function runTask({ items, sessionId, resume, name, level, taskId, ref, limitMs }) {
  const prompt = taskPrompt(items, { resumed: resume, workspace: state.workspace });
  // A session Helmspace has heard of before (picked up again, or its link found later) only updates how to open it.
  const onSession = (id, url) => {
    state.sessions[taskId] = { sessionId: id, ref, at: Date.now() };
    save();
    tell({ sessions: [{ taskId, sessionId: id, resume: resumeCommand(id, folder, homedir()), url }] });
  };
  if (showing()) {
    const r = await runBackground({ prompt, sessionId, resume, name, level, taskId, onSession, limitMs });
    if (!r.fallback) {
      if (!r.missing) noteHarness(null);
      return r;
    }
    noteHarness(r.fallback);
    log(`${ref} can't show in Claude Code itself: ${r.fallback}. Running it here instead.`);
  }
  // Said once it is clearly running (or ran), not for a start that failed at once.
  let reported = false;
  const sayStarted = () => {
    if (reported) return;
    reported = true;
    onSession(sessionId, null);
  };
  const timer = setTimeout(sayStarted, 10_000);
  const liveTask = live.get(taskId);
  if (liveTask) liveTask.started = sayStarted;
  const r = await runClaude({ prompt, sessionId, resume, name, level, taskId, limitMs });
  clearTimeout(timer);
  if (r.sessionId === sessionId) sayStarted();
  return r;
}

async function test() {
  say('Starting a test session to check that Claude Code can reach Helmspace…');
  tell({ test: 'started' });
  // The test only reads its work in Helmspace: it needs nothing more.
  const r = await runClaude({ prompt: testPrompt(state.agent), sessionId: randomUUID(), resume: false, name: 'Helmspace test', level: 'read', limitMs: Math.min(10, opts.maxMinutes) * 60_000 });
  if (stopping) return false;
  if (r.ok && proxy.sawWork) {
    state.tested = true;
    save();
    tell({ test: 'ok' });
    return true;
  }
  const [problem, hint] = r.missing ? [`Claude Code was not found (looked for "${opts.claude}")`, 'Install it, sign in, and run this again.']
    : !r.ok ? [`Claude Code could not run: ${r.detail}`, 'Run "claude" here yourself to see what it needs (signing in again, most often), then run this again.']
      : ['The session ran but did not reach Helmspace', 'Check that MCP servers are allowed in your Claude Code settings, then run this again.'];
  tell({ error: oneLine(problem, 280) });
  console.error(`${problem}.\n${hint}`);
  return false;
}

// ---------------------------------------------------------------- asking for work

/** What the request in flight is carrying, so a stop can wait for it to be said. */
let sendingNow = {};
const said = async (ms) => {
  for (const end = Date.now() + ms; Date.now() < end && (Object.keys(report).length || Object.keys(sendingNow).length);) await sleep(200);
};

async function ask() {
  const sending = report;
  sendingNow = sending;
  report = {};
  wake = new AbortController();
  const timeout = setTimeout(() => wake.abort(), POLL_TIMEOUT);
  try {
    const token = await accessToken();
    const r = await postJson(`${link}/runner/poll`, { ack: state.through, wait: HOLD_SECONDS, idle: !ready, version: BUILD, ...sending }, { token, signal: wake.signal });
    if (r.status === 200 && r.json) return r.json;
    if (r.status === 400) {
      // Refused as it is, it would only be refused again. The session lines are the likeliest part: the rest (a test's
      // result, an error) is said once more without them, then dropped too, so the runner carries on taking work.
      log(`Helmspace refused what this runner said: ${oneLine(messageOf(r), 160)}`);
      if (sending.sessions) {
        const { sessions, ...rest } = sending;
        report = merged(rest, report);
      }
      return null;
    }
    // Not delivered: say it again next time.
    report = merged(sending, report);
    if (r.status === 401) {
      await refresh(token);
      return null;
    }
    if (r.status === 409) throw new Stop(messageOf(r));
    throw new Error(messageOf(r));
  } catch (e) {
    if (!(e instanceof Stop) && !(e instanceof SignedOut)) report = merged(sending, report);
    if (e.name === 'AbortError' || e.name === 'TimeoutError') return null;
    throw e;
  } finally {
    sendingNow = {};
    clearTimeout(timeout);
  }
}

async function listen() {
  let unreachable = 0;
  while (!stopping) {
    let got;
    try {
      got = await ask();
      if (unreachable) log('Back in touch with Helmspace.');
      unreachable = 0;
    } catch (e) {
      if (e instanceof Stop || e instanceof SignedOut) throw e;
      if (stopping) return;
      if (unreachable++ === 0) log(`Cannot reach Helmspace (${oneLine(e.cause?.code ?? e.message, 80)}). Trying again; work waits there.`);
      await sleep(Math.min(30_000, 2_000 * 2 ** Math.min(unreachable, 4)));
      continue;
    }
    if (!got) continue;
    const items = Array.isArray(got.items) ? got.items : [];
    for (const item of items) {
      if (!item || typeof item.taskId !== 'string' || typeof item.ref !== 'string') continue;
      state.queue.push({ qid: randomUUID(), taskId: item.taskId, ref: item.ref, title: item.title ?? '', reason: item.reason, from: item.from ?? '' });
    }
    if (Number.isInteger(got.through) && got.through > state.through) state.through = got.through;
    const level = typeof got.accessLevel === 'string' && Object.hasOwn(ACCESS_LABELS, got.accessLevel) ? got.accessLevel : null;
    const show = got.showInHarness === true;
    if (!heard || level !== state.accessLevel || show !== !!state.showInHarness) {
      const label = ACCESS_LABELS[level] ?? ACCESS_LABELS.read;
      const before = heard && showing();
      if (!heard || level !== state.accessLevel) log(heard ? `Access here is now ${label}. A session already running keeps its own.` : `Access here: ${label}. Change it in Helmspace, Settings › Agents.`);
      state.accessLevel = level;
      state.showInHarness = show;
      if (!heard ? showing() : showing() !== before) log(showing() ? 'Sessions also show in Claude Code itself (background sessions, with Remote Control).' : 'Sessions no longer show in Claude Code itself.');
      if (!showing()) noteHarness(null);
      heard = true;
      save();
    }
    // Saved before the next request says it was taken.
    if (items.length) save();
    pump();
  }
}

// ---------------------------------------------------------------- start and stop

function stop(message, code = 0) {
  if (stopping) return;
  stopping = true;
  wake?.abort();
  // Questions waiting on the task are said to have run out, as far as there is time to.
  let asking = 0;
  for (const t of live.values()) for (const a of t.asks) asking += (a.abort(), 1);
  for (const child of children) child.kill('SIGTERM');
  for (const id of background) {
    try {
      spawn(opts.claude, ['stop', id], { stdio: 'ignore', detached: true, env: claudeEnv() }).on('error', () => {}).unref();
    } catch {
      // Gone already.
    }
  }
  server.close();
  rmSync(lockFile, { force: true });
  rmSync(mcpFile, { force: true });
  rmSync(askFile, { force: true });
  if (message) (code ? console.error : say)(message);
  // Give the sessions a moment to end; what they were working on is picked up again next time.
  setTimeout(() => process.exit(code), children.size || background.size || asking ? 1_500 : 0);
}
process.on('SIGINT', () => stop('\nStopped. Work that arrives waits in Helmspace until you run this again.'));
process.on('SIGTERM', () => stop(''));
process.on('SIGHUP', () => stop(''));

/** A sign-in that ended is kept, marked, for its sessions: the next run links the folder again and carries on with them. */
function signedOut(message) {
  state.signedOut = true;
  save();
  stop(`${message} ${again}`, 1);
}

/**
 * A newer runner is picked up when the command runs again, never while this one runs: Helmspace cannot change what
 * runs on this machine. This only says one is waiting.
 */
async function watchForUpdate() {
  if (BUILD === 'dev') return;
  for (;;) {
    await sleep(30 * 60_000);
    if (stopping) return;
    try {
      const res = await fetch(`${origin}/runner.json`, { redirect: 'error', signal: AbortSignal.timeout(10_000) });
      const id = res.ok ? (await res.json()).id : null;
      if (typeof id === 'string' && /^[0-9a-f]{10,64}$/.test(id) && id !== BUILD) {
        log('A newer runner is out. Stop this one (Ctrl-C) and run the same command again to use it.');
        return;
      }
    } catch {
      // Asked again later.
    }
  }
}

try {
  say(`Helmspace runner · ${state.agent} on ${machine} · ${shownFolder}`);
  // Helmspace hears whether the command decides where sessions show, and that nothing stands in the way yet; and that
  // no session from before waits on a question any more.
  noteHarness(null);
  tell({ fresh: true });
  const listening = listen();
  // Looked at below; a sign-in that ended during the test is the reason to give, not the test.
  let ended = null;
  listening.catch((e) => { ended = e; });
  if (!state.tested) {
    const passed = await test();
    if (ended) throw ended;
    if (!passed && !stopping) {
      // Helmspace is told why before this stops, so Settings shows it.
      await said(8_000);
      stop('', 1);
    }
  }
  if (!stopping) {
    ready = true;
    // The request held open so far took no work: ask again, for work this time.
    wake?.abort();
    say(`Ready. ${state.agent} starts here when it gets work. Keep this running; Ctrl-C stops it.`);
    pump();
    void watchForUpdate();
  }
  await listening;
} catch (e) {
  if (e instanceof SignedOut) signedOut('This machine\'s sign-in has ended (it was turned off in Helmspace, or its person left).');
  // Another machine took over the agent, or it was turned off: this folder's sign-in ended with it.
  else if (e instanceof Stop) signedOut(e.message);
  else stop(e.message, 1);
}
