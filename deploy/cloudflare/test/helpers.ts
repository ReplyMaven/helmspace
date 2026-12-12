import { createExecutionContext, createScheduledController, SELF, waitOnExecutionContext, type D1Migration } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { expect } from 'vitest';
import worker, { sentMail, testing, type Env as WorkerEnv } from '../src';

declare global {
  namespace Cloudflare {
    /** Types `env` from cloudflare:workers: the Worker's bindings plus the test-only ones in vitest.config.ts. */
    interface Env extends WorkerEnv {
      TEST_MIGRATIONS: D1Migration[];
      APP_CSS: string;
    }
  }
}

export const BASE = 'https://helmspace.test';
export const COOKIE = '__Host-helmspace_session';

/** Waits for everything requests and crons have deferred (sends, mail, realtime nudges), including work it defers in turn. */
export async function settle() {
  while (testing.deferred.length) await Promise.allSettled(testing.deferred.splice(0));
}

/** Fixes the server's clock (milliseconds); `advance` moves it on. Each test starts on the real clock. */
export function setNow(ms: number) {
  testing.now = ms;
}
export function advance(ms: number) {
  if (testing.now === null) throw new Error('advance() needs setNow() first');
  testing.now += ms;
}
/** A fixed moment for tests that pin the clock. */
export const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);

/** Runs the Worker's cron handler once and waits for the work it defers. */
export async function runScheduled() {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController(), env, ctx);
  await waitOnExecutionContext(ctx);
}

/** A person's session goes in the cookie; an agent's access token in the Authorization header. */
function authHeaders(token?: string): Record<string, string> {
  if (!token) return {};
  return token.startsWith('ses_') ? { Cookie: `${COOKIE}=${token}` } : { Authorization: `Bearer ${token}` };
}

export function sessionFrom(headers: Headers): string {
  const m = new RegExp(`${COOKIE}=(ses_[^;]+)`).exec(headers.get('Set-Cookie') ?? '');
  if (!m) throw new Error(`No session cookie in ${headers.get('Set-Cookie')}`);
  return m[1]!;
}

export async function call(path: string, opts: { method?: string; token?: string; body?: unknown; headers?: Record<string, string>; raw?: BodyInit } = {}) {
  const headers: Record<string, string> = { ...authHeaders(opts.token), ...(opts.headers ?? {}) };
  if (opts.body !== undefined && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const res = await SELF.fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body !== undefined || opts.raw !== undefined ? 'POST' : 'GET'),
    headers,
    body: opts.raw ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, headers: res.headers };
}

export async function ok(path: string, opts: Parameters<typeof call>[1] = {}) {
  const r = await call(path, opts);
  if (r.status >= 400) throw new Error(`${opts.method ?? 'GET'} ${path} -> ${r.status} ${JSON.stringify(r.json)}`);
  return r.json;
}

/** Fresh workspace "Acme Marketing" (key MKT) with its owner signed in. */
export async function bootstrap() {
  const setup = await call('/api/setup', {
    body: { setupCode: 'test-setup-code-0001', workspaceName: 'Acme Marketing', key: 'MKT', email: 'owner@acme.test', name: 'Olivia' },
  });
  expect(setup.status, JSON.stringify(setup.json)).toBe(200);
  expect(JSON.stringify(setup.json)).not.toContain('ses_');
  const owner = sessionFrom(setup.headers);
  const ws = setup.json.slug as string;
  const info = await ok(`/api/w/${ws}`, { token: owner });
  return { owner, ws, ownerActorId: info.you.actorId as string };
}

/** The latest sign-in code emailed to `to`. */
export function lastCode(to: string): string {
  const code = sentMail.filter((m) => m.to === to).at(-1)?.subject.match(/(\d{6})/)?.[1];
  if (!code) throw new Error(`No code sent to ${to}`);
  return code;
}

