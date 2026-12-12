/**
 * The HTTP app and the every-minute jobs, the same on every runtime. A runtime (the Cloudflare Worker, the Node
 * server) builds a Core from its own ports and, when it has live updates, takes over authenticated WebSocket upgrades.
 */
import { Hono, type Context, type Env } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { authenticateSocket, clientIp, createApi, errorResponse } from '@helmspace/api';
import { buildMcpServer } from '@helmspace/mcp';
import { auth, Core, DEFAULT_AGENT_SCOPES, HelmspaceError, RPC, events, files, notify, oauth, runners, schedules, secrets, wakeups, type Principal } from '@helmspace/core';

/** Who an authenticated live-updates socket belongs to, so it can be closed when the session ends or the person leaves. */
export interface SocketIdentity { workspaceId: string; userId: string; sessionHash: string; expiresAt: number }

export type AppEnv<E extends Env = Env> = E & { Variables: { core: Core } };

export interface AppOptions<E extends Env> {
  coreFor: (c: Context<AppEnv<E>>) => Core;
  /** Takes over an authenticated WebSocket upgrade. Without it, the realtime route answers 404 (live updates off). */
  realtime?: (c: Context<AppEnv<E>>, socket: SocketIdentity) => Response | Promise<Response>;
}

export function buildApp<E extends Env = Env>(o: AppOptions<E>): Hono<AppEnv<E>> {
  const app = new Hono<AppEnv<E>>();
  app.onError(errorResponse);

  // Bodies are read whole, and some before anyone signs in, so each kind has a ceiling. Upload URLs take raw files and
  // are held to the size declared when the upload started.
  app.use('*', async (c, next) => {
    const path = c.req.path;
    if (c.req.method === 'GET' || c.req.method === 'HEAD' || path.startsWith('/uploads/')) return next();
    const maxSize = /^\/mcp\/[^/]+\/runner\//.test(path) ? 16 * 1024 : path.startsWith('/mcp/') ? MCP_MAX_BODY + 64 * 1024 : /\/(avatar|logo)$/.test(path) ? 3 * 1024 * 1024 : 1024 * 1024;
    return bodyLimit({
      maxSize,
      onError: (c) => c.json({ error: { code: 'too_large', message: 'The request body is too large' } }, 413),
    })(c, next);
  });

  /** MCP endpoint, one URL per workspace. OAuth access tokens only. Stateless: a fresh server per request. */
  app.use('/mcp/*', cors({
    origin: '*',
    allowHeaders: ['Authorization', 'Content-Type', 'Accept', 'MCP-Protocol-Version', 'Mcp-Session-Id', 'Mcp-Method', 'Mcp-Name', 'Last-Event-ID'],
    exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'MCP-Protocol-Version'],
    allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    maxAge: 86400,
  }));
  app.all('/mcp/:ws', async (c) => {
    const core = o.coreFor(c);
    const ws = c.req.param('ws');
    const challenge = (error?: string) =>
      `Bearer realm="helmspace"${error ? `, error="${error}"` : ''}, resource_metadata="${core.ports.config.publicUrl}/.well-known/oauth-protected-resource/mcp/${encodeURIComponent(ws)}", scope="${DEFAULT_AGENT_SCOPES.join(' ')}"`;
    const token = bearer(c);
    if (!token) return c.json({ error: 'unauthorized', error_description: 'Connect this agent to Helmspace first' }, 401, { 'WWW-Authenticate': challenge() });
    let principal: Principal;
    try {
      principal = await oauth.accessPrincipal(core, token, ws);
    } catch (e) {
      if (e instanceof HelmspaceError && e.code === 'unauthorized') return c.json({ error: 'invalid_token', error_description: e.message }, 401, { 'WWW-Authenticate': challenge('invalid_token') });
      throw e;
    }
    const mismatch = await eventsNameMismatch(c.req.raw);
    if (mismatch) return mismatch;
    const handler = createMcpHandler(() => buildMcpServer(core, principal), {
      responseMode: 'json',
      // Inline attachments are base64 (5 MB file is about 6.7 MB of JSON).
      maxRequestBodySize: MCP_MAX_BODY,
      onerror: (e) => console.error('mcp', e),
    });
    return handler.fetch(c.req.raw, { authInfo: { token, clientId: principal.agentId!, scopes: principal.scopes } });
  });

  /**
   * The Helmspace runner (packages/runner), on a machine a person runs. `pair` trades the one-time code the link page
   * (/oauth/runner) handed it, with its PKCE verifier, for the machine's own sign-in and the workspace's MCP URL;
   * `poll`, under that URL, is held open until there is work for the agent. Both are JSON, called by the runner and
   * never by a browser page.
   */
  const runnerJson = async (c: Context<AppEnv<E>>): Promise<unknown> => {
    const text = await c.req.text();
    if (!text) return {};
    if (!(c.req.header('Content-Type') ?? '').toLowerCase().startsWith('application/json')) throw new HelmspaceError('invalid', 'Send the body as application/json');
    try {
      return JSON.parse(text);
    } catch {
      throw new HelmspaceError('invalid', 'The body is not valid JSON');
    }
  };
  app.post('/oauth/runner/pair', async (c) => {
    const core = o.coreFor(c);
    c.set('core', core);
    return c.json(await runners.pair(core, await runnerJson(c), clientIp(c)), 200, { 'Cache-Control': 'no-store' });
  });
  app.post('/mcp/:ws/runner/poll', async (c) => {
    const core = o.coreFor(c);
    c.set('core', core);
    const token = bearer(c);
    // 401 tells the runner its sign-in is over (revoked, or its person left): it stops and says so.
    if (!token) return c.json({ error: { code: 'unauthorized', message: 'Sign this machine in again from Helmspace' } }, 401);
    // Asking for work is not the agent doing something: it does not count as the agent being active.
    const principal = await oauth.accessPrincipal(core, token, c.req.param('ws'), { quiet: true });
    return c.json(await runners.poll(core, principal, await runnerJson(c), c.req.raw.signal), 200, { 'Cache-Control': 'no-store' });
  });
  /**
   * A session on the runner's machine needs permission for a step: the question goes on the task for the agent's
   * person, and the runner asks how it stands until it is answered (or says it stopped waiting).
   */
  const runnerCall = (handle: (core: Core, principal: Principal, c: Context<AppEnv<E>>) => Promise<unknown>) => async (c: Context<AppEnv<E>>) => {
    const core = o.coreFor(c);
    c.set('core', core);
    const token = bearer(c);
    if (!token) return c.json({ error: { code: 'unauthorized', message: 'Sign this machine in again from Helmspace' } }, 401);
    const principal = await oauth.accessPrincipal(core, token, c.req.param('ws') ?? '', { quiet: true });
    return c.json(await handle(core, principal, c), 200, { 'Cache-Control': 'no-store' });
  };
  app.post('/mcp/:ws/runner/questions', runnerCall(async (core, principal, c) => runners.askQuestion(core, principal, await runnerJson(c))));
  app.post('/mcp/:ws/runner/questions/:id', runnerCall(async (core, principal, c) => runners.questionState(core, principal, c.req.param('id') ?? '', await runnerJson(c))));

  /** Realtime: the app opens a WebSocket here and refetches what it shows whenever a { cursor } nudge arrives. */
  app.get('/api/w/:ws/realtime', async (c) => {
    if (!o.realtime) return c.json({ error: { code: 'not_found', message: 'Realtime is off on this server' } }, 404);
    if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') return c.text('Expected WebSocket', 426);
    c.set('core', o.coreFor(c));
    return o.realtime(c, await authenticateSocket(c, c.req.param('ws')));
  });

  /** Search engines: the product site (LANDING_PAGE) lists its public pages; every other server stays out of the index. */
  app.get('/robots.txt', (c) => {
    const { landingPage, publicUrl } = o.coreFor(c).ports.config;
    if (!landingPage) return c.text('User-agent: *\nDisallow: /\n');
    // /api/ stays open: the landing page asks it whether to show itself, and Google renders pages with those calls.
    const closed = ['/oauth/', '/mcp/', '/files/', '/uploads/', '/avatars/', '/w/'].map((p) => `Disallow: ${p}`).join('\n');
    return c.text(`User-agent: *\n${closed}\n\nSitemap: ${publicUrl}/sitemap.xml\n`);
  });
  app.get('/sitemap.xml', (c) => {
    const { landingPage, publicUrl } = o.coreFor(c).ports.config;
    if (!landingPage) return c.text('Not found', 404);
    const urls = SITE_PAGES.map((p) => `  <url><loc>${publicUrl}${p}</loc></url>`).join('\n');
    return c.body(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`, 200, { 'Content-Type': 'application/xml; charset=utf-8' });
  });

  app.route('/', createApi(o.coreFor as (c: Context) => Core));
  return app;
}

/** The product site's public pages (LANDING_PAGE): what the sitemap lists. */
export const SITE_PAGES = ['/', '/contact-sales'];

/**
 * Pages whose link previews matter: the site's own and public share links (/s/<token>). The Worker takes these itself
 * (run_worker_first) so it can name og:image in full; the Node server does that for every page.
 */
export const namesPreview = (path: string): boolean => SITE_PAGES.includes(path.replace(/(.)\/+$/, '$1')) || path.startsWith('/s/');

/** index.html names its link-preview image by path; X, Facebook and LinkedIn only take a full address. */
export function absoluteOgImage(html: string, publicUrl: string): string {
  const base = publicUrl.replace(/\/+$/, '');
  return html.replace(/(<meta property="og:image" content=")\//, (_, head: string) => `${head}${base}/`);
}

function bearer(c: Context): string | null {
  const h = c.req.header('Authorization');
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

const MCP_MAX_BODY = 8 * 1024 * 1024;

/**
 * SEP-3415 routing header: on 2026-07-28 requests, an events/* request's Mcp-Name header must equal params.name, or it
 * is refused with 400 and HeaderMismatch. The SDK checks this for tools/call and the like, not for events/*. A missing
 * header is let through, because ChatGPT and older clients do not send it. Only POSTs that carry Mcp-Name are read
 * here, and of those only ones whose Mcp-Method names an events/* method or is missing (then the body says which):
 * the SDK refuses a Mcp-Method that disagrees with the body, but not one left out.
 */
async function eventsNameMismatch(req: Request): Promise<Response | null> {
  const header = req.headers.get('Mcp-Name');
  const method = req.headers.get('Mcp-Method');
  if (req.method !== 'POST' || header === null || (method !== null && !method.startsWith('events/'))) return null;
  const text = await readCapped(req.clone(), MCP_MAX_BODY);
  let msg: { id?: unknown; method?: unknown; params?: { name?: unknown; _meta?: Record<string, unknown> } } | null = null;
  try {
    msg = text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.method !== 'string' || !msg.method.startsWith('events/')) return null;
  const version = msg.params?._meta?.['io.modelcontextprotocol/protocolVersion'] ?? req.headers.get('MCP-Protocol-Version');
  const name = msg.params?.name;
  if (typeof version !== 'string' || version < '2026-07-28' || typeof name !== 'string') return null;
  const value = decodeHeaderValue(header.trim());
  if (value === name) return null;
  // The same shape the SDK gives its own HeaderMismatch refusals.
  const body = `the body carries params.name="${name}" but the Mcp-Name header names "${value ?? header}"`;
  return Response.json({
    jsonrpc: '2.0',
    id: typeof msg.id === 'string' || typeof msg.id === 'number' ? msg.id : null,
    error: { code: RPC.HEADER_MISMATCH, message: `Bad Request: the request headers and body disagree: ${body}`, data: { mismatch: { header, body } } },
  }, { status: 400 });
}

/** A header value in the transport's Base64 sentinel form (=?base64?...?=) decoded; null when the sentinel is bad. */
function decodeHeaderValue(value: string): string | null {
  const m = /^=\?base64\?(.*)\?=$/.exec(value);
  if (!m) return value;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(Uint8Array.from(atob(m[1]!), (ch) => ch.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** The body as text, or null past `max` bytes (the SDK refuses those itself). */
async function readCapped(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get('Content-Length')) > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/**
 * The every-minute jobs. A runtime calls `runJobs` once a minute (a Worker cron trigger, a timer on Node). They run in
 * this order: the quick local clean-ups first, then the ones that call out (webhooks, wake-ups, email), so a slow
 * receiver can use up the run's time without starving the clean-ups.
 */
export const JOBS: Record<string, (core: Core) => Promise<unknown>> = {
  uploads: (core) => files.expirePendingUploads(core),
  oauth: (core) => oauth.prune(core),
  sessions: (core) => auth.prune(core),
  schedules: async (core) => {
    const r = await schedules.runDueSchedules(core);
    if (r.ran || r.failed) console.log('schedules', r);
  },
  events: async (core) => {
    const r = await events.runDue(core);
    if (r.sent || r.failed) console.log('events', r);
  },
  wakeups: async (core) => {
    const r = await wakeups.runDue(core);
    if (r.sent || r.failed) console.log('wakeups', r);
  },
  emails: async (core) => {
    const r = await notify.sendTaskEmails(core);
    if (r.sent) console.log('emails', r);
  },
  // While the signing secret is being replaced: moves what is stored over to the new one.
  secrets: async (core) => {
    const r = await secrets.resealStored(core);
    if (r.resealed) console.log('secrets: re-sealed with the new SIGNING_SECRET', r);
    if (r.unreadable) console.warn(`secrets: ${r.unreadable} stored values open with neither SIGNING_SECRET nor SIGNING_SECRET_PREVIOUS. Is SIGNING_SECRET_PREVIOUS the secret used before?`);
  },
};

/** Runs every job in turn; one failing never stops the others. */
export async function runJobs(core: Core): Promise<void> {
  for (const [name, run] of Object.entries(JOBS)) {
    try {
      await run(core);
    } catch (e) {
      console.error(`job ${name} failed`, e);
    }
  }
}
