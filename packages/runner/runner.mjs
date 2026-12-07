#!/usr/bin/env node
/**
 * The Helmspace runner: one command, run in a folder on a machine where Claude Code is signed in. It starts Claude
 * Code there when its agent gets work in Helmspace, and picks the same session up again when there is news on a task.
 *
 *   - It only calls out. It signs in to Helmspace with the one-time code from Settings, then holds a request open for
 *     work. Nothing can call into this machine.
 *   - Helmspace sends task references (which task, who, why), never commands. The session reads the task itself.
 *   - The session runs as you: your Claude Code sign-in, settings, permissions, skills and memory. What it may do on
 *     this machine is decided here (your settings, --permission-mode), and nothing in Helmspace can change it.
 *   - The session reaches Helmspace through a proxy this process runs on 127.0.0.1: Claude Code is given a local
 *     address and a key that is only good on this machine while this runs, never the machine's sign-in. That is kept
 *     in a file only you can read (~/.helmspace/runner), like other sign-ins on this machine.
 *   - Nothing a session prints is sent anywhere. People see what the agent writes to the task with its tools.
 *
 * No dependencies: Node 20 or newer, and the `claude` command.
 */
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { byTask, duration, oneLine, overLimit, parseArgs, systemPrompt, taskPrompt, testPrompt, USAGE, why } from './lib.mjs';

const VERSION = '0.1.0';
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
if (opts.help) {
  say(USAGE);
  process.exit(0);
}

const link = opts.link;
const origin = new URL(link).origin;
const folder = process.cwd();
const shownFolder = folder === homedir() ? '~' : folder.startsWith(`${homedir()}/`) ? `~${folder.slice(homedir().length)}` : folder;
const machine = oneLine(hostname().replace(/\.local$/, ''), 80) || 'this machine';

// ---------------------------------------------------------------- what is kept on this machine

const home = resolve(process.env.HELMSPACE_RUNNER_HOME || join(homedir(), '.helmspace', 'runner'));
const key = createHash('sha256').update(`${link}\n${folder}`).digest('hex').slice(0, 16);
const stateFile = join(home, `${key}.json`);
const lockFile = join(home, `${key}.pid`);
const mcpFile = join(home, `${key}.mcp.json`);
mkdirSync(home, { recursive: true, mode: 0o700 });

/** Written whole and swapped in, readable only by you: it holds this machine's sign-in. */
function writePrivate(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

/** @type {null | { agentId: string, access: string, refresh: string, clientId: string, accessExpiresAt: number, agent: string, workspace: string, through: number, queue: any[], sessions: Record<string, { sessionId: string, ref: string, at: number }>, starts: Record<string, number[]>, tested: boolean }} */
let state = null;
try {
  state = JSON.parse(readFileSync(stateFile, 'utf8'));
} catch {
  state = null;
}
const save = () => writePrivate(stateFile, JSON.stringify(state, null, 2));

if (opts.signOut) {
  if (state) {
    await fetch(`${origin}/oauth/revoke`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: state.refresh, client_id: state.clientId }), signal: AbortSignal.timeout(15_000),
    }).catch(() => {});
  }
  for (const f of [stateFile, mcpFile]) rmSync(f, { force: true });
  say(state ? 'Signed out. Turn it off in Helmspace too: Settings > Agents.' : 'This folder was not signed in.');
  process.exit(0);
}

// One runner per folder and link: two would start two sessions for the same work.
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

// ---------------------------------------------------------------- talking to Helmspace