/** Signs a person in with an emailed code and returns their session token (from the cookie). */
export async function signIn(email: string, name?: string): Promise<string> {
  await ok('/api/auth/code', { body: { email } });
  const res = await call('/api/auth/verify', { body: { email, code: lastCode(email), ...(name ? { name } : {}) } });
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  expect(JSON.stringify(res.json)).not.toContain('ses_');
  return sessionFrom(res.headers);
}

export const REDIRECT = 'http://localhost:4567/callback';

function b64url(bytes: Uint8Array) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

export async function form(path: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
  const res = await SELF.fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString(),
    redirect: 'manual',
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, text, headers: res.headers };
}

export async function registerClient(name = 'Claude', extra: Record<string, unknown> = {}) {
  return ok('/oauth/register', {
    body: { redirect_uris: [REDIRECT], client_name: name, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], ...extra },
  }) as Promise<{ client_id: string; client_secret?: string }>;
}

export function authorizeParams(ws: string, clientId: string, challenge: string, extra: Record<string, string> = {}) {
  return {
    response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256',
    state: 'st-1', resource: `${BASE}/mcp/${ws}`, ...extra,
  };
}

/** Opens the consent page as a signed-in person. */
export async function consentPage(session: string, params: Record<string, string>) {
  const res = await SELF.fetch(`${BASE}/oauth/authorize?${new URLSearchParams(params)}`, { headers: { Cookie: `${COOKIE}=${session}` }, redirect: 'manual' });
  const html = await res.text();
  return { status: res.status, html, location: res.headers.get('Location'), csrf: /name="csrf" value="([^"]+)"/.exec(html)?.[1] };
}

/** Submits the consent form and returns the redirect back to the app. */
export async function submitConsent(session: string, params: Record<string, string>, choice: Record<string, string>) {
  const page = await consentPage(session, params);
  expect(page.csrf, page.html).toMatch(/^\d+\.[\w-]{43}$/);
  const workspace = /name="workspace" value="([^"]+)"/.exec(page.html)?.[1] ?? '';
  const res = await form('/oauth/authorize', { ...params, workspace, csrf: page.csrf!, action: 'approve', ...choice }, { Cookie: `${COOKIE}=${session}` });
  return { ...res, location: res.headers.get('Location') };
}

export async function exchangeCode(clientId: string, code: string, verifier: string, extra: Record<string, string> = {}) {
  return form('/oauth/token', { grant_type: 'authorization_code', client_id: clientId, code, code_verifier: verifier, redirect_uri: REDIRECT, ...extra });
}

/**
 * Connects an agent the only way there is: its app registers, the person approves on the consent
 * screen, and the app exchanges the code for tokens.
 */
export async function connectAgent(ws: string, session: string, name: string, app = 'claude', opts: { schedules?: boolean; assignee?: string; clientName?: string } = {}) {
  const client = await registerClient(opts.clientName ?? name);
  const { verifier, challenge } = await pkce();
  const params = authorizeParams(ws, client.client_id, challenge);
  const consent = await submitConsent(session, params, { assignee: opts.assignee ?? 'new', name, app, ...(opts.schedules ? { schedules: 'on' } : {}) });
  expect(consent.status, consent.text).toBe(303);
  const redirect = new URL(consent.location!);
  expect(redirect.searchParams.get('state')).toBe('st-1');
  expect(redirect.searchParams.get('iss')).toBe(BASE);
  const tokens = await exchangeCode(client.client_id, redirect.searchParams.get('code')!, verifier);
  expect(tokens.status, tokens.text).toBe(200);
  const agents = (await ok(`/api/w/${ws}/agents`, { token: session })) as any[];
  const agent = opts.assignee ? agents.find((a) => a.id === opts.assignee) : agents.filter((a) => a.display_name === name).at(-1);
  return {
    agentId: agent.id as string,
    actorId: agent.actorId as string,
    token: tokens.json.access_token as string,
    refreshToken: tokens.json.refresh_token as string,
    clientId: client.client_id,
  };
}

