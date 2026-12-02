/**
 * The HTTP app and the every-minute jobs, the same on every runtime. A runtime (the Cloudflare Worker, the Node
 * server) builds a Core from its own ports and, when it has live updates, takes over authenticated WebSocket upgrades.
 */
import { Hono, type Context, type Env } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { authenticateSocket, createApi, errorResponse } from '@helmspace/api';
import { buildMcpServer } from '@helmspace/mcp';
import { auth, Core, DEFAULT_AGENT_SCOPES, HelmspaceError, RPC, events, files, notify, oauth, schedules, wakeups, type Principal } from '@helmspace/core';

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
    const maxSize = path.startsWith('/mcp/') ? MCP_MAX_BODY + 64 * 1024 : /\/(avatar|logo)$/.test(path) ? 3 * 1024 * 1024 : 1024 * 1024;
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

  /** Realtime: the app opens a WebSocket here and refetches what it shows whenever a { cursor } nudge arrives. */
  app.get('/api/w/:ws/realtime', async (c) => {
    if (!o.realtime) return c.json({ error: { code: 'not_found', message: 'Realtime is off on this server' } }, 404);
    if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') return c.text('Expected WebSocket', 426);
    c.set('core', o.coreFor(c));
    return o.realtime(c, await authenticateSocket(c, c.req.param('ws')));
  });

  app.route('/', createApi(o.coreFor as (c: Context) => Core));
  return app;
}

function bearer(c: Context): string | null {
  const h = c.req.header('Authorization');
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

const MCP_MAX_BODY = 8 * 1024 * 1024;

/**
 * SEP-3415 routing header: on 2026-07-28 requests, an events/* request's Mcp-Name header must equal params.name, or it
 * is refused with 400 and HeaderMismatch. The SDK checks this for tools/call and the like, not for events/*. A missing
 * header is let through, because ChatGPT and older clients do not send it. Only requests that name an events/* method
 * in Mcp-Method and carry Mcp-Name are read here; the SDK refuses a Mcp-Method that disagrees with the body.
 */
async function eventsNameMismatch(req: Request): Promise<Response | null> {
  const header = req.headers.get('Mcp-Name');
  if (req.method !== 'POST' || header === null || !req.headers.get('Mcp-Method')?.startsWith('events/')) return null;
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

/** The every-minute jobs. A runtime calls `runJobs` once a minute (a Worker cron trigger, a timer on Node). */
export const JOBS: Record<string, (core: Core) => Promise<unknown>> = {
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
  uploads: (core) => files.expirePendingUploads(core),
  oauth: (core) => oauth.prune(core),
  sessions: (core) => auth.prune(core),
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