async function postJson(url, body, { token, signal } = {}) {
  const res = await fetch(url, {
    method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'User-Agent': `helmspace-runner/${VERSION}`, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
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

async function pair(code) {
  const r = await postJson(`${link}/runner/pair`, { code, machine, folder: shownFolder }, { signal: AbortSignal.timeout(30_000) });
  if (r.status !== 200 || !r.json?.access_token) throw new Error(messageOf(r));
  state = {
    agentId: String(r.json.agent?.id ?? ''),
    access: r.json.access_token, refresh: r.json.refresh_token, clientId: r.json.client_id, accessExpiresAt: Date.now() + (r.json.expires_in ?? 3600) * 1000,
    agent: oneLine(r.json.agent?.name, 80) || 'your agent', workspace: oneLine(r.json.workspace?.name, 80) || 'Helmspace',
    through: 0, queue: [], sessions: {}, starts: {}, tested: false,
  };
  save();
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
          method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': `helmspace-runner/${VERSION}` },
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

// ---------------------------------------------------------------- the session's way to Helmspace

const proxy = { port: 0, secret: randomBytes(24).toString('base64url'), sawWork: false };

function sameSecret(header) {
  const a = Buffer.from(String(header ?? ''));
  const b = Buffer.from(`Bearer ${proxy.secret}`);
  return a.length === b.length && timingSafeEqual(a, b);
}

const FORWARD = ['content-type', 'accept', 'mcp-protocol-version', 'mcp-session-id', 'mcp-method', 'mcp-name', 'last-event-id'];

/**
 * Claude Code is pointed here for its helmspace tools. Each call is passed on to Helmspace with this machine's
 * sign-in, kept fresh; the session never holds it. Only this machine can reach it, and only with the key the
 * runner gave the sessions it started.
 */
const server = createServer(async (req, res) => {
  try {
    if (req.headers.host !== `127.0.0.1:${proxy.port}` || req.url !== '/mcp' || !sameSecret(req.headers.authorization)) {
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
    const headers = { 'User-Agent': `helmspace-runner/${VERSION}` };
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

await new Promise((ready, fail) => {
  server.once('error', fail);
  server.listen(0, '127.0.0.1', ready);
});
proxy.port = server.address().port;
writePrivate(mcpFile, JSON.stringify({ mcpServers: { helmspace: { type: 'http', url: `http://127.0.0.1:${proxy.port}/mcp`, headers: { Authorization: `Bearer ${proxy.secret}` } } } }));

// ---------------------------------------------------------------- starting Claude Code

const children = new Set();
let stopping = false;

/**
 * One Claude Code run in this folder, to the end. The prompt goes in on standard input and nothing is run through a
 * shell, so no text from Helmspace is ever read as a command or an option.
 */
function runClaude({ prompt, sessionId, resume, name, limitMs = opts.maxMinutes * 60_000 }) {
  const args = ['-p', '--output-format', 'json', '--mcp-config', mcpFile, '--allowedTools', 'mcp__helmspace',
    '--append-system-prompt', systemPrompt({ agent: state.agent, workspace: state.workspace, machine })];
  if (resume) args.push('--resume', sessionId);
  else args.push('--session-id', sessionId, '--name', name);
  if (opts.permissionMode) args.push('--permission-mode', opts.permissionMode);
  if (opts.model) args.push('--model', opts.model);
  // A runner started from inside a Claude Code session must not tell the ones it starts that they are nested in it.
  // Everything else is passed on as it is: how Claude Code signs in on this machine is the machine's own setup.
  const env = { ...process.env };
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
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

// ---------------------------------------------------------------- what the runner tells Helmspace

/** Sent with the next request for work: a session started, how the test went, why a session failed. */
let report = {};
let wake = null;
function tell(fields) {
  report = { ...report, ...fields };
  // Don't wait out a held request to say it.
  wake?.abort();
}

// ---------------------------------------------------------------- working through what is waiting

const running = new Set();
/** Work starts once the setup test has passed. */
let ready = false;
/** A session that could not run is tried again after a while. Its work stays saved here; a restart tries at once. */
const RETRY_AFTER = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000];
const retries = new Map();

function pump() {
  if (stopping || !ready) return;
  for (const items of byTask(state.queue)) {
    if (running.size >= opts.maxSessions) return;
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
  let sessionId = known?.sessionId ?? randomUUID();
  // Kept before it runs: a session cut short (stopped here, or over its time) is picked up again, not started over.
  // Whether Claude Code got as far as saving it is not known yet, so a failed pick-up starts the task fresh.
  if (!known) {
    state.sessions[taskId] = { sessionId, ref, at: now, unsure: true };
    save();
  }
  let r = await runClaude({ prompt: taskPrompt(items, { resumed: !!known, workspace: state.workspace }), sessionId, resume: !!known, name });
  if (stopping) return;
  if (!r.ok && !r.timedOut && known && (known.unsure || /no conversation found|session.*not found|could not find/i.test(r.detail))) {
    // The session's transcript is gone from this machine: start the task fresh.
    sessionId = randomUUID();
    state.sessions[taskId] = { sessionId, ref, at: Date.now(), unsure: true };
    save();
    r = await runClaude({ prompt: taskPrompt(items, { resumed: false, workspace: state.workspace }), sessionId, resume: false, name });
    if (stopping) return;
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

async function test() {
  say('Starting a test session to check that Claude Code can reach Helmspace…');
  tell({ test: 'started' });
  const r = await runClaude({ prompt: testPrompt(state.agent), sessionId: randomUUID(), resume: false, name: 'Helmspace test', limitMs: Math.min(10, opts.maxMinutes) * 60_000 });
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
    const r = await postJson(`${link}/runner/poll`, { ack: state.through, wait: HOLD_SECONDS, folder: shownFolder, idle: !ready, ...sending }, { token, signal: wake.signal });
    if (r.status === 200 && r.json) return r.json;
    // Not delivered: say it again next time.
    report = { ...sending, ...report };
    if (r.status === 401) {
      await refresh(token);
      return null;
    }
    if (r.status === 409) throw new Stop(messageOf(r));
    throw new Error(messageOf(r));
  } catch (e) {
    if (!(e instanceof Stop) && !(e instanceof SignedOut)) report = { ...sending, ...report };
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
  for (const child of children) child.kill('SIGTERM');
  server.close();
  rmSync(lockFile, { force: true });
  rmSync(mcpFile, { force: true });
  if (message) (code ? console.error : say)(message);
  // Give the sessions a moment to end; what they were working on is picked up again next time.
  setTimeout(() => process.exit(code), children.size ? 1_500 : 0);
}
process.on('SIGINT', () => stop('\nStopped. Work that arrives waits in Helmspace until you run this again.'));
process.on('SIGTERM', () => stop(''));
process.on('SIGHUP', () => stop(''));

const again = 'Copy the command again from Helmspace: Settings > Agents > Start it when it gets work > Your own machine.';

try {
  if (opts.code) {
    // A code that is still good signs this folder in (again, or for another agent). One that was used already is
    // the same command run a second time: carry on with the sign-in kept from before.
    const before = state;
    try {
      await pair(opts.code);
      if (before && before.agentId === state.agentId) {
        state.sessions = before.sessions ?? {};
        state.starts = before.starts ?? {};
        state.queue = before.queue ?? [];
        state.through = before.through ?? 0;
        save();
      } else if (before) {
        // This folder now starts another agent: the sign-in it had for the one before is ended, not left behind.
        await fetch(`${origin}/oauth/revoke`, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token: before.refresh, client_id: before.clientId }), signal: AbortSignal.timeout(10_000),
        }).catch(() => {});
      }
    } catch (e) {
      if (!before) throw e;
      state = before;
      // The same command run again is the ordinary case; anything else is said as it is.
      const usedUp = /setup code/.test(e.message);
      say(`${usedUp ? 'This setup code was used already.' : oneLine(e.message, 200)} Carrying on as ${state.agent}, with the sign-in this folder already has.`);
    }
  }
  if (!state) throw new Stop(`This folder is not signed in yet. ${again}`);
  say(`Helmspace runner · ${state.agent} on ${machine} · ${shownFolder}`);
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
  }
  await listening;
} catch (e) {
  if (e instanceof SignedOut) stop(`This machine's sign-in has ended (it was turned off in Helmspace, or its person left). ${again}`, 1);
  else if (e instanceof Stop) stop(e.message, 1);
  else stop(`${e.message}${/setup code/.test(e.message) ? '' : `\n${again}`}`, 1);
}