/**
 * What the Helmspace runner does to link a folder: it opens the link page with its PKCE challenge, the person picks
 * `agentId`, and the code comes back to the runner on 127.0.0.1 (with `port`) or shows on the page (without).
 */
export async function runnerLink(session: string, agentId: string, opts: { port?: string | null; action?: string; csrf?: string; access?: string; harness?: boolean } = {}) {
  const { verifier, challenge } = await pkce();
  const params: Record<string, string> = { challenge, state: 'st-runner-1', ...(opts.port === null ? {} : { port: opts.port ?? '4567' }) };
  const page = await SELF.fetch(`${BASE}/oauth/runner?${new URLSearchParams(params)}`, { headers: { Cookie: `${COOKIE}=${session}` }, redirect: 'manual' });
  const html = await page.text();
  const csrf = opts.csrf ?? /name="csrf" value="([^"]+)"/.exec(html)?.[1] ?? '';
  const res = await form('/oauth/runner', { ...params, csrf, action: opts.action ?? 'approve', agent: agentId, ...(opts.access ? { access: opts.access } : {}), ...(opts.harness ? { harness: 'on' } : {}) }, { Cookie: `${COOKIE}=${session}` });
  const location = res.headers.get('Location');
  const back = location?.startsWith('http://127.0.0.1:') ? new URL(location) : null;
  const code = back?.searchParams.get('code') ?? /class="code"[^>]*>([^<]+)</.exec(res.text)?.[1] ?? null;
  return { page: { status: page.status, html }, status: res.status, location, back, code, verifier, text: res.text };
}

/** The runner trading the code for the machine's sign-in. */
export async function runnerPair(code: string, verifier: string, machine = 'macbook-pro', extra: Record<string, unknown> = {}) {
  return call('/oauth/runner/pair', { body: { code, verifier, machine, ...extra } });
}

export async function mcpClient(ws: string, token: string) {
  return connectMcp(ws, token, new Client({ name: 'test-agent', version: '1.0.0' }));
}

type Answer = { action: 'accept' | 'decline' | 'cancel'; content?: Record<string, unknown> };

/**
 * A chat app on protocol 2026-07-28 that can ask its person (MCP elicitation). `answer` is what the person says;
 * `asked` collects what they were asked.
 */
export async function mcpAskingClient(ws: string, token: string, answer: (message: string) => Answer) {
  const asked: string[] = [];
  const client = new Client({ name: 'test-chat-app', version: '1.0.0' }, {
    capabilities: { elicitation: { form: {} } },
    versionNegotiation: { mode: { pin: '2026-07-28' } },
  });
  client.setRequestHandler('elicitation/create', async (req: any) => {
    asked.push(req.params.message);
    return answer(req.params.message) as any;
  });
  return { ...(await connectMcp(ws, token, client)), asked };
}

async function connectMcp(ws: string, token: string, client: Client) {
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp/${ws}`), {
    fetch: (input, init) => SELF.fetch(input as string, init as RequestInit),
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const res: any = await client.callTool({ name, arguments: args });
    return { isError: !!res.isError, data: res.structuredContent as any, text: res.content?.[0]?.text as string };
  };
  const mustTool = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await tool(name, args);
    expect(r.isError, `${name}: ${r.text}`).toBe(false);
    return r.data;
  };
  return { client, tool, mustTool };
}

/** Attaches a file the way the app does: ask for an upload link, PUT the bytes to it, then finalize. */
export async function upload(ws: string, token: string, taskId: string, filename: string, contentType: string, content: string | Uint8Array) {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const up = await ok(`/api/w/${ws}/uploads`, { token, body: { taskId, filename, contentType, size: bytes.byteLength } });
  const put = await SELF.fetch(up.uploadUrl, { method: 'PUT', body: bytes, headers: { 'Content-Type': contentType } });
  expect(put.status, await put.clone().text()).toBeLessThan(300);
  return ok(`/api/w/${ws}/uploads/${up.attachmentId}/finalize`, { token, body: {} });
}
